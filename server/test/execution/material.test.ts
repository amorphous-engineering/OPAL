import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { executionOutput, stockMove } from '../../src/db/schema/index.ts';
import { setup } from './helpers.ts';

async function kitted(t: Awaited<ReturnType<typeof setup>>) {
	const screw = await t.bulk('Screw');
	const plate = await t.bulk('Plate');
	const jig = await t.bulk('Jig');
	const p = await t.proc('Kitted');
	const s = await t.step(p.id, 'Install');
	await t.ok('POST', `/procedures/${p.id}/kit`, { partId: screw.id, quantity: '2' });
	await t.ok('POST', `/procedures/${p.id}/steps/${s.id}/kit`, { partId: plate.id, quantity: '1', usage: 'consume' });
	await t.ok('POST', `/procedures/${p.id}/steps/${s.id}/kit`, { partId: jig.id, quantity: '1', usage: 'tooling' });
	await t.ok('POST', `/procedures/${p.id}/publish`, {});
	return { screw, plate, jig, pid: p.id as number };
}

describe('kit and consumption', () => {
	test('the kit check compares the kit with stock and lists where to draw from', async () => {
		const t = await setup();
		const { screw, plate, pid } = await kitted(t);
		const e = await t.cut(pid);
		await t.stock(screw.id, '1', 'A1');
		let kit = await t.ok('GET', `/executions/${e.id}/kit`);
		expect(kit.allAvailable).toBe(false);
		expect(kit.items[0]).toMatchObject({ quantityRequired: '2', quantityAvailable: '1', isAvailable: false });
		await t.stock(screw.id, '5', 'B2');
		await t.stock(plate.id, '1');
		kit = await t.ok('GET', `/executions/${e.id}/kit`);
		expect(kit.allAvailable).toBe(true);
		expect(kit.items[0].locations.map((l: any) => l.location)).toEqual(['A1', 'B2']);
	});

	test('the kit check has stock for every part the reconciliation lists, step parts included', async () => {
		const t = await setup();
		const { screw, plate, pid } = await kitted(t);
		const e = await t.cut(pid);
		await t.stock(screw.id, '2');
		const ps = await t.stock(plate.id, '1');
		const kit = await t.ok('GET', `/executions/${e.id}/kit`);
		const listed = (await t.ok('GET', `/executions/${e.id}/bom`)).kitItems;
		expect(kit.items.map((i: any) => i.partId)).toEqual(listed.map((i: any) => i.partId));
		expect(kit.items[1]).toMatchObject({ partId: plate.id, quantityRequired: '1', locations: [{ stockId: ps.id }] });
		expect(kit.allAvailable).toBe(true);
	});

	test('a tooling line of the procedure kit is returned, so the work order plans no consumption for it', async () => {
		const t = await setup();
		const wrench = await t.bulk('Torque wrench');
		const p = await t.proc('Tooled');
		await t.step(p.id, 'Torque');
		await t.ok('POST', `/procedures/${p.id}/kit`, { partId: wrench.id, quantity: '1', usage: 'tooling' });
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		await t.stock(wrench.id, '1');
		// One set serves every work order of the cut.
		const preview = await t.ok('GET', `/executions/preview?procedureId=${p.id}&quantity=3`);
		expect(preview.kit).toMatchObject([{ required: '1', isAvailable: true, usage: 'tooling' }]);
		const e = await t.cut(p.id);
		const kit = (await t.doc(e.id)).kit;
		expect(kit.items).toEqual([]);
		expect(kit.tooling).toEqual([{ partId: wrench.id, partNumber: wrench.internalPn, partName: 'Torque wrench', uom: 'ea', quantity: '1' }]);
		expect((await t.ok('GET', `/executions/${e.id}/kit`)).items).toMatchObject([{ quantityRequired: '1', isAvailable: true }]);
	});

	test('consuming stock at the procedure level books a consume move linked to the execution', async () => {
		const t = await setup();
		const { screw, pid } = await kitted(t);
		const e = await t.cut(pid);
		const s = await t.stock(screw.id, '10', 'A1');
		const r = await t.ok('POST', `/executions/${e.id}/consume`, { items: [{ stockId: s.id, quantity: '2' }] });
		expect(r[0]).toMatchObject({ partName: 'Screw', quantity: '2', location: 'A1' });
		const moves = t.db.select().from(stockMove).where(eq(stockMove.executionId, e.id)).all();
		expect(moves).toHaveLength(1);
		expect(moves[0]).toMatchObject({ kind: 'consume', qty: -20000, stepExecutionId: null });
		expect((await t.ok('GET', `/inventory/${s.id}`)).balance).toBe('8');
		const list = await t.ok('GET', `/executions/${e.id}/consumptions`);
		expect(list[0]).toMatchObject({ partNumber: screw.internalPn, quantity: '2', usage: 'consume', stepId: null });
	});

	test('consuming at a step links the move to the step; tooling is booked as a zero move', async () => {
		const t = await setup();
		const { plate, jig, pid } = await kitted(t);
		const e = await t.cut(pid);
		const sid = await t.stepOf(e.id, '1');
		const ps = await t.stock(plate.id, '3');
		const js = await t.stock(jig.id, '1');
		await t.ok('POST', `/executions/${e.id}/steps/${sid}/consume`, {
			items: [{ stockId: ps.id, quantity: '1' }, { stockId: js.id, quantity: '1', usage: 'tooling' }]
		});
		expect((await t.ok('GET', `/inventory/${ps.id}`)).balance).toBe('2');
		expect((await t.ok('GET', `/inventory/${js.id}`)).balance).toBe('1');
		const at = await t.ok('GET', `/executions/${e.id}/steps/${sid}/consumptions`);
		expect(at.map((c: any) => [c.usage, c.quantity, c.stepNumber])).toEqual([['consume', '1', '1'], ['tooling', '0', '1']]);
		const d = await t.doc(e.id);
		expect(d.ops[0].step.consumptions).toHaveLength(2);
		expect(d.consumptions[0].stepNumber).toBe('1');
		expect((await t.ok('GET', `/executions/${e.id}/state`)).steps[0].consumed).toBe(2);
	});

	test('more than the stock holds is refused and books nothing', async () => {
		const t = await setup();
		const { screw, pid } = await kitted(t);
		const e = await t.cut(pid);
		const s = await t.stock(screw.id, '1');
		const r = await t.call('POST', `/executions/${e.id}/consume`, { items: [{ stockId: s.id, quantity: '2' }] });
		expect(r.status).toBe(409);
		expect(await t.ok('GET', `/executions/${e.id}/consumptions`)).toEqual([]);
		expect((await t.call('POST', `/executions/${e.id}/consume`, { items: [{ stockId: 9999, quantity: '1' }] })).status).toBe(404);
	});

	test('a serialized unit is consumed whole and produced whole', async () => {
		const t = await setup();
		const motor = await t.part('Motor');
		const unit = await t.stock(motor.id, '1');
		const e = await t.cut(await t.published(['A']));
		const c = await t.call('POST', `/executions/${e.id}/consume`, { items: [{ stockId: unit.id, quantity: '0.5' }] });
		expect(c.status).toBe(422);
		expect((await t.ok('GET', `/inventory/${unit.id}`)).balance).toBe('1');
		const p = await t.call('POST', `/executions/${e.id}/produce`, { items: [{ partId: motor.id, quantity: '0.5', location: 'Dock' }] });
		expect(p.status).toBe(422);
		expect(await t.ok('GET', `/executions/${e.id}/productions`)).toEqual([]);
	});

	test('the reconciliation compares kit, step kit and what was consumed, and lists the unplanned', async () => {
		const t = await setup();
		const { screw, plate, pid } = await kitted(t);
		const extra = await t.bulk('Washer');
		const e = await t.cut(pid);
		const sid = await t.stepOf(e.id, '1');
		await t.ok('POST', `/executions/${e.id}/consume`, { items: [{ stockId: (await t.stock(screw.id, '5')).id, quantity: '3' }] });
		await t.ok('POST', `/executions/${e.id}/steps/${sid}/consume`, { items: [{ stockId: (await t.stock(plate.id, '5')).id, quantity: '1' }] });
		await t.ok('POST', `/executions/${e.id}/consume`, { items: [{ stockId: (await t.stock(extra.id, '5')).id, quantity: '1' }] });
		const bom = await t.ok('GET', `/executions/${e.id}/bom`);
		expect(bom.kitItems.find((k: any) => k.partId === screw.id)).toMatchObject({ qtyRequired: '2', qtyConsumed: '3', variance: '1' });
		expect(bom.kitItems.find((k: any) => k.partId === plate.id)).toMatchObject({ qtyRequired: '1', qtyConsumed: '1', variance: '0' });
		expect(bom.unplanned).toEqual([expect.objectContaining({ partId: extra.id, qtyConsumed: '1' })]);
		const d = await t.doc(e.id);
		expect(d.kitRelevant).toBe(true);
		expect(d.kit.items).toHaveLength(2);
	});

	test('a contingency OP asks for its parts only once somebody works on it', async () => {
		const t = await setup();
		const screw = await t.bulk('Screw');
		const p = await t.proc('Kitted');
		await t.step(p.id, 'A');
		const c = await t.step(p.id, 'Rework', { isContingency: true });
		for (const title of ['Strip', 'Refit']) {
			const s = await t.step(p.id, title, { parentId: c.id });
			await t.ok('POST', `/procedures/${p.id}/steps/${s.id}/kit`, { partId: screw.id, quantity: '4' });
		}
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		const required = async (id: number) => (await t.ok('GET', `/executions/${id}/bom`)).kitItems.map((k: any) => k.qtyRequired);

		const unused = await t.cut(p.id);
		await t.complete(unused.id, '1');
		expect((await t.get(unused.id)).status).toBe('completed');
		expect(await required(unused.id)).toEqual([]);

		// Both steps count once one of them is worked on, by a completed step or by material.
		const worked = await t.cut(p.id);
		expect((await t.complete(worked.id, 'C901.1')).status).toBe(200);
		expect(await required(worked.id)).toEqual(['8']);
		const drawn = await t.cut(p.id);
		const stock = await t.stock(screw.id, '9');
		await t.ok('POST', `/executions/${drawn.id}/steps/${await t.stepOf(drawn.id, 'C901.1')}/consume`, { items: [{ stockId: stock.id, quantity: '4' }] });
		expect(await required(drawn.id)).toEqual(['8']);
	});

	test('the kit share of a part excludes what its steps draw, and a step fills its own line first', async () => {
		const t = await setup();
		const screw = await t.bulk('Screw');
		const plate = await t.bulk('Plate');
		const p = await t.proc('Shared');
		const a = await t.step(p.id, 'Install');
		await t.step(p.id, 'Check');
		await t.ok('POST', `/procedures/${p.id}/kit`, { partId: screw.id, quantity: '4' });
		await t.ok('POST', `/procedures/${p.id}/steps/${a.id}/kit`, { partId: screw.id, quantity: '2.5' });
		await t.ok('POST', `/procedures/${p.id}/steps/${a.id}/kit`, { partId: plate.id, quantity: '1' });
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		const e = await t.cut(p.id);
		const s = await t.stock(screw.id, '100');
		const left = async (partId: number) => (await t.doc(e.id)).kit.items.find((k: any) => k.partId === partId).qtyKitLeft;
		const at = async (n: string, quantity: string) =>
			t.ok('POST', `/executions/${e.id}/steps/${await t.stepOf(e.id, n)}/consume`, { items: [{ stockId: s.id, quantity }] });
		expect([await left(screw.id), await left(plate.id)]).toEqual(['4', '0']);
		await at('1', '2');
		expect(await left(screw.id)).toBe('4');
		await t.ok('POST', `/executions/${e.id}/consume`, { items: [{ stockId: s.id, quantity: '1' }] });
		expect(await left(screw.id)).toBe('3');
		// 0.5 completes the step's line. The other 0.5, and all of a step with no line, come out of the kit.
		await at('1', '1');
		expect(await left(screw.id)).toBe('2.5');
		await at('2', '1');
		expect(await left(screw.id)).toBe('1.5');
		await t.ok('POST', `/executions/${e.id}/consume`, { items: [{ stockId: s.id, quantity: '5' }] });
		expect(await left(screw.id)).toBe('0');
	});

	/** Two OPs: the first plans 3 plates at the step, and the second keeps the order open. */
	async function platesAtStep(t: Awaited<ReturnType<typeof setup>>) {
		const plate = await t.bulk('Plate');
		const p = await t.proc('Plates');
		const a = await t.step(p.id, 'Install');
		await t.step(p.id, 'Close');
		await t.ok('POST', `/procedures/${p.id}/steps/${a.id}/kit`, { partId: plate.id, quantity: '3' });
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		const e = await t.cut(p.id);
		return { plate, e, s1: await t.stepOf(e.id, '1'), lot: await t.stock(plate.id, '10') };
	}

	test('a completed step takes its missing parts while the order is open, and they are booked at that step', async () => {
		const t = await setup();
		const { plate, e, s1, lot } = await platesAtStep(t);
		const draw = (quantity: string) => t.call('POST', `/executions/${e.id}/steps/${s1}/consume`, { items: [{ stockId: lot.id, quantity }] });
		await draw('1');
		expect((await t.complete(e.id, '1')).status).toBe(200);
		expect((await draw('2')).status).toBe(200);
		const moves = t.db.select().from(stockMove).where(eq(stockMove.executionId, e.id)).all();
		expect(moves.map((m) => [m.qty, m.stepExecutionId])).toEqual([[-10000, s1], [-20000, s1]]);
		const d = await t.doc(e.id);
		expect(d.ops[0].step).toMatchObject({ status: 'completed', consumptions: [{ quantity: '1' }, { quantity: '2' }] });
		expect(d.consumptions.map((c: any) => c.stepNumber)).toEqual(['1', '1']);
		expect(d.kit.items).toEqual([expect.objectContaining({ partId: plate.id, qtyRequired: '3', qtyConsumed: '3', qtyKitLeft: '0', variance: '0' })]);
		await t.complete(e.id, '2');
		expect((await draw('1')).status).toBe(409);
	});

	test('a skipped step asks for no parts, and what was drawn before the skip stays planned', async () => {
		const t = await setup();
		const unused = await platesAtStep(t);
		await t.skip(unused.e.id, '1');
		let kit = (await t.doc(unused.e.id)).kit;
		expect([kit.items, kit.unplanned]).toEqual([[], []]);
		const part = await platesAtStep(t);
		await t.ok('POST', `/executions/${part.e.id}/steps/${part.s1}/consume`, { items: [{ stockId: part.lot.id, quantity: '1' }] });
		await t.skip(part.e.id, '1');
		kit = (await t.doc(part.e.id)).kit;
		expect(kit.items).toEqual([expect.objectContaining({ partId: part.plate.id, qtyRequired: '1', qtyConsumed: '1', variance: '0' })]);
		expect(kit.unplanned).toEqual([]);
	});

	test('the document hides material when there is none', async () => {
		const t = await setup();
		const e = await t.cut(await t.published(['A']));
		const d = await t.doc(e.id);
		expect(d.kitRelevant).toBe(false);
		expect(d.materialRelevant).toBe(false);
	});
});

