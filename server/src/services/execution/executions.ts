/** Executions (work orders): list, cut preview, cut, read, edit, and the two strikes. */
import {
	type CutPreview,
	type ExecClosure,
	type Execution,
	type ExecutionRow as ExecutionRowOut,
	type ExecutionStatus,
	OpalError,
	type Qty,
	conflict,
	formatQty,
	now,
	parseQty
} from '@opal/shared';
import { and, asc, desc, eq, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { personRefs } from '../org/people.ts';
import { actorUserId, type Ctx } from '../../context.ts';
import type { Db } from '../../db/client.ts';
import {
	adhocStep,
	designatorSequence,
	execution,
	executionClosure,
	executionParticipant,
	issue,
	part,
	procedure,
	procedureVersion,
	signoff,
	stepExecution,
	stockMove
} from '../../db/schema/index.ts';
import { insert, update } from '../../write.ts';
import { nextDesignator } from '../designators.ts';
import { MAX_SERIAL_UNITS_PER_RECEIVE, onHandByPart } from '../inventory/index.ts';
import { blockingSql } from '../issues/state.ts';
import { projectRefs, requireActiveProject } from '../org/projects.ts';
import { ensurePartsActive } from '../parts/lifecycle.ts';
import { publish } from '../platform/index.ts';
import { textMatch } from '../platform/search.ts';
import { procedureRow } from '../procedures/draft.ts';
import { outputRecords } from '../procedures/kit.ts';
import { versionForExecution } from '../procedures/versions.ts';
import { holdState } from './holds.ts';
import { reserveOutput } from './material.ts';
import { claimsFor } from './presence.ts';
import { ACTIVE, type ExecutionRow, type Model, executionRow, isActive, isTerminal, loadModel, progress } from './model.ts';
import { stepStates, userNames } from './present.ts';

const iso = (v: string | null | undefined) => (v ? new Date(v).toISOString() : null);

export const PRIORITY_RANK = { normal: 0, high: 1, urgent: 2 } as const;

// ---------------------------------------------------------------- present

/**
 * When a person last did something on the order. Derived, never stored. `updated_at` will not do:
 * a claim, an import or a system write moves it. A cut order nobody has touched answers with its cut.
 * Written out in full because Drizzle shortens column references on a single-table select, which
 * would point them at the subquery's own table.
 */
const lastActionSql = sql<string>`COALESCE(NULLIF(MAX(
	COALESCE(execution.completed_at, ''),
	COALESCE((SELECT MAX(s.completed_at) FROM step_execution s WHERE s.execution_id = execution.id), ''),
	COALESCE((SELECT MAX(o.signed_at) FROM signoff o JOIN step_execution s ON s.id = o.step_execution_id WHERE s.execution_id = execution.id), ''),
	COALESCE((SELECT MAX(v.waived_at) FROM signoff_waiver v JOIN step_execution s ON s.id = v.step_execution_id WHERE s.execution_id = execution.id), ''),
	COALESCE((SELECT MAX(n.created_at) FROM step_note n JOIN step_execution s ON s.id = n.step_execution_id WHERE s.execution_id = execution.id), ''),
	COALESCE((SELECT MAX(c.created_at) FROM execution_comment c WHERE c.execution_id = execution.id), ''),
	COALESCE((SELECT MAX(COALESCE(w.ended_at, w.started_at)) FROM work_interval w WHERE w.execution_id = execution.id), '')
), ''), execution.created_at)`;

function presentRows(db: Db, rows: ExecutionRow[]): ExecutionRowOut[] {
	if (!rows.length) return [];
	const execIds = rows.map((r) => r.id);
	const projects = projectRefs(db, rows.map((r) => r.projectId));
	const procs = new Map(
		db
			.select()
			.from(procedure)
			.where(inArray(procedure.id, [...new Set(rows.map((r) => r.procedureId))]))
			.all()
			.map((p) => [p.id, p])
	);
	const versionRows = db
		.select({ id: procedureVersion.id, n: procedureVersion.versionNumber, content: procedureVersion.content })
		.from(procedureVersion)
		.where(inArray(procedureVersion.id, [...new Set(rows.map((r) => r.versionId))]))
		.all();
	// Precompute per-version snapshot step metadata once across all executions sharing a version.
	const versionMeta = new Map(
		versionRows.map((v) => {
			const steps = v.content.steps;
			const hasChildren = new Set(steps.map((s) => s.parentId).filter((x): x is number => x !== null));
			const byStepId = new Map(steps.map((s) => [s.id, s]));
			return [v.id, { n: v.n, hasChildren, byStepId }];
		})
	);
	const names = userNames(db, rows.map((r) => r.createdById));
	const lastActions = new Map(
		db
			.select({ id: execution.id, at: lastActionSql })
			.from(execution)
			.where(inArray(execution.id, execIds))
			.all()
			.map((r) => [r.id, r.at])
	);

	// Bulk-load step executions and adhoc steps for all rows on this page.
	const stepsByExec = new Map<number, (typeof stepExecution.$inferSelect)[]>();
	for (const s of db.select().from(stepExecution).where(inArray(stepExecution.executionId, execIds)).all()) {
		let arr = stepsByExec.get(s.executionId);
		if (!arr) stepsByExec.set(s.executionId, (arr = []));
		arr.push(s);
	}
	const adhocsByExec = new Map<number, (typeof adhocStep.$inferSelect)[]>();
	for (const a of db.select().from(adhocStep).where(inArray(adhocStep.executionId, execIds)).all()) {
		let arr = adhocsByExec.get(a.executionId);
		if (!arr) adhocsByExec.set(a.executionId, (arr = []));
		arr.push(a);
	}

	const activeIds = rows.filter(isActive).map((r) => r.id);
	const holdsByExec = new Map<number, string[]>();
	const claimsByExec = new Map<number, (typeof executionParticipant.$inferSelect)[]>();
	if (activeIds.length) {
		for (const h of db
			.select({ executionId: issue.executionId, issueNumber: issue.issueNumber })
			.from(issue)
			.where(and(inArray(issue.executionId, activeIds), blockingSql))
			.orderBy(asc(issue.id))
			.all()) {
			if (h.executionId === null) continue;
			let arr = holdsByExec.get(h.executionId);
			if (!arr) holdsByExec.set(h.executionId, (arr = []));
			arr.push(h.issueNumber);
		}
		for (const p of db
			.select()
			.from(executionParticipant)
			.where(and(inArray(executionParticipant.executionId, activeIds), isNotNull(executionParticipant.focusStepId)))
			.all()) {
			let arr = claimsByExec.get(p.executionId);
			if (!arr) claimsByExec.set(p.executionId, (arr = []));
			arr.push(p);
		}
	}

	const claimantIds: number[] = [];
	for (const list of claimsByExec.values()) for (const p of list) claimantIds.push(p.userId);
	const claimNames = claimantIds.length ? personRefs(db, claimantIds) : new Map();

	return rows.map((e) => {
		const vm = versionMeta.get(e.versionId);
		const states = stepsByExec.get(e.id) ?? [];
		const adhocs = adhocsByExec.get(e.id) ?? [];
		const adhocHasChildren = new Set(adhocs.map((a) => a.parentId).filter((x): x is number => x !== null));
		const adhocById = new Map(adhocs.map((a) => [a.id, a]));
		const seOfTemplate = new Map<number, (typeof stepExecution.$inferSelect)>();
		const seOfAdhoc = new Map<number, (typeof stepExecution.$inferSelect)>();
		const stateById = new Map<number, (typeof stepExecution.$inferSelect)>();
		for (const s of states) {
			stateById.set(s.id, s);
			if (s.stepId !== null) seOfTemplate.set(s.stepId, s);
			if (s.adhocStepId !== null) seOfAdhoc.set(s.adhocStepId, s);
		}

		// Match progress(m): leaf rows that are neither contingency nor unreleased draft redlines.
		let done = 0;
		let total = 0;
		if (vm) {
			for (const s of vm.byStepId.values()) {
				const se = seOfTemplate.get(s.id);
				if (!se || vm.hasChildren.has(s.id) || s.isContingency) continue;
				total++;
				if (isTerminal(se.status)) done++;
			}
		}
		for (const a of adhocs) {
			const se = seOfAdhoc.get(a.id);
			if (!se || adhocHasChildren.has(a.id)) continue;
			const host = a.parentId === null ? a : adhocById.get(a.parentId);
			if (host?.releasedAt == null) continue;
			total++;
			if (isTerminal(se.status)) done++;
		}

		// Match claimsFor(db, m): resolve each claimed step to its OP, skip terminal OPs.
		const working: ExecutionRowOut['working'] = [];
		const rawClaims = claimsByExec.get(e.id);
		if (rawClaims && isActive(e)) {
			rawClaims.sort((a, b) => (a.focusedAt ?? '').localeCompare(b.focusedAt ?? ''));
			for (const p of rawClaims) {
				const se = stateById.get(p.focusStepId!);
				if (!se) continue;
				let opSe = se;
				let opNumber: string | null = null;
				if (se.stepId !== null && vm) {
					const snap = vm.byStepId.get(se.stepId);
					if (!snap) continue;
					if (snap.level === 0 || snap.parentId === null) {
						opNumber = snap.number;
					} else {
						const parentSnap = vm.byStepId.get(snap.parentId);
						const parentSe = seOfTemplate.get(snap.parentId);
						if (parentSnap && parentSe) {
							opSe = parentSe;
							opNumber = parentSnap.number;
						} else {
							opNumber = snap.number;
						}
					}
				} else if (se.adhocStepId !== null) {
					const a = adhocById.get(se.adhocStepId);
					if (!a) continue;
					if (a.parentId === null) {
						opNumber = a.number;
					} else {
						const parentA = adhocById.get(a.parentId);
						const parentSe = seOfAdhoc.get(a.parentId);
						if (parentA && parentSe) {
							opSe = parentSe;
							opNumber = parentA.number;
						} else {
							opNumber = a.number;
						}
					}
				} else {
					continue;
				}
				if (isTerminal(opSe.status)) continue;
				const person = claimNames.get(p.userId);
				working.push({
					userId: p.userId,
					name: person?.name ?? null,
					avatarUrl: person?.avatarUrl ?? null,
					stepNumber: opNumber
				});
			}
		}

		return {
			id: e.id,
			woNumber: e.woNumber,
			projectId: e.projectId,
			projectCode: projects.get(e.projectId)?.code ?? '',
			procedureId: e.procedureId,
			procedureNumber: procs.get(e.procedureId)!.templateNumber,
			procedureName: procs.get(e.procedureId)!.name,
			versionId: e.versionId,
			versionNumber: vm?.n ?? 0,
			status: e.status,
			priority: e.priority,
			createdAt: e.createdAt,
			startedAt: e.startedAt,
			completedAt: e.completedAt,
			lastActionAt: lastActions.get(e.id)!,
			scheduledStartAt: e.scheduledStartAt,
			targetCompletionAt: e.targetCompletionAt,
			createdBy: e.createdById === null ? null : (names.get(e.createdById) ?? null),
			progressDone: done,
			progressTotal: total,
			heldBy: isActive(e) ? (holdsByExec.get(e.id) ?? []) : [],
			working
		};
	});
}

/** Who struck a work order, when, why, and the issue it cites. Null unless void or closed short. */
export function closureOf(db: Db, e: ExecutionRow): ExecClosure | null {
	if (e.status !== 'void' && e.status !== 'closed_short') return null;
	// An order aborted before this table existed has no row: nobody recorded who or which issue.
	const row = db.select().from(executionClosure).where(eq(executionClosure.executionId, e.id)).get();
	const cited = row?.issueId == null ? undefined : db.select({ n: issue.issueNumber }).from(issue).where(eq(issue.id, row.issueId)).get();
	return {
		reason: e.closeReason,
		by: row?.closedById == null ? null : (userNames(db, [row.closedById]).get(row.closedById) ?? null),
		at: e.completedAt,
		issueId: row?.issueId ?? null,
		issueNumber: cited?.n ?? null
	};
}

/**
 * Work has started once a step moved the status or material moved against the order. A claim
 * alone is presence, and its time stays on the record either way.
 */
export function workStarted(db: Db, e: ExecutionRow): boolean {
	if (e.status !== 'cut') return true;
	return db.select({ id: stockMove.id }).from(stockMove).where(eq(stockMove.executionId, e.id)).get() !== undefined;
}

const durationSeconds = (e: ExecutionRow) =>
	e.startedAt && e.completedAt ? Math.round((Date.parse(e.completedAt) - Date.parse(e.startedAt)) / 1000) : null;

export function presentExecution(db: Db, m: Model): Execution {
	const base = presentRows(db, [m.exec])[0]!;
	return {
		...base,
		procedureType: m.snapshot.procedure.procedureType,
		versionCreatedAt: m.version.createdAt,
		durationSeconds: durationSeconds(m.exec),
		active: isActive(m.exec),
		closure: closureOf(db, m.exec),
		steps: stepStates(db, m)
	};
}

export function getExecution(ctx: Pick<Ctx, 'db'>, id: number): Execution {
	return presentExecution(ctx.db, loadModel(ctx.db, id));
}

// ---------------------------------------------------------------- list

const SORTS = {
	workOrder: execution.woNumber,
	procedure: sql`(SELECT name FROM procedure WHERE procedure.id = ${execution.procedureId})`,
	status: execution.status,
	created: execution.id,
	lastAction: lastActionSql,
	target: execution.targetCompletionAt,
	priority: sql`CASE ${execution.priority} WHEN 'urgent' THEN 2 WHEN 'high' THEN 1 ELSE 0 END`
} as const;

export function listExecutions(
	ctx: Ctx,
	input: {
		cursor?: string;
		limit: number;
		status?: string;
		procedureId?: number;
		projectId?: number;
		q?: string;
		mine?: 'true' | 'false';
		held?: 'true' | 'false';
		sort?: keyof typeof SORTS;
		dir: 'asc' | 'desc';
	}
) {
	const me = actorUserId(ctx.actor);
	const common = (): (SQL | undefined)[] => [
		input.procedureId ? eq(execution.procedureId, input.procedureId) : undefined,
		input.projectId ? eq(execution.projectId, input.projectId) : undefined,
		input.q?.trim()
			? or(
					textMatch(ctx.db, input.q, execution.woNumber),
					inArray(
						execution.procedureId,
						ctx.db.select({ id: procedure.id }).from(procedure).where(textMatch(ctx.db, input.q, procedure.name, procedure.templateNumber))
					)
				)
			: undefined,
		input.mine === 'true' && me !== null
			? or(
					eq(execution.createdById, me),
					inArray(execution.id, ctx.db.select({ id: executionParticipant.executionId }).from(executionParticipant).where(eq(executionParticipant.userId, me))),
					inArray(
						execution.id,
						ctx.db.select({ id: stepExecution.executionId }).from(stepExecution).where(eq(stepExecution.completedById, me))
					),
					inArray(
						execution.id,
						ctx.db
							.select({ id: stepExecution.executionId })
							.from(signoff)
							.innerJoin(stepExecution, eq(stepExecution.id, signoff.stepExecutionId))
							.where(eq(signoff.signedById, me))
					)
				)
			: undefined,
		input.held === 'true'
			? // An issue holds only work that can go on, as in `heldBy`.
				and(
					inArray(execution.status, [...ACTIVE]),
					inArray(
						execution.id,
						ctx.db.select({ id: issue.executionId }).from(issue).where(and(blockingSql, sql`${issue.executionId} IS NOT NULL`)) as never
					)
				)
			: undefined
	];
	const wanted = input.status ? input.status.split(',').map((s) => s.trim()).filter(Boolean) : [];
	const where = and(...common(), wanted.length ? inArray(execution.status, wanted as ExecutionStatus[]) : undefined);
	const total = ctx.db.select({ n: sql<number>`count(*)` }).from(execution).where(where).get()!.n;
	const counts: Record<string, number> = { cut: 0, in_work: 0, completed: 0, void: 0, closed_short: 0 };
	for (const r of ctx.db
		.select({ s: execution.status, n: sql<number>`count(*)` })
		.from(execution)
		.where(and(...common()))
		.groupBy(execution.status)
		.all()) {
		counts[r.s] = r.n;
	}
	const col = SORTS[input.sort ?? 'created'];
	const offset = Math.max(0, Number(input.cursor) || 0);
	const rows = ctx.db
		.select()
		.from(execution)
		.where(where)
		.orderBy((input.dir === 'asc' ? asc : desc)(col), desc(execution.id))
		.limit(input.limit + 1)
		.offset(offset)
		.all();
	return {
		items: presentRows(ctx.db, rows.slice(0, input.limit)),
		next: rows.length > input.limit ? String(offset + input.limit) : null,
		total,
		counts
	};
}

// ---------------------------------------------------------------- cut preview

/** The serials the next cut would take, without taking them. */
function peekSerials(db: Db, partNumber: string, n: number): string[] {
	const last = db.select().from(designatorSequence).where(eq(designatorSequence.prefix, `SN-${partNumber}`)).get()?.lastValue ?? 0;
	return Array.from({ length: n }, (_, i) => String(last + i + 1).padStart(3, '0'));
}

/** One cut is one write transaction, so all its work orders together reserve no more units than a receive. */
function checkCutUnits(db: Db, outputs: { partId: number; quantity: string }[], quantity: number): void {
	const ids = outputs.map((o) => o.partId);
	const parts = new Map(ids.length ? db.select().from(part).where(inArray(part.id, ids)).all().map((p) => [p.id, p]) : []);
	let units = 0;
	for (const o of outputs) {
		const p = parts.get(o.partId);
		if (p?.trackingType === 'serialized') units += quantity * outputRecords(p, parseQty(o.quantity)).length;
	}
	if (units > MAX_SERIAL_UNITS_PER_RECEIVE) {
		const message = `This cut makes ${units} serialized units and one cut makes at most ${MAX_SERIAL_UNITS_PER_RECEIVE}: cut fewer work orders at a time`;
		throw new OpalError(422, 'invalid_input', message, { quantity: message });
	}
}

export function previewCut(
	ctx: Pick<Ctx, 'db'>,
	input: { procedureId: number; versionId?: number; quantity: number }
): CutPreview {
	const proc = procedureRow(ctx.db, input.procedureId);
	const version = versionForExecution(ctx, input.procedureId, input.versionId);
	const snap = version.content;
	const versions = ctx.db
		.select()
		.from(procedureVersion)
		.where(eq(procedureVersion.procedureId, proc.id))
		.orderBy(desc(procedureVersion.versionNumber))
		.all();
	const partIds = [...new Set([...snap.kit.map((k) => k.partId), ...snap.steps.flatMap((s) => s.kit.map((k) => k.partId)), ...snap.outputs.map((o) => o.partId)])];
	const parts = new Map(
		partIds.length ? ctx.db.select().from(part).where(inArray(part.id, partIds)).all().map((p) => [p.id, p]) : []
	);
	const onHand = onHandByPart(ctx, partIds);
	const have = (id: number) => (onHand.get(id) ?? 0) as Qty;
	const line = (partId: number, perWo: Qty, required: Qty, usage: 'consume' | 'tooling' | null, available = have(partId)) => {
		const p = parts.get(partId)!;
		return {
			partId,
			partNumber: p.internalPn,
			partName: p.name,
			uom: p.unitOfMeasure,
			perWorkOrder: formatQty(perWo),
			required: formatQty(required),
			available: formatQty(available),
			isAvailable: available >= required,
			usage
		};
	};
	// Tooling is used and returned: one set, not one per work order.
	const kit = snap.kit.map((k) => {
		const per = parseQty(k.quantity);
		return k.usage === 'tooling' ? line(k.partId, per, per, 'tooling') : line(k.partId, per, (per * input.quantity) as Qty, null);
	});
	// Step kits aggregate by part and usage. Tooling is used and returned: one set, the most that any
	// one step uses, not one per step or per work order.
	const agg = new Map<string, { partId: number; usage: 'consume' | 'tooling'; per: number }>();
	for (const s of snap.steps) {
		for (const k of s.kit) {
			const key = `${k.partId}:${k.usage}`;
			const cur = agg.get(key) ?? { partId: k.partId, usage: k.usage, per: 0 };
			const qty = parseQty(k.quantity);
			cur.per = k.usage === 'tooling' ? Math.max(cur.per, qty) : cur.per + qty;
			agg.set(key, cur);
		}
	}
	// A part in both kits is drawn from the same stock: the steps have what the procedure kit leaves.
	// Tooling comes back, so it takes nothing.
	const kitDraw = new Map(snap.kit.filter((k) => k.usage !== 'tooling').map((k) => [k.partId, parseQty(k.quantity) * input.quantity]));
	const left = (id: number) => Math.max(0, have(id) - (kitDraw.get(id) ?? 0)) as Qty;
	const stepKit = [...agg.values()]
		.sort((a, b) => a.partId - b.partId || a.usage.localeCompare(b.usage))
		.map((a) =>
			a.usage === 'consume'
				? line(a.partId, a.per as Qty, (a.per * input.quantity) as Qty, a.usage, left(a.partId))
				: line(a.partId, a.per as Qty, a.per as Qty, a.usage)
		);
	const planned = snap.procedure.procedureType === 'build' ? snap.outputs : [];
	checkCutUnits(ctx.db, planned, input.quantity);
	const outputs = planned.map((o) => {
		const p = parts.get(o.partId)!;
		return {
			partId: o.partId,
			partNumber: p.internalPn,
			partName: p.name,
			quantityEach: o.quantity,
			serials: peekSerials(ctx.db, p.internalPn, input.quantity * outputRecords(p, parseQty(o.quantity)).length)
		};
	});
	return {
		procedureId: proc.id,
		procedureNumber: proc.templateNumber,
		procedureName: proc.name,
		procedureType: snap.procedure.procedureType,
		projectId: proc.projectId,
		versions: versions.map((v) => ({ id: v.id, number: v.versionNumber, createdAt: v.createdAt, isCurrent: v.id === proc.currentVersionId })),
		versionId: version.id,
		versionNumber: version.versionNumber,
		stepCount: snap.steps.length,
		opCount: snap.steps.filter((s) => s.level === 0).length,
		quantity: input.quantity,
		outputs,
		kit,
		stepKit,
		allAvailable: [...kit, ...stepKit].every((p) => p.isAvailable)
	};
}

// ---------------------------------------------------------------- cut

export function createExecutions(
	ctx: Ctx,
	input: {
		procedureId: number;
		versionId?: number;
		projectId?: number;
		quantity: number;
		priority: 'normal' | 'high' | 'urgent';
		scheduledStartAt?: string | null;
		targetCompletionAt?: string | null;
	}
): Execution & { cutIds: number[] } {
	const proc = procedureRow(ctx.db, input.procedureId);
	const version = versionForExecution(ctx, input.procedureId, input.versionId);
	const snap = version.content;
	const project = requireActiveProject(ctx.db, input.projectId ?? proc.projectId);
	// An as-built allocation is a physical reference: draft output parts block the whole cut.
	const outputs = snap.procedure.procedureType === 'build' ? snap.outputs : [];
	ensurePartsActive(ctx, outputs.map((o) => o.partId), `${proc.name} as-built allocation`);
	checkCutUnits(ctx.db, outputs, input.quantity);

	const ids: number[] = [];
	for (let n = 0; n < input.quantity; n++) {
		const woNumber = nextDesignator(ctx, 'WO');
		const e = insert(ctx, execution, {
			woNumber,
			projectId: project.id,
			procedureId: proc.id,
			versionId: version.id,
			status: 'cut',
			priority: input.priority,
			scheduledStartAt: iso(input.scheduledStartAt),
			targetCompletionAt: iso(input.targetCompletionAt),
			createdById: actorUserId(ctx.actor)
		});
		for (const s of snap.steps) {
			insert(ctx, stepExecution, { executionId: e.id, stepId: s.id, status: 'pending' });
		}
		for (const o of outputs) {
			const p = ctx.db.select().from(part).where(eq(part.id, o.partId)).get();
			if (!p) continue;
			for (const q of outputRecords(p, parseQty(o.quantity))) reserveOutput(ctx, e, p, q);
		}
		ids.push(e.id);
	}
	publish({ type: 'execution_created', data: { ids } });
	return { ...getExecution(ctx, ids[0]!), cutIds: ids };
}

// ---------------------------------------------------------------- edit, strike

export function updateExecution(
	ctx: Ctx,
	input: {
		id: number;
		projectId?: number;
		priority?: 'normal' | 'high' | 'urgent';
		scheduledStartAt?: string | null;
		targetCompletionAt?: string | null;
	}
): Execution {
	const cur = executionRow(ctx.db, input.id);
	if (!isActive(cur)) throw conflict('execution_closed', `A work order that is ${cur.status.replace('_', ' ')} does not change`);
	const patch: Partial<typeof execution.$inferInsert> = {};
	if (input.projectId !== undefined && input.projectId !== cur.projectId) {
		const linked = ctx.db.select().from(issue).where(eq(issue.executionId, cur.id)).orderBy(asc(issue.id)).all();
		// The step an issue was raised at is permanent, and a void issue takes no edits.
		const fixed = linked.find((i) => i.raisedStepId !== null || i.status === 'void');
		if (fixed) throw conflict('has_issues', `${fixed.issueNumber} cannot leave this work order, so the work order stays in its project`);
		if (linked.length) throw conflict('has_issues', 'Issues of this work order belong to its project; take them off the work order first');
		patch.projectId = requireActiveProject(ctx.db, input.projectId).id;
	}
	if (input.priority !== undefined) patch.priority = input.priority;
	if (input.scheduledStartAt !== undefined) patch.scheduledStartAt = iso(input.scheduledStartAt);
	if (input.targetCompletionAt !== undefined) patch.targetCompletionAt = iso(input.targetCompletionAt);
	if (Object.keys(patch).length) update(ctx, execution, cur.id, patch);
	return getExecution(ctx, cur.id);
}

/** A strike ends the work order and leaves everything on it legible. */
function strike(
	ctx: Ctx,
	cur: ExecutionRow,
	status: 'void' | 'closed_short',
	reason: string,
	issueId: number | null
): Execution {
	update(ctx, execution, cur.id, { status, completedAt: now(), closeReason: reason });
	insert(ctx, executionClosure, { executionId: cur.id, closedById: actorUserId(ctx.actor), issueId });
	publish({ type: 'instance_closed', data: { executionId: cur.id } });
	return getExecution(ctx, cur.id);
}

function requireOpen(cur: ExecutionRow) {
	if (!isActive(cur)) throw conflict('execution_closed', `This work order is already ${cur.status.replace('_', ' ')}`);
}

/** Status otherwise follows from the work done. Only an order nobody has started can be struck whole. */
export function voidExecution(ctx: Ctx, input: { id: number; reason: string }): Execution {
	const cur = executionRow(ctx.db, input.id);
	requireOpen(cur);
	if (workStarted(ctx.db, cur)) throw conflict('work_started', 'Work has started on this work order: close it short instead');
	return strike(ctx, cur, 'void', input.reason, null);
}

/** A started order that truly cannot finish. The issue says why, and it must be this order's own. */
export function closeShortExecution(ctx: Ctx, input: { id: number; reason: string; issueId: number }): Execution {
	const cur = executionRow(ctx.db, input.id);
	requireOpen(cur);
	if (!workStarted(ctx.db, cur)) throw conflict('work_not_started', 'No work has started on this work order: void it instead');
	const cited = ctx.db.select().from(issue).where(eq(issue.id, input.issueId)).get();
	if (!cited || cited.executionId !== cur.id || cited.status === 'void') {
		const message = 'Cite an issue raised on this work order that is not void';
		throw new OpalError(422, 'invalid_input', message, { issueId: message });
	}
	return strike(ctx, cur, 'closed_short', input.reason, cited.id);
}
