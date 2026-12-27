import { describe, expect, test } from 'bun:test';
import { createApp } from '../../src/app.ts';
import { apiToken } from '../../src/db/schema/index.ts';
import { qrSvg } from '../../src/services/inventory/index.ts';
import { makePart, receive, setup } from './helpers.ts';

async function withRecord() {
	const s = await setup();
	const p = makePart(s.db, { tracking: 'serialized' });
	const rec = await receive(s, p.id, '1');
	return { s, p, rec };
}

describe('test templates', () => {
	test('templates are created per part in sort order and can be deleted', async () => {
		const s = await setup();
		const p = makePart(s.db);
		const b = await s.call('POST', `/inventory/parts/${p.id}/test-templates`, { name: 'B', sortOrder: 2 });
		expect(b.status).toBe(201);
		await s.call('POST', `/inventory/parts/${p.id}/test-templates`, {
			name: 'A',
			sortOrder: 1,
			required: true,
			testType: 'numeric',
			minValue: '1.5',
			maxValue: '2',
			unit: 'V'
		});
		const list = await s.call('GET', `/inventory/parts/${p.id}/test-templates`);
		expect(list.body.map((t: { name: string }) => t.name)).toEqual(['A', 'B']);
		expect(list.body[0]).toMatchObject({ required: true, minValue: '1.5', maxValue: '2', unit: 'V' });
		expect((await s.call('DELETE', `/inventory/parts/${p.id}/test-templates/${b.body.id}`)).status).toBe(200);
		expect((await s.call('DELETE', `/inventory/parts/${p.id}/test-templates/${b.body.id}`)).status).toBe(404);
		expect((await s.call('GET', '/inventory/parts/999/test-templates')).status).toBe(404);
	});
});

