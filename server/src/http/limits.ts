/**
 * Size and time limits on what a client sends.
 *
 * Bun applies one `maxRequestBodySize` to the whole server, so it must allow an upload. JSON
 * operations, the OAuth endpoints and /mcp never need that much: they get a lower limit here,
 * checked from content-length and, for chunked bodies, while the body is read.
 */
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { maxUploadBytes } from '../services/platform/attachments.ts';

/**
 * Largest JSON request body. The biggest real bodies are an avatar (up to 2 MB as base64, about
 * 2.7 MB) and a 5,000-row parts import. Procedure saves and bulk operations stay well under 1 MB.
 */
export const DEFAULT_MAX_JSON_BYTES = 4 * 1024 * 1024;
export const maxJsonBytes = () => Number(process.env.OPAL_MAX_JSON_BYTES) || DEFAULT_MAX_JSON_BYTES;

/**
 * Largest body of a request that needs no sign-in. A sign-in, a passkey assertion or a client
 * registration is a few kB, and anyone on the network can make the server parse one.
 */
export const MAX_PUBLIC_JSON_BYTES = 64 * 1024;

/** What Bun accepts before the app sees the request: an upload plus its form fields. */
export const maxRequestBytes = () => Math.max(maxUploadBytes() + 1024 * 1024, maxJsonBytes());

/** Seconds a connection may stay silent. The event stream sends a heartbeat every 5 s. */
export const DEFAULT_IDLE_TIMEOUT_SECONDS = 60;
export const idleTimeoutSeconds = () => {
	const n = Number(process.env.OPAL_IDLE_TIMEOUT_SECONDS);
	// Bun accepts 0 (never) to 255.
	return Number.isInteger(n) && n > 0 && n <= 255 ? n : DEFAULT_IDLE_TIMEOUT_SECONDS;
};

/** The two multipart routes keep the upload limit they set themselves. */
const UPLOAD = [/^\/api\/attachments$/, /^\/api\/procedures\/[^/]+\/steps\/[^/]+\/images$/];
const LIMITED = [/^\/api\//, /^\/oauth\//, /^\/mcp$/];

const limitTo = (maxSize: number) =>
	bodyLimit({
		maxSize,
		onError: (c) => c.json({ error: 'payload_too_large', message: `Request body is larger than ${maxSize} bytes` }, 413)
	});

export const jsonBodyLimit: MiddlewareHandler = (c, next) => {
	// Hono routes on the decoded path, so this must look at the same one.
	const path = c.req.path;
	if (!LIMITED.some((re) => re.test(path)) || UPLOAD.some((re) => re.test(path))) return next();
	return limitTo(maxJsonBytes())(c, next);
};

/** For the routes anyone may call. Runs after `jsonBodyLimit`, whose own limit may be set lower. */
export const publicBodyLimit: MiddlewareHandler = limitTo(MAX_PUBLIC_JSON_BYTES);

/**
 * Turns off the idle timeout for this request, for work that can sit silent past it: a plugin download,
 * a plugin page that streams. `serve` provides it. Under tests and `app.request` nothing happens.
 */
export function keepConnectionOpen(c: Context): void {
	(c.env as { keepOpen?: () => void } | undefined)?.keepOpen?.();
}
