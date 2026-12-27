import { describe, expect, test } from 'bun:test';
import { setup } from '../execution/helpers.ts';

type T = Awaited<ReturnType<typeof setup>>;
const raise = (t: T, body: Record<string, unknown>) => t.call('POST', '/issues', { projectId: t.proj.id, title: 'Scratch', ...body });

describe('the step an advisory issue is raised at', () => {
	test('exists, and belongs to the work order of the issue', async () => {
		const t = await setup();
		const pid = await t.published(['A', 'B']);
		const a = await t.cut(pid);
		const b = await t.cut(pid);
		const unknown = await raise(t, { raisedStepId: 99999 });
		expect(unknown.status).toBe(422);
		expect(unknown.json.message).toContain('not found');
		const elsewhere = await raise(t, { executionId: a.id, raisedStepId: await t.stepOf(b.id, '1') });
		expect(elsewhere.status).toBe(422);
		expect(elsewhere.json.message).toContain('different work order');
	});

	test('supplies the work order, so the step is held once the issue is widened to STEP', async () => {
		const t = await setup();
		const e = await t.cut(await t.published(['A', 'B']));
		const i = await raise(t, { raisedStepId: await t.stepOf(e.id, '1') });
		expect(i.json.executionId).toBe(e.id);
		await t.ok('POST', `/issues/${i.json.id}/containment`, { containment: 'step' });
		expect((await t.complete(e.id, '1')).status).toBe(409);
	});
});

describe('the first work order of an issue', () => {
	test('can be set while the issue is undispositioned, because it only adds a hold', async () => {
		const t = await setup();
		const pid = await t.published(['A', 'B']);
		const e = await t.cut(pid);
		const i = (await raise(t, { issueType: 'non_conformance', containment: 'wo' })).json;
		const put = await t.call('PATCH', `/issues/${i.id}`, { executionId: e.id });
		expect([put.status, put.json.executionId]).toEqual([200, e.id]);
		expect((await t.ok('GET', `/executions/${e.id}/holds`)).held).toBe(true);
		// From here the hold stands: the next move needs the disposition.
		const next = await t.cut(pid);
		expect((await t.call('PATCH', `/issues/${i.id}`, { executionId: next.id })).status).toBe(409);
		expect((await t.call('PATCH', `/issues/${i.id}`, { executionId: null })).status).toBe(409);
	});
});
