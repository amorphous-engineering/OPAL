/**
 * Value formatting. ISO 8601 everywhere (CLAUDE.md rule 3); relative age only
 * in dense index rows, always with the full timestamp as its title.
 */

import { formatQty, parseQty, type Qty } from '@opal/shared';
import { session } from '#lib/session.svelte.js';

export function toDate(value: string | Date | null | undefined): Date | null {
	if (!value) return null;
	// Naive server timestamps are UTC.
	const d =
		value instanceof Date
			? value
			: new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
	return Number.isNaN(d.getTime()) ? null : d;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * How times display: the signed-in user's `timeDisplay` choice (storage is always UTC).
 * Reads the session, so anything that formats inside a template follows a change at once.
 */
export function timeMode(): 'local' | 'utc' {
	return session.user?.time_display === 'utc' ? 'utc' : 'local';
}

const zoneFormatter = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' });
const zoneByOffset = new Map<number, string>();

/** The browser's short zone name (EDT, CET, GMT+2), or UTC. */
export function zoneLabel(at: Date = new Date()): string {
	if (timeMode() === 'utc') return 'UTC';
	const offset = at.getTimezoneOffset();
	const cached = zoneByOffset.get(offset);
	if (cached !== undefined) return cached;
	const part = zoneFormatter.formatToParts(at).find((p) => p.type === 'timeZoneName');
	const label = part?.value ?? 'local';
	zoneByOffset.set(offset, label);
	return label;
}

/** Calendar and clock fields of an instant in the chosen zone. */
function fields(d: Date) {
	const u = timeMode() === 'utc';
	return {
		y: u ? d.getUTCFullYear() : d.getFullYear(),
		mo: pad((u ? d.getUTCMonth() : d.getMonth()) + 1),
		d: pad(u ? d.getUTCDate() : d.getDate()),
		h: pad(u ? d.getUTCHours() : d.getHours()),
		mi: pad(u ? d.getUTCMinutes() : d.getMinutes()),
		s: pad(u ? d.getUTCSeconds() : d.getSeconds())
	};
}

/** 2026-10-22 14:05 (local zone) or 2026-10-22 14:05Z (UTC). */
export function datetime(value: string | Date | null | undefined): string {
	const d = toDate(value);
	if (!d) return '—';
	const f = fields(d);
	return `${f.y}-${f.mo}-${f.d} ${f.h}:${f.mi}${timeMode() === 'utc' ? 'Z' : ''}`;
}

/** For a dense row: 14:05 today, 2026-10-22 14:05 on any other day. The tooltip carries the full time. */
export function dayTime(value: string | Date | null | undefined): string {
	const d = toDate(value);
	if (!d) return '—';
	const f = fields(d);
	const n = fields(new Date());
	const zone = timeMode() === 'utc' ? 'Z' : '';
	if (f.y === n.y && f.mo === n.mo && f.d === n.d) return `${f.h}:${f.mi}${zone}`;
	return `${f.y}-${f.mo}-${f.d} ${f.h}:${f.mi}${zone}`;
}

/** A person as a step row shows them: Build Lead is BL, Ana is AN. */
export function initials(name: string | null | undefined): string {
	const parts = (name ?? '').split(/\s+/).filter(Boolean);
	if (!parts.length) return '?';
	if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
	return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** To the second, with the zone named: 2026-10-22 14:05:09Z or 2026-10-22 14:05:09 EDT. */
export function datetimeSec(value: string | Date | null | undefined): string {
	const d = toDate(value);
	if (!d) return '—';
	const f = fields(d);
	const tail = timeMode() === 'utc' ? 'Z' : ` ${zoneLabel(d)}`;
	return `${f.y}-${f.mo}-${f.d} ${f.h}:${f.mi}:${f.s}${tail}`;
}

/** The status bar clock: seconds, no zone (the bar labels the zone). */
export function clock(now: Date): string {
	const f = fields(now);
	return `${f.y}-${f.mo}-${f.d} ${f.h}:${f.mi}:${f.s}`;
}

/**
 * 2026-10-22 (date-only values are rendered as given, never shifted by timezone). A timestamp is
 * always an instant, so a caller that stores a calendar date as one passes only its date part.
 */
export function date(value: string | Date | null | undefined): string {
	if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
	const d = toDate(value);
	if (!d) return '—';
	const f = fields(d);
	return `${f.y}-${f.mo}-${f.d}`;
}

/** Full ISO 8601 in UTC, for tooltips. */
export function iso(value: string | Date | null | undefined): string {
	const d = toDate(value);
	return d ? d.toISOString() : '';
}

/** Tooltip: the UTC ISO value, plus the same instant in the local zone when that is the choice. */
export function tip(value: string | Date | null | undefined): string {
	const d = toDate(value);
	if (!d) return '';
	return timeMode() === 'utc' ? iso(d) : `${iso(d)}\n${datetimeSec(d)}`;
}

/** The value of an <input type="datetime-local"> for an instant, in the chosen zone. */
export function toInput(value: string | Date | null | undefined): string {
	const d = toDate(value);
	if (!d) return '';
	const f = fields(d);
	return `${f.y}-${f.mo}-${f.d}T${f.h}:${f.mi}`;
}

/** The UTC ISO instant for a datetime-local value typed in the chosen zone. */
export function fromInput(value: string): string | undefined {
	const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
	if (!m) return undefined;
	const [y, mo, d, h, mi] = m.slice(1).map(Number);
	// Set the year on its own: the Date constructors read a year below 100 as 19xx.
	const at = new Date(0);
	if (timeMode() === 'utc') {
		at.setUTCFullYear(y, mo - 1, d);
		at.setUTCHours(h, mi, 0, 0);
	} else {
		at.setFullYear(y, mo - 1, d);
		at.setHours(h, mi, 0, 0);
	}
	return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/** The UTC instant at which a YYYY-MM-DD day starts in the chosen zone (plusDays shifts it). */
export function dayStart(day: string, plusDays = 0): string | undefined {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
	if (!m) return undefined;
	const [y, mo, d] = [+m[1], +m[2], +m[3]];
	return (
		timeMode() === 'utc'
			? new Date(Date.UTC(y, mo - 1, d + plusDays))
			: new Date(y, mo - 1, d + plusDays)
	).toISOString();
}

/** Compact age for dense rows: 45s, 12m, 3h, 5d, 7w, 2y. */
export function age(value: string | Date | null | undefined, now = Date.now()): string {
	const d = toDate(value);
	if (!d) return '—';
	const s = Math.max(0, Math.round((now - d.getTime()) / 1000));
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m`;
	if (s < 86400) return `${Math.floor(s / 3600)}h`;
	if (s < 86400 * 14) return `${Math.floor(s / 86400)}d`;
	if (s < 86400 * 365) return `${Math.floor(s / (86400 * 7))}w`;
	return `${Math.floor(s / (86400 * 365))}y`;
}

/** Quantities: trim trailing zeros from server decimals (1.5000 → 1.5). */
export function qty(value: number | string | null | undefined, uom?: string | null): string {
	if (value === null || value === undefined || value === '') return '—';
	const n = typeof value === 'number' ? value : Number(value);
	if (Number.isNaN(n)) return String(value);
	const s = Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
	return uom && uom !== 'ea' ? `${s} ${uom}` : s;
}

/** A quantity with its unit, always: `3 ea`, `2 pack`. Nothing on the floor is unitless. */
export function qtyUnit(value: number | string | null | undefined, uom?: string | null): string {
	const q = qty(value);
	return q === '—' ? q : `${q} ${uom || 'ea'}`;
}

/** What is still to draw of a quantity, never below 0. Exact: float arithmetic makes 0.3 - 0.1 more than 0.2. */
export function qtyLeft(required: number, done: number[]): number {
	const left = done.reduce((n, q) => n - parseQty(String(q)), parseQty(String(required)) as number);
	return Number(formatQty(Math.max(0, left) as Qty));
}

const moneyFormatters = new Map<string, Intl.NumberFormat>();

function currencyFormatter(currency: string, maxFraction?: number): Intl.NumberFormat {
	const key = maxFraction ? `${currency}:${maxFraction}` : currency;
	let fmt = moneyFormatters.get(key);
	if (!fmt) {
		fmt = new Intl.NumberFormat(undefined, {
			style: 'currency',
			currency,
			...(maxFraction ? { minimumFractionDigits: 2, maximumFractionDigits: maxFraction } : {})
		});
		moneyFormatters.set(key, fmt);
	}
	return fmt;
}

export function money(value: number | string | null | undefined, currency = 'USD'): string {
	if (value === null || value === undefined || value === '') return '—';
	const n = Number(value);
	if (Number.isNaN(n)) return String(value);
	return currencyFormatter(currency).format(n);
}

/** A unit price: two decimals, up to four when the price has them ($0.0425, never $0.04). */ // added by QA
export function unitMoney(value: number | string | null | undefined, currency = 'USD'): string {
	if (value === null || value === undefined || value === '') return '—';
	const n = Number(value);
	if (Number.isNaN(n)) return String(value);
	return currencyFormatter(currency, 4).format(n);
}

/** snake_case / enum values → UPPER WORDS for state text. */
export function stateLabel(value: string | null | undefined): string {
	return value ? value.replace(/_/g, ' ').toUpperCase() : '—';
}

/** Seconds worked → 2h 05m, or 12m 30s under an hour. */
export function workTime(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const pad = (n: number) => String(n).padStart(2, '0');
	return h ? `${h}h ${pad(m)}m` : `${m}m ${pad(s % 60)}s`;
}

/** Minutes → 1h 30m. */
export function duration(minutes: number | null | undefined): string {
	if (minutes === null || minutes === undefined) return '—';
	const h = Math.floor(minutes / 60);
	const m = Math.round(minutes % 60);
	return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}
