/**
 * Provably-fresh in-memory read cache for API GET requests.
 *
 * OPAL is a single-server, single-SQLite application with an always-on SSE stream.
 * Every committed server write publishes a lightweight `data_changed` event naming its
 * domain, and every local write through `api.ts` invalidates synchronously before its
 * promise resolves. While the SSE stream is live and no write has touched a domain (or
 * any domain that feeds into it), cached GET responses are provably identical to the
 * server and return with zero network latency.
 *
 * Any SSE drop wipes the entire cache immediately so stale data can never survive a
 * missed event.
 */

const MAX_ENTRIES = 300;
/** Upper bound even while live, so clock-driven labels (overdue, expiring) eventually refresh. */
const DEFAULT_TTL_MS = 5 * 60_000;
const OVERVIEW_TTL_MS = 60_000;
/** Short handoff when SSE is still connecting (e.g. hover preload -> click). */
const HANDOFF_TTL_MS = 2_000;

interface CacheEntry {
	domain: string;
	value: unknown;
	storedAt: number;
	ttl: number;
}

const entries = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();
let streamLive = false;
let cacheEpoch = 0;

/**
 * Endpoints that represent live/volatile state, auth session state, or high-frequency
 * polling and must never be served from the read cache.
 */
const NEVER_CACHE = [
	/^\/auth\/(?!config(?:$|\?))/,
	/^\/health(?:$|\?)/,
	/^\/events\//,
	/^\/presence(?:$|[/?])/,
	/^\/notifications(?:$|[/?])/,
	/^\/executions\/\d+\/state(?:$|\?)/,
	/^\/search(?:$|\?)/,
	/^\/undo(?:$|[/?])/
];

/** Write paths that do not modify domain data (presence heartbeats, read-only lookup POSTs). */
const SILENT_WRITES = [
	/^\/presence\/heartbeat(?:$|\?)/,
	/^\/parts\/numbers-in(?:$|\?)/,
	/^\/executions\/\d+\/(?:join|leave)(?:$|\?)/
];

/**
 * Map a domain mutation to every cached domain whose read endpoints can reflect it.
 * Conservative on purpose: false invalidations only cost one fetch; missed invalidations
 * would show stale data. `'*'` wipes the entire cache.
 */
const AFFECTED_DOMAINS: Record<string, readonly string[] | '*'> = {
	parts: [
		'parts',
		'inventory',
		'purchasing',
		'procedures',
		'execution',
		'issues',
		'requirements',
		'risks',
		'attachments'
	],
	// Kit lines, on a work order and in the template editor, show the stock on hand.
	inventory: ['inventory', 'parts', 'purchasing', 'execution', 'procedures'],
	// A receipt creates stock, so it reaches everything a stock change does.
	purchasing: ['purchasing', 'inventory', 'parts', 'execution', 'procedures', 'attachments'],
	procedures: [
		'procedures',
		'inventory',
		'execution',
		'parts',
		'datasets',
		'requirements',
		'issues',
		'attachments'
	],
	execution: [
		'execution',
		'inventory',
		'parts',
		'issues',
		'procedures',
		'datasets',
		'requirements',
		'attachments'
	],
	issues: ['issues', 'execution', 'parts', 'risks', 'requirements', 'procedures', 'attachments'],
	risks: ['risks', 'issues', 'requirements', 'attachments'],
	requirements: [
		'requirements',
		'risks',
		'issues',
		'datasets',
		'procedures',
		'parts',
		'attachments'
	],
	datasets: ['datasets', 'procedures', 'requirements', 'execution', 'attachments'],
	projects: [
		'projects',
		'execution',
		'issues',
		'risks',
		'requirements',
		'procedures',
		'datasets',
		'roles'
	],
	workcenters: ['workcenters', 'procedures', 'execution'],
	users: [
		'users',
		'roles',
		'issues',
		'risks',
		'requirements',
		'projects',
		'settings',
		'execution',
		'inventory',
		'parts',
		'purchasing'
	],
	roles: ['roles', 'users', 'gates', 'projects', 'settings', 'procedures', 'execution'],
	gates: ['gates', 'roles', 'settings'],
	welcome: ['welcome', 'projects', 'settings', 'reports'],
	attachments: [
		'attachments',
		'issues',
		'purchases',
		'purchasing',
		'procedures',
		'parts',
		'execution',
		'risks',
		'requirements',
		'datasets'
	],
	plugins: ['plugins', 'settings'],
	auth: ['auth', 'settings', 'users'],
	settings: '*',
	reports: '*',
	undo: '*'
};