describe('production and finalize', () => {
	async function build(t: Awaited<ReturnType<typeof setup>>) {
		const asm = await t.bulk('Assembly');
		const comp = await t.bulk('Component');
		const p = await t.proc('Build it', { procedureType: 'build' });
		await t.step(p.id, 'Assemble');
		await t.ok('POST', `/procedures/${p.id}/outputs`, { partId: asm.id, quantity: '1' });
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		return { asm, comp, pid: p.id as number };
	}

	test('the outputs and a produce call create stock linked to the execution', async () => {
		const t = await setup();
		const { asm, pid } = await build(t);
		const e = await t.cut(pid);
		expect((await t.ok('GET', `/executions/${e.id}/outputs`))[0]).toMatchObject({ partId: asm.id, quantity: '1' });
		const made = await t.ok('POST', `/executions/${e.id}/produce`, {
			items: [{ partId: asm.id, quantity: '2', location: 'Dock', lotNumber: 'L1' }]
		});
		expect(made[0]).toMatchObject({ status: 'completed', quantity: '2', location: 'Dock', lotNumber: 'L1' });
		const prods = await t.ok('GET', `/executions/${e.id}/productions`);
		expect(prods.map((x: any) => x.status).sort()).toEqual(['completed', 'planned']);
	});

	test('planned output turns work in progress once the execution starts', async () => {
		const t = await setup();
		const { pid } = await build(t);
		const e = await t.cut(pid);
		await t.complete(e.id, '1').catch(() => null);
		const prods = await t.ok('GET', `/executions/${e.id}/productions`);
		expect(prods[0].status).toBe('wip');
	});

	test('the output of a voided order reads as planned, never as work in progress', async () => {
		const t = await setup();
		const { pid } = await build(t);
		const e = await t.cut(pid);
		await t.ok('POST', `/executions/${e.id}/void`, { reason: 'cut twice' });
		expect((await t.ok('GET', `/executions/${e.id}/productions`)).map((x: any) => x.status)).toEqual(['planned']);
		expect((await t.ok('GET', `/executions/${e.id}/report`)).endItems.map((x: any) => x.status)).toEqual(['planned']);
	});

	test('finalize needs a completed execution, books the output at the location and links the components', async () => {
		const t = await setup();
		const { comp, pid } = await build(t);
		const p2 = await t.proc('two steps', { procedureType: 'build' });
		void p2;
		const e = await t.cut(pid);
		const early = await t.call('POST', `/executions/${e.id}/finalize`, { location: 'Dock' });
		expect(early.status).toBe(409);
		const cs = await t.stock(comp.id, '4');
		await t.ok('POST', `/executions/${e.id}/consume`, { items: [{ stockId: cs.id, quantity: '2' }] });
		await t.complete(e.id, '1');
		expect((await t.get(e.id)).status).toBe('completed');
		expect((await t.doc(e.id)).canFinalize).toBe(true);
		const f = await t.ok('POST', `/executions/${e.id}/finalize`, { location: 'Dock' });
		expect(f.productions[0]).toMatchObject({ status: 'completed', location: 'Dock', quantity: '1' });
		expect((await t.doc(e.id)).canFinalize).toBe(false);
		const rec = await t.ok('GET', `/inventory/${f.productions[0].stockId}`);
		expect(rec.balance).toBe('1');
		expect(rec.location).toBe('Dock');
		const gen = await t.ok('GET', `/inventory/opal/${f.productions[0].opalNumber}/genealogy`);
		expect(JSON.stringify(gen)).toContain(comp.internalPn);
		const again = await t.call('POST', `/executions/${e.id}/finalize`, { location: 'Dock' });
		expect(again.status).toBe(409);
	});
});

