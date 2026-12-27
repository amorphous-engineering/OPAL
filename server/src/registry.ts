/**
 * Binds handlers to contracts and mounts them on Hono. Each implemented
 * contract becomes one route below /api; src/mcp reads the same list.
 */
import {
	type ApiErrorBody,
	OpalError,
	type OpContract,
	type OpInput,
	type OpOutput,
	forbidden,
	unauthenticated
} from '@opal/shared';
import { appendFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { z } from 'zod';
import { requestBase } from './auth/base-url.ts';
import { keepConnectionOpen, publicBodyLimit } from './http/limits.ts';
import { clientIp } from './auth/client-ip.ts';
import { browserHost } from './auth/host-guard.ts';
import { requireScope } from './auth/scope.ts';
import { type Actor, type CookieJar, type Ctx, type RequestInfo } from './context.ts';
import { holdsGate } from './services/org/gates.ts';
import { publish } from './services/platform/events.ts';
import { canonicalInput, displayOutput } from './numbers.ts';
import { numbersFor } from './services/org/project.ts';
import type { Db } from './db/client.ts';

export interface Impl<C extends OpContract = OpContract> {
	contract: C;
	handler: (ctx: Ctx, input: z.output<C['input']>) => OpOutput<C> | Promise<OpOutput<C>>;
	/**
	 * The handler runs outside the write queue and enters it through `ctx.write`. For operations
	 * that hash passwords: a hash takes hundreds of milliseconds and must not hold the queue, or
	 * one person's requests would stall every other write. Also for admin operations that wait on
	 * the network before they write.
	 */
	verifyFirst?: boolean;
	/** The operation can wait on the network past the idle timeout, so its connection stays open. */
	longRunning?: boolean;
}

export function implement<C extends OpContract>(
	contract: C,
	handler: Impl<C>['handler'],
	opts?: { verifyFirst?: boolean; longRunning?: boolean }
): Impl<C> {
	if (opts?.verifyFirst && !['public', 'signed-in', 'admin'].includes(contract.access)) {
		throw new Error(`${contract.name}: verifyFirst is not for operations behind a gate`);
	}
	return { contract, handler, verifyFirst: opts?.verifyFirst, longRunning: opts?.longRunning };
}

/**
 * SQLite has one connection and handlers can await, so two write operations
 * could interleave inside one transaction. Writes run one at a time.
 */
let writeQueue: Promise<unknown> = Promise.resolve();
export function serialized<T>(fn: () => Promise<T>): Promise<T> {
	const run = writeQueue.then(fn, fn);
	writeQueue = run.catch(() => undefined);
	return run;
}

export function checkAccess(db: Db, contract: OpContract, actor: Actor): void {
	if (contract.access === 'public') return;
	if (actor.kind === 'anonymous') throw unauthenticated();
	if (contract.humanOnly && actor.kind === 'token') {
		throw forbidden('This action needs a signed-in person, not an API token');
	}
	requireScope(actor, contract.name);
	if (contract.access !== 'signed-in' && !holdsGate(db, actor, contract.access)) throw forbidden();
}

function zodFields(err: z.ZodError): Record<string, string> {
	const fields: Record<string, string> = {};
	for (const issue of err.issues) fields[issue.path.join('.') || '_'] = issue.message;
	return fields;
}

/**
 * Run one operation: validate input, check access, run the handler (in a
 * transaction for writes, which checks access again), validate output. Used
 * by HTTP and MCP alike.
 */
/**
 * OPAL_OP_COVERAGE=<file>: append the name of every operation a test run calls (once per
 * process). scripts/op-coverage.ts compares the file with the full operation list.
 */
const coverageFile = process.env.OPAL_OP_COVERAGE;
const called = new Set<string>();
function recordCall(name: string): void {
	if (!coverageFile || called.has(name)) return;
	called.add(name);
	appendFileSync(coverageFile, `${name}\n`);
}

/**
 * POST operations that never write to SQLite: skip the write transaction queue and never
 * broadcast a data_changed cache invalidation.
 */
const READ_ONLY_POST_OPS = new Set(['presence.heartbeat', 'parts.numbersIn']);

/**
 * Operations whose writes only touch ephemeral presence or sign-in sessions and do not alter
 * cached read views for other pages or users.
 */
const SILENT_WRITE_OPS = new Set([
	'execution.join',
	'execution.leave',
	'auth.login',
	'auth.logout',
	'auth.passkey.loginBegin',
	'auth.passkey.loginFinish'
]);

export async function runOp<C extends OpContract>(
	impl: Impl<C>,
	db: Db,
	actor: Actor,
	rawInput: unknown,
	/** Reads the actor again from the same credential. A write asks once it holds the queue. */
	actorNow: () => Actor | Promise<Actor>,
	http?: { cookies: CookieJar; request: RequestInfo; accessChecked?: boolean }
): Promise<OpOutput<C>> {
	const { contract } = impl;
	recordCall(contract.name);
	if (!http?.accessChecked) checkAccess(db, contract, actor);
	const codec = numbersFor(db);
	try {
		const out = await execute(impl, db, actor, canonicalInput(rawInput, codec), actorNow, http);
		// A CSV file is one string, where a typed lot and a stored number look alike. Its writer
		// shows the numbers row by row.
		return contract.produces === 'text/csv' ? out : displayOutput(out, codec);
	} catch (e) {
		// An error message may name a record by its stored number.
		if (e instanceof OpalError) {
			const fields =
				e.fields &&
				Object.fromEntries(Object.entries(e.fields).map(([k, v]) => [codec.display(k), codec.display(v)]));
			throw new OpalError(e.status, e.code, codec.display(e.message), fields);
		}
		throw e;
	}
}

async function execute<C extends OpContract>(
	impl: Impl<C>,
	db: Db,
	actor: Actor,
	rawInput: unknown,
	actorNow: () => Actor | Promise<Actor>,
	http?: { cookies: CookieJar; request: RequestInfo }
): Promise<OpOutput<C>> {
	const { contract } = impl;
	const parsed = contract.input.safeParse(rawInput);
	if (!parsed.success) {
		throw new OpalError(422, 'invalid_input', 'Invalid input', zodFields(parsed.error));
	}
	const ctx: Ctx = { db, actor, op: contract.name, invocation: crypto.randomUUID(), ...http };
	const transaction = <T>(fn: () => Promise<T>): Promise<T> =>
		serialized(async () => {
			db.run(sql`BEGIN IMMEDIATE`);
			try {
				// The write may have waited behind the one that ended this session or took this role away.
				ctx.actor = await actorNow();
				checkAccess(db, contract, ctx.actor);
				const out = await fn();
				db.run(sql`COMMIT`);
				if (!SILENT_WRITE_OPS.has(contract.name)) {
					publish({ type: 'data_changed', data: { domain: contract.name.split('.')[0]! } });
				}
				return out;
			} catch (e) {
				db.run(sql`ROLLBACK`);
				throw e;
			}
		});
	if (impl.verifyFirst && contract.method !== 'GET') {
		ctx.write = (fn) => transaction(async () => fn());
	} else {
		ctx.write = async (fn) => fn();
	}
	const exec = async () => contract.output.parse(await impl.handler(ctx, parsed.data as z.output<C['input']>)) as OpOutput<C>;
	if (contract.method === 'GET' || impl.verifyFirst || READ_ONLY_POST_OPS.has(contract.name)) return exec();
	return transaction(exec);
}

export type ResolveActor = (c: Context) => Actor | Promise<Actor>;

/** Deeper than any operation's input. The input walkers recurse, so a deeper body is refused before they run. */
const MAX_INPUT_DEPTH = 32;

function isPlainInput(input: unknown): boolean {
	if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
	let level: unknown[] = [input];
	for (let depth = 0; level.length; depth++) {
		if (depth > MAX_INPUT_DEPTH) return false;
		level = level.flatMap((v) => (v !== null && typeof v === 'object' ? Object.values(v) : []));
	}
	return true;
}

export function mountOps(app: Hono, impls: Impl[], db: Db, resolveActor: ResolveActor): void {
	const seen = new Set<string>();
	for (const impl of impls) {
		const c = impl.contract;
		if (seen.has(c.name)) throw new Error(`Duplicate operation ${c.name}`);
		seen.add(c.name);
		if (c.access === 'public') app.on(c.method, `/api${c.path}`, publicBodyLimit);
		app.on(c.method, `/api${c.path}`, async (hc) => {
			// Before the body is read: a caller who may not run this costs no parsing.
			const actor = await resolveActor(hc);
			checkAccess(db, c, actor);
			let input: Record<string, unknown> = {};
			if (c.method === 'GET' || c.method === 'DELETE') {
				input = Object.fromEntries(new URL(hc.req.url).searchParams);
			} else if (hc.req.header('content-type')?.includes('application/json')) {
				// An empty JSON body means no input fields, not a malformed request.
				const text = await hc.req.text();
				try {
					input = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {};
				} catch {
					throw new OpalError(400, 'invalid_json', 'Request body is not valid JSON');
				}
				if (!isPlainInput(input)) throw new OpalError(400, 'invalid_json', 'Request body must be a JSON object');
			}
			Object.assign(input, hc.req.param());
			// Only once the body has arrived: until then the idle timeout is what closes a request
			// nobody finishes.
			if (impl.longRunning) keepConnectionOpen(hc);
			const out = await runOp(impl, db, actor, input as OpInput<typeof c>, () => resolveActor(hc), {
				cookies: cookieJar(hc),
				request: {
					userAgent: hc.req.header('user-agent') ?? null,
					ip: clientIp(hc),
					host: browserHost(hc)
				},
				accessChecked: true
			});
			if (c.produces) {
				const headers: Record<string, string> = { 'content-type': `${c.produces}; charset=utf-8` };
				if (c.filename) headers['content-disposition'] = `attachment; filename="${c.filename}"`;
				return hc.body(String(out), 200, headers);
			}
			return hc.json(out as object, c.method === 'POST' && c.name.endsWith('.create') ? 201 : 200);
		});
	}
}

export function errorResponse(err: unknown): { status: number; body: ApiErrorBody } {
	if (err instanceof OpalError) return { status: err.status, body: err.body() };
	// A unique constraint the service did not check first is still a conflict, not a crash.
	if ((err as { code?: string })?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
		return { status: 409, body: { error: 'duplicate', message: 'A record with this value exists' } };
	}
	// The client hung up partway through its request. Nothing failed here, and logging a stack per
	// dropped connection would let anyone pad the log.
	if ((err as { name?: string })?.name === 'AbortError') {
		return { status: 400, body: { error: 'aborted', message: 'The request was cancelled' } };
	}
	console.error(err);
	return { status: 500, body: { error: 'internal', message: 'Internal error' } };
}

function cookieJar(c: Context): CookieJar {
	return {
		get: (name) => getCookie(c, name),
		set: (name, value, opts) => setCookie(c, name, value, { path: '/', ...opts }),
		delete: (name, opts) => deleteCookie(c, name, { path: '/', ...opts }),
		// The same answer everywhere: OPAL_PUBLIC_URL, else the scheme seen through a trusted proxy.
		secure: requestBase(c).secure
	};
}
