/**
 * Step execution: sign (complete), skip, notes, and the completion rules that follow a
 * commitment. All gating is in gates.ts and holds.ts.
 */
import { OpalError, type PersonRef, type SignResult, type SignoffWaiver, decimalOf, forbidden, now } from '@opal/shared';
import { and, eq, ne } from 'drizzle-orm';
import { actorUserId, type Ctx } from '../../context.ts';
import { attachment, execution, issue, signoff, signoffWaiver, stepNote, stepExecution } from '../../db/schema/index.ts';
import { insert, update } from '../../write.ts';
import { gateRefusal, holdsGate } from '../org/gates.ts';
import { holdsSlotRole, roleNamesOf } from '../org/roles.ts';
import { attachmentsFor, detach, publish } from '../platform/index.ts';
import { type Blocker, completeBlockers, describeBlockers, redlineBlockers, skipBlockers, slotGate, unitBlockers, waiveGate } from './gates.ts';
import { holdState, rowHeld } from './holds.ts';
import { type Model, type Row, getRow, isActive, isRoutine, isTerminal, loadModel } from './model.ts';
import { personRefs, signedSlots, stepState, waivedSlots } from './present.ts';

const refuse = (message: string, status = 409) => new OpalError(status, 'step_blocked', message);

// ---------------------------------------------------------------- data capture

/**
 * Problems with captured values, by field name: required, invalid number, not true/false,
 * legacy min/max, a photo that is not a capture of this step.
 * A field with a spec is never refused for its value; the completion blocker `out_of_spec` handles it.
 */
export function captureProblems(ctx: Ctx, row: Row, data: Record<string, unknown> | null | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	const values = data ?? {};
	// A capture of the step is frozen with its signature; any other file could go afterwards.
	const captures = new Set<unknown>(
		ctx.db
			.select({ id: attachment.id })
			.from(attachment)
			.where(and(eq(attachment.ownerType, 'step_execution'), eq(attachment.ownerId, row.id), eq(attachment.kind, 'capture')))
			.all()
			.map((a) => a.id)
	);
	for (const f of row.dataSchema?.fields ?? []) {
		const label = f.label ?? f.name;
		const raw = values[f.name];
		// Spaces are no answer.
		const v = typeof raw === 'string' ? raw.trim() : raw;
		if (f.required && (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0))) {
			out[f.name] = `${label} is required`;
			continue;
		}
		// A boolean is answered true or false; false is an answer, not a missing value.
		if (f.type === 'boolean' && v !== undefined && v !== null && typeof v !== 'boolean') {
			out[f.name] = `${label}: answer TRUE or FALSE`;
			continue;
		}
		if (f.type === 'photo' && v !== undefined && v !== null && v !== '') {
			if (!(Array.isArray(v) ? v : [v]).every((x) => captures.has(x))) out[f.name] = `${label}: upload the photo to this step`;
			continue;
		}
		if (f.type === 'number' && v !== undefined && v !== null && v !== '') {
			// The same reading as the spec check, so a value that it cannot compare never passes as a number.
			const d = decimalOf(v);
			const n = Number(d);
			if (d === null) out[f.name] = `${label}: invalid number`;
			else if (f.spec) continue;
			else if (f.min !== undefined && n < f.min) out[f.name] = `${label}: ${n} below minimum ${f.min}`;
			else if (f.max !== undefined && n > f.max) out[f.name] = `${label}: ${n} above maximum ${f.max}`;
		}
	}
	return out;
}

/** Does the step have a note, or an NC raised from it? A void NC explains nothing. Feeds the `out_of_spec` blocker. */
export function explanationOf(ctx: Ctx, row: Row, pendingNote?: string | null): { hasNote: boolean; hasNc: boolean } {
	const hasNote =
		!!pendingNote?.trim() || !!ctx.db.select({ id: stepNote.id }).from(stepNote).where(eq(stepNote.stepExecutionId, row.id)).get();
	const hasNc = !!ctx.db
		.select({ id: issue.id })
		.from(issue)
		.where(and(eq(issue.raisedStepId, row.id), eq(issue.issueType, 'non_conformance'), ne(issue.status, 'void')))
		.get();
	return { hasNote, hasNc };
}

