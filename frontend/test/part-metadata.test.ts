import { describe, expect, test } from 'bun:test';
import type { CustomFieldDef } from '@opal/shared';
import { buildMetadata, metaValues } from '../src/lib/components/parts/metadata.ts';

const field = (key: string, more: Partial<CustomFieldDef> = {}): CustomFieldDef => ({
	key,
	label: key.toUpperCase(),
	type: 'text',
	options: [],
	default: null,
	required: false,
	...more
});

describe('a yes/no custom field', () => {
	const itar = field('itar', { type: 'boolean', required: true });
	const rohs = field('rohs', { type: 'boolean' });

	test('a required one left empty is answered NO', () => {
		expect(buildMetadata([itar], metaValues([itar], null))).toEqual({ itar: false });
	});

	test('an optional one left empty is not answered', () => {
		expect(buildMetadata([rohs], metaValues([rohs], null))).toBeNull();
	});

	test('a stored NO stays when another field changes', () => {
		const fields = [rohs, field('finish')];
		const stored = { rohs: false };
		const v = metaValues(fields, stored);
		v.text.finish = 'raw';
		expect(buildMetadata(fields, v, stored)).toEqual({ rohs: false, finish: 'raw' });
	});

	test('a stored YES that is cleared becomes NO', () => {
		const v = metaValues([rohs], { rohs: true });
		v.bool.rohs = false;
		expect(buildMetadata([rohs], v, { rohs: true })).toEqual({ rohs: false });
	});
});
