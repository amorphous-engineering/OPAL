/** The paper test for stock records (RECORDS.md): lot, serial and expiry are corrected, never overwritten. */
import { describe, expect, test } from 'bun:test';
import { parseQty } from '@opal/shared';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.ts';
import { apiToken, stockMove, stockRecord } from '../../src/db/schema/index.ts';
import { consumeStock, createStockRecord, produceStock } from '../../src/services/inventory/index.ts';
import { setup as executionSetup } from '../execution/helpers.ts';
import { makePart, receive, setup } from './helpers.ts';

const detail = async (s: Awaited<ReturnType<typeof setup>>, opal: string) =>
	(await s.call('GET', `/inventory/opal/${opal}/detail`)).body;

describe('correcting a stock record', () => {
	test('a correction of lot, serial or expiry needs a reason', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db).id, '4', 'A1', { lotNumber: 'L1' });
		expect((await s.call('POST', `/inventory/${rec.id}/correct`, { lotNumber: 'L2' })).status).toBe(422);
		expect((await s.call('POST', `/inventory/${rec.id}/correct`, { lotNumber: 'L2', reason: '  ' })).status).toBe(422);
		expect((await detail(s, rec.opalNumber)).record.lotNumber).toBe('L1');
	});

	test('a correction keeps the old value beside the new one, with who, when and why', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db).id, '4', 'A1', { lotNumber: 'L1' });
		const r = await s.call('POST', `/inventory/${rec.id}/correct`, {
			lotNumber: 'L2',
			expirationDate: '2031-02-03',
			reason: 'Label misread at receiving'
		});
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({ lotNumber: 'L2', expirationDate: '2031-02-03' });
		const corrections = (await detail(s, rec.opalNumber)).corrections;
		expect(corrections).toHaveLength(2);
		expect(corrections.find((c: { field: string }) => c.field === 'lotNumber')).toMatchObject({
			old: 'L1',
			new: 'L2',
			reason: 'Label misread at receiving',
			userName: 'Ada Admin'
		});
		expect(corrections.find((c: { field: string }) => c.field === 'expirationDate')).toMatchObject({
			old: null,
			new: '2031-02-03'
		});
	});

	test('an expiry is a day on the calendar, and a record that holds another still opens and can be corrected', async () => {
		const s = await setup();
		const p = makePart(s.db);
		for (const expirationDate of ['2026-31-12', '2026-02-30']) {
			expect((await s.call('POST', '/inventory', { partId: p.id, quantity: '1', location: 'A', expirationDate })).status).toBe(422);
		}
		const rec = await receive(s, p.id, '4', 'A1');
		const correct = (expirationDate: string) => s.call('POST', `/inventory/${rec.id}/correct`, { expirationDate, reason: 'Typo' });
		expect((await correct('2026-31-12')).status).toBe(422);
		s.db.update(stockRecord).set({ expirationDate: '2026-31-12' }).where(eq(stockRecord.id, rec.id)).run();
		expect((await s.call('GET', `/inventory/${rec.id}`)).status).toBe(200);
		expect((await correct('2026-12-31')).body.expirationDate).toBe('2026-12-31');
	});

	test('a serial correction is kept the same way', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db, { tracking: 'serialized' }).id, '1', 'A1', { serialNumber: 'S1' });
		await s.call('POST', `/inventory/${rec.id}/correct`, { serialNumber: 'S2', reason: 'Typo' });
		expect((await detail(s, rec.opalNumber)).corrections).toEqual([
			expect.objectContaining({ field: 'serialNumber', old: 'S1', new: 'S2', reason: 'Typo' })
		]);
	});

	test('a correction that changes nothing is refused', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db).id, '4', 'A1', { lotNumber: 'L1' });
		expect((await s.call('POST', `/inventory/${rec.id}/correct`, { lotNumber: 'L1', reason: 'same' })).status).toBe(422);
	});

	test('the ledger stays append-only: a correction adds no move and leaves the balance', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db).id, '4', 'A1', { lotNumber: 'L1' });
		const before = s.db.select().from(stockMove).where(eq(stockMove.stockId, rec.id)).all();
		await s.call('POST', `/inventory/${rec.id}/correct`, { lotNumber: 'L2', reason: 'Typo' });
		expect(s.db.select().from(stockMove).where(eq(stockMove.stockId, rec.id)).all()).toEqual(before);
		expect((await detail(s, rec.opalNumber)).record.balance).toBe('4');
	});

	test('a move of the whole record is not a correction', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db).id, '4', 'A1', { lotNumber: 'L1' });
		await s.call('POST', '/inventory/transfer', { sourceId: rec.id, targetLocation: 'B2', quantity: '4' });
		expect((await detail(s, rec.opalNumber)).corrections).toEqual([]);
	});

	test('an API token cannot correct a record', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db).id, '4', 'A1', { lotNumber: 'L1' });
		const tokenId = s.db
			.insert(apiToken)
			.values({ userId: s.admin.id, name: 't', tokenHash: 'h', createdAt: new Date().toISOString() })
			.returning()
			.get().id;
		const app = createApp({
			db: s.db,
			resolveActor: () => ({ kind: 'token', userId: s.admin.id, isAdmin: true, tokenId })
		});
		const res = await app.request(`/api/inventory/${rec.id}/correct`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ lotNumber: 'L2', reason: 'agent' })
		});
		expect(res.status).toBe(403);
		expect((await detail(s, rec.opalNumber)).record.lotNumber).toBe('L1');
	});
});

