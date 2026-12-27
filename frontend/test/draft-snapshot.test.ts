// A template that was never published reads through the same page as a published version.
import { expect, test } from 'bun:test';
import type { ProcedureStep } from '@opal/shared';
import { draftAsSnapshot } from '../src/lib/components/procedures/types.ts';

const step = (over: Partial<ProcedureStep>) =>
	({ id: 1, number: '1', title: 'Do', images: [], kit: [], units: [], ...over }) as ProcedureStep;

test('a draft opened for reading shows the role mark of each step', () => {
	const performer = { name: 'Quality', code: 'QU', color: 'blue' } as ProcedureStep['performer'];
	const { steps } = draftAsSnapshot([step({ performer }), step({ id: 2, performer: null })]);
	expect(steps[0]!.performer).toEqual(performer!);
	expect('performer' in steps[1]!).toBe(false);
});
