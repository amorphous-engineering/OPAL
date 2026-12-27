import { describe, expect, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';
import { auditLog, issue } from '../../src/db/schema/index.ts';
import { setup } from './helpers.ts';

async function withNc(t: Awaited<ReturnType<typeof setup>>, titles = ['A', 'B', 'C']) {
	const e = await t.cut(await t.published(titles));
	const nc = await t.nc(e.id, '2');
	return { e, nc: nc.json as { id: number; issueNumber: string } };
}
const redline = (t: Awaited<ReturnType<typeof setup>>, e: { id: number }, issueId: number, steps = [{ title: 'Rework' }]) =>
	t.call('POST', `/executions/${e.id}/redlines`, { issueId, title: 'Repair', steps });

/** OP 1 with sub-steps 1.1 and 1.2, then OP 2 with 2.1, which waits on OP 1. */
async function twoOps(t: Awaited<ReturnType<typeof setup>>, op1: Record<string, unknown> = {}) {
	const p = await t.proc('Two OPs');
	const a = await t.step(p.id, 'One');
	const b = await t.step(p.id, 'Two');
	await t.step(p.id, 'a', { parentId: a.id });
	await t.step(p.id, 'b', { parentId: a.id });
	await t.step(p.id, 'c', { parentId: b.id });
	if (Object.keys(op1).length) await t.ok('PATCH', `/procedures/${p.id}/steps/${a.id}`, op1);
	await t.ok('PUT', `/procedures/${p.id}/steps/${b.id}/dependencies`, { dependsOn: [a.id] });
	await t.ok('POST', `/procedures/${p.id}/publish`, {});
	return t.cut(p.id);
}
const statusOf = async (t: Awaited<ReturnType<typeof setup>>, id: number, number: string) =>
	(await t.get(id)).steps.find((s: any) => s.number === number).status;

describe('redlines', () => {
	test('a redline gets an R-number of its host OP and numbered steps', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B', 'C', 'D']);
		const r = await redline(t, e, nc.id, [{ title: 'Grind' }, { title: 'Inspect' }]);
		expect(r.status).toBe(200);
		expect(r.json).toMatchObject({ number: '2R1', title: 'Repair', status: 'pending', issueNumber: nc.issueNumber });
		expect(r.json.steps.map((s: any) => s.number)).toEqual(['2R1.1', '2R1.2']);
		const second = await redline(t, e, nc.id);
		expect(second.json.number).toBe('2R2');
		expect((await t.ok('GET', `/executions/${e.id}/redlines`)).map((x: any) => x.number)).toEqual(['2R1', '2R2']);
	});

	test('two redlines of an OP never have the same number, also after a draft is deleted', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		const first = (await redline(t, e, nc.id)).json;
		await redline(t, e, nc.id);
		await t.ok('DELETE', `/executions/${e.id}/redlines/${first.id}`);
		expect((await redline(t, e, nc.id)).json.number).toBe('2R3');
	});

	test('the document puts a redline OP before its host and marks it ad hoc', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t);
		await redline(t, e, nc.id);
		const d = await t.doc(e.id);
		expect(d.ops.map((o: any) => o.number)).toEqual(['1', '2R1', '2', '3']);
		const op = d.ops[1];
		expect(op.isAdHoc).toBe(true);
		expect(op.redline).toMatchObject({ issueNumber: nc.issueNumber });
		expect(op.steps[0].number).toBe('2R1.1');
		expect(d.ops[2].openNcs[0].issueNumber).toBe(nc.issueNumber);
		expect(op.openNcs).toEqual([]);
	});

	test('a redline must answer an NC raised at a step of this execution', async () => {
		const t = await setup();
		const e = await t.cut(await t.published(['A', 'B']));
		const task = await t.ok('POST', '/issues', { title: 'task', projectId: t.proj.id });
		expect((await redline(t, e, task.id)).status).toBe(409);
		const loose = await t.ok('POST', '/issues', { title: 'loose', issueType: 'non_conformance', projectId: t.proj.id });
		expect((await redline(t, e, loose.id)).status).toBe(409);
		const e2 = await t.cut(await t.published(['A']));
		const other = await t.nc(e2.id, '1');
		expect((await redline(t, e, other.json.id)).status).toBe(409);
		expect((await redline(t, e, 9999)).status).toBe(404);
	});

	test('the host OP waits for its redline, and the redline rides the NC to completion', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		const r = await redline(t, e, nc.id);
		await t.complete(e.id, '1');
		await t.disposition(nc.id);
		const blocked = await t.complete(e.id, '2');
		expect(blocked.status).toBe(409);
		expect(blocked.json.message).toContain('Waiting on redline op 2R1');
		const d = await t.doc(e.id);
		expect(d.ops[2].step.completeBlockers.map((b: any) => b.kind)).toContain('redline');
		expect(d.ops[1].steps[0].completeBlockers).toEqual([]);
		await t.complete(e.id, '2R1.1');
		expect((await t.doc(e.id)).ops[1].step.status).toBe('completed');
		expect((await t.complete(e.id, '2')).status).toBe(200);
		expect((await t.get(e.id)).status).toBe('completed');
		expect(r.json.number).toBe('2R1');
	});

	test('an OP whose steps are all done still waits for its redline, and completes with it', async () => {
		const t = await setup();
		const e = await twoOps(t);
		await t.complete(e.id, '1.1');
		const nc = (await t.nc(e.id, '1.1', { containment: 'op' })).json;
		await t.complete(e.id, '1.2');
		await redline(t, e, nc.id);
		await t.disposition(nc.id);
		expect(await statusOf(t, e.id, '1')).toBe('pending');
		const early = await t.complete(e.id, '2.1');
		expect(early.status).toBe(409);
		expect(early.json.message).toContain('Waiting on OP 1');
		await t.complete(e.id, '1R1.1');
		expect(await statusOf(t, e.id, '1')).toBe('completed');
		expect((await t.complete(e.id, '2.1')).json.executionCompleted).toBe(true);
	});

	test('no signature of an OP that awaits sign-off is taken while its redline is open', async () => {
		const t = await setup();
		const e = await twoOps(t, { signoffs: [{ role: null }, { role: null }] });
		await t.complete(e.id, '1.1');
		await t.complete(e.id, '1.2');
		const nc = (await t.nc(e.id, '1.2', { containment: 'op' })).json;
		await redline(t, e, nc.id);
		await t.disposition(nc.id);
		const first = await t.sign(e.id, '1', 0);
		expect(first.status).toBe(409);
		expect(first.json.message).toContain('Waiting on redline op 1R1');
		await t.complete(e.id, '1R1.1');
		expect((await t.sign(e.id, '1', 0)).status).toBe(200);
		// A redline raised between the two signatures stops the second one.
		const again = (await t.nc(e.id, '1.2', { containment: 'op' })).json;
		await redline(t, e, again.id);
		await t.disposition(again.id);
		const second = await t.sign(e.id, '1', 1, {}, t.benActor);
		expect(second.status).toBe(409);
		expect(second.json.message).toContain('Waiting on redline op 1R2');
		await t.complete(e.id, '1R2.1');
		expect((await t.sign(e.id, '1', 1, {}, t.benActor)).json.stepCompleted).toBe(true);
	});

	test('an open redline blocks skipping its host even after the disposition', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		await redline(t, e, nc.id);
		await t.disposition(nc.id);
		const s = await t.skip(e.id, '2');
		expect(s.status).toBe(409);
		expect(s.json.message).toContain('redline op 2R1');
	});

	test('a redline step with data and a second buyoff behaves like any step', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		await redline(t, e, nc.id, [
			{ title: 'Measure', dataSchema: { fields: [{ name: 'gap', type: 'number', required: true }] }, requiresSignoff: true } as never
		]);
		await t.disposition(nc.id);
		expect((await t.complete(e.id, '2R1.1')).status).toBe(422);
		const first = await t.complete(e.id, '2R1.1', { dataCaptured: { gap: 2 } });
		expect(first.json.step.status).toBe('awaiting_signoff');
		await t.sign(e.id, '2R1.1', 1, {}, t.benActor);
		expect((await t.doc(e.id)).ops[1].step.status).toBe('completed');
	});

	test('a draft can be deleted; a released redline is pen', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		const a = (await redline(t, e, nc.id, [{ title: 'one' }, { title: 'two' }])).json;
		await t.ok('DELETE', `/executions/${e.id}/redlines/${a.id}`);
		expect(await t.ok('GET', `/executions/${e.id}/redlines`)).toEqual([]);
		expect((await t.get(e.id)).steps.map((s: any) => s.number)).toEqual(['1', '2']);
		const b = (await redline(t, e, nc.id)).json;
		await t.disposition(nc.id);
		const refused = await t.call('DELETE', `/executions/${e.id}/redlines/${b.id}`);
		expect(refused.status).toBe(409);
		expect(refused.json.message).toContain('released');
		expect((await t.call('DELETE', `/executions/${e.id}/redlines/9999`)).status).toBe(404);
	});

	test('deleting the draft that was the last open work completes the work order', async () => {
		const t = await setup();
		const e = await t.cut(await t.published(['A', 'B']));
		await t.complete(e.id, '1');
		const nc = (await t.nc(e.id, '1', { containment: 'advisory' })).json;
		const r = (await redline(t, e, nc.id)).json;
		await t.complete(e.id, '2');
		expect((await t.get(e.id)).status).toBe('in_work');
		await t.ok('DELETE', `/executions/${e.id}/redlines/${r.id}`);
		expect((await t.get(e.id)).status).toBe('completed');
	});

	test('the draft of a void issue can still be deleted, which frees the OP it gates', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		const r = (await redline(t, e, nc.id)).json;
		await t.ok('POST', `/issues/${nc.id}/void`, { reason: 'not a defect' });
		expect((await t.doc(e.id)).ops[1].redline).toMatchObject({ canEdit: false, canRelease: false, canDelete: true });
		await t.ok('DELETE', `/executions/${e.id}/redlines/${r.id}`);
		expect((await t.complete(e.id, '2')).status).toBe(200);
	});

	test('the floor cannot claim, note or complete a draft redline', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		const r = (await redline(t, e, nc.id)).json;
		expect(r.releasedAt).toBeNull();
		const ids = (await t.get(e.id)).steps.filter((s: any) => /^2R1/.test(s.number)).map((s: any) => s.id);
		const claim = await t.call('POST', `/executions/${e.id}/focus`, { stepId: ids[0] });
		expect(claim.status).toBe(409);
		expect(claim.json.message).toContain('2R1 is a draft');
		expect((await t.call('POST', `/executions/${e.id}/steps/${ids[1]}/notes`, { body: 'Found crack' })).status).toBe(409);
		expect((await t.complete(e.id, '2R1.1')).status).toBe(409);
		const d = await t.doc(e.id);
		expect(d.ops[1].redline).toMatchObject({ releasedAt: null, canEdit: true, canRelease: false });
		expect(d.ops[1].steps[0].completeBlockers.map((b: any) => b.message)).toContain('Redline op 2R1 is a draft');
		// A draft is pencil: it counts for nothing in progress.
		expect(d.progress.total).toBe(2);
	});

	test('signing the disposition releases every draft of the issue, so the hold passes to the redline gate', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		await redline(t, e, nc.id);
		await redline(t, e, nc.id);
		await t.complete(e.id, '1');
		await t.disposition(nc.id);
		const rs = await t.ok('GET', `/executions/${e.id}/redlines`);
		expect(rs.every((r: any) => r.releasedAt !== null)).toBe(true);
		expect((await t.doc(e.id)).ops[1].redline.releasedBy).not.toBeNull();
		expect((await t.complete(e.id, '2')).json.message).toContain('Waiting on redline op 2R1, 2R2');
		expect((await t.complete(e.id, '2R1.1')).status).toBe(200);
	});

	test('a draft is rewritten in place until it is released', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		const r = (await redline(t, e, nc.id, [{ title: 'one' }])).json;
		const put = await t.ok('PUT', `/executions/${e.id}/redlines/${r.id}`, {
			title: 'Rework bracket',
			steps: [{ title: 'Grind' }, { title: 'Inspect' }]
		});
		expect(put.title).toBe('Rework bracket');
		expect(put.steps.map((s: any) => s.number)).toEqual(['2R1.1', '2R1.2']);
		await t.disposition(nc.id);
		const refused = await t.call('PUT', `/executions/${e.id}/redlines/${r.id}`, { title: 'Late', steps: [{ title: 'x' }] });
		expect(refused.status).toBe(409);
	});

	test('a step of a draft takes no issue, and an old one that holds nothing does not keep the draft', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t);
		const r = (await redline(t, e, nc.id)).json;
		const step = await t.stepOf(e.id, '2R1.1');
		expect((await t.nc(e.id, '2R1.1')).status).toBe(422);
		expect((await t.nc(e.id, '3', { containment: 'step', containmentStepId: step })).status).toBe(422);
		const other = (await t.nc(e.id, '3', { containment: 'advisory' })).json;
		expect((await t.call('POST', `/issues/${other.id}/containment`, { containment: 'step', containmentStepId: step })).status).toBe(409);

		// Releases before 2.0.1 took such an anchor. With the draft's own issue void, DELETE is the only way on.
		t.db.update(issue).set({ raisedStepId: step }).where(eq(issue.id, other.id)).run();
		await t.ok('POST', `/issues/${nc.id}/void`, { reason: 'Raised by mistake' });
		expect((await t.call('DELETE', `/executions/${e.id}/redlines/${r.id}`)).status).toBe(200);
		expect((await t.ok('GET', `/issues/${other.id}`)).raisedStepId).toBe(await t.stepOf(e.id, '2'));
		const moved = t.db.select().from(auditLog).where(and(eq(auditLog.entity, 'issue'), eq(auditLog.entityId, other.id), eq(auditLog.op, 'execution.deleteRedline'))).all();
		expect(moved).toHaveLength(1);
		await t.complete(e.id, '1');
		await t.complete(e.id, '2');
	});

	test('a draft is not rewritten under an issue anchored at one of its steps', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B', 'C']);
		const r = (await redline(t, e, nc.id)).json;
		const bound = (await t.nc(e.id, '3', { containment: 'step' })).json;
		// Releases before 2.0.1 took such an anchor.
		t.db.update(issue).set({ containmentStepId: await t.stepOf(e.id, '2R1.1') }).where(eq(issue.id, bound.id)).run();
		const body = { title: 'Rework bracket', steps: [{ title: 'Grind' }] };
		const refused = await t.call('PUT', `/executions/${e.id}/redlines/${r.id}`, body);
		expect(refused.status).toBe(409);
		expect(refused.json.message).toContain(`${bound.issueNumber} is anchored at one of its steps`);
		expect((await t.ok('GET', `/issues/${bound.id}`)).containmentStepId).toBe(await t.stepOf(e.id, '2R1.1'));
		// The boundary moves off the draft first, and then the draft is free.
		await t.ok('POST', `/issues/${bound.id}/containment`, { containment: 'step', containmentStepId: null, note: 'held where it was raised' });
		expect((await t.call('PUT', `/executions/${e.id}/redlines/${r.id}`, body)).status).toBe(200);
	});

	test('a draft written after the disposition is released on its own, by a person', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		await t.disposition(nc.id);
		const r = (await redline(t, e, nc.id)).json;
		expect(r.releasedAt).toBeNull();
		expect((await t.doc(e.id)).ops[1].redline.canRelease).toBe(true);
		expect((await t.call('POST', `/executions/${e.id}/redlines/${r.id}/release`, {}, t.token)).status).toBe(403);
		const released = await t.ok('POST', `/executions/${e.id}/redlines/${r.id}/release`, {});
		expect(released.releasedAt).not.toBeNull();
		expect((await t.call('POST', `/executions/${e.id}/redlines/${r.id}/release`, {})).status).toBe(409);
		expect((await t.complete(e.id, '2R1.1')).status).toBe(200);
	});

	test('a draft is not released on its own before the disposition is signed', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		const r = (await redline(t, e, nc.id)).json;
		const refused = await t.call('POST', `/executions/${e.id}/redlines/${r.id}/release`, {});
		expect(refused.status).toBe(409);
		expect(refused.json.message).toContain('signing it releases 2R1');
	});

	test('a released redline replaces a planned kit line: the line reads struck and its own kit is expected', async () => {
		const t = await setup();
		const old = await t.bulk('O-ring 2-230');
		const neu = await t.bulk('O-ring 2-238');
		const p = await t.proc('Kit proc');
		await t.step(p.id, 'A');
		const b = await t.step(p.id, 'B');
		await t.ok('POST', `/procedures/${p.id}/steps/${b.id}/kit`, { partId: old.id, quantity: '5', usage: 'consume' });
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		const e = await t.cut(p.id);
		const nc = (await t.nc(e.id, '2')).json;
		const host = await t.stepOf(e.id, '2');
		const lot = await t.stock(old.id, '10');
		await t.ok('POST', `/executions/${e.id}/steps/${host}/consume`, { items: [{ stockId: lot.id, quantity: '3', usage: 'consume' }] });
		const strikes = [{ stepId: host, partId: old.id }];
		const wrong = await t.call('POST', `/executions/${e.id}/redlines`, {
			issueId: nc.id,
			title: 'Swap',
			steps: [{ title: 'x' }],
			strikes: [{ stepId: host, partId: neu.id }]
		});
		expect(wrong.status).toBe(422);
		await t.ok('POST', `/executions/${e.id}/redlines`, {
			issueId: nc.id,
			title: 'Swap O-rings',
			steps: [{ title: 'Install 2-238', kit: [{ partId: neu.id, quantity: '4' }] }],
			strikes
		});
		// While a draft, the plan does not change.
		let d = await t.doc(e.id);
		expect(d.kit.struck).toEqual([]);
		expect(d.kit.items.map((k: any) => k.partId)).toEqual([old.id]);
		await t.disposition(nc.id);
		d = await t.doc(e.id);
		expect(d.kit.struck).toEqual([
			expect.objectContaining({ partId: old.id, quantity: '5', qtyConsumed: '3', stepNumber: '2', redline: '2R1' })
		]);
		expect(d.kit.items).toEqual([expect.objectContaining({ partId: neu.id, qtyRequired: '4', qtyConsumed: '0', addedBy: '2R1' })]);
		expect(d.kit.unplanned).toEqual([]);
		const hostOp = d.ops.find((o: any) => o.number === '2');
		expect(hostOp.step.stepKit[0]).toMatchObject({ partId: old.id, struckBy: '2R1' });
		expect(d.ops[1].redline.strikes[0]).toMatchObject({ partId: old.id, stepNumber: '2', quantity: '5' });
		expect(d.ops[1].steps[0].stepKit[0]).toMatchObject({ partId: neu.id, quantity: '4', struckBy: null });
		// A line is replaced once.
		const again = await t.call('POST', `/executions/${e.id}/redlines`, { issueId: nc.id, title: 'Again', steps: [{ title: 'x' }], strikes });
		expect(again.status).toBe(422);
		expect(again.json.message).toContain('already replaced by 2R1');
	});

	test('an issue waits on its open redlines before review', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		await redline(t, e, nc.id);
		await t.disposition(nc.id);
		const early = await t.call('POST', `/issues/${nc.id}/review`, {});
		expect(early.status).toBe(409);
		expect(early.json.message).toContain('waits on redline 2R1');
		await t.complete(e.id, '2R1.1');
		expect((await t.call('POST', `/issues/${nc.id}/review`, {})).status).toBe(200);
		const i = await t.ok('GET', `/issues/${nc.id}`);
		expect(i.redlineOps[0]).toMatchObject({ label: '2R1', released: true, doneBy: expect.any(String) });
	});

	test('a redline on a work order that has ended holds its issue no longer', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		await t.complete(e.id, '1');
		await redline(t, e, nc.id);
		await t.disposition(nc.id);
		await t.ok('POST', `/executions/${e.id}/close-short`, { reason: 'rework failed', issueId: nc.id });
		expect((await t.ok('GET', `/issues/${nc.id}`)).redlineOps[0]).toMatchObject({ label: '2R1', released: true, open: false });
		expect((await t.call('POST', `/issues/${nc.id}/review`, {})).status).toBe(200);
	});

	test('a disposition signed after the work order ended releases nothing into it', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		await t.complete(e.id, '1');
		await redline(t, e, nc.id);
		await t.ok('POST', `/executions/${e.id}/close-short`, { reason: 'x', issueId: nc.id });
		await t.disposition(nc.id);
		expect((await t.ok('GET', `/executions/${e.id}/redlines`))[0].releasedAt).toBeNull();
		expect((await t.call('POST', `/issues/${nc.id}/review`, {})).status).toBe(200);
	});

	test('deleting an unworked redline writes an audit delete row for each step execution', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		const r = (await redline(t, e, nc.id, [{ title: 'one' }, { title: 'two' }])).json;
		await t.ok('DELETE', `/executions/${e.id}/redlines/${r.id}`);
		const audit = await t.ok('GET', '/audit?entity=step_execution');
		expect(audit.items.filter((i: any) => i.action === 'delete')).toHaveLength(3);
	});

	test('the issue detail lists the redline ops of its execution', async () => {
		const t = await setup();
		const { e, nc } = await withNc(t, ['A', 'B']);
		await redline(t, e, nc.id);
		const issue = await t.ok('GET', `/issues/${nc.id}`);
		expect(issue.redlineOps.map((r: any) => r.label)).toEqual(['2R1']);
		expect(issue.raisedOpOrder).toBe(await t.stepOf(e.id, '2'));
	});
});
