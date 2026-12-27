import { describe, expect, test } from 'bun:test';
import { canonicalDesignator, numberCodec, storeDesignator, variantFormat, type PartNumberScheme } from './designators.ts';

const scheme: PartNumberScheme = {
	prefix: 'SPX',
	separator: '-',
	format: '{prefix}{sep}{tier_code}{sep}{sequence}',
	tiers: [
		{ level: 1, code: 'F', name: 'Flight' },
		{ level: 3, code: 'D', name: 'Dev' }
	]
};

describe('sequence numbers', () => {
	test('a new number is stored with a 10-digit sequence', () => {
		expect(storeDesignator('WO', 4)).toBe('WO-0000000004');
	});

	test('a number typed at any width means the same stored number', () => {
		for (const v of ['WO-4', 'WO-0004', 'WO-00004', 'wo-4']) expect(canonicalDesignator(v)).toBe('WO-0000000004');
		const c = numberCodec(4, scheme);
		for (const v of ['SPX-F-132', 'SPX-F-0132', 'SPX-F-00132']) expect(c.canonical(v)).toBe('SPX-F-0000000132');
	});

	test('text that is not a number is left alone', () => {
		const c = numberCodec(4, scheme);
		for (const v of ['T-1 rocket', 'LOT-0004', 'PO-12A', 'SPX-Q-0001', 'Tank']) expect(c.canonical(v)).toBe(v);
	});

	test('stored numbers show at the setting width, also inside prose, and are never cut', () => {
		const c = numberCodec(4, scheme);
		expect(c.display('WO-0000000004')).toBe('WO-0004');
		expect(c.display('IT-0000000003 assigned to you')).toBe('IT-0003 assigned to you');
		expect(c.display('SPX-F-0000000132')).toBe('SPX-F-0132');
		expect(c.display('OPAL-0000123456')).toBe('OPAL-123456');
		expect(numberCodec(6, scheme).display('WO-0000000004')).toBe('WO-000004');
	});

	test('display leaves numbers that are not at the stored width alone', () => {
		const c = numberCodec(4, scheme);
		expect(c.display('WO-00004')).toBe('WO-00004');
		expect(c.display('/inventory/opal/OPAL-0000000186')).toBe('/inventory/opal/OPAL-0186');
	});

	test('a search for a whole or partial number becomes what the stored form contains', () => {
		const c = numberCodec(4, scheme);
		expect(c.search('WO-0004')).toBe('WO-0000000004');
		expect(c.search('WO-00')).toBe('WO-00000000');
		expect(c.search('WO-00004')).toBe('WO-0000000004');
		expect(c.search('WO-4')).toBe('WO-0000000004');
		expect(c.search('SPX-F-01')).toBe('SPX-F-00000001');
		expect(c.search('valve')).toBe('valve');
	});
});

describe('a scheme that changed', () => {
	const moved: PartNumberScheme = { ...scheme, prefix: 'MJV' };
	const c = numberCodec(4, moved, [scheme]);

	test('a number of the earlier scheme shows, resolves and is found like a number of the current one', () => {
		for (const p of ['SPX', 'MJV']) {
			expect(c.display(`Fit ${p}-F-0000000132 here`)).toBe(`Fit ${p}-F-0132 here`);
			expect(c.canonical(`${p}-F-132`)).toBe(`${p}-F-0000000132`);
			expect(c.search(`${p}-F-01`)).toBe(`${p}-F-00000001`);
		}
		expect(c.canonical('Tank')).toBe('Tank');
		expect(c.search('valve')).toBe('valve');
	});

	test('the numbers written in a text come in the order of the text', () => {
		expect(c.find('SPX-F-0002, then MJV-F-0001').map((x) => x.stored)).toEqual(['SPX-F-0000000002', 'MJV-F-0000000001']);
	});

	test('a short format does not take the digits inside a number of another scheme', () => {
		const bareNow = numberCodec(4, { ...scheme, format: '{sequence}' }, [{ ...scheme, separator: '.' }]);
		expect(bareNow.find('Fit SPX.F.0001 and 0001')).toEqual([
			{ text: 'SPX.F.0001', stored: 'SPX.F.0000000001' },
			{ text: '0001', stored: '0000000001' }
		]);
	});

	test('a text that two schemes read is the number that shows as that text', () => {
		const two = numberCodec(4, { ...scheme, format: '{sequence}{sep}{variant}' }, [{ ...scheme, format: '{sequence}{sep}{tier_level}' }]);
		expect(two.canonical('0001-1')).toBe('0000000001-1');
		expect(two.canonical('0000000001-1')).toBe('0000000001-1');
		expect(two.canonical('0001-001')).toBe('0000000001-001');
	});

	test('a number splits with the joiner of its own scheme', () => {
		const dots = numberCodec(4, { ...scheme, separator: '.' }, [scheme, { ...scheme, separator: '' }]);
		expect(dots.split('SPX-F-0000000132-002')).toEqual({ base: 'SPX-F-0000000132', variant: '002', joiner: '-' });
		expect(dots.split('SPX.F.0000000132')).toEqual({ base: 'SPX.F.0000000132', variant: null, joiner: '.' });
		// The scheme had no joiner, so its new variants take the current one.
		expect(dots.split('SPXF0000000132')).toEqual({ base: 'SPXF0000000132', variant: null, joiner: '.' });
		expect(dots.canonical('SPXF0132.002')).toBe('SPXF0000000132.002');
	});
});

