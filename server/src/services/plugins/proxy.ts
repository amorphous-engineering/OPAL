/**
 * Plain routes that forward a request to a plugin process:
 *   ALL /plugins/<id>/<rest>  ->  http://127.0.0.1:<port>/<rest>        signed-in user or panel token
 *   ALL /hooks/<id>/<rest>    ->  http://127.0.0.1:<port>/hooks/<rest>   anyone, when the manifest allows hooks
 */
import { eq } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { requireScope } from '../../auth/scope.ts';
import { verifyPayload } from '../../auth/signing.ts';
import { keepConnectionOpen } from '../../http/limits.ts';
import { actorUserId } from '../../context.ts';
import type { Db } from '../../db/client.ts';
import { user } from '../../db/schema/index.ts';
import type { ResolveActor } from '../../registry.ts';
import { runtime } from './runtime.ts';
import { findPlugin } from './store.ts';

/** Never forwarded: the plugin must not see an OPAL session or token. */
const STRIP_REQUEST = new Set(['cookie', 'authorization', 'host', 'x-opal-panel', 'x-opal-user', 'connection', 'content-length']);
/** Bun's fetch has already decoded the body, and the connection is ours. */
const STRIP_RESPONSE = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie']);

const fail = (c: Context, status: 401 | 404 | 502 | 503, error: string, message: string) =>
	c.json({ error, message }, status);

/** The active user a request acts for: session, bearer token, or a panel token for this plugin. */
async function userOf(c: Context, db: Db, resolveActor: ResolveActor, key: string): Promise<number | null> {
	const panel = c.req.header('x-opal-panel') ?? c.req.query('pt');
	// A request that offers a panel token stands or falls with it: no fallback to the cookie.
	if (panel !== undefined) {
		const p = verifyPayload(panel);
		if (!p || p.k !== 'panel' || p.p !== key || typeof p.u !== 'number') return null;
		return db.select({ a: user.isActive }).from(user).where(eq(user.id, p.u)).get()?.a ? p.u : null;
	}
	const actor = await resolveActor(c);
	// A plugin's token must not reach another plugin's routes under its own user.
	requireScope(actor, 'plugins.proxy');
	return actorUserId(actor);
}

/**
 * Where a redirect leads, when that is on the plugin's own routes. The browser repeats a request
 * with the person's session at the new address, so no other address is passed on. The caller sends
 * this path and not the plugin's text: behind a TLS proxy the browser's page is https and this URL
 * is http, and the same text can mean another address there.
 */
function insideTarget(c: Context, key: string, location: string): string | null {
	const from = new URL(c.req.url);
	try {
		const to = new URL(location, from);
		const inside = to.origin === from.origin && [`/plugins/${key}/`, `/hooks/${key}/`].some((own) => to.pathname.startsWith(own));
		return inside ? to.pathname + to.search + to.hash : null;
	} catch {
		return null;
	}
}

async function forward(c: Context, key: string, port: number, upstreamPath: string, headers: Headers): Promise<Response> {
	const url = new URL(c.req.url);
	url.searchParams.delete('pt');
	const query = url.searchParams.toString();
	const hasBody = c.req.method !== 'GET' && c.req.method !== 'HEAD';
	let res: Response;
	try {
		res = await fetch(`http://127.0.0.1:${port}${upstreamPath}${query ? `?${query}` : ''}`, {
			method: c.req.method,
			headers,
			body: hasBody ? c.req.raw.body : undefined,
			// @ts-expect-error Bun and Node need `duplex` to send a stream
			duplex: 'half',
			redirect: 'manual'
		});
	} catch {
		return fail(c, 502, 'plugin_unreachable', 'The plugin did not answer');
	}
	const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
	const target = location === null ? null : insideTarget(c, key, location);
	if (location !== null && target === null) {
		void res.body?.cancel();
		return fail(c, 502, 'plugin_redirect_refused', 'The plugin sent a redirect to an address that is not its own');
	}
	const out = new Headers();
	res.headers.forEach((v, k) => {
		if (!STRIP_RESPONSE.has(k)) out.set(k, v);
	});
	if (target !== null) out.set('location', target);
	// Plugin pages share our origin: a page opened outside the panel iframe still gets no script rights on it.
	// Only this app's own pages may frame them (the panel iframe); the sandbox keeps the origin opaque.
	out.set('content-security-policy', "sandbox allow-scripts allow-forms allow-popups; frame-ancestors 'self'");
	out.set('x-frame-options', 'SAMEORIGIN');
	return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}

function forwardHeaders(c: Context): Headers {
	const h = new Headers();
	c.req.raw.headers.forEach((v, k) => {
		if (!STRIP_REQUEST.has(k)) h.set(k, v);
	});
	return h;
}

/** JSON a header can carry: a header value is Latin-1, and a name is not. `JSON.parse` reads the escapes back. */
const headerJson = (value: unknown) =>
	JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** Path after `/<prefix>/<id>`, with the query dropped. Empty when there is none. */
function restOf(c: Context, prefix: string, key: string): string {
	return new URL(c.req.url).pathname.slice(`/${prefix}/${key}`.length);
}

export function mountPluginProxy(app: Hono, db: Db, resolveActor: ResolveActor): void {
	app.all('/plugins/:id/*', async (c, next) => {
		const key = c.req.param('id');
		const rest = restOf(c, 'plugins', key);
		// `/plugins/<id>` alone is the app's own page for the plugin.
		if (rest === '') return next();
		const userId = await userOf(c, db, resolveActor, key);
		if (userId === null) return fail(c, 401, 'unauthenticated', 'Sign in required');
		const row = findPlugin(db, key);
		if (!row || !row.enabled) return fail(c, 404, 'not_found', 'Plugin not found');
		const port = runtime().port(key);
		if (port === null) return fail(c, 503, 'plugin_not_running', 'The plugin is not running');
		const person = db.select().from(user).where(eq(user.id, userId)).get();
		const headers = forwardHeaders(c);
		headers.set('x-opal-user', headerJson({ id: userId, name: person?.name ?? '', username: person?.username ?? '' }));
		// A plugin page may stream, or work a while before it answers. Hooks stay under the idle timeout:
		// they are anonymous, and a webhook sender gives up long before it.
		keepConnectionOpen(c);
		return forward(c, key, port, rest, headers);
	});

	app.all('/hooks/:id/*', async (c, next) => {
		const key = c.req.param('id');
		const rest = restOf(c, 'hooks', key);
		if (rest === '') return next();
		const row = findPlugin(db, key);
		if (!row || !row.enabled || !row.manifest.permissions.hooks) return fail(c, 404, 'not_found', 'Plugin not found');
		const port = runtime().port(key);
		if (port === null) return fail(c, 503, 'plugin_not_running', 'The plugin is not running');
		return forward(c, key, port, `/hooks${rest}`, forwardHeaders(c));
	});
}
