/**
 * Undo last action (decision O4).
 *
 * Only an operation that registers itself as reversible can be undone. There
 * is no generic replay of audit rows: the area that owns the operation says
 * how to reverse it, usually with `revertRows` limited to its own tables.
 *
 *   registerReversible('parts.create', {
 *     revert: (ctx, rows) => revertRows(ctx, rows, { part }),
 *   });
 *
 * "Last action" is the caller's newest audit group from the last hour, skipping
 * undo's own rows and groups already undone. If that group's operation is not
 * reversible, undo refuses: it never reaches past it.
 */
import { conflict, contracts, forbidden, notFound, now, type OpContract } from '@opal/shared';
import { and, desc, eq, getTableName, gte, is, ne } from 'drizzle-orm';
import { getTableConfig, type SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { actorUserId, type Ctx } from '../../context.ts';
import * as schema from '../../db/schema/index.ts';
import { insert, remove, update } from '../../write.ts';
import { holdsGate } from '../org/gates.ts';
import { auditEntries } from './audit.ts';
import { entityLabel } from './entities.ts';

const { attachment, auditLog, dataset, procedure, undoMark } = schema;

const REDACTED_MARK = '[redacted]';
export const UNDO_WINDOW_MS = 60 * 60 * 1000;

export type AuditRow = typeof auditLog.$inferSelect;
type AnyTable = SQLiteTable & { id: any; $inferInsert: any; $inferSelect: any };

export interface Reversible {
	/** Reverse the group. `rows` are oldest first. Use `revertRows` or write the reversal by hand. */
	revert(ctx: Ctx, rows: AuditRow[]): void | { summary?: string };
	/**
	 * How many of `rows` (newest first, same operation, same user) belong to the
	 * last call. Default: up to and including the first `create`, else 1.
	 */
	group?(rows: AuditRow[]): number;
	/**
	 * Extra check for rules the contract's access gate does not cover (for example "others edit only
	 * themselves"). Throw `forbidden()` to refuse. Runs against the actor at undo time.
	 */
	authorize?(ctx: Ctx, rows: AuditRow[]): void;
	/** Text for the confirmation. Default: the audit entry's action, entity and record. */
	describe?(ctx: Ctx, rows: AuditRow[]): string;
}

const reversible = new Map<string, Reversible>();

/** Mark an operation as reversible. Call at module load, next to the operation's binding. */
export function registerReversible(opName: string, spec: Reversible): void {
	reversible.set(opName, spec);
}

export function isReversible(opName: string): boolean {
	return reversible.has(opName);
}

let byName: Map<string, OpContract> | undefined;
function contractOf(name: string): OpContract | undefined {
	byName ??= new Map(
		Object.values(contracts).flatMap((area) => Object.values(area as Record<string, Record<string, OpContract>>).flatMap((g) => Object.values(g)))
			.map((c) => [c.name, c])
	);
	return byName.get(name);
}

/** An undo needs the authority of the operation it reverses, held by the actor now. */
function assertMayUndo(ctx: Ctx, c: Candidate & { spec: Reversible }): void {
	const op = c.rows[0]!.op;
	const contract = contractOf(op);
	// Only test operations lack a contract. Every real reversible operation is bound to one.
	if (contract && contract.access !== 'public' && contract.access !== 'signed-in' && !holdsGate(ctx.db, ctx.actor, contract.access)) {
		throw forbidden(`Undoing ${op} needs the access that ${op} needs`);
	}
	if (contract?.humanOnly && ctx.actor.kind === 'token') throw forbidden('This action needs a signed-in person, not an API token');
	c.spec.authorize?.(ctx, c.rows);
}

const defaultGroup = (rows: AuditRow[]): number => {
	const i = rows.findIndex((r) => r.action === 'create');
	return i === -1 ? 1 : i + 1;
};

/** Table name -> the columns that hold the id of one of its rows. */
let referrers: Map<string, SQLiteColumn[]> | undefined;
function referrersOf(tableName: string): SQLiteColumn[] {
	if (!referrers) {
		// A dataset names its procedure without a foreign key.
		referrers = new Map([[getTableName(procedure), [dataset.procedureId as SQLiteColumn]]]);
		for (const t of Object.values(schema)) {
			if (!is(t, SQLiteTable)) continue;
			for (const fk of getTableConfig(t).foreignKeys) {
				const { foreignTable, columns } = fk.reference();
				const name = getTableName(foreignTable);
				referrers.set(name, [...(referrers.get(name) ?? []), ...columns]);
			}
		}
	}
	return referrers.get(tableName) ?? [];
}

/**
 * Does another record name this one, or a file belong to it? The database does not refuse all of
 * these: ON DELETE CASCADE takes the other record along, and SET NULL empties its field.
 */
function isReferenced(ctx: Ctx, tableName: string, id: number): boolean {
	const ofRecord = and(eq(attachment.ownerType, tableName), eq(attachment.ownerId, id));
	if (ctx.db.select({ id: attachment.id }).from(attachment).where(ofRecord).get()) return true;
	return referrersOf(tableName).some((c) => ctx.db.select({ id: c }).from(c.table).where(eq(c, id)).get() !== undefined);
}

const undoBlocked = () => conflict('undo_blocked', 'Other records now depend on this change, so it cannot be undone');

/**
 * Reverse audit rows on the given tables, newest first: a create is removed, an
 * update gets its previous values back, a delete is re-inserted. Refuses when
 * a later change touched the same record, or when another record names a created
 * one (so no one's newer work is lost).
 */
export function revertRows(ctx: Ctx, rows: AuditRow[], tables: Record<string, AnyTable>): void {
	assertUntouchedSince(ctx, rows);
	const skip = new Set(['id', 'createdAt', 'updatedAt']);
	// The audit row holds '[redacted]' for secrets. Writing it back would destroy the real value.
	const strip = (v: unknown) =>
		Object.fromEntries(Object.entries(v as object).filter(([k, x]) => !skip.has(k) && x !== REDACTED_MARK));
	try {
		for (const r of [...rows].reverse()) {
			const table = tables[r.entity];
			if (!table) throw conflict('not_reversible', `${entityLabel(r.entity)} cannot be reversed here`);
			if (r.action === 'create') {
				if (isReferenced(ctx, r.entity, r.entityId)) throw undoBlocked();
				remove(ctx, table, r.entityId);
			} else if (r.action === 'update') update(ctx, table, r.entityId, strip(r.before));
			else insert(ctx, table, { ...strip(r.before), id: r.entityId });
		}
	} catch (e) {
		if ((e as { code?: string })?.code?.startsWith('SQLITE_CONSTRAINT')) {
			throw undoBlocked();
		}
		throw e;
	}
}

/**
 * Refuse when any record in `rows` changed after the newest of them. Undo's own rows and the
 * changes already undone do not count: an edit undone first leaves the record as it was, so the
 * create below it can still go.
 */
export function assertUntouchedSince(ctx: Ctx, rows: AuditRow[]): void {
	const last = Math.max(...rows.map((r) => r.id));
	const undone = new Set(ctx.db.select({ id: undoMark.auditId }).from(undoMark).all().map((m) => m.id));
	for (const r of rows) {
		const later = ctx.db
			.select({ id: auditLog.id })
			.from(auditLog)
			.where(and(eq(auditLog.entity, r.entity), eq(auditLog.entityId, r.entityId), ne(auditLog.op, 'undo.last')))
			.orderBy(desc(auditLog.id))
			.all()
			.find((a) => !undone.has(a.id));
		if (later && later.id > last) {
			throw conflict('changed_since', 'The record changed after this action, so it cannot be undone');
		}
	}
}

interface Candidate {
	rows: AuditRow[]; // oldest first
	spec: Reversible | undefined;
}

function lastGroup(ctx: Ctx): Candidate | null {
	const userId = actorUserId(ctx.actor);
	if (userId === null) return null;
	const since = new Date(Date.now() - UNDO_WINDOW_MS).toISOString();
	const undone = new Set(
		ctx.db
			.select({ id: undoMark.auditId })
			.from(undoMark)
			.all()
			.map((m) => m.id)
	);
	const mine = ctx.db
		.select()
		.from(auditLog)
		.where(and(eq(auditLog.actorUserId, userId), gte(auditLog.at, since), ne(auditLog.op, 'undo.last')))
		.orderBy(desc(auditLog.id))
		.all()
		.filter((r) => !undone.has(r.id));
	const head = mine[0];
	if (!head) return null;
	const same: AuditRow[] = [];
	for (const r of mine) {
		if (r.op !== head.op) break;
		same.push(r);
	}
	const spec = reversible.get(head.op);
	const n = Math.min(same.length, (spec?.group ?? defaultGroup)(same));
	return { rows: same.slice(0, n).reverse(), spec };
}

export function preview(ctx: Ctx) {
	const c = lastGroup(ctx);
	if (!c) throw notFound('Recent action');
	const newest = c.rows.at(-1)!;
	const [entry] = auditEntries(ctx, [c.rows[0]!]);
	let summary = `${entry!.action.toUpperCase()} ${entry!.entityLabel}${entry!.recordLabel ? ` ${entry!.recordLabel}` : ''}`;
	if (entry!.action === 'update' && entry!.changes.length) {
		summary += ` (changed: ${entry!.changes
			.slice(0, 5)
			.map((x) => x.field)
			.join(', ')})`;
	}
	if (c.spec?.describe) summary = c.spec.describe(ctx, c.rows);
	// A rule the operation's own check enforces (the record is no longer pencil) shows here
	// too, so the offer matches what the server will do.
	let refusal: string | null = c.spec ? null : `The last action (${newest.op}) cannot be undone`;
	if (c.spec?.authorize) {
		try {
			c.spec.authorize(ctx, c.rows);
		} catch (e) {
			refusal = e instanceof Error ? e.message : 'This action cannot be undone';
		}
	}
	return { auditId: newest.id, op: newest.op, summary, at: newest.at, canUndo: refusal === null, reason: refusal };
}

export function undoLast(ctx: Ctx): { summary: string } {
	const c = lastGroup(ctx);
	if (!c) throw notFound('Recent action');
	if (!c.spec) throw conflict('not_reversible', `The last action (${c.rows[0]!.op}) cannot be undone`);
	assertMayUndo(ctx, { rows: c.rows, spec: c.spec });
	const described = preview(ctx).summary;
	const out = c.spec.revert(ctx, c.rows);
	const at = now();
	ctx.db
		.insert(undoMark)
		.values(c.rows.map((r) => ({ auditId: r.id, createdAt: at })))
		.run();
	return { summary: (out && out.summary) || `Reverted: ${described}` };
}

