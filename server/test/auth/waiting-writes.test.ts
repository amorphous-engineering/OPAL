/** A write that waited its turn runs with the rights its caller has then, not the ones it arrived with. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { op } from '@opal/shared';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Actor } from '../../src/context.ts';
import { apiToken, attachment, part, user } from '../../src/db/schema/index.ts';
import { hashPassword } from '../../src/auth/tokens.ts';
import { errorResponse, implement, mountOps, serialized } from '../../src/registry.ts';
import { openTestDb } from '../helpers/db.ts';
import { createTestProject } from '../helpers/project.ts';
import { adminSession, harness, makeUser, signIn } from './helpers.ts';

const PW = 'bobs-password-1';

// The upload writes a file, which must not land in the default data folder.
const saved = process.env.OPAL_DATA_DIR;
beforeAll(() => {
	process.env.OPAL_DATA_DIR = mkdtempSync(join(tmpdir(), 'opal-waiting-writes-'));
});
afterAll(() => {
	if (saved === undefined) delete process.env.OPAL_DATA_DIR;
	else process.env.OPAL_DATA_DIR = saved;
});

/** Holds the write queue, so requests sent meanwhile line up in the order they were sent. */
function holdQueue(): () => void {
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	void serialized(() => held);
	return release;
}

/** Runs `first` then `second` as two writes that both arrived while another write ran. */
async function inLine(first: () => Promise<Response>, second: () => Promise<Response>): Promise<[Response, Response]> {
	const release = holdQueue();
	try {
		const a = first();
		await Bun.sleep(5);
		const b = second();
		await Bun.sleep(5);
		release();
		return [await a, await b];
	} finally {
		release();
	}
}

async function team() {
	const h = await harness();
	const admin = await adminSession(h);
	const bob = makeUser(h, { username: 'bob', isAdmin: true, passwordHash: await hashPassword(PW) });
	const cookie = await signIn(h, 'bob', PW);
	const reset = () => h.call('POST', `/users/${bob.id}/reset-password`, undefined, { cookie: admin });
	return { h, admin, bob, cookie, reset };
}

describe('a write that waited in the queue', () => {
	test('from a session a password reset ended is refused, and makes no API token', async () => {
		const { h, bob, cookie, reset } = await team();
		const [done, made] = await inLine(reset, () => h.call('POST', '/auth/tokens', { name: 'agent' }, { cookie }));
		expect([done.status, made.status]).toEqual([200, 401]);
		expect(h.db.select().from(apiToken).where(eq(apiToken.userId, bob.id)).all()).toHaveLength(0);
	});

	test('from an administrator who lost admin meanwhile is refused', async () => {
		const { h, admin, bob, cookie } = await team();
		const [done, again] = await inLine(
			() => h.call('PATCH', `/users/${bob.id}`, { isAdmin: false }, { cookie: admin }),
			() => h.call('PATCH', `/users/${bob.id}`, { isAdmin: true }, { cookie })
		);
		expect([done.status, again.status]).toEqual([200, 403]);
		expect(h.db.select().from(user).where(eq(user.id, bob.id)).get()!.isAdmin).toBe(false);
	});

	test('from a revoked API token is refused over HTTP, over MCP and as an upload', async () => {
		const { h, cookie } = await team();
		const mint = async () => (await h.call('POST', '/auth/tokens', { name: 'agent' }, { cookie })).json() as Promise<{ id: number; token: string }>;
		const revoke = (id: number) => () => h.call('DELETE', `/auth/tokens/${id}`, undefined, { cookie });
		const raised = await h.call('POST', '/issues', { title: 'Crack', projectId: createTestProject(h.db).id }, { cookie });
		const issue = (await raised.json()) as { id: number };

		const a = await mint();
		const [, http] = await inLine(revoke(a.id), () => h.call('POST', '/parts', { name: 'Bolt', tier: 1 }, { authorization: `Bearer ${a.token}` }));
		expect(http.status).toBe(401);

		const b = await mint();
		const [, mcp] = await inLine(revoke(b.id), async () =>
			h.app.request('http://opal.test/mcp', {
				method: 'POST',
				headers: { authorization: `Bearer ${b.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
				body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'parts_create', arguments: { name: 'Bolt', tier: 1 } } })
			})
		);
		expect(((await mcp.json()) as { result: { isError?: boolean } }).result.isError).toBe(true);

		const c = await mint();
		const upload = async () => {
			const form = new FormData();
			form.set('file', new File(['x'], 'a.txt', { type: 'text/plain' }));
			form.set('ownerType', 'issue');
			form.set('ownerId', String(issue.id));
			return h.app.request('http://opal.test/api/attachments', { method: 'POST', headers: { authorization: `Bearer ${c.token}` }, body: form });
		};
		expect((await upload()).status).toBe(201);
		const [, late] = await inLine(revoke(c.id), upload);
		expect(late.status).toBe(401);

		expect(h.db.select().from(part).all()).toHaveLength(0);
		expect(h.db.select().from(attachment).all()).toHaveLength(1);
	});

	test('from an operation that works before it writes is refused at the write', async () => {
		const db = await openTestDb();
		let actor: Actor = { kind: 'user', userId: 1, isAdmin: true, sessionId: 1 };
		let wrote = false;
		const slow = op({
			name: 'test.slow',
			method: 'POST',
			path: '/test/slow',
			summary: 'Slow',
			input: z.object({}),
			output: z.object({ ok: z.literal(true) }),
			access: 'admin',
			mcp: false
		});
		const app = new Hono();
		app.onError((err, c) => c.json(errorResponse(err).body, errorResponse(err).status as 400));
		mountOps(
			app,
			[
				implement(
					slow,
					async (ctx) => {
						actor = { kind: 'user', userId: 1, isAdmin: false, sessionId: 1 };
						await ctx.write!(() => (wrote = true));
						return { ok: true as const };
					},
					{ verifyFirst: true }
				)
			],
			db,
			() => actor
		);
		expect((await app.request('/api/test/slow', { method: 'POST' })).status).toBe(403);
		expect(wrote).toBe(false);
	});
});
