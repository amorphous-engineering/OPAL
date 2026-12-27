/**
 * Material: the kit check, consumption (procedure level and step level), production, the BOM
 * reconciliation and finalize. Stock changes are ledger moves written by the inventory area;
 * this file links them to the execution and the step through the move's link columns.
 */
import {
	type DocConsumption,
	type ProductionRow,
	type Qty,
	OpalError,
	formatQty,
	notFound,
	parseQty
} from '@opal/shared';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Ctx } from '../../context.ts';
import type { Db } from '../../db/client.ts';
import { componentRemoval, executionOutput, part, stockMove, stockRecord } from '../../db/schema/index.ts';
import { insert, update } from '../../write.ts';
import { nextSerial } from '../designators.ts';
import { balancesForPart, consumeStock, createStockRecord, produceStock } from '../inventory/index.ts';
import { holdingIssues } from '../issues/holds.ts';
import { ensurePartsActive } from '../parts/lifecycle.ts';
import { outputRecords } from '../procedures/kit.ts';
import { getRow, isActive, loadModel, type Model, opRowOf, type Row } from './model.ts';
import { intoStockOf } from './units.ts';

// ---------------------------------------------------------------- consumption rows

export function consumptionRows(db: Db, m: Model, only?: { stepId: number }): DocConsumption[] {
	const rows = db
		.select({ mv: stockMove, rec: stockRecord, p: part })
		.from(stockMove)
		.innerJoin(stockRecord, eq(stockRecord.id, stockMove.stockId))
		.innerJoin(part, eq(part.id, stockRecord.partId))
		.where(
			and(
				eq(stockMove.executionId, m.exec.id),
				eq(stockMove.kind, 'consume'),
				only ? eq(stockMove.stepExecutionId, only.stepId) : undefined
			)
		)
		.orderBy(stockMove.id)
		.all();
	const returned = returnedMoves(db, m.exec.id);
	return rows.map(({ mv, rec, p }) => ({
		id: mv.id,
		stockId: rec.id,
		partId: p.id,
		partNumber: p.internalPn,
		partName: p.name,
		opalNumber: rec.opalNumber,
		quantity: formatQty(-mv.qty as Qty),
		uom: p.unitOfMeasure,
		lotNumber: rec.lotNumber,
		location: rec.location,
		usage: mv.reason === 'tooling' ? 'tooling' : 'consume',
		stepId: mv.stepExecutionId,
		stepNumber: mv.stepExecutionId === null ? null : (m.byId.get(mv.stepExecutionId)?.number ?? null),
		putBack: returned.has(mv.id)
	}));
}

export function listConsumptions(ctx: Pick<Ctx, 'db'>, executionId: number, stepId?: number) {
	const m = loadModel(ctx.db, executionId);
	if (stepId !== undefined) getRow(m, stepId);
	return consumptionRows(ctx.db, m, stepId === undefined ? undefined : { stepId });
}

// ---------------------------------------------------------------- kit check

/** Stock for every line of the reconciliation: step kits and released redlines draw on it too, and tooling must be there. */
export function kitAvailability(ctx: Pick<Ctx, 'db'>, executionId: number) {
	const m = loadModel(ctx.db, executionId);
	const { kitItems, tooling } = reconcile(ctx.db, m);
	const tools = tooling.filter((t) => !kitItems.some((k) => k.partId === t.partId)).map((t) => ({ ...t, qtyRequired: t.quantity }));
	const items = [...kitItems, ...tools].map((k) => {
		const stock = balancesForPart(ctx, k.partId).filter((b) => b.balance > 0);
		const available = stock.reduce((n, b) => n + b.balance, 0) as Qty;
		return {
			partId: k.partId,
			partNumber: k.partNumber,
			partName: k.partName,
			uom: k.uom,
			quantityRequired: k.qtyRequired,
			quantityAvailable: formatQty(available),
			isAvailable: available >= parseQty(k.qtyRequired),
			locations: stock.map((b) => ({
				stockId: b.stockId,
				opalNumber: b.opalNumber,
				location: b.location,
				lotNumber: b.lotNumber,
				quantity: formatQty(b.balance)
			}))
		};
	});
	return { executionId, allAvailable: items.every((i) => i.isAvailable), items };
}

