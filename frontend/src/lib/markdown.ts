/**
 * Markdown → sanitized HTML for authored content (step instructions, issue
 * descriptions, notes). Always sanitize: content is user-authored.
 *   <div class="prose-opal">{@html markdown(text)}</div>
 *
 * Text here is written by one person and read by another, so it may format but not impersonate the
 * app: no forms, no styles or app classes that could cover the page, nothing fetched from another host.
 * Changes to the sanitized result go in the hooks. Editing the HTML string afterwards can undo the
 * sanitizer (a replacement can break out of an attribute value).
 */
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { numbersIn } from '#lib/partLinks.svelte.js';
import { partNumberLinks } from '#lib/partNumberLinks.js';

marked.setOptions({ gfm: true, breaks: true });

// Part numbers that name a part link to it. The link is made here, before the sanitizer sees it.
const partLinks = partNumberLinks();
marked.use({ extensions: [partLinks.extension] });

// The parser reads the rest of a paragraph again at each mark, so its time grows with the square of a
// paragraph full of them. The hooks run first in the parser's loops and count what is left to read.
// A text over the budget may still be quick, so it also gets a second. The clock alone would let a
// busy computer cut a short text.
const PARSE_BUDGET = 10_000_000;
const PARSE_MS = 1000;
let spent = 0;
let deadline = 0;
function spend(cost: number): false {
	spent += cost;
	if (spent > PARSE_BUDGET && performance.now() > deadline)
		throw new RangeError('The markdown takes too long to parse');
	return false; // the parser's own rule runs
}
marked.use({
	tokenizer: {
		escape: (src) => spend(src.length),
		// Each level of a quote parses its lines again.
		blockquote: (src) => spend(src.trimStart()[0] === '>' ? 10 * src.length : 0),
		// A block inside a list item. Each one costs several passes over the rest of the item.
		space(src) {
			return spend(this.lexer.state.top ? 0 : 10 * src.length);
		}
	}
});

const FORBID_TAGS = [
	// Inputs and controls. A GFM task list's checkbox is the exception; see tidy().
	'form',
	'button',
	'select',
	'option',
	'optgroup',
	'textarea',
	'datalist',
	'fieldset',
	'legend',
	'label',
	// A global style sheet, and elements that load from a URL on their own.
	'style',
	'audio',
	'video',
	'source',
	'track',
	'picture',
	'map',
	'area'
];
const FORBID_ATTR = [
	'style',
	'id',
	'name',
	'for',
	'tabindex',
	'accesskey',
	'action',
	'formaction',
	'method',
	'enctype',
	'autocomplete',
	'srcset',
	'sizes',
	'usemap',
	'ismap',
	'background',
	'poster',
	'ping',
	'target'
];

/** An image from another host becomes a link to it: opening the page must not call that host. */
function tidyImage(img: Element): void {
	const src = img.getAttribute('src');
	if (!src || src.startsWith('data:image/')) return void img.setAttribute('loading', 'lazy');
	let url: URL;
	try {
		url = new URL(src, window.location.href);
	} catch {
		return void img.remove();
	}
	if (url.origin === window.location.origin) return void img.setAttribute('loading', 'lazy');
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return void img.remove();
	const link = img.ownerDocument.createElement('a');
	link.setAttribute('href', url.href);
	link.textContent = img.getAttribute('alt') || url.href;
	img.replaceWith(link);
}

function tidy(node: Element): void {
	if (!node.tagName) return;
	if (node.tagName === 'IMG') return tidyImage(node);
	// App classes can position an element over the page. Only a code block's language stays.
	const cls = node.getAttribute('class');
	if (cls && !(node.tagName === 'CODE' && /^language-[\w-]+$/.test(cls)))
		node.removeAttribute('class');
	if (node.tagName === 'A' && node.getAttribute('href'))
		node.setAttribute('rel', 'noopener noreferrer');
	if (node.tagName === 'INPUT') {
		if (node.getAttribute('type') === 'checkbox') node.setAttribute('disabled', '');
		else node.remove();
	}
}

/** Text the parser cannot handle still reads: as it was typed, with its line breaks. */
function plain(source: string): string {
	const escaped = source.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
	return `<p>${escaped.replace(/\r\n?|\n/g, '<br>')}</p>`;
}

let hooked = false;

export function markdown(source: string | null | undefined): string {
	if (!source) return '';
	if (!hooked) {
		DOMPurify.addHook('afterSanitizeAttributes', tidy);
		hooked = true;
	}
	const numbers = numbersIn(source);
	let html: string;
	// A long run of spaces is quadratic inside one rule of the parser, where no hook can count.
	spent = Math.max(0, ...(source.match(/ {1000,}/g) ?? []).map((run) => run.length)) ** 2;
	deadline = spent > PARSE_BUDGET ? 0 : performance.now() + PARSE_MS;
	try {
		html = partLinks.using(numbers, () => marked.parse(source, { async: false }) as string);
	} catch {
		// Deep nesting overflows the parser's stack. A comment or a note cannot be deleted, so a throw
		// here would close its record's page for good.
		html = plain(source);
	}
	return DOMPurify.sanitize(html, {
		USE_PROFILES: { html: true },
		FORBID_TAGS,
		FORBID_ATTR,
		ALLOW_DATA_ATTR: false
	});
}
