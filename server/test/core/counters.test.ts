/** Numbers and ids are handed out once, also after an import or an upgrade. */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/app.ts';
import { type Db, MIGRATIONS_DIR, openDb } from '../../src/db/client.ts';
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

const FIXTURES = join(import.meta.dir, '../fixtures/legacy-released');

/** The released 1.4 database, changed the way a person could have, then imported. */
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

describe('the work order counter after a 1.x import', () => {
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

describe('the step id counter after a 1.x import', () => {
	/** In 1.x, someone deleted the newest published step from the draft. */
	const withoutNewestStep = (old: Database) => {
		const { top } = old.query("SELECT max(json_extract(s.value, '$.id')) AS top FROM procedure_version v, json_each(v.content, '$.steps') s").get() as { top: number };
		for (const [table, column] of [['step_kit', 'step_id'], ['step_image', 'step_id'], ['step_dependency', 'step_id'], ['step_dependency', 'depends_on_step_id'], ['procedure_step', 'id']]) {
			old.run(`DELETE FROM ${table} WHERE ${column} >= ?`, [top]);
		}
	};
	/** Adds a step to a new procedure, then restores the version that still names the deleted step. */
	async function restoreAfterNewStep(path: string): Promise<number> {
		const db = openDb(path);
		const call = client(db);
		const version = db.$client.query("SELECT v.id, v.procedure_id AS procedureId FROM procedure_version v, json_each(v.content, '$.steps') s ORDER BY json_extract(s.value, '$.id') DESC LIMIT 1").get() as { id: number; procedureId: number };
		const projectId = (await call('GET', '/projects')).body.items[0].id;
		const other = (await call('POST', '/procedures', { projectId, name: 'Other' })).body;
		expect((await call('POST', `/procedures/${other.id}/steps`, { title: 'New step' })).status).toBe(200);
		const { status } = await call('POST', `/procedures/${version.procedureId}/versions/${version.id}/restore`, {});
		db.$client.close();
		return status;
	}

	test('sits above a deleted step that a version still names, so the version can be restored', async () => {
		expect(await restoreAfterNewStep(await imported(withoutNewestStep))).toBe(200);
	}, 60_000);

	test('is raised at the next start when an earlier import left it too low', async () => {
		const path = await imported(withoutNewestStep);
		const db = new Database(path);
		db.run("UPDATE sqlite_sequence SET seq = (SELECT max(id) FROM procedure_step) WHERE name = 'procedure_step'");
		db.close();
		expect(await restoreAfterNewStep(path)).toBe(200);
	}, 60_000);
});

describe('record ids after an upgrade that rebuilds a table', () => {
	const T = '2026-11-20T10:00:00.000Z';

	/** A database from before the part table was rebuilt. Of its parts, only those in `kept` were not deleted. */
	function older(ids: number[], kept: number[]): string {
		const migrations = tempDir();
		cpSync(MIGRATIONS_DIR, migrations, { recursive: true });
		const journalPath = join(migrations, 'meta/_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
		journal.entries = journal.entries.slice(0, journal.entries.findIndex((e) => e.tag === '0018_project_roles') + 1);
		writeFileSync(journalPath, JSON.stringify(journal));
		const path = join(tempDir(), 'opal.db');
		const db = openDb(path, migrations).$client;
		db.run("INSERT INTO user (id, username, name, is_admin, created_at, updated_at) VALUES (1, 'ada', 'Ada', 1, ?, ?)", [T, T]);
		for (const id of ids) {
			db.run("INSERT INTO part (id, internal_pn, name, unit_of_measure, tracking_type, procurement, tier, state, created_at, updated_at) VALUES (?, ?, 'Valve', 'ea', 'bulk', 'buy', 1, 'draft', ?, ?)", [id, `PN-1-000000000${id}`, T, T]);
			db.run("INSERT INTO audit_log (at, entity, entity_id, action, op, actor_user_id) VALUES (?, 'part', ?, 'create', 'parts.create', 1)", [T, id]);
			if (kept.includes(id)) continue;
			db.run('DELETE FROM part WHERE id = ?', [id]);
			db.run("INSERT INTO audit_log (at, entity, entity_id, action, op, actor_user_id) VALUES (?, 'part', ?, 'delete', 'parts.delete', 1)", [T, id]);
		}
		db.close();
		return path;
	}
	async function newPart(path: string) {
		const db = openDb(path);
		const call = client(db);
		const { id } = (await call('POST', '/parts', { name: 'Washer', tier: 1 })).body;
		const history = (await call('GET', `/parts/${id}/history`)).body.items.length;
		db.$client.close();
		return { id, history };
	}

	test('a new part does not get the id and the history of a deleted one', async () => {
		expect(await newPart(older([1, 2], [1]))).toEqual({ id: 3, history: 1 });
	}, 60_000);

	test('the same holds when every part was deleted', async () => {
		expect(await newPart(older([1, 2], []))).toEqual({ id: 3, history: 1 });
	}, 60_000);
});
