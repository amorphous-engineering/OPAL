/**
 * Sequence numbers (OPAL-, WO-, IT-, RISK-, REQ-, T-, PO- and part numbers) are stored with a
 * fixed 10-digit sequence and shown with the organization's `sequenceDigits`. Changing the
 * setting changes every number on screen, in links and in exports, and no stored row moves.
 *
 * The 10-digit form never reaches a person: the server rewrites it at the API boundary. Any
 * other width a person types (WO-4, WO-0004, WO-00004) means the same record.
 */
export const DESIGNATOR_PREFIXES = ['OPAL', 'WO', 'IT', 'RISK', 'REQ', 'T', 'PO'] as const;
export type DesignatorPrefix = (typeof DESIGNATOR_PREFIXES)[number];

export const STORED_DIGITS = 10;

const ALT = DESIGNATOR_PREFIXES.join('|');
const TEN_DIGITS = new RegExp(`\\d{${STORED_DIGITS}}`);
const ANY_WIDTH = new RegExp(`^(${ALT})-(\\d{1,${STORED_DIGITS}})$`, 'i');
// Word-bounded so a stored number inside generated text (a notification, a CSV) is found too.
const STORED_IN_TEXT = new RegExp(`(?<![\\w-])(${ALT})-(\\d{${STORED_DIGITS}})(?![\\w])`, 'g');

const pad = (n: number | string, width: number) => String(n).padStart(width, '0');
/** Zero-pad to `width`; a longer number is never cut. */
export const showSequence = (digits: string, width: number) => pad(Number(digits), width);

/** The stored form of a new number: `WO-0000000042`. */
export function storeDesignator(prefix: DesignatorPrefix, sequence: number): string {
	return `${prefix}-${pad(sequence, STORED_DIGITS)}`;
}

/** An import marks a later record that shared a number: `WO-0042-DUP2`. It reads and resolves as the number it repeats, at any width. */
const DUPLICATE_MARK = /-DUP\d+$/;
const splitMark = (value: string): [base: string, mark: string] => {
	const m = DUPLICATE_MARK.exec(value);
	return m ? [value.slice(0, m.index), m[0]] : [value, ''];
};

/** Any width of a designator to its stored form. Other text comes back unchanged. */
export function canonicalDesignator(value: string): string {
	const [base, mark] = splitMark(value.trim());
	const m = ANY_WIDTH.exec(base);
	return m ? `${m[1]!.toUpperCase()}-${pad(Number(m[2]), STORED_DIGITS)}${mark}` : value;
}

/** Part number scheme, as the settings describe it. */
export interface PartNumberScheme {
	prefix: string;
	separator: string;
	format: string;
	tiers: { level: number; code: string; name: string }[];
}

/** Without organization settings, part numbers are PN-{tier}-{sequence}. */
export const FALLBACK_SCHEME: PartNumberScheme = {
	prefix: 'PN',
	separator: '-',
	format: '{prefix}{sep}{tier_level}{sep}{sequence}',
	tiers: []
};

/** A variant code is always three digits, whatever `sequenceDigits` says: 001 to 999. */
export const VARIANT_DIGITS = 3;
export const MAX_VARIANT = 999;
export const showVariant = (code: number) => pad(code, VARIANT_DIGITS);

/**
 * A format split at its variant suffix. With variants on the format ends in a joiner (the
 * separator, or literal punctuation) and `{variant}`; `base` is the rest. Without `{variant}`
 * the whole format is the base and the joiner is `{sep}`, so a number with a suffix still
 * reads after an admin turns variants off.
 */
