import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';

const user: { time_display: 'local' | 'utc' } = { time_display: 'local' };
mock.module('#lib/session.svelte.js', () => ({ session: { user } }));
const { date } = await import('../src/lib/format.ts');

const zone = process.env.TZ;
afterAll(() => {
	if (zone === undefined) delete process.env.TZ;
	else process.env.TZ = zone;
});
beforeEach(() => {
	user.time_display = 'local';
});

describe('the date of a value', () => {
	test('an instant at midnight UTC shows the day of the chosen zone', () => {
		process.env.TZ = 'America/Los_Angeles';
		expect(date('2027-07-16T00:00:00.000Z')).toBe('2027-07-15');
		expect(date('2027-07-16T00:00:00Z')).toBe('2027-07-15');
		expect(date('2027-07-16T00:01:00.000Z')).toBe('2027-07-15');
		process.env.TZ = 'Pacific/Auckland';
		expect(date('2027-07-15T20:00:00.000Z')).toBe('2027-07-16');
	});

	test('a person who picks UTC sees the UTC day', () => {
		process.env.TZ = 'America/Los_Angeles';
		user.time_display = 'utc';
		expect(date('2027-07-16T00:00:00.000Z')).toBe('2027-07-16');
	});

	test('a calendar date does not move with the zone', () => {
		for (const tz of ['America/Los_Angeles', 'Pacific/Auckland']) {
			process.env.TZ = tz;
			expect(date('2026-11-03')).toBe('2026-11-03');
		}
	});
});