// ---------------------------------------------------------------- execution lifecycle

/** The first completed or skipped work moves the execution out of `cut`. */
export function markInWork(ctx: Ctx, m: Model): boolean {
	if (m.exec.status !== 'cut') return false;
	update(ctx, execution, m.exec.id, { status: 'in_work', startedAt: now() });
	publish({ type: 'instance_started', data: { executionId: m.exec.id } });
	return true;
}

/**
 * Auto-complete OPs whose sub-steps are done (unless a hold or a redline still gates them), then close
 * the execution when nothing is left and nothing holds it. Returns whether it completed.
 * Contingency work is optional until touched.
 */
export function checkCompletion(ctx: Ctx, executionId: number): boolean {
	let m = loadModel(ctx.db, executionId);
	if (!isActive(m.exec)) return false;
	const st = holdState(ctx.db, m);
	for (const { id } of m.rows.filter((r) => r.level === 0 && r.hasChildren && r.se.status === 'pending')) {
		const op = getRow(m, id);
		const kids = m.children.get(op.id) ?? [];
		if (!kids.every((k) => isTerminal(k.se.status))) continue;
		if (rowHeld(st, op) || kids.some((k) => rowHeld(st, k))) continue;
		if (redlineBlockers(m, op).length) continue;
		// An OP that names units waits for its required ones, then completes when they are named.
		if (unitBlockers(m, op).length) continue;
		const last = kids
			.filter((k) => k.se.completedAt)
			.sort((a, b) => (a.se.completedAt! < b.se.completedAt! ? 1 : -1))[0];
		update(ctx, stepExecution, op.id, {
			status: op.signoffs.length ? 'awaiting_signoff' : 'completed',
			completedAt: now(),
			completedById: last?.se.completedById ?? null
		});
		// A redline OP comes before the OP it gates, which may complete in this same pass.
		m = loadModel(ctx.db, executionId);
	}
	for (const r of m.rows) {
		if (!r.isContingency && !isTerminal(r.se.status)) return false;
		// A touched contingency OP blocks completion until it is finished or skipped; an untouched one does not.
		const touched = r.se.status === 'awaiting_signoff' || (m.children.get(r.id) ?? []).some((k) => k.se.status !== 'pending');
		if (r.isContingency && !isTerminal(r.se.status) && touched) return false;
	}
	if (st.all.length) return false;
	update(ctx, execution, executionId, { status: 'completed', completedAt: now() });
	publish({ type: 'instance_completed', data: { executionId } });
	return true;
}

function requireActive(m: Model) {
	if (!isActive(m.exec)) throw refuse('Execution is not active', 409);
}

// ---------------------------------------------------------------- sign