const variants: PartNumberScheme = { ...scheme, format: '{prefix}{sep}{tier_code}{sep}{sequence}{sep}{variant}' };
const bare: PartNumberScheme = {
	prefix: '',
	separator: '-',
	format: '{tier_code}{sep}{sequence}{sep}{variant}',
	tiers: [{ level: 1, code: '001', name: 'Flight' }]
};

describe('variant formats', () => {
	test('the variant suffix splits off with its joiner', () => {
		expect(variantFormat('{prefix}{sep}{tier_code}{sep}{sequence}{sep}{variant}')).toEqual({
			base: '{prefix}{sep}{tier_code}{sep}{sequence}',
			joiner: '{sep}',
			variants: true
		});
		expect(variantFormat('{tier_code}{sequence}/{variant}')).toEqual({ base: '{tier_code}{sequence}', joiner: '/', variants: true });
		expect(variantFormat('{tier_code}{sep}{sequence}-X{sep}{variant}')).toMatchObject({ base: '{tier_code}{sep}{sequence}-X', joiner: '{sep}' });
	});

	test('a format without {variant} is all base and joins a suffix with the separator', () => {
		expect(variantFormat('{prefix}{sep}{sequence}')).toEqual({ base: '{prefix}{sep}{sequence}', joiner: '{sep}', variants: false });
		expect(variantFormat('{variant}{sep}{sequence}').variants).toBe(false);
	});
});

