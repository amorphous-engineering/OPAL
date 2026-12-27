import { beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { setup } from '../execution/helpers.ts';

type Shop = Awaited<ReturnType<typeof setup>>;

/** Two records in every list, whose names differ in one character: A_1 and A-1. */
const LISTS: Record<string, { make(t: Shop, name: string, n: number): Promise<unknown>; path: string }> = {
	parts: { make: (t, name) => t.part(name), path: '/parts?q=' },
	suppliers: { make: (t, name, n) => t.ok('POST', '/suppliers', { name, code: `SUP${n}` }), path: '/suppliers?q=' },
	purchases: { make: (t, name) => t.ok('POST', '/purchases', { supplierName: name }), path: '/purchases?q=' },
	'purchases by supplier': { make: (t, name) => t.ok('POST', '/purchases', { supplierName: name }), path: '/purchases?supplier=' },
	stock: { make: async (t, name) => t.stock((await t.bulk('Shim')).id, '1', name), path: '/inventory?q=' },
	templates: { make: (t, name) => t.proc(name), path: '/procedures?q=' },
	executions: {
		make: async (t, name) => {
			const p = await t.proc(name);
			await t.step(p.id, 'Work');
			await t.ok('POST', `/procedures/${p.id}/publish`, {});
			return t.cut(p.id);
		},
		path: '/executions?q='
	},
	issues: { make: (t, title) => t.ok('POST', '/issues', { projectId: t.proj.id, title, issueType: 'task' }), path: '/issues?q=' },
	risks: { make: (t, title) => t.ok('POST', '/risks', { projectId: t.proj.id, title }), path: '/risks?q=' },
	requirements: {
		make: (t, title) => t.ok('POST', '/requirements', { projectId: t.proj.id, title, statement: 'The part shall fit.' }),
		path: '/requirements?q='
	},
	datasets: {
		make: (t, name) => t.ok('POST', '/datasets', { projectId: t.proj.id, name, schema: { fields: [{ name: 'x', type: 'number' }] } }),
		path: '/datasets?q='
	},
	projects: { make: (t, name, n) => t.ok('POST', '/projects', { code: `P${n}`, name }), path: '/projects?search=' },
	workcenters: { make: (t, name, n) => t.ok('POST', '/workcenters', { code: `W${n}`, name }), path: '/workcenters?search=' },
	users: { make: (t, name, n) => t.ok('POST', '/users', { username: `user${n}`, name }), path: '/users?search=' }
};

describe('the search of a list takes the text as typed', () => {
	let t: Shop;
	beforeAll(async () => {
		t = await setup();
	});
	const count = async (path: string, q: string) => {
		const r = await t.ok('GET', path + encodeURIComponent(q));
		return (Array.isArray(r) ? r : r.items).length;
	};

	for (const [list, { make, path }] of Object.entries(LISTS)) {
		test(`${list}: an underscore and a percent sign are plain characters`, async () => {
			const key = list.replace(/ /g, '').toUpperCase();
			await make(t, `${key}A_1`, 1);
			await make(t, `${key}A-1`, 2);
			expect({
				both: await count(path, `${key}A`),
				underscore: await count(path, `${key}A_1`),
				percent: await count(path, `${key}A%1`)
			}).toEqual({ both: 2, underscore: 1, percent: 0 });
		});
	}

	test('text that reads as a sequence number is found as text and as the number', async () => {
		const part = await t.ok('POST', '/parts', { name: 'Torx bit T-10', externalPn: 'PO-77', tier: 3, trackingType: 'bulk' });
		await t.ok('POST', `/parts/${part.id}/activate`, { cause: 'test' });
		await t.stock(part.id, '1', 'T-12', { lotNumber: 'PO-7731' });
		for (const q of ['T-10', 'PO-77']) {
			expect((await t.ok('GET', `/parts?q=${q}`)).items.map((p: any) => p.id)).toEqual([part.id]);
			expect((await t.ok('GET', `/search?q=${q}`)).map((h: any) => h.label)).toContain('Torx bit T-10');
		}
		for (const q of ['T-12', 'PO-7731']) expect(await count('/inventory?q=', q)).toBe(1);
		const first = (await t.ok('GET', '/executions?limit=200')).items.map((e: any) => e.woNumber).sort()[0];
		expect((await t.ok('GET', `/executions?q=${first.replace(/-0+/, '-')}`)).items.map((e: any) => e.woNumber)).toEqual([first]);
	});

	test('the start of a number does not find a number that only starts that way in the database', async () => {
		const p = await t.published(['A']);
		const wo = await t.cut(p);
		t.db.run(sql`UPDATE execution SET wo_number = 'WO-0000000123' WHERE id = ${wo.id}`);
		const found = async (q: string) => (await t.ok('GET', `/executions?limit=200&q=${q}`)).items.some((e: any) => e.woNumber === 'WO-0123');
		expect({ 'WO-01': await found('WO-01'), 'WO-00': await found('WO-00') }).toEqual({ 'WO-01': true, 'WO-00': false });
	});
});