export function variantFormat(format: string): { base: string; joiner: string; variants: boolean } {
	const at = format.lastIndexOf('{variant}');
	if (at < 0 || at + '{variant}'.length !== format.length) return { base: format, joiner: '{sep}', variants: false };
	const head = format.slice(0, at);
	const joiner = /(?:\{sep\}|[^\w{}])*$/.exec(head)![0];
	return { base: head.slice(0, head.length - joiner.length), joiner, variants: true };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The base format around `{sequence}` as two regex sources, and the joiner before a variant
 * code. Null when the format has no sequence.
 */
function schemeParts(s: PartNumberScheme, joiners: string[]): { before: string; after: string; joiner: string | null } | null {
	const alt = (xs: string[]) => (xs.length ? `(?:${xs.map(esc).join('|')})` : '(?!)');
	const token: Record<string, string> = {
		prefix: esc(s.prefix),
		sep: esc(s.separator),
		tier_code: alt(s.tiers.map((t) => t.code).filter(Boolean)),
		tier_name: alt(s.tiers.map((t) => t.name).filter(Boolean)),
		tier_level: s.tiers.length ? alt(s.tiers.map((t) => String(t.level))) : '\\d+'
	};
	const src = (part: string) =>
		part
			.split(/(\{\w+\})/)
			.map((chunk) => {
				const m = /^\{(\w+)\}$/.exec(chunk);
				return m ? (token[m[1]!] ?? esc(chunk)) : esc(chunk);
			})
			.join('');
	const { base } = variantFormat(s.format);
	const at = base.indexOf('{sequence}');
	if (at < 0) return null;
	// An empty joiner would make the variant code run into the sequence digits.
	const j = variantJoinerOf(s);
	return {
		before: src(base.slice(0, at)),
		after: src(base.slice(at + '{sequence}'.length)),
		joiner: j ? esc(j) : joiners.length ? alt(joiners) : null
	};
}

/** Rewrites numbers between their stored form and the form a person sees. */
export interface NumberCodec {
	width: number;
	/** Every stored number in `text` (a whole value or inside prose) at the display width. */
	display(text: string): string;
	/** A number a person typed, at any width, to its stored form. Other text is unchanged. */
	canonical(value: string): string;
	/**
	 * A search string: a whole or partial number becomes the text the stored form contains.
	 * `WO-00` at width 4 finds WO-0000000001 to WO-0000000099. A base part number finds every
	 * variant of it, and `F-1-00` finds variants 001 to 009 of F-0001.
	 */
	search(q: string): string;
	/**
	 * A stored part number split into its base (up to and including the sequence) and its
	 * variant code. A number without a suffix has `variant: null`. `joiner` goes before a new
	 * variant code of that base; it is empty when the scheme has none. Null outside the scheme.
	 */
	split(stored: string): { base: string; variant: string | null; joiner: string } | null;
	/**
	 * Part numbers written in prose, in order: each as written and in its stored form. The sequence
	 * must be written at the display width or longer, so a short run like `3-4` under a format with
	 * no prefix is not taken for a part. A number that runs on into a word (`F-0132A`,
	 * `F-0132-02`) is not one either.
	 */
	find(text: string): { text: string; stored: string }[];
}

/**
 * `former`: earlier schemes that still have numbers on record. A stored number never changes, so
 * it reads by the scheme that made it. The current scheme goes first.
 */
export function numberCodec(width: number, scheme: PartNumberScheme = FALLBACK_SCHEME, former: PartNumberScheme[] = []): NumberCodec {
	const schemes = [scheme, ...former];
	const joiners = [...new Set(schemes.map(variantJoinerOf).filter(Boolean))];
	const all = schemes.map((s) => schemeCodec(width, s, former.length ? joiners : []));
	const strip = ({ text, stored }: Found) => ({ text, stored });
	const display = (text: string) => {
		// Every stored number contains a 10-digit sequence; strings without one need no regex pass.
		if (text.length < STORED_DIGITS || !TEN_DIGITS.test(text)) return text;
		return all.reduce((out, c) => c.display(out), text);
	};
	const split = (stored: string) => {
		for (const c of all) {
			const hit = c.split(stored);
			if (hit) return hit;
		}
		return null;
	};
	// Two schemes can read one text (`0001-1` is variant 1, or tier 1). The reading that shows as
	// the text itself is the one a person copied; else the current scheme wins.
	const pick = (text: string, read: (c: SchemeCodec) => string) => {
		const readings = all.map(read).filter((out) => out !== text);
		return readings.find((out) => display(out) === text) ?? readings[0] ?? text;
	};
	return {
		width,
		display,
		canonical(value) {
			// A stored number is canonical, whatever another scheme makes of its text.
			const v = value.trim();
			if (split(splitMark(v)[0])) return v;
			return pick(value, (c) => c.canonical(value));
		},
		search: (q) => pick(q, (c) => c.search(q)),
		split,
		find(text) {
			const hits = all.flatMap((c) => c.find(text));
			// `0001` inside `SPX.F.0001` is a part of that number, not a number of its own.
			const inside = (a: Found, b: Found) =>
				b.text.length > a.text.length && b.at <= a.at && a.at + a.text.length <= b.at + b.text.length;
			return hits
				.filter((a) => !hits.some((b) => inside(a, b)))
				.sort((a, b) => a.at - b.at)
				.map(strip);
		}
	};
}

/** What goes before a variant code under this scheme (`-` of `F-1337-002`), rendered. */
export const variantJoinerOf = (s: PartNumberScheme): string => variantFormat(s.format).joiner.replaceAll('{sep}', s.separator);

type Found = { text: string; stored: string; at: number };
type SchemeCodec = Omit<NumberCodec, 'find'> & { find(text: string): Found[] };

/** `joiners`: what a variant code can follow when the scheme itself has no joiner. */
function schemeCodec(width: number, scheme: PartNumberScheme, joiners: string[]): SchemeCodec {
	const parts = schemeParts(scheme, joiners);
	const suffix = (digits: string) => (parts?.joiner ? `(?:(${parts.joiner})(\\d${digits}))?` : '()()');
	const pnStored = parts
		? new RegExp(
				`(?<![\\w-])(${parts.before})(\\d{${STORED_DIGITS}})(${parts.after})${suffix(`{${VARIANT_DIGITS}}`)}(?![\\w])`,
				'g'
			)
		: null;
	const pnSplit = parts
		? new RegExp(`^(${parts.before}\\d{${STORED_DIGITS}}${parts.after})${suffix(`{${VARIANT_DIGITS}}`)}$`)
		: null;
	const pnAny = parts
		? new RegExp(`^(${parts.before})(\\d{1,${STORED_DIGITS}})(${parts.after})${suffix(`{1,${VARIANT_DIGITS}}`)}$`)
		: null;
	// A sequence that a joiner ends is whole; the variant code after it may be partial.
	const pnVariantPartial = parts?.joiner
		? new RegExp(`^(${parts.before})(\\d{1,${STORED_DIGITS}})(${parts.after})(${parts.joiner})(\\d{0,${VARIANT_DIGITS}})$`)
		: null;
	const pnPartial = parts ? new RegExp(`^(${parts.before})(\\d{1,${STORED_DIGITS}})$`) : null;
	// Not after a word or hyphen, and not followed by a word, directly or across a separator.
	const runsOn = [esc(scheme.separator), parts?.joiner ?? ''].filter(Boolean).map((t) => `|(?:${t})\\w`).join('');
	const pnInText = parts
		? new RegExp(
				`(?<![\\w-])(${parts.before})(\\d{${width},${STORED_DIGITS}})(${parts.after})${suffix(`{${VARIANT_DIGITS}}`)}(?!\\w${runsOn})`,
				'g'
			)
		: null;
	const desigPartial = new RegExp(`^(${ALT})-(\\d{1,${STORED_DIGITS}})$`, 'i');
	// Fewer digits than the width with a leading zero is the start of a shown number (WO-00 at
	// width 4 is WO-0001 to WO-0099). Anything else is a whole number (WO-4, WO-0004, WO-00004).
	const lead = (digits: string) =>
		digits.length < width && digits.startsWith('0')
			? '0'.repeat(STORED_DIGITS - width) + digits
			: pad(Number(digits), STORED_DIGITS);
	const full = (digits: string) => pad(Number(digits), STORED_DIGITS);
	// The same rule for a variant code: `-00` is the start of 001 to 009, `-2` is 002.
	const leadVariant = (digits: string) =>
		digits === '' || (digits.length < VARIANT_DIGITS && digits.startsWith('0')) ? digits : pad(Number(digits), VARIANT_DIGITS);
	const code = (j: string | undefined, v: string | undefined) => (j && v ? j + pad(Number(v), VARIANT_DIGITS) : '');
	const canonical = (value: string): string => {
		const v = value.trim();
		const d = canonicalDesignator(v);
		if (d !== v) return d;
		const [base, mark] = splitMark(v);
		const m = pnAny?.exec(base);
		return m ? m[1]! + full(m[2]!) + m[3]! + code(m[4], m[5]) + mark : value;
	};

	return {
		width,
		display(text) {
			let out = text.replace(STORED_IN_TEXT, (_m, p: string, d: string) => `${p}-${showSequence(d, width)}`);
			if (pnStored) {
				out = out.replace(
					pnStored,
					(_m, b: string, d: string, a: string, j?: string, v?: string) => b + showSequence(d, width) + a + (j && v ? j + v : '')
				);
			}
			return out;
		},
		canonical,
		search(q) {
			const v = q.trim();
			if (DUPLICATE_MARK.test(v)) return canonical(v);
			const d = desigPartial.exec(v);
			if (d) return `${d[1]!.toUpperCase()}-${lead(d[2]!)}`;
			const pv = pnVariantPartial?.exec(v);
			if (pv) return pv[1]! + full(pv[2]!) + pv[3]! + pv[4]! + leadVariant(pv[5]!);
			const whole = pnAny?.exec(v);
			if (whole) return whole[1]! + lead(whole[2]!) + whole[3]!;
			const p = pnPartial?.exec(v);
			if (p) return p[1]! + lead(p[2]!);
			return q;
		},
		split(stored) {
			const m = pnSplit?.exec(stored);
			return m ? { base: m[1]!, variant: m[3] || null, joiner: m[2] || variantJoinerOf(scheme) || (joiners[0] ?? '') } : null;
		},
		find(text) {
			if (!pnInText) return [];
			return [...text.matchAll(pnInText)].map((m) => ({
				at: m.index,
				text: m[0],
				stored: m[1]! + full(m[2]!) + m[3]! + code(m[4], m[5])
			}));
		}
	};
}
