import { qtyLeft } from '#lib/format.js';
import type { DocStep, DocStepKitItem } from './types.js';

/**
 * What a step still needs of one of its lines. A unit put back in stock is needed again. Tooling is
 * used once, whatever quantity was recorded. A line a redline replaced needs nothing.
 */
export function stepKitLeft(step: DocStep, k: DocStepKitItem): number {
	if (k.struck_by) return 0;
	const used = step.consumptions.filter((c) => c.part_id === k.part_id);
	if (k.usage_type === 'tooling') return used.length ? 0 : k.quantity_required;
	return qtyLeft(
		k.quantity_required,
		used.filter((c) => !c.put_back).map((c) => c.quantity)
	);
}