describe('output of a held work order', () => {
	async function build(t: Awaited<ReturnType<typeof setup>>) {
		const asm = await t.bulk('Assembly');
		const p = await t.proc('Build it', { procedureType: 'build' });
		await t.step(p.id, 'Assemble');
		await t.ok('POST', `/procedures/${p.id}/outputs`, { partId: asm.id, quantity: '1' });
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		return { asm, e: await t.cut(p.id) };
	}

	test.each(['wo', 'op', 'step'])('stays off the shelf while an issue holds the %s, and is produced once that is dispositioned', async (containment) => {
		const t = await setup();
		const { asm, e } = await build(t);
		const nc = await t.nc(e.id, '1', { containment });
		const item = { items: [{ partId: asm.id, quantity: '1', location: 'Dock' }] };
		const held = await t.call('POST', `/executions/${e.id}/produce`, item);
		expect(held.status).toBe(409);
		expect(held.json.message).toContain(nc.json.issueNumber);
		expect((await t.ok('GET', `/executions/${e.id}/productions`)).map((x: any) => x.status)).toEqual(['planned']);
		await t.disposition(nc.json.id);
		await t.ok('POST', `/executions/${e.id}/produce`, item);
	});

	test('an advisory issue holds nothing back', async () => {
		const t = await setup();
		const { asm, e } = await build(t);
		await t.nc(e.id, '1', { containment: 'advisory' });
		await t.ok('POST', `/executions/${e.id}/produce`, { items: [{ partId: asm.id, quantity: '1', location: 'Dock' }] });
	});

	test('an issue raised after the last step keeps the output from being finalized', async () => {
		const t = await setup();
		const { e } = await build(t);
		await t.complete(e.id, '1');
		const nc = await t.nc(e.id, '1', { containment: 'wo' });
		expect((await t.call('POST', `/executions/${e.id}/finalize`, { location: 'Dock' })).status).toBe(409);
		await t.disposition(nc.json.id);
		await t.ok('POST', `/executions/${e.id}/finalize`, { location: 'Dock' });
	});
});

