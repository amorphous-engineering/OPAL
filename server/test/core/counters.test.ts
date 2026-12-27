/** Numbers and ids are handed out once, also after an import or an upgrade. */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/app.ts';
import { type Db, openDb } from '../../src/db/client.ts';
import { importInPlace } from '../../src/import/index.ts';

const dirs: string[] = [];
const tempDir = () => {
	const d = mkdtempSync(join(tmpdir(), 'opal-counters-'));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function client(db: Db) {
	const admin = db.$client.query('SELECT id FROM user WHERE is_admin = 1 AND is_active = 1 LIMIT 1').get() as { id: number };
	const app = createApp({ db, resolveActor: () => ({ kind: 'user', userId: admin.id, isAdmin: true, sessionId: 0 }) });
	return async (method: string, path: string, body?: unknown) => {
		const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
		return { status: res.status, body: (await res.json()) as any };
	};
}

describe('the work order counter after a 1.x import', () => {
	const FIXTURES = join(import.meta.dir, '../fixtures/legacy-released');

	async function imported(change: (old: Database) => void): Promise<string> {
		const dir = tempDir();
		const path = join(dir, 'opal.db');
		writeFileSync(path, Bun.gunzipSync(new Uint8Array(readFileSync(join(FIXTURES, 'v1.4.0-beta.3.db.gz')))));
		Bun.spawnSync(['tar', '-xzf', join(FIXTURES, 'v1.4.0-beta.3.attachments.tgz'), '-C', dir]);
		const old = new Database(path);
		change(old);
		old.close();
		const report = (await importInPlace(path))!;
		expect(report.failedRows).toEqual([]);
		return path;
	}
	async function cut(path: string): Promise<number> {
		const db = openDb(path);
		const { id } = db.$client.query("SELECT id FROM procedure WHERE status = 'released' AND current_version_id IS NOT NULL AND procedure_type = 'op' LIMIT 1").get() as { id: number };
		const { status } = await client(db)('POST', '/executions', { procedureId: id });
		db.$client.close();
		return status;
	}
	const counter = (path: string, set?: number) => {
		const db = new Database(path);
		if (set !== undefined) db.run("UPDATE designator_sequence SET last_value = ? WHERE prefix = 'WO'", [set]);
		const { v } = db.query("SELECT last_value AS v FROM designator_sequence WHERE prefix = 'WO'").get() as { v: number };
		db.close();
		return v;
	};
	/** Someone typed the number the 1.x counter would give next. */
	const typedAhead = (old: Database) => {
		const { v } = old.query("SELECT last_value AS v FROM designator_sequence WHERE designator_type = 'WO'").get() as { v: number };
		old.run('UPDATE procedure_instance SET work_order_number = ? WHERE id = (SELECT MIN(id) FROM procedure_instance)', [`WO-${String(v + 1).padStart(5, '0')}`]);
	};

	test('sits above a number someone typed in 1.x', async () => {
		const path = await imported(typedAhead);
		expect(await cut(path)).toBe(201);
	}, 60_000);

	test('sits above a number the import gave a work order that had none', async () => {
		const path = await imported((old) => void old.run('UPDATE procedure_instance SET work_order_number = NULL WHERE id = (SELECT MIN(id) FROM procedure_instance)'));
		expect(await cut(path)).toBe(201);
	}, 60_000);

	test('is raised at the next start when an earlier import left it too low, and never lowered', async () => {
		const path = await imported(typedAhead);
		const right = counter(path);
		counter(path, right - 1);
		expect(await cut(path)).toBe(201);
		expect(counter(path)).toBe(right + 1);
		counter(path, right + 40);
		openDb(path).$client.close();
		expect(counter(path)).toBe(right + 40);
	}, 60_000);
});
