/** Search function for EntityPicker: issues. */
import { opal } from '#lib/api.js';
import type { TicketState } from '@opal/shared';
import type { PickerOption } from '#lib/components/opal/index.js';

/** An issue in review, done or void keeps its links as they are. */
export const takesRiskLinks = (i: { ticketState: TicketState }) =>
	i.ticketState === 'pending' || i.ticketState === 'in_work';

export async function searchIssues(
	q: string,
	{ skipVoid = false, takesLinks = false }: { skipVoid?: boolean; takesLinks?: boolean } = {}
): Promise<PickerOption[]> {
	const state = takesLinks ? 'pending,in_work' : undefined;
	const r = await opal.issues.list({ q, state, limit: 20, dir: 'desc' });
	return r.items
		.filter((i) => !skipVoid || i.status !== 'void')
		.map((i) => ({ value: i.id, label: i.issueNumber, sub: i.title }));
}