describe('part numbers with variants', () => {
	const c = numberCodec(4, variants);

	test('a stored number shows the sequence at the setting width and the variant at 3 digits', () => {
		expect(c.display('SPX-F-0000001337-001')).toBe('SPX-F-1337-001');
		expect(c.display('SPX-F-0000001337-012')).toBe('SPX-F-1337-012');
		expect(numberCodec(6, variants).display('SPX-F-0000001337-002')).toBe('SPX-F-001337-002');
		expect(numberCodec(3, variants).display('SPX-F-0000000004-003')).toBe('SPX-F-004-003');
	});

	test('a legacy number without a suffix still shows', () => {
		expect(c.display('SPX-F-0000000132')).toBe('SPX-F-0132');
	});

	test('text rewriting keeps the suffix and finds numbers with and without one', () => {
		expect(c.display('SPX-F-0000001337-002 replaces SPX-F-0000000132 in SPX-D-0000000007-003.')).toBe(
			'SPX-F-1337-002 replaces SPX-F-0132 in SPX-D-0007-003.'
		);
		expect(c.display('(SPX-F-0000001337-001)')).toBe('(SPX-F-1337-001)');
		expect(c.display('/parts?q=SPX-F-0000001337')).toBe('/parts?q=SPX-F-1337');
	});

	test('text rewriting leaves a suffix that is not 3 digits in place', () => {
		expect(c.display('SPX-F-0000001337-0012')).toBe('SPX-F-1337-0012');
		expect(c.display('SPX-F-0000001337-01')).toBe('SPX-F-1337-01');
		expect(c.display('SPX-F-0000001337-001A')).toBe('SPX-F-1337-001A');
	});

	test('a base number at any width is the stored base', () => {
		for (const v of ['SPX-F-1337', 'SPX-F-01337', 'SPX-F-0000001337', ' SPX-F-1337 ']) {
			expect(c.canonical(v)).toBe('SPX-F-0000001337');
		}
	});

	test('a full number keeps its variant', () => {
		for (const v of ['SPX-F-1337-002', 'SPX-F-01337-002', 'SPX-F-0000001337-002', 'SPX-F-1337-2', 'SPX-F-1337-02']) {
			expect(c.canonical(v)).toBe('SPX-F-0000001337-002');
		}
	});

	test('text that is not a number is left alone', () => {
		for (const v of ['SPX-F-1337-', 'SPX-F-1337-0002', 'SPX-F-1337-ABC', 'SPX-Q-1337-001', 'WO-4-001']) {
			expect(c.canonical(v)).toBe(v);
		}
	});

	test('a search for the base finds every variant of it', () => {
		const q = c.search('SPX-F-1337');
		expect(q).toBe('SPX-F-0000001337');
		for (const pn of ['SPX-F-0000001337', 'SPX-F-0000001337-001', 'SPX-F-0000001337-002']) expect(pn).toContain(q);
		expect('SPX-F-0000001338-001').not.toContain(q);
		expect(c.search('SPX-F-01337')).toBe('SPX-F-0000001337');
	});

	test('a search for a variant finds it at any code width, and a leading zero starts a partial code', () => {
		expect(c.search('SPX-F-1337-002')).toBe('SPX-F-0000001337-002');
		expect(c.search('SPX-F-1337-2')).toBe('SPX-F-0000001337-002');
		expect(c.search('SPX-F-1337-12')).toBe('SPX-F-0000001337-012');
		expect(c.search('SPX-F-1337-00')).toBe('SPX-F-0000001337-00');
		expect(c.search('SPX-F-1337-')).toBe('SPX-F-0000001337-');
		expect(c.search('SPX-F-0001-0')).toBe('SPX-F-0000000001-0');
	});

	test('a partial sequence still searches as a partial sequence', () => {
		expect(c.search('SPX-F-01')).toBe('SPX-F-00000001');
		expect(c.search('strut')).toBe('strut');
	});

	test('split gives the base and the variant code', () => {
		expect(c.split('SPX-F-0000001337-003')).toEqual({ base: 'SPX-F-0000001337', variant: '003', joiner: '-' });
		expect(c.split('SPX-F-0000001337')).toEqual({ base: 'SPX-F-0000001337', variant: null, joiner: '-' });
		expect(c.split('SPX-F-1337-003')).toBeNull();
		expect(c.split('LEGACY-12')).toBeNull();
	});

	test('a format without a prefix, a numeric tier code and a 3-digit width', () => {
		const b = numberCodec(4, bare);
		expect(b.display('001-0000001337-002')).toBe('001-1337-002');
		expect(b.canonical('001-1337')).toBe('001-0000001337');
		expect(b.canonical('001-1337-003')).toBe('001-0000001337-003');
		expect(b.search('001-1337')).toBe('001-0000001337');
		const three = numberCodec(3, bare);
		expect(three.display('001-0000000001-001')).toBe('001-001-001');
		expect(three.canonical('001-001-001')).toBe('001-0000000001-001');
		expect(three.search('001-001')).toBe('001-0000000001');
	});

	test('a separator and joiner other than a dash', () => {
		const s: PartNumberScheme = { prefix: 'RV.1', separator: '.', format: '{prefix}{sep}{tier_code}{sep}{sequence}/{variant}', tiers: scheme.tiers };
		const d = numberCodec(4, s);
		expect(d.display('RV.1.F.0000000042/002')).toBe('RV.1.F.0042/002');
		expect(d.canonical('RV.1.F.42/2')).toBe('RV.1.F.0000000042/002');
		expect(d.canonical('RV.1.F.42')).toBe('RV.1.F.0000000042');
		expect(d.search('RV.1.F.42')).toBe('RV.1.F.0000000042');
		expect(d.display('RVx1.F.0000000042/002')).toBe('RVx1.F.0000000042/002');
	});
});

describe('part numbers with variants off', () => {
	const c = numberCodec(4, scheme);

	test('numbers without a suffix work as before', () => {
		expect(c.display('SPX-F-0000000132')).toBe('SPX-F-0132');
		expect(c.canonical('SPX-F-132')).toBe('SPX-F-0000000132');
		expect(c.split('SPX-F-0000000132')).toEqual({ base: 'SPX-F-0000000132', variant: null, joiner: '-' });
	});

	test('variants made before variants were turned off still read', () => {
		expect(c.display('SPX-F-0000000132-002')).toBe('SPX-F-0132-002');
		expect(c.canonical('SPX-F-132-002')).toBe('SPX-F-0000000132-002');
		expect(c.search('SPX-F-132-002')).toBe('SPX-F-0000000132-002');
		expect(c.split('SPX-F-0000000132-002')).toEqual({ base: 'SPX-F-0000000132', variant: '002', joiner: '-' });
	});

	test('with no separator a suffix cannot be told from the sequence and is not read', () => {
		const none = numberCodec(4, { ...scheme, separator: '', format: '{prefix}{tier_code}{sequence}' });
		expect(none.display('SPXF0000000132')).toBe('SPXF0132');
		expect(none.split('SPXF0000000132')).toEqual({ base: 'SPXF0000000132', variant: null, joiner: '' });
		expect(none.canonical('SPXF132')).toBe('SPXF0000000132');
	});

	test('the fallback scheme reads a suffix too', () => {
		const f = numberCodec(4);
		expect(f.display('PN-1-0000000003-002')).toBe('PN-1-0003-002');
		expect(f.canonical('PN-1-3-2')).toBe('PN-1-0000000003-002');
	});
});

