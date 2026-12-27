import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { issue } from '../../src/db/schema/index.ts';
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

describe('an issue on a work order is in the project of the work order', () => {
	test('at raise, on a move, and when a boundary gives it its work order', async () => {
		const t = await setup();
		const e = await t.cut(await t.published(['A', 'B']));
		const other = await t.ok('POST', '/projects', { code: 'OTH', name: 'Other' });
		const on = (await raise(t, { executionId: e.id })).json;
		const away = (await raise(t, { projectId: other.id })).json;
		const stepId = await t.stepOf(e.id, '1');
		for (const r of [
			await raise(t, { projectId: other.id, executionId: e.id }),
			await raise(t, { projectId: other.id, raisedStepId: stepId }),
			await t.call('PATCH', `/issues/${on.id}`, { projectId: other.id }),
			await t.call('PATCH', `/issues/${away.id}`, { executionId: e.id }),
			await t.call('POST', `/issues/${away.id}/containment`, { containment: 'step', containmentStepId: stepId })
		]) {
			expect(r.status).toBe(422);
			expect(r.json.message).toContain(`${e.woNumber} is in another project`);
		}
		// Both at once, or off the work order first, are the ways across.
		expect((await t.call('PATCH', `/issues/${away.id}`, { projectId: t.proj.id, executionId: e.id })).status).toBe(200);
		expect((await t.call('PATCH', `/issues/${on.id}`, { executionId: null, projectId: other.id })).status).toBe(200);
	});

	test('an issue in work leaves, and takes the project of the work order when it comes back', async () => {
		const t = await setup();
		const e = await t.cut(await t.published(['A', 'B']));
		const other = await t.ok('POST', '/projects', { code: 'OTH', name: 'Other' });
		const i = (await raise(t, { executionId: e.id })).json;
		const edit = (body: Record<string, unknown>) => t.call('PATCH', `/issues/${i.id}`, body);
		await t.ok('POST', `/issues/${i.id}/start`);

		const refused = await t.call('PATCH', `/executions/${e.id}`, { projectId: other.id });
		expect(refused.status).toBe(409);
		expect(refused.json.message).toContain('take them off the work order first');
		expect((await edit({ executionId: null })).status).toBe(200);
		await t.ok('PATCH', `/executions/${e.id}`, { projectId: other.id });

		// Off a work order the project is part of the frozen observation, and so is the way off.
		expect((await edit({ projectId: other.id })).status).toBe(409);
		// The way back changes the project and nothing else that is frozen.
		expect((await edit({ projectId: other.id, executionId: e.id, title: 'New' })).status).toBe(409);
		const back = await edit({ projectId: other.id, executionId: e.id });
		expect([back.status, back.json.projectId, back.json.executionId]).toEqual([200, other.id, e.id]);
		expect((await edit({ projectId: t.proj.id, executionId: null })).status).toBe(409);
	});

	test('an issue in work with the wrong project can be corrected on the work order', async () => {
		const t = await setup();
		const e = await t.cut(await t.published(['A', 'B']));
		const other = await t.ok('POST', '/projects', { code: 'OTH', name: 'Other' });
		const i = (await raise(t, { executionId: e.id })).json;
		await t.ok('POST', `/issues/${i.id}/start`);
		// A row from before the rule.
		t.db.update(issue).set({ projectId: other.id }).where(eq(issue.id, i.id)).run();
		const fixed = await t.call('PATCH', `/issues/${i.id}`, { projectId: t.proj.id });
		expect([fixed.status, fixed.json.projectId]).toEqual([200, t.proj.id]);
	});

	test('an issue that cannot leave keeps the work order in its project', async () => {
		const t = await setup();
		const pid = await t.published(['A', 'B']);
		const other = await t.ok('POST', '/projects', { code: 'OTH', name: 'Other' });
		const move = (id: number) => t.call('PATCH', `/executions/${id}`, { projectId: other.id });

		const a = await t.cut(pid);
		const atStep = (await raise(t, { raisedStepId: await t.stepOf(a.id, '1') })).json;
		expect((await t.call('PATCH', `/issues/${atStep.id}`, { executionId: null })).status).toBe(409);
		const b = await t.cut(pid);
		await raise(t, { executionId: b.id });
		const struck = (await raise(t, { executionId: b.id })).json;
		await t.ok('POST', `/issues/${struck.id}/void`, { reason: 'Raised twice' });
		expect((await t.call('PATCH', `/issues/${struck.id}`, { executionId: null })).status).toBe(409);

		for (const [wo, i] of [
			[a, atStep],
			[b, struck]
		]) {
			const r = await move(wo.id);
			expect(r.status).toBe(409);
			expect(r.json.message).toContain(`${i.issueNumber} cannot leave this work order`);
		}
	});
});