describe('test results', () => {
	test('a result is stamped with tester and time unless it is pending', async () => {
		const { s, rec } = await withRecord();
		const pending = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Hi-pot' });
		expect(pending.status).toBe(201);
		expect(pending.body).toMatchObject({ result: 'pending', testedAt: null });
		const done = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Leak', result: 'pass', value: '0.1' });
		expect(done.body.testedAt).not.toBeNull();
		expect(done.body.testedByName).toBe('Ada Admin');
	});

	test('filling in a pending test stamps the tester, and the result given then stands', async () => {
		const { s, rec } = await withRecord();
		const t = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Hi-pot' });
		const up = await s.call('PATCH', `/inventory/${rec.id}/tests/${t.body.id}`, { testName: 'Hi-pot', result: 'fail', notes: 'arced' });
		expect(up.body).toMatchObject({ result: 'fail', notes: 'arced', testedByName: 'Ada Admin' });
		const again = await s.call('PATCH', `/inventory/${rec.id}/tests/${t.body.id}`, { testName: 'Hi-pot', result: 'pass' });
		expect(again.status).toBe(409);
		expect(again.body.message).toContain('Strike');
		const [row] = (await s.call('GET', `/inventory/${rec.id}/tests`)).body;
		expect(row).toMatchObject({ result: 'fail', notes: 'arced', testedAt: up.body.testedAt });
	});

	test('a result can name a template, and an unknown template is refused', async () => {
		const { s, rec, p } = await withRecord();
		const tpl = await s.call('POST', `/inventory/parts/${p.id}/test-templates`, { name: 'Torque' });
		const ok = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Torque', templateId: tpl.body.id, result: 'pass' });
		expect(ok.body.templateId).toBe(tpl.body.id);
		const bad = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'x', templateId: 999 });
		expect(bad.status).toBe(404);
	});

	test('deleting a template keeps the results that used it, under their test name', async () => {
		const { s, rec, p } = await withRecord();
		const tpl = await s.call('POST', `/inventory/parts/${p.id}/test-templates`, { name: 'Torque' });
		await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Torque', templateId: tpl.body.id, result: 'pass' });
		await s.call('DELETE', `/inventory/parts/${p.id}/test-templates/${tpl.body.id}`);
		const list = await s.call('GET', `/inventory/${rec.id}/tests`);
		expect(list.body).toHaveLength(1);
		expect(list.body[0]).toMatchObject({ testName: 'Torque', templateId: null });
	});

	test('a pending test can be deleted, and a wrong record or id is not found', async () => {
		const { s, rec } = await withRecord();
		const t = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'A' });
		expect((await s.call('POST', `/inventory/${rec.id}/tests/${t.body.id}/strike`, { reason: 'r' })).status).toBe(409);
		expect((await s.call('DELETE', `/inventory/${rec.id}/tests/${t.body.id}`)).status).toBe(200);
		expect((await s.call('DELETE', `/inventory/${rec.id}/tests/${t.body.id}`)).status).toBe(404);
		expect((await s.call('POST', '/inventory/999/tests', { testName: 'A' })).status).toBe(404);
	});

	test('a given result cannot be deleted, by anyone', async () => {
		const { s, rec } = await withRecord();
		const t = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'A', result: 'fail' });
		const x = await s.call('DELETE', `/inventory/${rec.id}/tests/${t.body.id}`);
		expect(x.status).toBe(409);
		expect((await s.call('GET', `/inventory/${rec.id}/tests`)).body).toHaveLength(1);
	});

	test('striking a result needs a reason, keeps it legible with who, when and why, and takes it out of the status', async () => {
		const { s, rec, p } = await withRecord();
		const req = await s.call('POST', `/inventory/parts/${p.id}/test-templates`, { name: 'Torque', required: true });
		const bad = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Torque', templateId: req.body.id, result: 'fail', value: '9' });
		expect((await s.call('GET', `/inventory/${rec.id}/test-status`)).body.overall).toBe('fail');
		expect((await s.call('POST', `/inventory/${rec.id}/tests/${bad.body.id}/strike`, { reason: ' ' })).status).toBe(422);
		const r = await s.call('POST', `/inventory/${rec.id}/tests/${bad.body.id}/strike`, { reason: 'Wrong fixture' });
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({ result: 'fail', value: '9', testedByName: 'Ada Admin' });
		expect(r.body.struck).toMatchObject({ byName: 'Ada Admin', reason: 'Wrong fixture' });
		expect((await s.call('POST', `/inventory/${rec.id}/tests/${bad.body.id}/strike`, { reason: 'again' })).status).toBe(409);
		expect((await s.call('PATCH', `/inventory/${rec.id}/tests/${bad.body.id}`, { testName: 'x', result: 'pass' })).status).toBe(409);
		const status = (await s.call('GET', `/inventory/${rec.id}/test-status`)).body;
		expect(status).toMatchObject({ total: 0, failed: 0, overall: 'pending', missingRequired: ['Torque'] });
		// The retest is a new line beside the struck one.
		await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Torque', templateId: req.body.id, result: 'pass', value: '5' });
		expect((await s.call('GET', `/inventory/${rec.id}/test-status`)).body.overall).toBe('pass');
		expect((await s.call('GET', `/inventory/opal/${rec.opalNumber}/detail`)).body.tests).toHaveLength(2);
	});

	test('a struck pass does not satisfy a required test', async () => {
		const { s, rec, p } = await withRecord();
		const req = await s.call('POST', `/inventory/parts/${p.id}/test-templates`, { name: 'Torque', required: true });
		const ok = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Torque', templateId: req.body.id, result: 'pass' });
		await s.call('POST', `/inventory/${rec.id}/tests/${ok.body.id}/strike`, { reason: 'Never ran' });
		expect((await s.call('GET', `/inventory/${rec.id}/test-status`)).body).toMatchObject({ requiredPassed: false, overall: 'pending' });
	});

	test('an API token can record a result and fill in a pending test, and cannot strike, change or delete a result given', async () => {
		const { s, rec } = await withRecord();
		const given = await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Leak', result: 'fail' });
		const tokenId = s.db
			.insert(apiToken)
			.values({ userId: s.admin.id, name: 't', tokenHash: 'h', createdAt: new Date().toISOString() })
			.returning()
			.get().id;
		const app = createApp({
			db: s.db,
			resolveActor: () => ({ kind: 'token', userId: s.admin.id, isAdmin: true, tokenId })
		});
		const asToken = async (method: string, path: string, body?: unknown) => {
			const res = await app.request(`/api${path}`, {
				method,
				headers: body === undefined ? {} : { 'content-type': 'application/json' },
				body: body === undefined ? undefined : JSON.stringify(body)
			});
			return { status: res.status, body: (await res.json()) as any };
		};
		const pending = await asToken('POST', `/inventory/${rec.id}/tests`, { testName: 'Visual' });
		expect(pending.status).toBe(201);
		expect((await asToken('PATCH', `/inventory/${rec.id}/tests/${pending.body.id}`, { testName: 'Visual', result: 'pass' })).status).toBe(200);
		const path = `/inventory/${rec.id}/tests/${given.body.id}`;
		expect((await asToken('POST', `${path}/strike`, { reason: 'r' })).status).toBe(403);
		expect((await asToken('PATCH', path, { testName: 'Leak', result: 'pass' })).status).toBe(409);
		expect((await asToken('DELETE', path)).status).toBe(409);
		const row = (await s.call('GET', `/inventory/${rec.id}/tests`)).body.find((x: { id: number }) => x.id === given.body.id);
		expect(row).toMatchObject({ result: 'fail', struck: null });
	});

	test('test status counts results and tracks the required tests of the part', async () => {
		const { s, rec, p } = await withRecord();
		const req = await s.call('POST', `/inventory/parts/${p.id}/test-templates`, { name: 'Torque', required: true });
		const empty = await s.call('GET', `/inventory/${rec.id}/test-status`);
		expect(empty.body).toMatchObject({ total: 0, requiredPassed: false, missingRequired: ['Torque'], overall: 'pending' });
		await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Torque', templateId: req.body.id, result: 'fail' });
		const failed = await s.call('GET', `/inventory/${rec.id}/test-status`);
		expect(failed.body).toMatchObject({ failed: 1, overall: 'fail', requiredPassed: false });
		await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Torque', templateId: req.body.id, result: 'pass' });
		const mixed = await s.call('GET', `/inventory/${rec.id}/test-status`);
		expect(mixed.body).toMatchObject({ passed: 1, failed: 1, requiredPassed: true, overall: 'fail' });
	});

	test('overall status is pass only when nothing failed or pends and required tests passed', async () => {
		const { s, rec, p } = await withRecord();
		const req = await s.call('POST', `/inventory/parts/${p.id}/test-templates`, { name: 'Torque', required: true });
		await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Torque', templateId: req.body.id, result: 'pass' });
		await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Visual' });
		expect((await s.call('GET', `/inventory/${rec.id}/test-status`)).body.overall).toBe('pending');
		const list = await s.call('GET', `/inventory/${rec.id}/tests`);
		const visual = list.body.find((t: { testName: string }) => t.testName === 'Visual');
		await s.call('PATCH', `/inventory/${rec.id}/tests/${visual.id}`, { testName: 'Visual', result: 'pass' });
		expect((await s.call('GET', `/inventory/${rec.id}/test-status`)).body.overall).toBe('pass');
	});

	test('results go with the material on a partial move, and a struck one stays behind', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db).id, '10', 'Cage', { lotNumber: 'L1' });
		const give = async (testName: string, result: string) =>
			(await s.call('POST', `/inventory/${rec.id}/tests`, { testName, result, value: '4.1' })).body.id;
		const wrong = await give('Hardness', 'fail');
		await s.call('POST', `/inventory/${rec.id}/tests/${wrong}/strike`, { reason: 'wrong coupon' });
		await give('Tensile', 'fail');
		await give('Leak', 'pass');
		const move = async (quantity: string) =>
			(await s.call('POST', '/inventory/transfer', { sourceId: rec.id, targetLocation: 'Line', quantity })).body.target;
		const split = await move('4');
		const d = (await s.call('GET', `/inventory/opal/${split.opalNumber}/detail`)).body;
		expect(d.testStatus).toMatchObject({ overall: 'fail', failed: 1, passed: 1 });
		expect(d.tests.map((t: any) => [t.testName, t.result, t.value, t.testedByName, t.struck])).toEqual([
			['Leak', 'pass', '4.1', 'Ada Admin', null],
			['Tensile', 'fail', '4.1', 'Ada Admin', null]
		]);
		// The same material with the same results is one record at the target.
		expect(await move('6')).toMatchObject({ opalNumber: split.opalNumber, balance: '10' });
	});

	test('stock never merges into stock whose test results differ', async () => {
		const s = await setup();
		const p = makePart(s.db);
		const good = await receive(s, p.id, '1', 'Line', { lotNumber: 'L1' });
		await s.call('POST', `/inventory/${good.id}/tests`, { testName: 'Tensile', result: 'pass' });
		const bad = await receive(s, p.id, '10', 'Cage', { lotNumber: 'L1' });
		await s.call('POST', `/inventory/${bad.id}/tests`, { testName: 'Tensile', result: 'fail' });
		const untested = await receive(s, p.id, '2', 'Dock', { lotNumber: 'L1' });
		for (const [rec, quantity] of [[bad, '10'], [untested, '2']] as const) {
			const r = await s.call('POST', '/inventory/transfer', { sourceId: rec.id, targetLocation: 'Line', quantity });
			expect(r.body.target).toMatchObject({ opalNumber: rec.opalNumber, balance: quantity, location: 'Line' });
		}
		expect((await s.call('GET', `/inventory/${good.id}`)).body.balance).toBe('1');
		expect((await s.call('GET', `/inventory/${bad.id}/test-status`)).body.overall).toBe('fail');
	});

	test('the record page lists the part templates and the results', async () => {
		const { s, rec, p } = await withRecord();
		await s.call('POST', `/inventory/parts/${p.id}/test-templates`, { name: 'Torque' });
		await s.call('POST', `/inventory/${rec.id}/tests`, { testName: 'Torque', result: 'pass' });
		const d = await s.call('GET', `/inventory/opal/${rec.opalNumber}/detail`);
		expect(d.body.testTemplates).toHaveLength(1);
		expect(d.body.tests).toHaveLength(1);
		expect(d.body.testStatus.passed).toBe(1);
	});
});

