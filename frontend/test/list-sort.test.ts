import { beforeEach, describe, expect, mock, test } from 'bun:test';

const page = { url: new URL('http://opal.test/executions') };
mock.module('$app/state', () => ({ page }));
mock.module('$app/navigation', () => ({
	goto: (href: string) => (page.url = new URL(href, page.url))
}));
const { urlSort } = await import('../src/lib/components/opal/listquery.ts');

/** What DataTable asks for when a person presses a column header. */
function press(sort: ReturnType<typeof urlSort>, key: string) {
	const now = sort.value;
	if (now?.key !== key) sort.set({ key, dir: 'asc' });
	else sort.set(now.dir === 'asc' ? { key, dir: 'desc' } : null);
	return sort.value;
}

beforeEach(() => {
	page.url = new URL('http://opal.test/executions');
});

describe('pressing a column header on a list', () => {
	test('a column that is descending by default turns ascending, then back', () => {
		const sort = urlSort({ key: 'lastAction', dir: 'desc' });
		expect(press(sort, 'lastAction')).toEqual({ key: 'lastAction', dir: 'asc' });
		expect(press(sort, 'lastAction')).toEqual({ key: 'lastAction', dir: 'desc' });
		expect(page.url.search).toBe('');
	});

	test('any other column goes ascending, descending, then to the default order', () => {
		const sort = urlSort({ key: 'lastAction', dir: 'desc' });
		expect(press(sort, 'target')).toEqual({ key: 'target', dir: 'asc' });
		expect(press(sort, 'target')).toEqual({ key: 'target', dir: 'desc' });
		expect(press(sort, 'target')).toEqual({ key: 'lastAction', dir: 'desc' });
	});

	test('a column that is ascending by default turns descending, then back', () => {
		const sort = urlSort({ key: 'name', dir: 'asc' });
		expect(press(sort, 'name')).toEqual({ key: 'name', dir: 'desc' });
		expect(press(sort, 'name')).toEqual({ key: 'name', dir: 'asc' });
	});
});
