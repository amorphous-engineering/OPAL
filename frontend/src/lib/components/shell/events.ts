/**
 * One server-sent event connection for the signed-in shell. Components
 * subscribe by event type; the connection opens with the first subscriber and
 * closes with the last. The browser reconnects by itself after a drop.
 *
 * A hidden tab holds no connection: a browser allows six to one address over all its tabs, and
 * each open stream takes one for good. Showing the tab opens the stream again. That is not a drop,
 * so nobody hears `false` for it, but events were missed: catch up when `onStreamChange` says `true`.
 *
 *   const off = onServerEvent('notification', () => refresh());
 */
import type { OpalEvent } from '@opal/shared';
import { invalidateDomain, setStreamLive } from '#lib/cache.js';

type Handler = (event: OpalEvent) => void;

const handlers = new Map<string, Set<Handler>>();
const streamWatchers = new Set<(up: boolean) => void>();
let source: EventSource | undefined;
// A refused connection is not retried by the browser, so it is retried here.
const RETRY_MS = 5_000;

function close() {
	setStreamLive(false);
	source?.close();
	source = undefined;
}

function followVisibility() {
	if (document.visibilityState === 'hidden') close();
	else open();
}

function open() {
	if (source || typeof EventSource === 'undefined' || document.visibilityState === 'hidden') return;
	const es = new EventSource('/api/events/stream');
	source = es;
	es.onopen = () => {
		setStreamLive(true);
		streamWatchers.forEach((fn) => fn(true));
	};
	es.onerror = () => {
		setStreamLive(false);
		streamWatchers.forEach((fn) => fn(false));
		if (es.readyState !== EventSource.CLOSED || source !== es) return;
		source = undefined;
		setTimeout(() => {
			if (handlers.size) open();
		}, RETRY_MS);
	};
	es.onmessage = (m) => {
		let event: OpalEvent;
		try {
			event = JSON.parse(m.data);
		} catch {
			return;
		}
		if (event.type === 'data_changed') {
			const domain = typeof event.data?.domain === 'string' ? event.data.domain : '*';
			invalidateDomain(domain);
		}
		for (const type of [event.type, '*']) for (const fn of handlers.get(type) ?? []) fn(event);
	};
}

/** Subscribe to one event type, or `*` for every type; returns the unsubscribe function. */
export function onServerEvent(type: string, fn: Handler): () => void {
	let set = handlers.get(type);
	if (!set) handlers.set(type, (set = new Set()));
	set.add(fn);
	document.addEventListener('visibilitychange', followVisibility);
	open();
	return () => {
		set.delete(fn);
		if (set.size === 0) handlers.delete(type);
		if (handlers.size === 0) {
			document.removeEventListener('visibilitychange', followVisibility);
			close();
		}
	};
}

/** Told each time the event stream opens or drops; returns the unsubscribe function. */
export function onStreamChange(fn: (up: boolean) => void): () => void {
	streamWatchers.add(fn);
	return () => {
		streamWatchers.delete(fn);
	};
}