/** Classify an API path (without `/api` prefix) into its cache domain. */
export function domainForPath(path: string): string {
	const clean = path.split('?')[0] ?? path;
	const seg = clean.replace(/^\/+/, '').split('/')[0] ?? '';
	switch (seg) {
		case 'parts':
			return 'parts';
		case 'inventory':
			return 'inventory';
		case 'purchases':
		case 'suppliers':
			return 'purchasing';
		case 'procedures':
			return 'procedures';
		case 'executions':
			return 'execution';
		case 'workcenters':
			return 'workcenters';
		case 'issues':
			return 'issues';
		case 'risks':
			return 'risks';
		case 'requirements':
			return 'requirements';
		case 'datasets':
			return 'datasets';
		case 'projects':
			return 'projects';
		case 'users':
			return 'users';
		case 'roles':
			return 'roles';
		case 'gates':
			return 'gates';
		case 'settings':
			return 'settings';
		case 'welcome':
			return 'welcome';
		case 'audit':
			return 'audit';
		case 'overview':
		case 'reports':
			return 'reports';
		case 'attachments':
			return 'attachments';
		case 'plugins':
		case 'plugin-panels':
		case 'links':
			return 'plugins';
		case 'auth':
			return 'auth';
		case 'undo':
			return 'undo';
		case 'notifications':
			return 'notifications';
		default:
			return 'other';
	}
}

export function isCacheableGet(path: string): boolean {
	return !NEVER_CACHE.some((re) => re.test(path));
}

export function isSilentWrite(path: string): boolean {
	return SILENT_WRITES.some((re) => re.test(path));
}

function clone<T>(value: T): T {
	try {
		return structuredClone(value);
	} catch {
		return value;
	}
}

/** Update live SSE state. Any drop wipes the cache so missed remote writes never leave stale data. */
export function setStreamLive(live: boolean): void {
	if (streamLive === live) return;
	streamLive = live;
	if (!live) clearReadCache();
}

export function isStreamLive(): boolean {
	return streamLive;
}

/** Wipe every cached read entry and advance the epoch so in-flight reads won't repopulate stale data. */
export function clearReadCache(): void {
	cacheEpoch++;
	entries.clear();
	inflight.clear();
}

/** Evict every cached domain affected by a write in `domain` (plus `audit` and `reports`). */
export function invalidateDomain(domain: string): void {
	const affected = AFFECTED_DOMAINS[domain];
	if (!affected || affected === '*') {
		clearReadCache();
		return;
	}
	cacheEpoch++;
	const doomed = new Set<string>([...affected, 'audit', 'reports']);
	for (const [key, entry] of entries) {
		if (doomed.has(entry.domain)) entries.delete(key);
	}
	for (const key of inflight.keys()) {
		if (doomed.has(domainForPath(key))) inflight.delete(key);
	}
}

/** Invalidate based on the API path of a completed local write. */
export function invalidatePath(path: string): void {
	if (isSilentWrite(path)) return;
	// `/settings/lifecycle` demo enter/exit or `/settings/*` wipes everything.
	invalidateDomain(domainForPath(path));
}

function getCached<T>(key: string): { hit: true; value: T } | { hit: false } {
	const entry = entries.get(key);
	if (!entry) return { hit: false };
	const age = Date.now() - entry.storedAt;
	const maxAge = streamLive ? entry.ttl : HANDOFF_TTL_MS;
	if (age > maxAge) {
		entries.delete(key);
		return { hit: false };
	}
	// Refresh LRU order.
	entries.delete(key);
	entries.set(key, entry);
	return { hit: true, value: clone(entry.value) as T };
}

function setCached(key: string, domain: string, value: unknown): void {
	const ttl = domain === 'reports' || domain === 'audit' ? OVERVIEW_TTL_MS : DEFAULT_TTL_MS;
	entries.delete(key);
	entries.set(key, { domain, value: clone(value), storedAt: Date.now(), ttl });
	if (entries.size > MAX_ENTRIES) {
		const oldest = entries.keys().next().value;
		if (oldest !== undefined) entries.delete(oldest);
	}
}

/**
 * Execute a GET through the cache + in-flight deduplicator.
 * `key` is the full path including query string (without `/api` prefix).
 */
export function cachedGet<T>(key: string, loader: () => Promise<T>): Promise<T> {
	if (!isCacheableGet(key)) return loader();

	const hit = getCached<T>(key);
	if (hit.hit) return Promise.resolve(hit.value);

	const pending = inflight.get(key) as Promise<T> | undefined;
	if (pending) return pending.then((v) => clone(v));

	const epochAtStart = cacheEpoch;
	const domain = domainForPath(key);
	const promise = loader().then(
		(value) => {
			if (inflight.get(key) === promise) inflight.delete(key);
			// Only cache if no invalidation occurred while this request was in flight.
			if (epochAtStart === cacheEpoch) setCached(key, domain, value);
			return value;
		},
		(err) => {
			if (inflight.get(key) === promise) inflight.delete(key);
			throw err;
		}
	);
	inflight.set(key, promise);
	return promise.then((v) => clone(v));
}

/** For tests: inspect current cache size. */
export function cacheSize(): number {
	return entries.size;
}
