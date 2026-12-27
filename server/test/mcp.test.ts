import { describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { op, zEmpty, zOk } from '@opal/shared';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { createApp } from '../src/app.ts';
import type { Actor } from '../src/context.ts';
import { openTestDb } from './helpers/db.ts';
import { apiToken, auditLog, user } from '../src/db/schema/index.ts';
import { implement } from '../src/registry.ts';
import { mountMcp } from '../src/mcp/index.ts';

const token: Actor = { kind: 'token', userId: 1, isAdmin: true, tokenId: 1 };

function connect(app: Hono) {
	const transport = new StreamableHTTPClientTransport(new URL('http://opal.test/mcp'), {
		fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
			app.fetch(new Request(input, init))) as typeof fetch
	});
	const client = new Client({ name: 'test', version: '0' });
	return { client, connected: client.connect(transport) };
}

function text(r: unknown): string {
	return (r as { content: { text: string }[] }).content[0]!.text;
}

describe('mcp', () => {
	test('lists tools with JSON schemas and creates a part as the token actor', async () => {
		const db = (await openTestDb());
		const now = new Date().toISOString();
		db.insert(user).values({ username: 'bot', name: 'Bot', createdAt: now, updatedAt: now }).run();
		db.insert(apiToken).values({ userId: 1, name: 't', tokenHash: 'h', createdAt: now }).run();
		const app = createApp({ db, resolveActor: () => token });
		const { client, connected } = connect(app);
		await connected;

		const { tools } = await client.listTools();
		const names = tools.map((t) => t.name);
		expect(names).toEqual(expect.arrayContaining(['parts_list', 'parts_get', 'parts_create']));
		const create = tools.find((t) => t.name === 'parts_create')!;
		expect(create.inputSchema.type).toBe('object');
		expect(Object.keys(create.inputSchema.properties ?? {})).toEqual(
			expect.arrayContaining(['name', 'tier'])
		);

		const res = await client.callTool({ name: 'parts_create', arguments: { name: 'Bolt', tier: 1 } });
		expect(res.isError).toBeFalsy();
		expect(JSON.parse(text(res)).name).toBe('Bolt');
		expect((res.structuredContent as { name: string }).name).toBe('Bolt');
		const rows = db.select().from(auditLog).where(eq(auditLog.op, 'parts.create')).all();
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((r) => r.actorTokenId === 1)).toBe(true);
		await client.close();
	});

	test('a client learns the sourcing rules on connect and the naming rules on the part fields', async () => {
		const app = createApp({ db: await openTestDb(), resolveActor: () => token });
		const { client, connected } = connect(app);
		await connected;
		expect(client.getInstructions()).toContain('source unconfirmed');
		const { tools } = await client.listTools();
		const props = (name: string) =>
			(tools.find((t) => t.name === name)!.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
		expect(props('parts_create').name!.description).toContain('Noun first');
		expect(props('parts_update').name!.description).toContain('Noun first');
		expect(props('parts_variants_create').name!.description).toContain('Noun first');
		expect(props('parts_create').externalPn!.description).toContain('vendor');
		await client.close();
	});

	test('a client is sent to the procedure guide on connect, and step fields say how to fill them in', async () => {
		const app = createApp({ db: await openTestDb(), resolveActor: () => token });
		const { client, connected } = connect(app);
		await connected;
		expect(client.getInstructions()).toContain('procedures_guide');
		const { tools } = await client.listTools();
		const props = (name: string) =>
			(tools.find((t) => t.name === name)!.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
		for (const tool of ['procedures_steps_add', 'procedures_steps_update']) {
			expect(props(tool).title!.description).toContain('imperative');
			expect(props(tool).instructions!.description).toContain('one row with a tick');
			expect(props(tool).dataSchema!.description).toContain('no yes or no field');
		}
		// The one-call builder takes sub-steps under each OP, and says what they are.
		const build = JSON.stringify(tools.find((t) => t.name === 'procedures_build')!.inputSchema);
		expect(build).toContain('one action each');
		const guide = await client.callTool({ name: 'procedures_guide', arguments: {} });
		expect(JSON.parse(text(guide)).guide).toContain('Writing a procedure');
		await client.close();
	});

	test('the variant operation is an MCP tool', async () => {
		const app = createApp({ db: await openTestDb(), resolveActor: () => token });
		const { client, connected } = connect(app);
		await connected;
		const { tools } = await client.listTools();
		const tool = tools.find((t) => t.name === 'parts_variants_create');
		expect(tool).toBeDefined();
		expect(Object.keys(tool!.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['id', 'name', 'bom']));
		await client.close();
	});

	test('invalid input is an error result naming the field', async () => {
		const app = createApp({ db: (await openTestDb()), resolveActor: () => token });
		const { client, connected } = connect(app);
		await connected;
		const res = await client.callTool({ name: 'parts_create', arguments: { tier: 0 } });
		expect(res.isError).toBe(true);
		expect(text(res)).toContain('name');
		expect(text(res)).toContain('tier');
		await client.close();
	});

	test('anonymous requests get 401 with WWW-Authenticate', async () => {
		const app = createApp({ db: (await openTestDb()), resolveActor: () => ({ kind: 'anonymous' }) });
		const res = await app.request('/mcp', { method: 'POST', body: '{}' });
		expect(res.status).toBe(401);
		expect(res.headers.get('www-authenticate')).toContain('Bearer');
	});

	test('a humanOnly contract is refused for a token actor', async () => {
		const signoff = op({
			name: 'test.signoff',
			method: 'POST',
			path: '/test/signoff',
			summary: 'Sign off',
			input: zEmpty,
			output: zOk,
			access: 'signed-in',
			mcp: true,
			humanOnly: true
		});
		const impl = implement(signoff, () => ({ ok: true as const }));
		const app = new Hono();
		mountMcp(app, [impl], (await openTestDb()), () => token);
		const { client, connected } = connect(app);
		await connected;
		const res = await client.callTool({ name: 'test_signoff', arguments: {} });
		expect(res.isError).toBe(true);
		expect(text(res)).toContain('signed-in person');
		await client.close();
	});
});