// ---------------------------------------------------------------- consume

function intoOther(stockId: number, into: number | null): number | null {
	if (into !== null && stockId === into) throw new OpalError(422, 'invalid_input', 'A unit cannot go into itself', { into: 'the same unit' });
	return into;
}

/** Material moves belong to the work done; a closed work order's record stays as signed. */
function requireOpen(m: Model) {
	if (!isActive(m.exec)) {
		throw new OpalError(409, 'execution_closed', `Material does not move on a work order that is ${m.exec.status.replace('_', ' ')}`);
	}
}

interface Line {
	stockId: number;
	quantity: string;
	usage: 'consume' | 'tooling';
	into?: string | null;
}

export function consume(ctx: Ctx, input: { id: number; stepId?: number; items: Line[]; notes?: string | null }) {
	const m = loadModel(ctx.db, input.id);
	requireOpen(m);
	const row = input.stepId === undefined ? null : getRow(m, input.stepId);
	if (row?.draft) throw new OpalError(409, 'redline_draft', `${row.number} is part of a draft redline; nothing is consumed there until it is released`);
	const stocks = ctx.db
		.select({ id: stockRecord.id, partId: stockRecord.partId })
		.from(stockRecord)
		.where(inArray(stockRecord.id, input.items.map((i) => i.stockId)))
		.all();
	const byId = new Map(stocks.map((s) => [s.id, s]));
	for (const i of input.items) if (!byId.has(i.stockId)) throw notFound(`Stock record ${i.stockId}`);
	// A consumption never references a draft part.
	ensurePartsActive(ctx, stocks.map((s) => s.partId), row ? 'step consumption' : 'procedure consumption');
	const links = { executionId: m.exec.id, ...(row ? { stepExecutionId: row.id } : {}) };
	for (const i of input.items) {
		if (i.into && i.usage === 'tooling') throw new OpalError(422, 'invalid_input', 'Tooling is returned; only consumed material is installed', { into: 'consume only' });
	}
	const moveIds: number[] = [];
	for (const i of input.items) {
		const mv = consumeStock(ctx, {
			stockId: i.stockId,
			quantity: parseQty(i.quantity),
			tooling: i.usage === 'tooling',
			notes: input.notes,
			intoStockId: i.into ? intoOther(i.stockId, intoStockOf(m, i.into)) : null,
			links
		});
		moveIds.push(mv.id);
	}
	const mm = loadModel(ctx.db, input.id);
	const done = new Set(moveIds);
	return consumptionRows(ctx.db, mm)
		.filter((c) => done.has(c.id))
		.map((c) => ({
			id: c.id,
			stockId: c.stockId,
			partId: c.partId,
			partName: c.partName,
			quantity: c.quantity,
			location: c.location,
			lotNumber: c.lotNumber
		}));
}

// ---------------------------------------------------------------- production

type OutputPlan = typeof executionOutput.$inferSelect;

/** Reserve the record a build will book its output on: an OPAL number and a serial, with nothing on hand. */
export function reserveOutput(ctx: Ctx, exec: { id: number; woNumber: string }, p: typeof part.$inferSelect, quantity: Qty): OutputPlan {
	const stock = createStockRecord(ctx, {
		partId: p.id,
		location: '',
		lotNumber: exec.woNumber,
		serialNumber: nextSerial(ctx, p.internalPn),
		sourceType: 'production'
	});
	return insert(ctx, executionOutput, { executionId: exec.id, stockId: stock.id, quantity });
}

