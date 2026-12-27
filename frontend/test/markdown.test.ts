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