export function signStep(
	ctx: Ctx,
	input: { id: number; stepId: number; slot: number; dataCaptured?: Record<string, unknown> | null; notes?: string | null }
): SignResult {
	// Every signoff row is a human signature; the contracts are humanOnly, and this keeps any other caller honest.
	if (ctx.actor.kind === 'token') throw forbidden('This action needs a signed-in person, not an API token');
	const userId = actorUserId(ctx.actor);
	let m = loadModel(ctx.db, input.id);
	requireActive(m);
	const row = getRow(m, input.stepId);
	const defs = row.signoffs;
	let st = holdState(ctx.db, m);
	if (defs.length === 0) {
		// An OP without sign-offs completes by itself when its sub-steps do.
		const waiting = completeBlockers(m, st, row);
		if (waiting.length) throw refuse(describeBlockers('complete', waiting));
		throw refuse('This OP has no sign-offs; it completes when its sub-steps do');
	}
	if (input.slot < 0 || input.slot >= defs.length) throw new OpalError(404, 'not_found', `No sign-off ${input.slot} on this step`);

	const signed = signedSlots(ctx.db, row.id);
	const waived = waivedSlots(ctx.db, row.id);
	const status = row.se.status;
	if (waived.has(input.slot)) throw refuse(`${defs[input.slot]!.label} was waived`);
	if (signed.has(input.slot)) {
		if (input.slot === 0 && status === 'awaiting_signoff') throw refuse('Step is complete and awaiting sign-off');
		if (input.slot === 0) throw refuse('Step already completed');
		throw refuse(`${defs[input.slot]!.label} already signed`);
	}
	if (status === 'skipped') throw refuse('Cannot sign a skipped step');
	if (status === 'completed') throw refuse(input.slot === 0 ? 'Step already completed' : 'Step already signed off');

	const role = defs[input.slot]!.role;
	const holder = userId === null ? new Set<string>(['admin']) : roleNamesOf(ctx.db, userId);
	if (role && !holdsSlotRole(holder, role)) throw forbidden(`Requires role ${role}`);

	const complete =
		input.slot === 0 && status === 'pending'
			? completeBlockers(m, st, row, { data: input.dataCaptured ?? row.se.dataCaptured, ...explanationOf(ctx, row, input.notes) })
			: undefined;
	const gate = slotGate(
		m,
		st,
		row,
		input.slot,
		new Map([...signed].map(([n, s]) => [n, s.signedById])),
		complete,
		true,
		userId,
		new Set(waived.keys())
	);
	if (!gate.canSign) {
		throw refuse(describeBlockers(input.slot === 0 ? 'complete' : 'sign off', gate.blockers));
	}

	let started = false;
	if (input.slot === 0) {
		const problems = captureProblems(ctx, row, input.dataCaptured);
		const first = Object.values(problems)[0];
		if (first) throw new OpalError(422, 'invalid_input', first, problems);
		started = markInWork(ctx, m);
	}

	const at = now();
	insert(ctx, signoff, {
		stepExecutionId: row.id,
		slot: input.slot,
		label: defs[input.slot]!.label,
		role: defs[input.slot]!.role,
		signedById: userId,
		signedAt: at
	});
	const last = signed.size + waived.size + 1 >= defs.length;
	const patch: Partial<typeof stepExecution.$inferInsert> = { status: last ? 'completed' : 'awaiting_signoff' };
	if (input.slot === 0) {
		if (status === 'pending') {
			patch.completedAt = at;
			patch.completedById = userId;
			if (row.se.startedAt === null) patch.startedAt = at;
		}
		if (input.dataCaptured && Object.keys(input.dataCaptured).length) patch.dataCaptured = input.dataCaptured;
	}
	update(ctx, stepExecution, row.id, patch);
	if (input.slot === 0) dropUnusedCaptures(ctx, row.id, input.dataCaptured);
	if (input.slot === 0 && input.notes?.trim()) addNote(ctx, { id: input.id, stepId: row.id, body: input.notes });

	const completed = checkCompletion(ctx, input.id);
	m = loadModel(ctx.db, input.id);
	publish({ type: 'step_completed', data: { executionId: input.id, stepId: row.id } });
	return signResult(ctx, m, row.id, input.slot, last, started, completed);
}

/** A photo that a capture replaced or removed keeps no link; the blob stays in the store. */
function dropUnusedCaptures(ctx: Ctx, stepId: number, data: Record<string, unknown> | null | undefined): void {
	const used = new Set<number>();
	for (const v of Object.values(data ?? {})) {
		for (const x of Array.isArray(v) ? v : [v]) if (typeof x === 'number') used.add(x);
	}
	for (const a of attachmentsFor(ctx, { type: 'step_execution', id: stepId }, 'capture')) {
		if (!used.has(a.id)) detach(ctx, a.id);
	}
}

function signResult(ctx: Ctx, m: Model, stepId: number, slot: number, stepCompleted: boolean, started: boolean, completed: boolean): SignResult {
	const row = getRow(m, stepId);
	const signed = signedSlots(ctx.db, stepId);
	const waived = waivedSlots(ctx.db, stepId);
	const people = personRefs(
		ctx.db,
		[...[...signed.values()].map((s) => s.signedById), ...[...waived.values()].map((w) => w.waivedById)].filter(
			(x): x is number => x !== null
		)
	);
	return {
		step: stepState(ctx.db, row),
		slot,
		stepCompleted,
		executionStarted: started,
		executionCompleted: completed,
		signoffs: row.signoffs.map((d, n) => {
			const rec = signed.get(n);
			const w = waived.get(n);
			return {
				slot: n,
				label: rec?.label ?? w?.label ?? d.label,
				role: rec ? rec.role : w ? w.role : d.role,
				signedBy: rec?.signedById != null ? (people.get(rec.signedById) ?? null) : null,
				signedAt: rec?.signedAt ?? null,
				waived: w ? waiverOf(w, people) : null
			};
		})
	};
}