function produceMoves(db: Db, executionId: number) {
	return db
		.select()
		.from(stockMove)
		.where(and(eq(stockMove.executionId, executionId), eq(stockMove.kind, 'produce')))
		.orderBy(stockMove.id)
		.all();
}

export function productionRows(db: Db, m: Model): ProductionRow[] {
	const plans = db.select().from(executionOutput).where(eq(executionOutput.executionId, m.exec.id)).orderBy(executionOutput.id).all();
	const moves = produceMoves(db, m.exec.id);
	const stockIds = [...new Set([...plans.map((p) => p.stockId), ...moves.map((x) => x.stockId)])];
	if (!stockIds.length) return [];
	const recs = new Map(
		db
			.select({ rec: stockRecord, p: part })
			.from(stockRecord)
			.innerJoin(part, eq(part.id, stockRecord.partId))
			.where(inArray(stockRecord.id, stockIds))
			.all()
			.map((r) => [r.rec.id, r])
	);
	const out: ProductionRow[] = [];
	const row = (stockId: number, qty: number, status: ProductionRow['status']): ProductionRow => {
		const { rec, p } = recs.get(stockId)!;
		return {
			id: stockId,
			stockId,
			partId: p.id,
			partNumber: p.internalPn,
			partName: p.name,
			serialNumber: rec.serialNumber,
			opalNumber: rec.opalNumber,
			quantity: formatQty(qty as Qty),
			uom: p.unitOfMeasure,
			lotNumber: rec.lotNumber,
			location: rec.location,
			status
		};
	};
	const booked = new Map<number, number>();
	for (const mv of moves) booked.set(mv.stockId, (booked.get(mv.stockId) ?? 0) + mv.qty);
	const planned = new Set(plans.map((p) => p.stockId));
	// Only an order nobody started can be voided, so its output never got past the plan.
	const unstarted = m.exec.status === 'cut' || m.exec.status === 'void';
	for (const p of plans) {
		out.push(row(p.stockId, booked.get(p.stockId) ?? p.quantity, booked.has(p.stockId) ? 'completed' : unstarted ? 'planned' : 'wip'));
	}
	for (const [stockId, qty] of booked) if (!planned.has(stockId)) out.push(row(stockId, qty, 'completed'));
	return out;
}

export function listProductions(ctx: Pick<Ctx, 'db'>, executionId: number) {
	return productionRows(ctx.db, loadModel(ctx.db, executionId));
}

export function outputsOf(ctx: Pick<Ctx, 'db'>, executionId: number) {
	const m = loadModel(ctx.db, executionId);
	const parts = new Map(
		m.snapshot.outputs.length
			? ctx.db.select().from(part).where(inArray(part.id, m.snapshot.outputs.map((o) => o.partId))).all().map((p) => [p.id, p])
			: []
	);
	return m.snapshot.outputs.map((o) => ({
		partId: o.partId,
		partNumber: parts.get(o.partId)!.internalPn,
		partName: parts.get(o.partId)!.name,
		uom: parts.get(o.partId)!.unitOfMeasure,
		quantity: o.quantity
	}));
}

/** What keeps a work order from completing also keeps what it makes off the shelf. */
function requireNoHold(db: Db, m: Model) {
	const held = holdingIssues(db, m.exec.id).map((i) => i.issueNumber);
	if (held.length) {
		throw new OpalError(409, 'execution_held', `${m.exec.woNumber} is held: its output goes into stock after ${held.join(', ')} has a signed disposition`);
	}
}

export function produce(
	ctx: Ctx,
	input: {
		id: number;
		items: { partId: number; quantity: string; location: string; lotNumber?: string | null; serialNumber?: string | null }[];
		notes?: string | null;
	}
) {
	const m = loadModel(ctx.db, input.id);
	requireOpen(m);
	requireNoHold(ctx.db, m);
	// A produced as-built item is a physical reference: draft parts block it.
	ensurePartsActive(ctx, input.items.map((i) => i.partId), 'production output (as-built)');
	const stockIds: number[] = [];
	for (const i of input.items) {
		const r = produceStock(ctx, {
			partId: i.partId,
			quantity: parseQty(i.quantity),
			location: i.location,
			lotNumber: i.lotNumber,
			serialNumber: i.serialNumber,
			notes: input.notes,
			links: { executionId: m.exec.id }
		});
		stockIds.push(r.stock.id);
	}
	const made = new Set(stockIds);
	return productionRows(ctx.db, loadModel(ctx.db, input.id)).filter((p) => made.has(p.stockId));
}

