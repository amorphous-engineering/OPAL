import { describe, expect, mock, test } from 'bun:test';

// The sanitizer needs a DOM and the part lookup needs the server. Neither decides what is tested here.
mock.module('dompurify', () => ({
	default: { addHook: () => {}, sanitize: (html: string) => html }
}));
mock.module('#lib/partLinks.svelte.js', () => ({ numbersIn: () => [] }));

const { markdown } = await import('../src/lib/markdown.ts');

describe('record text that the markdown parser cannot handle', () => {
	const deep = '>'.repeat(40_000);

	test('text nested too deep to parse shows as typed, and does not throw', () => {
		const html = markdown(`${deep}<b>a</b>\nlast line`);
		expect(html).not.toContain('<b>');
		expect(html).toEndWith('&#60;b&#62;a&#60;/b&#62;<br>last line</p>');
	});

	test('the text after it still renders as markdown', () => {
		markdown(deep);
		expect(markdown('Torque to **5 Nm**.')).toBe('<p>Torque to <strong>5 Nm</strong>.</p>\n');
	});
});

describe('the time to parse a text is bounded', () => {
	const asTyped = '**not bold**';

	test('a text over the budget shows as typed', () => {
		for (const slow of [
			'*a '.repeat(5_000),
			'snake_'.repeat(2_500),
			`${'a'.repeat(15_000)}@`,
			`a${' '.repeat(15_000)}b`,
			`${'- '.repeat(5_000)}a`
		]) {
			expect(markdown(`${slow}\n\n${asTyped}`)).toEndWith(`${asTyped}</p>`);
		}
	}, 30_000);

	test('a long text of normal paragraphs, lists and tables renders', () => {
		const part = [
			'Torque the **six bolts** on `SPX-F-0132` to *5 Nm*, see [the drawing](/parts/7).',
			'- [ ] clean the_mating_face\n- [ ] apply ~~grease~~ **oil**\n  - from the can',
			'| Bolt | Torque |\n|---|---|\n| **M4** | 3 Nm |'
		].join('\n\n');
		const html = markdown(Array(320).fill(part).join('\n\n'));
		expect(part.length * 320).toBeGreaterThan(64_000);
		expect(html.split('<strong>six bolts</strong>')).toHaveLength(321);
	});

	test('one paragraph of 4,000 characters renders, with marks in every word', () => {
		expect(markdown('**a** '.repeat(666)).split('<strong>')).toHaveLength(667);
	});

	test('one slow text does not use the budget of the next one', () => {
		markdown('*a '.repeat(5_000));
		expect(markdown('**b**')).toBe('<p><strong>b</strong></p>\n');
	});
});