/** The next unsigned slot after slot 0, for a step that awaits sign-off. */
export function signNext(ctx: Ctx, input: { id: number; stepId: number }): SignResult {
	const m = loadModel(ctx.db, input.id);
	const row = getRow(m, input.stepId);
	const status = row.se.status;
	if (status === 'completed') throw refuse('Step already signed off');
	if (status === 'pending') {
		throw refuse(row.level === 0 ? 'Step has sub-steps that are not yet complete' : 'Step must be completed before it can be signed off');
	}
	const signed = signedSlots(ctx.db, row.id);
	const waived = waivedSlots(ctx.db, row.id);
	let next: number | null = null;
	for (let n = signed.has(0) ? 1 : 0; n < row.signoffs.length; n++) {
		if (!signed.has(n) && !waived.has(n)) {
			next = n;
			break;
		}
	}
	if (next === null) throw refuse(`Cannot sign off step in ${status} status`);
	return signStep(ctx, { id: input.id, stepId: input.stepId, slot: next });
}

// ---------------------------------------------------------------- waive

export function waiverOf(w: typeof signoffWaiver.$inferSelect, people: ReadonlyMap<number, PersonRef>): SignoffWaiver {
	return { by: w.waivedById != null ? (people.get(w.waivedById) ?? null) : null, at: w.waivedAt, reason: w.reason };
}

/**
 * Waive a later slot: the one person there signed an earlier slot and cannot sign this one too.
 * A recorded act with a reason, never a second signature. The gate is the slot's own with only the
 * same-person rule set aside (`waiveGate`). There is no way to change or remove it afterwards: a
 * mistake is corrected by a note on the step, the way a line written on paper is.
 */
export function waiveSlot(ctx: Ctx, input: { id: number; stepId: number; slot: number; reason: string }): SignResult {
	if (ctx.actor.kind === 'token') throw forbidden('This action needs a signed-in person, not an API token');
	const userId = actorUserId(ctx.actor);
	const reason = input.reason.trim();
	if (!reason) throw new OpalError(422, 'invalid_input', 'A waiver needs a reason', { reason: 'A waiver needs a reason' });
	let m = loadModel(ctx.db, input.id);
	requireActive(m);
	const row = getRow(m, input.stepId);
	const defs = row.signoffs;
	if (input.slot >= defs.length) throw new OpalError(404, 'not_found', `No sign-off ${input.slot} on this step`);
	if (input.slot === 0) throw refuse('The first sign-off is the work itself and cannot be waived');
	const label = defs[input.slot]!.label;
	const signed = signedSlots(ctx.db, row.id);
	const waived = waivedSlots(ctx.db, row.id);
	if (waived.has(input.slot)) throw refuse(`${label} already waived`);
	if (signed.has(input.slot)) throw refuse(`${label} already signed`);
	if (row.se.status === 'skipped') throw refuse('Cannot waive a sign-off on a skipped step');
	if (row.se.status === 'completed') throw refuse('Step already signed off');
	if (!signed.has(0)) throw refuse(`Cannot waive: Waiting on ${defs[0]!.label}`);

	const role = defs[input.slot]!.role;
	const holder = userId === null ? new Set<string>(['admin']) : roleNamesOf(ctx.db, userId);
	const st = holdState(ctx.db, m);
	const gate = waiveGate(
		m,
		st,
		row,
		input.slot,
		new Map([...signed].map(([n, s]) => [n, s.signedById])),
		undefined,
		!role || holdsSlotRole(holder, role),
		userId,
		new Set(waived.keys())
	);
	if (!gate.canWaive) {
		if (role && !holdsSlotRole(holder, role)) throw forbidden(`Requires role ${role}`);
		if (gate.blockers.length) throw refuse(describeBlockers('waive', gate.blockers));
		throw refuse(`${label} is yours to sign; a waiver is for the person who signed an earlier slot`);
	}

	const at = now();
	insert(ctx, signoffWaiver, {
		stepExecutionId: row.id,
		slot: input.slot,
		label,
		role,
		reason,
		waivedById: userId,
		waivedAt: at
	});
	const last = signed.size + waived.size + 1 >= defs.length;
	if (last) update(ctx, stepExecution, row.id, { status: 'completed' });
	const completed = checkCompletion(ctx, input.id);
	m = loadModel(ctx.db, input.id);
	publish({ type: 'step_completed', data: { executionId: input.id, stepId: row.id } });
	return signResult(ctx, m, row.id, input.slot, last, false, completed);
}

