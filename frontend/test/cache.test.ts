import { afterEach, describe, expect, test } from 'bun:test';
import {
	cachedGet,
	cacheSize,
	clearReadCache,
	domainForPath,
	invalidateDomain,
	invalidatePath,
	isCacheableGet,
	setStreamLive
} from '../src/lib/cache.ts';

afterEach(() => {
	setStreamLive(false);
	clearReadCache();
});

describe('read cache', () => {
	test('serves cached GET responses with zero extra fetches while SSE stream is live', async () => {
		setStreamLive(true);
		let calls = 0;
		const loader = async () => ({ count: ++calls, items: [{ id: 1 }] });

		const a = await cachedGet('/parts?limit=50', loader);
		const b = await cachedGet('/parts?limit=50', loader);

		expect(calls).toBe(1);
		expect(b).toEqual(a);
		// Returned objects are cloned so mutating page data cannot corrupt cached state.
		a.items.push({ id: 2 });
		const c = await cachedGet('/parts?limit=50', loader);
		expect(c.items).toHaveLength(1);
	});

	test('deduplicates concurrent in-flight GET requests for the same path', async () => {
		setStreamLive(true);
		let calls = 0;
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const loader = async () => {
			calls++;
			await gate;
			return { ok: true };
		};

		const p1 = cachedGet('/projects?limit=500', loader);
		const p2 = cachedGet('/projects?limit=500', loader);
		release();
		const [r1, r2] = await Promise.all([p1, p2]);

		expect(calls).toBe(1);
		expect(r1).toEqual({ ok: true });
		expect(r2).toEqual({ ok: true });
	});

	test('invalidates affected domains and audit/reports on local or SSE mutation', async () => {
		setStreamLive(true);
		let partsCalls = 0;
		let suppliersCalls = 0;
		let auditCalls = 0;

		await cachedGet('/parts', async () => ({ n: ++partsCalls }));
		await cachedGet('/suppliers', async () => ({ n: ++suppliersCalls }));
		await cachedGet('/audit', async () => ({ n: ++auditCalls }));

		// A workcenter edit should not invalidate parts or suppliers, but does invalidate audit.
		invalidateDomain('workcenters');
		expect((await cachedGet('/parts', async () => ({ n: ++partsCalls }))).n).toBe(1);
		expect((await cachedGet('/suppliers', async () => ({ n: ++suppliersCalls }))).n).toBe(1);
		expect((await cachedGet('/audit', async () => ({ n: ++auditCalls }))).n).toBe(2);

		// A purchasing write invalidates purchasing, parts and audit.
		invalidatePath('/purchases/1/receive');
		expect((await cachedGet('/parts', async () => ({ n: ++partsCalls }))).n).toBe(2);
		expect((await cachedGet('/suppliers', async () => ({ n: ++suppliersCalls }))).n).toBe(2);
	});

	test('silent writes (presence heartbeat, numbers-in, execution join/leave) keep cache warm', async () => {
		setStreamLive(true);
		let calls = 0;
		await cachedGet('/executions', async () => ({ n: ++calls }));

		invalidatePath('/presence/heartbeat');
		invalidatePath('/parts/numbers-in');
		invalidatePath('/executions/1/join');
		invalidatePath('/executions/1/leave');

		expect((await cachedGet('/executions', async () => ({ n: ++calls }))).n).toBe(1);
	});

	test('an SSE drop wipes the entire cache so missed remote writes never leave stale data', async () => {
		setStreamLive(true);
		await cachedGet('/parts', async () => ({ a: 1 }));
		await cachedGet('/projects', async () => ({ b: 2 }));
		expect(cacheSize()).toBe(2);

		setStreamLive(false);
		expect(cacheSize()).toBe(0);
	});

	test('settings and undo mutations wipe the entire cache', async () => {
		setStreamLive(true);
		await cachedGet('/parts', async () => ({ a: 1 }));
		await cachedGet('/risks', async () => ({ b: 2 }));
		invalidateDomain('settings');
		expect(cacheSize()).toBe(0);

		await cachedGet('/parts', async () => ({ a: 1 }));
		invalidatePath('/undo');
		expect(cacheSize()).toBe(0);
	});

	test('an invalidation while a GET is in flight prevents stale response from entering cache', async () => {
		setStreamLive(true);
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		let calls = 0;

		const p = cachedGet('/parts/1/detail', async () => {
			calls++;
			await gate;
			return { rev: calls };
		});
		invalidateDomain('parts');
		release();
		expect(await p).toEqual({ rev: 1 });
		expect(cacheSize()).toBe(0);
		expect(await cachedGet('/parts/1/detail', async () => ({ rev: ++calls }))).toEqual({ rev: 2 });
	});

	test('never caches live/volatile endpoints', () => {
		expect(isCacheableGet('/auth/me')).toBe(false);
		expect(isCacheableGet('/health')).toBe(false);
		expect(isCacheableGet('/executions/42/state')).toBe(false);
		expect(isCacheableGet('/notifications/unread-count')).toBe(false);
		expect(isCacheableGet('/presence')).toBe(false);
		expect(isCacheableGet('/search?q=bolt')).toBe(false);
		expect(isCacheableGet('/parts?limit=50')).toBe(true);
		expect(isCacheableGet('/executions/42/document')).toBe(true);
		expect(domainForPath('/purchases/1/expenses')).toBe('purchasing');
		expect(domainForPath('/suppliers?limit=500')).toBe('purchasing');
	});

	// Receiving a purchase order creates stock. The kit check and the cut preview of a work order
	// read stock, so a copy from before the receipt must not be served after it.
	for (const path of ['/executions/1/kit', '/executions/preview?procedureId=1&quantity=1']) {
		test(`a receipt on a purchase order refreshes ${path} in the tab that received it`, async () => {
			setStreamLive(true);
			let onHand = 0;
			const read = () => cachedGet(path, async () => ({ onHand }));
			expect((await read()).onHand).toBe(0);

			onHand = 5;
			invalidatePath('/purchases/1/receive');
			expect((await read()).onHand).toBe(5);
		});

		test(`a receipt on a purchase order refreshes ${path} in another open window`, async () => {
			setStreamLive(true);
			let onHand = 0;
			const read = () => cachedGet(path, async () => ({ onHand }));
			expect((await read()).onHand).toBe(0);

			onHand = 5;
			// The server names the first part of the operation: `purchasing.orders.receive`.
			invalidateDomain('purchasing');
			expect((await read()).onHand).toBe(5);
		});
	}

	test('kit lines in the template editor show the stock after a receipt, a count or a move', async () => {
		setStreamLive(true);
		let onHand = 0;
		const read = () => cachedGet('/procedures/1/kit', async () => ({ onHand }));
		for (const write of ['/purchases/1/receive', '/inventory/1/count', '/inventory/1/transfer']) {
			await read();
			onHand++;
			invalidatePath(write);
			expect((await read()).onHand).toBe(onHand);
		}
	});

	test('stock, part and purchase pages show the new name of a person or a procedure', async () => {
		setStreamLive(true);
		const cases: [string, string[]][] = [
			['/users/1', ['/inventory/opal/OPAL-0001/history', '/parts/1/history', '/purchases/1']],
			['/procedures/1', ['/inventory/opal/OPAL-0001/history']]
		];
		for (const [write, reads] of cases) {
			for (const path of reads) {
				let name = 'old';
				const read = () => cachedGet(path, async () => ({ name }));
				await read();
				name = 'new';
				invalidatePath(write);
				expect((await read()).name).toBe('new');
			}
		}
	});
});
