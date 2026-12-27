/**
 * What a risk's state allows on its lines: its links to issues and its references. One rule, because
 * a risk link is one row with two doors: the risk's routes and the issue's. This file imports neither
 * service, so both can use it.
 */
import { conflict, type RiskDisposition } from '@opal/shared';
import { type IssueRow, ticketState } from '../issues/state.ts';

interface RiskState {
	riskNumber: string;
	disposition: RiskDisposition;
}

/** Lines stand once a person accepted the risk with them on the page. */
export const keepsItsLines = (disposition: RiskDisposition) =>
	disposition === 'accepted' || disposition === 'realized' || disposition === 'closed';

/** A realized or closed risk is finished paper: it takes no new lines. */
export function requireAddable(row: RiskState): void {
	if (row.disposition === 'realized' || row.disposition === 'closed') {
		throw conflict('risk_state', `${row.riskNumber} is ${row.disposition}, so it takes no new links or references`);
	}
}

export function requireRemovable(row: RiskState): void {
	if (keepsItsLines(row.disposition)) {
		throw conflict('risk_state', `${row.riskNumber} is ${row.disposition}, so its links and references stay`);
	}
}

/**
 * The link shows on the issue too. An issue in review waits on a signature over its page, and a done
 * or void one is finished, so its lines stand from the risk side as well.
 */
export function requireIssueLines(target: IssueRow): void {
	const state = ticketState(target);
	if (state === 'pending' || state === 'in_work') return;
	const word = target.status === 'void' ? 'void' : state.replace('_', ' ');
	throw conflict('issue_state', `${target.issueNumber} is ${word}, so its links stay as they are`);
}
