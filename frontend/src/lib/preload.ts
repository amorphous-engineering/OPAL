/**
 * Proactive route code and data preloading.
 *
 * - `warmHref`: preloads code + load() data for a link on hover/pointerdown/focus.
 * - `warmGroup`: preloads every route in a TopNav dropdown when its trigger is hovered or opened.
 * - `startIdleWarm`: once the signed-in shell settles, preloads immutable route JS modules and
 *   primary list pages in idle slices while the SSE stream is live, pausing during active
 *   navigations so it never competes with user clicks.
 */
import { preloadCode, preloadData } from '$app/navigation';
import { navigating, page } from '$app/state';
import { isStreamLive } from '#lib/cache.js';

const PRIMARY_ROUTES = [
	'/parts',
	'/inventory',
	'/purchases',
	'/suppliers',
	'/procedures',
	'/executions',
	'/workcenters',
	'/issues',
	'/risks',
	'/requirements',
	'/datasets',
	'/projects',
	'/audit',
	'/settings',
	'/'
];

// One sample path per dynamic detail route loads the route's JS module via preloadCode (no API call).
const DETAIL_CODE_ROUTES = [
	'/parts/0',
	'/purchases/0',
	'/procedures/0',
	'/executions/0',
	'/issues/0',
	'/risks/0',
	'/requirements/0',
	'/projects/0',
	'/suppliers/0',
	'/workcenters/0',
	'/datasets/0',
	'/inventory/opal/0'
];

const warmedAt = new Map<string, number>();
const WARM_COOLDOWN_MS = 1_500;
let idleStarted = false;

const preloadRouteCode = (href: string) =>
	preloadCode(href as Parameters<typeof preloadCode>[0]).catch(() => undefined);

/** Preload route code and load() data for an internal path, with a short dedup cooldown. */
export function warmHref(href: string | null | undefined): void {
	if (!href || !href.startsWith('/') || href.startsWith('//')) return;
	const now = Date.now();
	const last = warmedAt.get(href) ?? 0;
	if (now - last < WARM_COOLDOWN_MS) return;
	warmedAt.set(href, now);
	void preloadData(href).catch(() => undefined);
}

/** Preload code and data for a small set of sibling nav items (e.g. a TopNav dropdown group). */
export function warmGroup(hrefs: readonly string[]): void {
	if (!hrefs.length) return;
	for (const h of hrefs) {
		void preloadRouteCode(h);
		warmHref(h);
	}
}

function onIdle(fn: () => void, timeout = 800): () => void {
	if (typeof window === 'undefined') return () => {};
	const ric = (
		window as Window & {
			requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
			cancelIdleCallback?: (id: number) => void;
		}
	).requestIdleCallback;
	if (ric) {
		const id = ric(fn, { timeout });
		return () =>
			(window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id);
	}
	const id = setTimeout(fn, 100);
	return () => clearTimeout(id);
}

/**
 * Background prewarm for the signed-in shell:
 * 1) Preload route JS modules in small batches during browser idle time (immutable static files).
 * 2) Once the SSE stream is live (so the read cache stays provably fresh), gently preload primary
 *    nav list pages one at a time during idle slices, yielding immediately to any active navigation.
 */
export function startIdleWarm(): () => void {
	if (idleStarted || typeof window === 'undefined') return () => {};
	idleStarted = true;
	let cancelled = false;
	let cancelNext = () => {};

	const allCode = [...PRIMARY_ROUTES, ...DETAIL_CODE_ROUTES];
	let codeIdx = 0;
	let dataIdx = 0;

	const warmNextCodeBatch = () => {
		if (cancelled) return;
		if (document.visibilityState === 'hidden' || navigating.to) {
			cancelNext = onIdle(warmNextCodeBatch, 1500);
			return;
		}
		const batch = allCode.slice(codeIdx, codeIdx + 6);
		codeIdx += batch.length;
		if (batch.length) {
			void Promise.all(batch.map((h) => preloadRouteCode(h))).finally(() => {
				if (!cancelled) cancelNext = onIdle(warmNextCodeBatch, 600);
			});
			return;
		}
		cancelNext = onIdle(warmNextDataRoute, 600);
	};

	const warmNextDataRoute = () => {
		if (cancelled || dataIdx >= PRIMARY_ROUTES.length) return;
		if (document.visibilityState === 'hidden' || navigating.to || !isStreamLive()) {
			cancelNext = onIdle(warmNextDataRoute, 1500);
			return;
		}
		const href = PRIMARY_ROUTES[dataIdx++]!;
		if (href === page.url.pathname) {
			cancelNext = onIdle(warmNextDataRoute, 400);
			return;
		}
		void preloadData(href)
			.catch(() => undefined)
			.finally(() => {
				if (!cancelled && dataIdx < PRIMARY_ROUTES.length) {
					cancelNext = onIdle(warmNextDataRoute, 600);
				}
			});
	};

	// Let the initial route settle first so prewarming never competes with first paint.
	const startTimer = setTimeout(() => {
		if (!cancelled) cancelNext = onIdle(warmNextCodeBatch, 600);
	}, 50);

	return () => {
		cancelled = true;
		clearTimeout(startTimer);
		cancelNext();
	};
}
