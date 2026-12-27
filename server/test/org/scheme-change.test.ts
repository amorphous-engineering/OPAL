import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { appSetting, part } from '../../src/db/schema/index.ts';
import { PROJECT_CONFIG_KEY } from '../../src/services/org/project.ts';
import { setup } from './helpers.ts';

interface Scheme {
	prefix?: string;
	separator?: string;
	format?: string;
	codes?: [string, string];
	digits?: number;
}
const PLAIN = '{prefix}{sep}{tier_code}{sep}{sequence}';
const VARIANT = `${PLAIN}{sep}{variant}`;

const SCHEMES: Record<string, Scheme> = {
	plain: {},
	'another prefix and tier code': { prefix: 'MJV', codes: ['FL', 'G'] },
	dots: { separator: '.' },
	'no separator': { separator: '', format: '{prefix}{tier_code}{sequence}' },
	'sequence only': { prefix: '', format: '{sequence}' },
	'sequence and variant': { prefix: '', format: '{sequence}{sep}{variant}' },
	'tier level last': { format: '{sequence}{sep}{tier_level}' },
	variants: { format: VARIANT },
	wide: { digits: 10 }
};

const settings = (s: Scheme) => {
	const format = s.format ?? PLAIN;
	const codes = s.codes ?? ['F', 'G'];
	return {
		name: 'Org',
		description: '',
		categories: [],
		tiers: codes.map((code, i) => ({ level: i + 1, name: `Tier ${i + 1}`, code })),
		partNumbering: {
			prefix: s.prefix ?? 'SPX',
			separator: s.separator ?? '-',
			sequenceDigits: s.digits ?? 4,
			format,
			variants: format.endsWith('{variant}')
		}
	};
};

async function org(first: Scheme) {
	const { db, call, makeUser } = await setup();
	const root = makeUser('root', { admin: true });
	const ok = async (method: string, path: string, body?: unknown) => {
		const r = await call(root, method, path, body);
		if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${r.text}`);
		return r.json;
	};
	await ok('POST', '/settings/organization', settings(first));
	const create = async (tier = 1) => {
		const p = await ok('POST', '/parts', { name: 'Flange', tier, trackingType: 'bulk' });
		await ok('POST', `/parts/${p.id}/activate`, { cause: 'test' });
		return p as { id: number; internalPn: string };
	};
	const change = (s: Scheme) => ok('PUT', '/settings/organization', settings(s));
	/** What is wrong with the numbers on record: a number that shows 10 digits or does not find its part. */
	const problems = async (wide = false) => {
		const out: string[] = [];
		for (const row of db.select().from(part).all() as { id: number; internalPn: string }[]) {
			const shown = (await ok('GET', `/parts/${row.id}`)).internalPn as string;
			if (!wide && /\d{10}/.test(shown)) out.push(`${row.internalPn} shows as ${shown}`);
			const found = await call(root, 'GET', `/parts/number/${encodeURIComponent(shown)}`);
			if (found.json?.id !== row.id) out.push(`${shown} does not find ${row.internalPn}`);
		}
		return out;
	};
	return { db, call, root, ok, create, change, problems };
}

describe('a change of the part number scheme', () => {
	for (const [from, a] of Object.entries(SCHEMES)) {
		test(`from ${from} to each other scheme and back, each number still finds its part`, async () => {
			const bad: string[] = [];
			for (const [to, b] of Object.entries(SCHEMES)) {
				if (to === from) continue;
				const t = await org(a);
				const step = async (name: string, s: Scheme) => {
					await t.create(1);
					await t.create(2);
					for (const p of await t.problems(s.digits === 10)) bad.push(`${name}: ${p}`);
				};
				await step(from, a);
				await t.change(b);
				await step(`${from} > ${to}`, b);
				await t.change(a);
				await step(`${from} > ${to} > ${from}`, a);
			}
			expect(bad).toEqual([]);
		}, 60_000);
	}

	test('a scheme from an earlier version that lacks a later field still reads', async () => {
		const t = await org({});
		const p = await t.create();
		await t.change({ prefix: 'MJV' });
		const row = t.db.select().from(appSetting).where(eq(appSetting.key, PROJECT_CONFIG_KEY)).get()!;
		const blob = JSON.parse(row.value!);
		delete blob.formerSchemes[0].separator;
		blob.formerSchemes[0].later = 'unknown';
		t.db.update(appSetting).set({ value: JSON.stringify(blob) }).where(eq(appSetting.key, PROJECT_CONFIG_KEY)).run();
		expect((await t.ok('GET', `/parts/${p.id}`)).internalPn).toBe('SPX-F-0001');
		expect(await t.problems()).toEqual([]);
	});
});

describe('the family of a part from an earlier scheme', () => {
	const next = {
		variant: (t: Awaited<ReturnType<typeof org>>, id: number) => t.ok('POST', `/parts/${id}/variants`, {}),
		revision: (t: Awaited<ReturnType<typeof org>>, id: number) => t.ok('POST', `/parts/${id}/revise`, { reason: 'Thicker wall' })
	};
	const CHANGES: [string, Scheme, Scheme, string, string][] = [
		['the prefix', { format: VARIANT }, { format: VARIANT, prefix: 'MJV' }, 'SPX-F-0001-001', 'SPX-F-0001-002'],
		['the separator', { format: VARIANT }, { format: VARIANT, separator: '.' }, 'SPX-F-0001-001', 'SPX-F-0001-002'],
		['the prefix, with variants off before', {}, { format: VARIANT, prefix: 'MJV' }, 'SPX-F-0001', 'SPX-F-0001-002'],
		['the separator, with none before', { separator: '', format: '{prefix}{tier_code}{sequence}' }, { format: VARIANT }, 'SPXF0001', 'SPXF0001-002']
	];
	for (const [what, a, b, first, second] of CHANGES) {
		for (const [kind, make] of Object.entries(next)) {
			test(`a ${kind} takes the next number of the family after a change of ${what}`, async () => {
				const t = await org(a);
				const src = await t.create();
				expect(src.internalPn).toBe(first);
				await t.change(b);
				const made = await make(t, src.id);
				expect(made.internalPn).toBe(second);
				const family = (await t.ok('GET', `/parts/${made.id}/detail`)).family;
				expect(family.members.map((m: any) => [m.internalPn, m.variant])).toEqual([
					[first, '001'],
					[second, '002']
				]);
				expect(family.nextNumber).toBe(second.replace(/2$/, '3'));
				expect(await t.problems()).toEqual([]);
			});
		}
	}
});
