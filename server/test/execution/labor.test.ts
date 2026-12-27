import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { signoff, stepExecution, workInterval } from '../../src/db/schema/index.ts';
import { setup } from './helpers.ts';

/** Move every open clock-in back by `seconds`, as if it started earlier. */
function backdate(t: Awaited<ReturnType<typeof setup>>, seconds: number) {
	for (const r of t.db.select().from(workInterval).all()) {
		if (r.endedAt) continue;
		const startedAt = new Date(Date.parse(r.startedAt) - seconds * 1000).toISOString();
		t.db.update(workInterval).set({ startedAt }).where(eq(workInterval.id, r.id)).run();
	}
}

async function started(t: Awaited<ReturnType<typeof setup>>) {
	const e = await t.cut(await t.published(['A', 'B']));
	return { e, a: await t.stepOf(e.id, '1'), b: await t.stepOf(e.id, '2') };
}

describe('time worked on an OP', () => {
	test('a claim clocks in; the open clock-in shows its start and no counted time', async () => {
		const t = await setup();
		const { e, a } = await started(t);
		await t.ok('POST', `/executions/${e.id}/focus`, { stepId: a });
		const [row] = (await t.doc(e.id)).labor;
		expect(row).toMatchObject({ opId: a, seconds: 0 });
		expect(row.since).toBeTruthy();
	});

	test('clocking out counts the time from clock-in to clock-out', async () => {
		const t = await setup();
		const { e, a } = await started(t);
		await t.ok('POST', `/executions/${e.id}/focus`, { stepId: a });
		backdate(t, 3600);
		await t.ok('DELETE', `/executions/${e.id}/focus`);
		const [row] = (await t.doc(e.id)).labor;
		expect(row.since).toBeNull();
		expect(row.seconds).toBeGreaterThanOrEqual(3600);
		expect(row.seconds).toBeLessThan(3610);
	});

	test('claiming another OP ends the first clock-in; claiming the same OP again does not', async () => {
		const t = await setup();
		const { e, a, b } = await started(t);
		await t.ok('POST', `/executions/${e.id}/focus`, { stepId: a });
		await t.ok('POST', `/executions/${e.id}/focus`, { stepId: a });
		expect(t.db.select().from(workInterval).all()).toHaveLength(1);
		backdate(t, 600);
		await t.ok('POST', `/executions/${e.id}/focus`, { stepId: b });
		const labor = (await t.doc(e.id)).labor;
		expect(labor.find((r: any) => r.opId === a)).toMatchObject({ since: null });
		expect(labor.find((r: any) => r.opId === a).seconds).toBeGreaterThanOrEqual(600);
		expect(labor.find((r: any) => r.opId === b).since).toBeTruthy();
	});

	test('a finished OP ends an open clock-in at its finish time', async () => {
		const t = await setup();
		const { e, a } = await started(t);
		await t.ok('POST', `/executions/${e.id}/focus`, { stepId: a });
		backdate(t, 7200);
		expect((await t.complete(e.id, '1')).status).toBe(200);
		const [row] = (await t.doc(e.id)).labor;
		expect(row.since).toBeNull();
		expect(row.seconds).toBeGreaterThanOrEqual(7200);
		expect(row.seconds).toBeLessThan(7210);
	});

	test('an inspection counts to the signature, and a forgotten clock-out still ends with the work', async () => {
		const t = await setup();
		const p = await t.proc('Inspect');
		await t.step(p.id, 'Torque', { signoffs: [{ label: 'Tech', role: null }, { label: 'QA', role: null }] });
		await t.step(p.id, 'After');
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		const e = await t.cut(p.id);
		const a = await t.stepOf(e.id, '1');
		const seconds = async (name: string) => (await t.doc(e.id)).labor.find((r: any) => r.name === name).seconds;
		const clockIn = (as?: typeof t.benActor) => t.call('POST', `/executions/${e.id}/focus`, { stepId: a }, as);

		// Cat clocks in with the work, half an hour before it is done, and never clocks out.
		await clockIn(t.catActor);
		backdate(t, 9000);
		expect((await t.complete(e.id, '1')).json.step.status).toBe('awaiting_signoff');
		t.db
			.update(stepExecution)
			.set({ completedAt: new Date(Date.now() - 7200_000).toISOString() })
			.where(eq(stepExecution.id, a))
			.run();
		// Ben comes an hour after that to inspect, and signs an hour later.
		await clockIn(t.benActor);
		const ben = t.db.select().from(workInterval).where(eq(workInterval.userId, t.ben.id)).get()!;
		t.db
			.update(workInterval)
			.set({ startedAt: new Date(Date.now() - 3600_000).toISOString() })
			.where(eq(workInterval.id, ben.id))
			.run();
		expect((await t.sign(e.id, '1', 1, {}, t.benActor)).json.step.status).toBe('completed');

		for (const clockedOut of [false, true]) {
			if (clockedOut) for (const who of [t.benActor, t.catActor]) await t.call('DELETE', `/executions/${e.id}/focus`, undefined, who);
			expect(await seconds('BEN')).toBeGreaterThanOrEqual(3600);
			expect(await seconds('BEN')).toBeLessThan(3610);
			expect(await seconds('CAT')).toBeGreaterThanOrEqual(1800);
			expect(await seconds('CAT')).toBeLessThan(1810);
		}
	});

	test('an inspector who forgets to clock out stops at their own signature, not at the last one', async () => {
		const t = await setup();
		const p = await t.proc('Inspect');
		const slots = ['Tech', 'QA', 'Lead'].map((label) => ({ label, role: null }));
		await t.step(p.id, 'Torque', { signoffs: slots });
		await t.step(p.id, 'After');
		await t.ok('POST', `/procedures/${p.id}/publish`, {});
		const e = await t.cut(p.id);
		const a = await t.stepOf(e.id, '1');
		const hoursAgo = (n: number) => new Date(Date.now() - n * 3600_000).toISOString();
		await t.complete(e.id, '1');
		await t.call('POST', `/executions/${e.id}/focus`, { stepId: a }, t.benActor);
		expect((await t.sign(e.id, '1', 1, {}, t.benActor)).status).toBe(200);
		// Done 26 hours ago, inspected from 25 to 24 hours ago, and the lead signs now.
		t.db.update(stepExecution).set({ completedAt: hoursAgo(26) }).where(eq(stepExecution.id, a)).run();
		t.db.update(workInterval).set({ startedAt: hoursAgo(25) }).run();
		t.db.update(signoff).set({ signedAt: hoursAgo(24) }).where(eq(signoff.slot, 1)).run();
		expect((await t.sign(e.id, '1', 2, {}, t.catActor)).json.step.status).toBe('completed');
		const [row] = (await t.doc(e.id)).labor;
		expect(row.seconds).toBeGreaterThanOrEqual(3590);
		expect(row.seconds).toBeLessThan(3610);
	});

	test('each person on an OP has a row, in the document and the state poll', async () => {
		const t = await setup();
		const { e, a } = await started(t);
		await t.ok('POST', `/executions/${e.id}/focus`, { stepId: a });
		await t.call('POST', `/executions/${e.id}/focus`, { stepId: a }, t.benActor);
		expect((await t.doc(e.id)).labor.map((r: any) => r.userId).sort()).toHaveLength(2);
		const state = await t.ok('GET', `/executions/${e.id}/state`);
		expect(state.labor.map((r: any) => r.name)).toContain('BEN');
	});
});
