/**
 * The API boundary for sequence numbers (see `designators.ts` in shared). Inputs that name a
 * record by its number are turned into the stored form; every output string has stored
 * numbers turned into the display width, except the identifiers that other parties give.
 */
import type { NumberCodec } from '@opal/shared';

/** Input fields whose whole value is a number. Free-text fields are never rewritten. */
const NUMBER_KEYS = new Set([
	'opalNumber',
	'woNumber',
	'issueNumber',
	'riskNumber',
	'reqNumber',
	'templateNumber',
	'internalPn',
	'partNumber'
]);

export function canonicalInput(value: unknown, codec: NumberCodec): unknown {
	if (Array.isArray(value)) return value.map((v) => canonicalInput(v, codec));
	// Only plain objects: an uploaded File and the like pass through as they are.
	if (!value || typeof value !== 'object' || value.constructor !== Object) return value;
	// fromEntries, not out[k] = v: a "__proto__" key from JSON stays a plain field and does
	// not become the prototype of the result.
	return Object.fromEntries(
		Object.entries(value).map(([k, v]) => {
			if (typeof v === 'string' && NUMBER_KEYS.has(k)) return [k, codec.canonical(v)];
			return [k, canonicalInput(v, codec)];
		})
	);
}

/**
 * Output fields whose whole value a person copies from outside: a label, a quotation, a phone. It
 * can look like a stored number (`PO-0012345678`, or `0000123456` under a format of `{sequence}`),
 * and an edit form would save the shorter text.
 */
const TYPED_KEYS = new Set([
	'externalPn',
	'partExternalPn',
	'componentExternalPn',
	'vendorPn',
	'supplierReference',
	'serialNumber',
	'serial',
	'phone'
]);
/** Typed too, but the lot of a built unit is its work order. */
const LOT_KEYS = new Set(['lotNumber', 'fromLot', 'toLot']);
const WORK_ORDER_LOT = /^WO-\d+/;

const asTyped = (key: string, v: unknown) =>
	typeof v === 'string' && (TYPED_KEYS.has(key) || (LOT_KEYS.has(key) && !WORK_ORDER_LOT.test(v)));

export function displayOutput<T>(value: T, codec: NumberCodec): T {
	if (typeof value === 'string') return codec.display(value) as T;
	if (Array.isArray(value)) return value.map((v) => displayOutput(v, codec)) as T;
	if (!value || typeof value !== 'object' || value.constructor !== Object) return value;
	const out: Record<string, unknown> = {};
	// A correction row names its field and holds the two values as `old` and `new`.
	const field = (value as Record<string, unknown>).field;
	const keyOf = (k: string) => (typeof field === 'string' && (k === 'old' || k === 'new') ? field : k);
	for (const [k, v] of Object.entries(value)) out[k] = asTyped(keyOf(k), v) ? v : displayOutput(v, codec);
	return out as T;
}