describe('one serial names one unit of its part', () => {
	const rx = (s: Awaited<ReturnType<typeof setup>>, partId: number, serialNumber: string) =>
		s.call('POST', '/inventory', { partId, quantity: '1', location: 'A1', serialNumber });

	test('a receipt or a correction refuses the serial of a unit on hand, and names that unit', async () => {
		const s = await setup();
		const p = makePart(s.db, { tracking: 'serialized' });
		const other = makePart(s.db, { tracking: 'serialized' });
		const a = await receive(s, p.id, '1', 'A1', { serialNumber: 'SN-77' });
		const b = await receive(s, p.id, '1', 'A1', { serialNumber: 'SN-78' });
		const again = await rx(s, p.id, 'SN-77');
		expect(again.status).toBe(422);
		expect(again.body.fields.serialNumber).toContain(a.opalNumber);
		expect((await s.call('POST', `/inventory/${b.id}/correct`, { serialNumber: 'SN-77', reason: 'Typo' })).status).toBe(422);
		// The serial it has is no conflict with itself, and another part has its own serials.
		expect((await s.call('POST', `/inventory/${b.id}/correct`, { serialNumber: 'SN-78', expirationDate: '2031-01-01', reason: 'Typo' })).status).toBe(200);
		expect((await rx(s, other.id, 'SN-77')).status).toBe(201);
	});

	test('a unit that left stock can be received again under its serial', async () => {
		const s = await setup();
		const p = makePart(s.db, { tracking: 'serialized' });
		const gone = await receive(s, p.id, '1', 'A1', { serialNumber: 'GONE' });
		await s.call('POST', `/inventory/${gone.id}/adjust`, { adjustment: '-1', reason: 'correction', notes: 'Back to the supplier' });
		expect((await rx(s, p.id, 'GONE')).status).toBe(201);
		// An imported record that never held anything is no unit.
		createStockRecord(s.ctx, { partId: p.id, location: 'A1', serialNumber: 'EMPTY', sourceType: 'manual' });
		expect((await rx(s, p.id, 'EMPTY')).status).toBe(201);
	});

	test('an installed unit holds its serial while we have the assembly, and leaves with it', async () => {
		const s = await setup();
		const p = makePart(s.db, { tracking: 'serialized' });
		const assembly = makePart(s.db, { tracking: 'serialized' });
		const [inner, outer] = [await receive(s, assembly.id, '1'), await receive(s, assembly.id, '1')];
		const v = await receive(s, p.id, '1', 'A1', { serialNumber: 'V1' });
		consumeStock(s.ctx, { stockId: v.id, quantity: parseQty('1'), intoStockId: inner.id });
		expect((await rx(s, p.id, 'V1')).status).toBe(422);
		consumeStock(s.ctx, { stockId: inner.id, quantity: parseQty('1'), intoStockId: outer.id });
		expect((await rx(s, p.id, 'V1')).status).toBe(422);
		await s.call('POST', `/inventory/${outer.id}/adjust`, { adjustment: '-1', reason: 'scrap', notes: 'Burst in test' });
		expect((await rx(s, p.id, 'V1')).status).toBe(201);
	});

	test('a work order holds the serial of its output until it is void or closed short', async () => {
		const t = await executionSetup();
		const made = await t.ok('POST', '/parts', { name: 'Valve', tier: 3, trackingType: 'serialized' });
		await t.ok('POST', `/parts/${made.id}/activate`, { cause: 'test' });
		const build = await t.proc('Build', { procedureType: 'build' });
		await t.step(build.id, 'Assemble');
		await t.step(build.id, 'Check');
		await t.ok('POST', `/procedures/${build.id}/outputs`, { partId: made.id, quantity: '1' });
		await t.ok('POST', `/procedures/${build.id}/publish`, {});
		const receiveAs = (serialNumber: string) =>
			t.call('POST', '/inventory', { partId: made.id, quantity: '1', location: 'A1', serialNumber, enforceTierRules: false });

		const first = await t.cut(build.id);
		expect((await receiveAs('001')).status).toBe(422);
		await t.ok('POST', `/executions/${first.id}/void`, { reason: 'Cut twice' });
		expect((await receiveAs('001')).status).toBe(201);

		const second = await t.cut(build.id);
		expect((await t.complete(second.id, '1')).status).toBe(200);
		expect((await receiveAs('002')).status).toBe(422);
		const issue = (await t.nc(second.id, '2')).json;
		await t.ok('POST', `/executions/${second.id}/close-short`, { reason: 'Cracked', issueId: issue.id });
		expect((await receiveAs('002')).status).toBe(201);
	});
});