describe('a number an import marked as a duplicate', () => {
	const scheme = { prefix: 'KST', separator: '-', format: '{prefix}{sep}{tier_code}{sep}{sequence}', tiers: [{ level: 1, code: 'F', name: 'FLIGHT' }] };
	const codec = numberCodec(4, scheme);

	test.each([
		['WO-42-DUP2', 'WO-0000000042-DUP2', 'WO-0042-DUP2'],
		['WO-0042-DUP2', 'WO-0000000042-DUP2', 'WO-0042-DUP2'],
		['OPAL-9912-DUP3', 'OPAL-0000009912-DUP3', 'OPAL-9912-DUP3'],
		['KST-F-0001-DUP2', 'KST-F-0000000001-DUP2', 'KST-F-0001-DUP2']
	])('%s means the one record at any width', (typed, stored, shown) => {
		expect(codec.canonical(typed)).toBe(stored);
		expect(codec.canonical(stored)).toBe(stored);
		expect(codec.display(stored)).toBe(shown);
		expect(codec.search(typed)).toBe(stored);
	});

	test('a word that only ends the same way is not touched', () => {
		expect(codec.canonical('ACME-DUP2')).toBe('ACME-DUP2');
		expect(canonicalDesignator('ACME-7-DUP2')).toBe('ACME-7-DUP2');
	});
});

describe('part numbers written in prose', () => {
	const c = numberCodec(4, scheme);
	const found = (codec: typeof c, text: string) => codec.find(text).map((f) => [f.text, f.stored]);

	test('a number at the shown width is found where it is written, with its stored form', () => {
		expect(found(c, 'Fit SPX-F-0132 to SPX-D-0007.')).toEqual([
			['SPX-F-0132', 'SPX-F-0000000132'],
			['SPX-D-0007', 'SPX-D-0000000007']
		]);
		expect(found(c, '(SPX-F-0132), SPX-F-0132; **SPX-F-0132**')).toHaveLength(3);
		expect(found(c, 'SPX-F-0000000132 and SPX-F-12345')).toEqual([
			['SPX-F-0000000132', 'SPX-F-0000000132'],
			['SPX-F-12345', 'SPX-F-0000012345']
		]);
		expect(found(c, 'SPX-F-0132-002 is a variant')).toEqual([['SPX-F-0132-002', 'SPX-F-0000000132-002']]);
	});

	test('dates, quantities and near misses are not part numbers', () => {
		for (const text of [
			'Torque to 2026-11-17 spec',
			'Use 4 bolts, 3-4 turns each',
			'SPX-F-132 is shorter than the shown width',
			'SPX-Q-0132 has no such tier',
			'spx-f-0132 is not the prefix',
			'XSPX-F-0132 runs on from a word',
			'A-SPX-F-0132 runs on from a hyphen',
			'SPX-F-0132A runs on into a word',
			'SPX-F-0132-02 has a short variant code',
			'SPX-F-0132-0021 has a long one',
			'SPX-F-00000001320 is wider than any stored number'
		]) {
			expect(found(c, text)).toEqual([]);
		}
	});

	test('the shown width is the floor, so a wider setting needs more digits', () => {
		expect(found(numberCodec(6, scheme), 'SPX-F-0132')).toEqual([]);
		expect(found(numberCodec(6, scheme), 'SPX-F-000132')).toEqual([['SPX-F-000132', 'SPX-F-0000000132']]);
		expect(found(numberCodec(3, scheme), 'SPX-F-132')).toEqual([['SPX-F-132', 'SPX-F-0000000132']]);
	});

	test('a format without a prefix still needs the full width, so a short run is not a part', () => {
		const tierLevel = numberCodec(4, { prefix: '', separator: '-', format: '{tier_level}{sep}{sequence}', tiers: scheme.tiers });
		expect(found(tierLevel, '3-4 turns, 1-12 bolts')).toEqual([]);
		expect(found(tierLevel, 'Fit 3-0004.')).toEqual([['3-0004', '3-0000000004']]);
		const b = numberCodec(4, bare);
		expect(found(b, 'Fit 001-1337-002 now')).toEqual([['001-1337-002', '001-0000001337-002']]);
		expect(found(b, 'on 2001-1337-002')).toEqual([]);
	});

	test('a separator and joiner other than a dash', () => {
		const d = numberCodec(4, { prefix: 'RV.1', separator: '.', format: '{prefix}{sep}{tier_code}{sep}{sequence}/{variant}', tiers: scheme.tiers });
		expect(found(d, 'See RV.1.F.0042/002. Then RV.1.F.0043.')).toEqual([
			['RV.1.F.0042/002', 'RV.1.F.0000000042/002'],
			['RV.1.F.0043', 'RV.1.F.0000000043']
		]);
		expect(found(d, 'RV.1.F.0042.5 and RV.1.F.0042/02')).toEqual([]);
	});
});