// ---------------------------------------------------------------- skip

/**
 * Why this person may not skip this row, or null. Skip is terminal, so it must not route around a
 * commitment the step asks of a qualified person.
 */
export function skipRefusal(ctx: Ctx, row: Row): string | null {
	// A routine leaf's one unnamed slot is the implicit COMPLETE, not a declared sign-off.
	const declared = row.signoffs.length > 0 && !isRoutine(row);
	const required = !!row.dataSchema?.fields.some((f) => f.required) || row.units.some((u) => u.required);
	if ((!required && !declared) || holdsGate(ctx.db, ctx.actor, 'execution.skipRequired')) return null;
	// A holder of every role the slots name may skip without the gate: that is authority over the
	// step, which holds even though the same person cannot sign two of its slots. An unnamed slot
	// names no authority, so it leaves only the gate.
	const userId = actorUserId(ctx.actor);
	const holder = userId === null ? new Set<string>(['admin']) : roleNamesOf(ctx.db, userId);
	if (!required && row.signoffs.every((x) => (x.role ?? '').trim() && holdsSlotRole(holder, x.role))) return null;
	return gateRefusal(ctx.db, 'execution.skipRequired');
}

export function skipStep(ctx: Ctx, input: { id: number; stepId: number; reason: string }): SignResult {
	const userId = actorUserId(ctx.actor);
	let m = loadModel(ctx.db, input.id);
	requireActive(m);
	const row = getRow(m, input.stepId);
	if (isTerminal(row.se.status)) throw refuse(row.se.status === 'skipped' ? 'Step already skipped' : 'Cannot skip completed step');
	const refusal = skipRefusal(ctx, row);
	if (refusal) throw forbidden(refusal);
	const st = holdState(ctx.db, m);
	const holds: Blocker[] = skipBlockers(m, st, row, signedSlots(ctx.db, row.id).size > 0);
	if (holds.length) throw refuse(describeBlockers('skip', holds));
	const started = markInWork(ctx, m);
	const at = now();
	update(ctx, stepExecution, row.id, {
		status: 'skipped',
		completedAt: at,
		completedById: userId,
		skipReason: input.reason
	});
	const completed = checkCompletion(ctx, input.id);
	m = loadModel(ctx.db, input.id);
	publish({ type: 'step_completed', data: { executionId: input.id, stepId: row.id } });
	return signResult(ctx, m, row.id, 0, true, started, completed);
}

// ---------------------------------------------------------------- notes

/**
 * Append a note. A record, not a control: any step state, and a completed work order takes a post
 * mortem. A struck one takes only comments: its steps are where the strike left them.
 */
export function addNote(ctx: Ctx, input: { id: number; stepId: number; body: string }) {
	const text = input.body.trim();
	if (!text) throw new OpalError(422, 'invalid_input', 'Note body is empty', { body: 'Note body is empty' });
	const m = loadModel(ctx.db, input.id);
	if (m.exec.status === 'void' || m.exec.status === 'closed_short') {
		throw refuse(`This work order is ${m.exec.status.replace('_', ' ')}: add a comment instead`);
	}
	const row = getRow(m, input.stepId);
	if (row.draft) throw refuse(`${row.number} is part of a draft redline; notes go on released work`);
	const n = insert(ctx, stepNote, { stepExecutionId: row.id, authorId: actorUserId(ctx.actor), body: text });
	const author = n.authorId === null ? null : (personRefs(ctx.db, [n.authorId]).get(n.authorId) ?? null);
	return { id: n.id, stepId: row.id, author, createdAt: n.createdAt, body: n.body };
}