// ---------------------------------------------------------------- reconciliation

/**
 * Consume moves this order took back: a unit it installed and then returned to stock. Each return
 * cancels the last install of that unit before it. A unit an earlier order installed cancels none.
 */
function returnedMoves(db: Db, executionId: number): Set<number> {
	const out = new Set<number>();
	const rows = db
		.select({ id: stockMove.id, stockId: stockMove.stockId })
		.from(stockMove)
		.where(and(eq(stockMove.executionId, executionId), eq(stockMove.kind, 'consume')))
		.orderBy(stockMove.id)
		.all();
	const returns = db
		.select({ stockId: componentRemoval.stockId, moveId: componentRemoval.returnMoveId })
		.from(componentRemoval)
		.where(and(eq(componentRemoval.executionId, executionId), isNotNull(componentRemoval.returnMoveId)))
		.orderBy(componentRemoval.id)
		.all();
	for (const r of returns) {
		const install = rows.findLast((c) => c.stockId === r.stockId && c.id < r.moveId! && !out.has(c.id));
		if (install) out.add(install.id);
	}
	return out;
}

/** Planned kit lines replaced by a released redline: `${stepId}:${partId}` to the redline OP. */
export function struckLines(m: Model): Map<string, Row> {
	const out = new Map<string, Row>();
	for (const r of m.rows) {
		if (r.level !== 0 || !r.adhoc || r.draft) continue;
		for (const x of r.adhoc.strikes ?? []) out.set(`${x.stepId}:${x.partId}`, r);
	}
	return out;
}

/** Contingency OPs somebody worked on: a step of theirs is done, or material went out at one. */
function enteredContingencies(m: Model, consumed: DocConsumption[]): Set<number> {
	const at = new Set(consumed.map((c) => c.stepId));
	const worked = m.rows.filter((r) => at.has(r.id) || r.se.status === 'completed' || r.se.status === 'awaiting_signoff');
	return new Set(worked.map((r) => opRowOf(m, r)).filter((op) => op.isContingency).map((op) => op.id));
}

/**
 * The kit against what was consumed. Expected is the procedure kit and every consumed step kit
 * line, released redline steps included, less the lines a released redline replaced. A contingency
 * OP asks for its parts only once somebody works on it. A replaced
 * line is listed apart with what was consumed at its step before the redline, so that consumption
 * is neither counted against the new plan nor reported as unplanned. A unit put back on the shelf
 * was not used up.
 */