describe('a build of several serialized units', () => {
	async function pair(t: Awaited<ReturnType<typeof setup>>) {
		const fin = await t.part('Fin');
		const p = await t.proc('Build fins', { procedureType: 'build' });
		await t.step(p.id, 'Assemble');
		await t.ok('POST', `/procedures/${p.id}/outputs`, { partId: fin.id, quantity: '2' });
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		return { fin, pid: p.id as number };
	}

	test('the cut reserves one record for each unit, as the preview shows, and finalize books each one', async () => {
		const t = await setup();
		const { pid } = await pair(t);
		const pv = await t.ok('GET', `/executions/preview?procedureId=${pid}&quantity=2`);
		expect(pv.outputs[0]).toMatchObject({ quantityEach: '2', serials: ['001', '002', '003', '004'] });
		const e = await t.cut(pid);
		const planned = await t.ok('GET', `/executions/${e.id}/productions`);
		expect(planned.map((x: any) => [x.serialNumber, x.quantity, x.status])).toEqual([['001', '1', 'planned'], ['002', '1', 'planned']]);
		await t.complete(e.id, '1');
		const f = await t.ok('POST', `/executions/${e.id}/finalize`, { location: 'Dock' });
		expect(f.productions.map((x: any) => [x.serialNumber, x.quantity, x.status])).toEqual([['001', '1', 'completed'], ['002', '1', 'completed']]);
		expect((await t.doc(e.id)).canFinalize).toBe(false);
	});

	test('one cut makes at most 500 serialized units over all its work orders', async () => {
		const t = await setup();
		const { pid } = await pair(t);
		const e = await t.ok('GET', `/procedures/${pid}/outputs`);
		await t.ok('PATCH', `/procedures/${pid}/outputs/${e[0].id}`, { quantity: '6' });
		await t.ok('POST', `/procedures/${pid}/publish`, {});
		for (const r of [
			await t.call('GET', `/executions/preview?procedureId=${pid}&quantity=84`),
			await t.call('POST', '/executions', { procedureId: pid, quantity: 84 })
		]) {
			expect(r.status).toBe(422);
			expect(r.json.fields.quantity).toContain('504');
		}
		expect((await t.ok('GET', '/executions')).total).toBe(0);
		expect((await t.ok('GET', `/executions/preview?procedureId=${pid}&quantity=83`)).outputs[0].serials).toHaveLength(498);
	});

	test('an order that an older release cut with one record for both units still finalizes', async () => {
		const t = await setup();
		const { fin, pid } = await pair(t);
		const e = await t.cut(pid);
		const [first, second] = t.db.select().from(executionOutput).where(eq(executionOutput.executionId, e.id)).all();
		t.db.delete(executionOutput).where(eq(executionOutput.id, second!.id)).run();
		t.db.update(executionOutput).set({ quantity: 20000 }).where(eq(executionOutput.id, first!.id)).run();
		await t.complete(e.id, '1');
		const f = await t.ok('POST', `/executions/${e.id}/finalize`, { location: 'Dock' });
		expect(f.productions.map((x: any) => [x.partId, x.quantity, x.status])).toEqual([[fin.id, '1', 'completed'], [fin.id, '1', 'completed']]);
	});
});