describe('a lot that is a work order number', () => {
	/** A built record: its lot is its work order number, stored at 10 digits and shown at 4. */
	async function built() {
		const s = await setup();
		const p = makePart(s.db);
		const { stock } = produceStock(s.ctx, { partId: p.id, quantity: parseQty('4'), location: 'FG', lotNumber: 'WO-0000000004' });
		const rec = (await s.call('GET', `/inventory/${stock.id}`)).body;
		expect(rec.lotNumber).toBe('WO-0004');
		const stored = () => s.db.select().from(stockRecord).where(eq(stockRecord.id, rec.id)).get()!.lotNumber;
		return { s, p, rec, stored };
	}

	test('a correction that sends the lot back as shown changes only the other field', async () => {
		const { s, rec, stored } = await built();
		const r = await s.call('POST', `/inventory/${rec.id}/correct`, { lotNumber: 'WO-0004', expirationDate: '2031-01-01', reason: 'Shelf life' });
		expect(r.status).toBe(200);
		const rows = (await detail(s, rec.opalNumber)).corrections;
		expect(rows.map((c: { field: string }) => c.field)).toEqual(['expirationDate']);
		expect(stored()).toBe('WO-0000000004');
		expect((await s.call('GET', '/inventory?q=WO-0004')).body.total).toBe(1);
	});

	test('a move that names the lot as shown is an ordinary move', async () => {
		const { s, rec, stored } = await built();
		const r = await s.call('POST', '/inventory/transfer', { sourceId: rec.id, targetLocation: 'B2', quantity: '4', targetLotNumber: 'WO-0004' });
		expect([r.status, r.body.message]).toEqual([200, undefined]);
		expect(stored()).toBe('WO-0000000004');
		const other = await s.call('POST', '/inventory/transfer', { sourceId: rec.id, targetLocation: 'C3', quantity: '4', targetLotNumber: 'WO-0005' });
		expect(other.body.error).toBe('lot_locked');
	});

	test('the lot filter finds the lot at the width shown', async () => {
		const { s } = await built();
		expect((await s.call('GET', '/inventory?lotNumber=WO-0004')).body.total).toBe(1);
		expect((await s.call('GET', '/inventory?lotNumber=WO-0005')).body.total).toBe(0);
	});

	test("a supplier's lot that looks like one of our numbers stays as written", async () => {
		const { s, p, rec, stored } = await built();
		const bought = await receive(s, p.id, '1', 'A1', { lotNumber: 'T-12' });
		expect(bought.lotNumber).toBe('T-12');
		expect((await s.call('GET', '/inventory?lotNumber=T-12')).body.items.map((r: { id: number }) => r.id)).toEqual([bought.id]);
		await s.call('POST', `/inventory/${bought.id}/correct`, { lotNumber: 'PO-77', reason: 'Label misread' });
		expect((await s.call('GET', `/inventory/${bought.id}`)).body.lotNumber).toBe('PO-77');
		expect((await s.call('POST', `/inventory/${rec.id}/correct`, { lotNumber: 'WO-5', reason: 'Label misread' })).status).toBe(200);
		expect(stored()).toBe('WO-5');
	});
});

describe('calibrating a tool', () => {
	test('a calibration is an attestation: an API token cannot record one and the due date does not move', async () => {
		const s = await setup();
		const tool = makePart(s.db, { isTooling: true, calibrationIntervalDays: 365 });
		const rec = await receive(s, tool.id, '1');
		const tokenId = s.db
			.insert(apiToken)
			.values({ userId: s.admin.id, name: 't', tokenHash: 'h', createdAt: new Date().toISOString() })
			.returning()
			.get().id;
		const app = createApp({
			db: s.db,
			resolveActor: () => ({ kind: 'token', userId: s.admin.id, isAdmin: true, tokenId })
		});
		const res = await app.request(`/api/inventory/${rec.id}/calibrate`, { method: 'POST' });
		expect(res.status).toBe(403);
		expect((await detail(s, rec.opalNumber)).record.lastCalibratedAt).toBeNull();
		expect((await s.call('POST', `/inventory/${rec.id}/calibrate`)).body.lastCalibratedAt).not.toBeNull();
	});
});

describe('scrapping stock', () => {
	test('a scrap needs a note that says why, and the note lands on the ledger', async () => {
		const s = await setup();
		const rec = await receive(s, makePart(s.db).id, '4');
		const url = `/inventory/${rec.id}/adjust`;
		expect((await s.call('POST', url, { adjustment: '-1', reason: 'scrap' })).status).toBe(422);
		expect((await s.call('POST', url, { adjustment: '-1', reason: 'scrap', notes: '  ' })).status).toBe(422);
		expect((await s.call('POST', url, { adjustment: '-1', reason: 'scrap', notes: 'Dropped on the floor' })).status).toBe(200);
		const ledger = (await detail(s, rec.opalNumber)).ledger;
		expect(ledger.at(-1)).toMatchObject({ reason: 'scrap', notes: 'Dropped on the floor', qty: '-1' });
	});
});
