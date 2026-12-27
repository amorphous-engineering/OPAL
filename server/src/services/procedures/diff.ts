/** Differences between two snapshots: per step (matched by number), per part list. */
import type { KitUsage, PartDiff, ProcedureSnapshot, SnapshotStep, StepDiff } from '@opal/shared';
import { relabel } from './signoffs.ts';
import { currentNumber } from './tree.ts';

const STEP_FIELDS = [
	'title',
	'instructions',
	'isContingency',
	'estimatedDurationMinutes',
	'workcenterId',
	'callouts',
	'dataSchema',
	'signoffs',
	'performer',
	'strictSequence',
	'dependsOn',
	'kit',
	'images',
	'units'
] as const;

/** Compare values by content: JSON text, with object keys in a fixed order. */
function same(a: unknown, b: unknown): boolean {
	const canon = (v: unknown): unknown =>
		Array.isArray(v)
			? v.map(canon)
			: v && typeof v === 'object'
				? Object.fromEntries(Object.entries(v).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, canon(x)]))
				: v;
	return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

/** A step as it is compared: references by step number, labels by position. */
function comparable(s: SnapshotStep, numberOf: Map<number, string>) {
	return {
		...s,
		signoffs: relabel(s.signoffs),
		// The role, not how it was drawn on the day.
		performer: s.performer?.name ?? null,
		dependsOn: s.dependsOn.map((d) => numberOf.get(d) ?? `#${d}`).sort(),
		images: s.images.map((i) => ({ sha256: i.sha256, caption: i.caption })),
		kit: [...s.kit].sort((x, y) => x.partId - y.partId),
		units: s.units ?? []
	};
}

/** 1, 1.1, 1.2, 2, C901, C901.1 */
function stepSortKey(n: string): [number, number[]] {
	return [n.startsWith('C') ? 1 : 0, n.replace(/^C/, '').split('.').map((p) => Number.parseInt(p, 10) || 0)];
}

export function diffSteps(a: ProcedureSnapshot, b: ProcedureSnapshot) {
	// A version published before the 900 series says C1 where a later one says C901: same step.
	const numA = new Map(a.steps.map((s) => [s.id, currentNumber(s.number)]));
	const numB = new Map(b.steps.map((s) => [s.id, currentNumber(s.number)]));
	const mapA = new Map(a.steps.map((s) => [currentNumber(s.number), comparable(s, numA)]));
	const mapB = new Map(b.steps.map((s) => [currentNumber(s.number), comparable(s, numB)]));
	const numbers = [...new Set([...mapA.keys(), ...mapB.keys()])].sort((x, y) => {
		const [cx, nx] = stepSortKey(x);
		const [cy, ny] = stepSortKey(y);
		if (cx !== cy) return cx - cy;
		for (let i = 0; i < Math.max(nx.length, ny.length); i++) {
			const d = (nx[i] ?? -1) - (ny[i] ?? -1);
			if (d) return d;
		}
		return 0;
	});
	const out: StepDiff[] = [];
	for (const number of numbers) {
		const sa = mapA.get(number);
		const sb = mapB.get(number);
		if (sa && !sb) {
			out.push({ status: 'removed', number, titleA: sa.title, titleB: null, changedFields: [], changes: {} });
		} else if (sb && !sa) {
			out.push({ status: 'added', number, titleA: null, titleB: sb.title, changedFields: [], changes: {} });
		} else if (sa && sb) {
			const changed = STEP_FIELDS.filter((f) => !same(sa[f], sb[f]));
			out.push({
				status: changed.length ? 'modified' : 'unchanged',
				number,
				titleA: sa.title,
				titleB: sb.title,
				changedFields: changed,
				changes: Object.fromEntries(changed.map((f) => [f, { a: sa[f], b: sb[f] }]))
			});
		}
	}
	return out;
}

/** Procedure-level fields that differ (name, description, type). */
export function diffProcedure(a: ProcedureSnapshot, b: ProcedureSnapshot) {
	return (['name', 'description', 'procedureType'] as const)
		.filter((k) => a.procedure[k] !== b.procedure[k])
		.map((k) => ({ field: k, a: a.procedure[k] ?? null, b: b.procedure[k] ?? null }));
}

interface PartLine {
	partId: number;
	quantity: string;
	usage?: KitUsage;
	notes?: string;
}

/** One row per part that was added, removed or changed. Unchanged parts are left out. */
export function diffPartLists(a: PartLine[], b: PartLine[]): Omit<PartDiff, 'internalPn' | 'name'>[] {
	const ma = new Map(a.map((x) => [x.partId, x]));
	const mb = new Map(b.map((x) => [x.partId, x]));
	const rows: Omit<PartDiff, 'internalPn' | 'name'>[] = [];
	for (const partId of [...new Set([...ma.keys(), ...mb.keys()])].sort((x, y) => x - y)) {
		const la = ma.get(partId);
		const lb = mb.get(partId);
		if (!la) rows.push({ partId, status: 'added', quantityA: null, quantityB: lb!.quantity });
		else if (!lb) rows.push({ partId, status: 'removed', quantityA: la.quantity, quantityB: null });
		else {
			const changes: NonNullable<PartDiff['changes']> = {};
			const [ua, ub] = [la.usage ?? 'consume', lb.usage ?? 'consume'];
			if (ua !== ub) changes.usage = { a: ua, b: ub };
			if ((la.notes ?? null) !== (lb.notes ?? null)) changes.notes = { a: la.notes ?? null, b: lb.notes ?? null };
			const told = Object.keys(changes).length > 0;
			if (told || Number(la.quantity) !== Number(lb.quantity)) {
				rows.push({ partId, status: 'modified', quantityA: la.quantity, quantityB: lb.quantity, ...(told ? { changes } : {}) });
			}
		}
	}
	return rows;
}