describe('a reserved output', () => {
	test('is not counted into stock by hand, so finalize books the planned quantity once', async () => {
		const t = await setup();
		const asm = await t.bulk('Assembly');
		const p = await t.proc('Build it', { procedureType: 'build' });
		await t.step(p.id, 'Assemble');
		await t.ok('POST', `/procedures/${p.id}/outputs`, { partId: asm.id, quantity: '5' });
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		const e = await t.cut(p.id);
		await t.complete(e.id, '1');
		const { stockId } = (await t.ok('GET', `/executions/${e.id}/productions`))[0];
		expect((await t.call('POST', `/inventory/${stockId}/count`, { countedQuantity: '5' })).status).toBe(409);
		await t.ok('POST', `/executions/${e.id}/finalize`, { location: 'Dock' });
		expect((await t.ok('GET', `/inventory/${stockId}`)).balance).toBe('5');
	});
});

describe('material on closed work orders', () => {
	test('a completed or void work order refuses consumption and production with 409', async () => {
		const t = await setup();
		const screw = await t.bulk('Screw');
		const pid = await t.published(['A']);
		const done = await t.cut(pid);
		const sid = await t.stepOf(done.id, '1');
		const stock = await t.stock(screw.id, '10');
		await t.complete(done.id, '1');
		expect((await t.get(done.id)).status).toBe('completed');
		const item = { stockId: stock.id, quantity: '1' };
		for (const r of [
			await t.call('POST', `/executions/${done.id}/consume`, { items: [item] }),
			await t.call('POST', `/executions/${done.id}/steps/${sid}/consume`, { items: [item] }),
			await t.call('POST', `/executions/${done.id}/produce`, { items: [{ partId: screw.id, quantity: '1', location: 'A1' }] })
		]) {
			expect(r.status).toBe(409);
		}
		const struck = await t.cut(pid);
		await t.ok('POST', `/executions/${struck.id}/void`, { reason: 'scrap' });
		expect((await t.call('POST', `/executions/${struck.id}/consume`, { items: [item] })).status).toBe(409);
		expect((await t.ok('GET', `/inventory/${stock.id}`)).balance).toBe('10');
	});
});