describe('labels', () => {
	test('stock and part labels carry the identifier and a QR code that opens the page', async () => {
		const { s, p, rec } = await withRecord();
		const r = await s.call(
			'GET',
			`/inventory/labels?inventory=${rec.opalNumber}&part=${p.id}&origin=http://opal.test/`
		);
		expect(r.status).toBe(200);
		expect(r.body.failures).toEqual([]);
		const [stock, part] = r.body.labels;
		expect(stock).toMatchObject({
			kind: 'stock',
			primary: rec.opalNumber,
			secondary: p.internalPn,
			url: `http://opal.test/inventory/opal/${rec.opalNumber}`
		});
		expect(stock.qrSvg.startsWith('<svg')).toBe(true);
		expect(part).toMatchObject({ kind: 'part', primary: p.internalPn, url: `http://opal.test/parts/${p.id}` });
	});

	test('the QR code of a stock label holds the number at the width the label shows', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db).id, '1');
		const l = (await s.call('GET', `/inventory/labels?inventory=${rec.opalNumber}&origin=http://x`)).body.labels[0];
		expect([l.primary, l.url]).toEqual(['OPAL-0001', 'http://x/inventory/opal/OPAL-0001']);
		expect(l.qrSvg).toBe(await qrSvg(l.url));
	});

	test('a label request is refused before any QR work when it asks for more labels than a sheet holds', async () => {
		const { s } = await withRecord();
		const many = Array.from({ length: 301 }, (_, i) => i + 1).join(',');
		const r = await s.call('GET', `/inventory/labels?part=${many}`);
		expect(r.status).toBe(422);
		const ok = await s.call('GET', `/inventory/labels?part=${many.split(',').slice(0, 300).join(',')}`);
		expect(ok.status).toBe(200);
		expect(ok.body.labels.length + ok.body.failures.length).toBe(300);
	});

	test('a label request counts inventory and part entries together', async () => {
		const { s } = await withRecord();
		const inv = Array.from({ length: 150 }, (_, i) => `OPAL-${i + 1}`).join(',');
		const parts = Array.from({ length: 151 }, (_, i) => i + 1).join(',');
		expect((await s.call('GET', `/inventory/labels?inventory=${inv}&part=${parts}`)).status).toBe(422);
	});

	test('a label request is refused when one entry is longer than any record number', async () => {
		const { s } = await withRecord();
		const r = await s.call('GET', `/inventory/labels?inventory=${'A'.repeat(41)}`);
		expect(r.status).toBe(422);
	});

	test('a label request is refused when the origin is longer than the QR origin limit', async () => {
		const { s, p } = await withRecord();
		expect((await s.call('GET', `/inventory/labels?part=${p.id}&origin=http://${'a'.repeat(300)}`)).status).toBe(422);
		expect((await s.call('GET', `/inventory/labels?part=${p.id}&origin=http://${'a'.repeat(150)}`)).status).toBe(200);
	});

	test('a part or stock record named twice prints one label', async () => {
		const { s, p, rec } = await withRecord();
		const r = await s.call(
			'GET',
			`/inventory/labels?part=${p.id},${p.id},0${p.id}&inventory=${rec.opalNumber},${rec.opalNumber}`
		);
		expect(r.status).toBe(200);
		expect(r.body.labels).toHaveLength(2);
		expect(r.body.failures).toEqual([]);
	});

	test('parts.qrcode refuses an origin longer than 200 characters', async () => {
		const { s, p } = await withRecord();
		expect((await s.call('GET', `/parts/${p.id}/qrcode?origin=http://${'a'.repeat(300)}`)).status).toBe(422);
	});

	test('a label that cannot be made is reported, and the others still print', async () => {
		const { s, rec } = await withRecord();
		const r = await s.call('GET', `/inventory/labels?inventory=${rec.opalNumber},OPAL-9999&part=abc`);
		expect(r.body.labels).toHaveLength(1);
		expect(r.body.failures).toHaveLength(2);
	});
});