export function reconcile(db: Db, m: Model) {
	const struck = struckLines(m);
	const consumed = new Map<number, number>();
	const consumedAt = new Map<string, number>();
	const rows = consumptionRows(db, m).filter((c) => c.usage === 'consume');
	for (const c of rows) {
		if (c.putBack) continue;
		const at = `${c.stepId}:${c.partId}`;
		consumedAt.set(at, (consumedAt.get(at) ?? 0) + parseQty(c.quantity));
		if (struck.has(at)) continue;
		consumed.set(c.partId, (consumed.get(c.partId) ?? 0) + parseQty(c.quantity));
	}
	const entered = enteredContingencies(m, rows);
	const expected = new Map<number, number>();
	const addedBy = new Map<number, string>();
	const add = (partId: number, qty: string) => expected.set(partId, (expected.get(partId) ?? 0) + parseQty(qty));
	for (const k of m.snapshot.kit) if (k.usage !== 'tooling' && !struck.has(`null:${k.partId}`)) add(k.partId, k.quantity);
	for (const r of m.rows) {
		const op = opRowOf(m, r);
		if (r.draft || (op.isContingency && !entered.has(op.id))) continue;
		for (const k of r.kit) {
			if (k.usage !== 'consume' || struck.has(`${r.id}:${k.partId}`)) continue;
			// A skipped step asks for no more than what was drawn there before the skip.
			const drawn = Math.min(consumedAt.get(`${r.id}:${k.partId}`) ?? 0, parseQty(k.quantity));
			if (r.se.status === 'skipped' && !drawn) continue;
			add(k.partId, r.se.status === 'skipped' ? formatQty(drawn as Qty) : k.quantity);
			if (r.adhoc && !addedBy.has(k.partId)) addedBy.set(k.partId, op.number);
		}
	}
	const struckRows = [...struck].map(([key, op]) => {
		const [step, partId] = key.split(':');
		const stepId = step === 'null' ? null : Number(step);
		const row = stepId === null ? null : (m.byId.get(stepId) ?? null);
		const line = (row ? row.kit : m.snapshot.kit).find((k) => k.partId === Number(partId));
		return { key, stepId, row, partId: Number(partId), quantity: line?.quantity ?? '0', op };
	});
	const tools = m.snapshot.kit.filter((k) => k.usage === 'tooling' && !struck.has(`null:${k.partId}`));
	const ids = [...new Set([...expected.keys(), ...consumed.keys(), ...[...struckRows, ...tools].map((x) => x.partId)])];
	const parts = new Map(ids.length ? db.select().from(part).where(inArray(part.id, ids)).all().map((p) => [p.id, p]) : []);
	const left = kitLeft(m, struck, rows);
	const kitItems = [...expected].map(([partId, req]) => {
		const got = consumed.get(partId) ?? 0;
		consumed.delete(partId);
		const p = parts.get(partId)!;
		return {
			partId,
			partNumber: p.internalPn,
			partName: p.name,
			uom: p.unitOfMeasure,
			qtyRequired: formatQty(req as Qty),
			qtyConsumed: formatQty(got as Qty),
			qtyKitLeft: formatQty(left.get(partId) ?? (0 as Qty)),
			variance: formatQty((got - req) as Qty),
			addedBy: addedBy.get(partId) ?? null
		};
	});
	const struckOut = struckRows.map((x) => {
		const p = parts.get(x.partId)!;
		return {
			partId: x.partId,
			partNumber: p.internalPn,
			partName: p.name,
			uom: p.unitOfMeasure,
			quantity: x.quantity,
			qtyConsumed: formatQty((consumedAt.get(x.key) ?? 0) as Qty),
			stepNumber: x.row?.number ?? null,
			redline: x.op.number,
			redlineStepId: x.op.id
		};
	});
	const unplanned = [...consumed].map(([partId, qty]) => {
		const p = parts.get(partId)!;
		return { partId, partNumber: p.internalPn, partName: p.name, uom: p.unitOfMeasure, qtyConsumed: formatQty(qty as Qty) };
	});
	const tooling = tools.map((k) => {
		const p = parts.get(k.partId)!;
		return { partId: k.partId, partNumber: p.internalPn, partName: p.name, uom: p.unitOfMeasure, quantity: k.quantity };
	});
	return { kitItems, struck: struckOut, tooling, unplanned };
}

/**
 * What the procedure kit itself still needs, per part: the share a work order may consume outside a
 * step. A step's line is drawn at its step, so what a step drew fills that line first, and only what
 * it drew beyond the line counts here.
 */
function kitLeft(m: Model, struck: Map<string, Row>, rows: DocConsumption[]): Map<number, Qty> {
	const left = new Map<number, Qty>();
	for (const k of m.snapshot.kit) if (k.usage !== 'tooling' && !struck.has(`null:${k.partId}`)) left.set(k.partId, parseQty(k.quantity));
	const drawn = new Map<string, { stepId: number | null; partId: number; qty: number }>();
	for (const c of rows) {
		const at = `${c.stepId}:${c.partId}`;
		if (c.usage !== 'consume' || c.putBack || !left.has(c.partId) || struck.has(at)) continue;
		const d = drawn.get(at) ?? { stepId: c.stepId, partId: c.partId, qty: 0 };
		drawn.set(at, { ...d, qty: d.qty + parseQty(c.quantity) });
	}
	for (const d of drawn.values()) {
		const line = d.stepId === null ? undefined : m.byId.get(d.stepId)?.kit.find((k) => k.partId === d.partId && k.usage === 'consume');
		const beyond = Math.max(0, d.qty - (line ? parseQty(line.quantity) : 0));
		left.set(d.partId, Math.max(0, left.get(d.partId)! - beyond) as Qty);
	}
	return left;
}

export function bom(ctx: Pick<Ctx, 'db'>, executionId: number) {
	const m = loadModel(ctx.db, executionId);
	return { ...reconcile(ctx.db, m), outputs: productionRows(ctx.db, m) };
}

// ---------------------------------------------------------------- finalize

/** Planned outputs nothing was booked against yet. */
export function unbooked(db: Db, executionId: number): OutputPlan[] {
	const booked = new Set(produceMoves(db, executionId).map((x) => x.stockId));
	return db
		.select()
		.from(executionOutput)
		.where(eq(executionOutput.executionId, executionId))
		.all()
		.filter((p) => !booked.has(p.stockId));
}

/**
 * One plan per unit. Releases up to 2.0.0 reserved a single record for several serialized units,
 * which finalize cannot book, so the units with no record get theirs here.
 */
function perUnit(ctx: Ctx, m: Model, plan: OutputPlan): OutputPlan[] {
	const { p } = ctx.db
		.select({ p: part })
		.from(stockRecord)
		.innerJoin(part, eq(part.id, stockRecord.partId))
		.where(eq(stockRecord.id, plan.stockId))
		.get()!;
	const [first, ...rest] = outputRecords(p, plan.quantity as Qty);
	if (!rest.length) return [plan];
	return [update(ctx, executionOutput, plan.id, { quantity: first }), ...rest.map((q) => reserveOutput(ctx, m.exec, p, q))];
}

export function finalize(ctx: Ctx, input: { id: number; location: string; notes?: string | null }) {
	const m = loadModel(ctx.db, input.id);
	if (m.exec.status !== 'completed') throw new OpalError(409, 'not_completed', 'Execution must be completed before finalizing production');
	requireNoHold(ctx.db, m);
	const plans = unbooked(ctx.db, input.id).flatMap((p) => perUnit(ctx, m, p));
	if (!plans.length) throw new OpalError(409, 'nothing_to_finalize', 'No planned production to finalize');
	// Components: consume moves of this execution not yet linked to an assembly. A move links to
	// one assembly only, so with several outputs the components go to the first.
	const componentMoveIds = ctx.db
		.select({ id: stockMove.id })
		.from(stockMove)
		.where(
			and(
				eq(stockMove.executionId, input.id),
				eq(stockMove.kind, 'consume'),
				isNull(stockMove.intoStockId),
				sql`${stockMove.qty} < 0`
			)
		)
		.all()
		.map((x) => x.id);
	const location = input.location.trim();
	plans.forEach((p, n) => {
		update(ctx, stockRecord, p.stockId, { location });
		produceStock(ctx, {
			stockId: p.stockId,
			quantity: p.quantity as Qty,
			notes: input.notes,
			componentMoveIds: n === 0 ? componentMoveIds : [],
			links: { executionId: input.id }
		});
	});
	const done = new Set(plans.map((p) => p.stockId));
	return { executionId: input.id, productions: productionRows(ctx.db, loadModel(ctx.db, input.id)).filter((p) => done.has(p.stockId)) };
}

