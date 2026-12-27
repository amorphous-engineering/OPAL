/**
 * View model of an execution document, the shape the procedure-doc components render.
 * `adapt.ts` builds it from the `execution.document` contract output. Lists, the cut preview
 * and the report use the contract types directly.
 */
import type {
	DocAttachment,
	DocConsumption,
	DocCursor,
	DocLabor,
	DocOp
} from '#lib/components/procedure-doc/index.js';
import type { ExecUnit } from '@opal/shared';

export type InstanceStatus = 'cut' | 'in_work' | 'completed' | 'void' | 'closed_short';

/** Why a struck work order stopped. */
export interface Closure {
	reason: string | null;
	by: string | null;
	at: string | null;
	issue_id: number | null;
	issue_number: string | null;
}

export interface RosterEntry {
	user_id: number;
	name: string | null;
	initials: string;
	avatar_url?: string | null;
	step_order: number | null;
	step_number: string | null;
	focused_at: string | null;
	stale: boolean;
}

export interface HoldEntry {
	issue_id: number;
	issue_number: string;
	title: string;
	disposition_state: string;
	ticket_state: string;
	blocks: string[];
}

export interface IssueRow {
	id: number;
	issue_number: string;
	title: string;
	issue_type: string;
	priority: string;
	status: string;
	/** undispositioned | dispositioned | open | closed */
	state: string;
	/** pending | in_work | in_review | done */
	ticket_state: string;
	containment: string;
	disposition_type: string | null;
	is_blocking: boolean;
	raised_step_number: string | null;
	/** Where its hold lands; null when it holds nothing. */
	holds_at: {
		kind: 'step' | 'op' | 'wo';
		step_number: string | null;
		op_order: number | null;
		op_number: string | null;
		seq: number;
		now: boolean;
	} | null;
	created_at: string;
}

export interface KitRow {
	part_id: number;
	part_number: string | null;
	part_name: string;
	uom: string | null;
	qty_required: number;
	qty_consumed: number;
	/** What the procedure kit itself still needs; the rest is drawn at its steps. */
	qty_kit_left: number;
	/** The released redline whose steps call for this part. */
	added_by: string | null;
}

/** A planned kit line a released redline replaced. */
export interface StruckKitRow {
	part_id: number;
	part_number: string;
	part_name: string;
	uom: string;
	quantity: number;
	qty_consumed: number;
	step_number: string | null;
	redline: string;
	redline_order: number;
}

export interface ToolingRow {
	part_id: number;
	part_number: string;
	part_name: string;
	uom: string;
	quantity: number;
}

export interface UnplannedRow {
	part_id: number;
	part_number: string | null;
	part_name: string;
	uom: string | null;
	qty_consumed: number;
}

export interface OutputRow {
	part_id: number;
	part_number: string | null;
	part_name: string;
	uom: string | null;
	quantity: number;
}

export interface ProductionRow {
	id: number;
	part_id: number;
	part_number: string | null;
	part_name: string;
	serial_number: string | null;
	opal_number: string | null;
	quantity: number;
	uom: string | null;
	lot_number: string | null;
	location: string;
	status: 'planned' | 'wip' | 'completed' | string;
}

export interface DataRow {
	step_number: string;
	step_order: number;
	field: string;
	unit: string | null;
	value: string;
	spec: string | null;
	out_of_spec: boolean;
	by: string | null;
	at: string | null;
}

export interface InstanceFacts {
	id: number;
	work_order: string | null;
	status: InstanceStatus;
	active: boolean;
	priority: string;
	project: { id: number; code: string; name: string };
	procedure: { id: number; template_number: string; name: string; type: string };
	version: {
		id: number;
		number: number | null;
		created_at: string | null;
		created_by: string | null;
	};
	created_at: string;
	created_by: string | null;
	started_at: string | null;
	completed_at: string | null;
	scheduled_start_at: string | null;
	target_completion_at: string | null;
	last_activity_at: string | null;
	duration_seconds: number | null;
	closure: Closure | null;
	can_void: boolean;
	can_close_short: boolean;
}

export interface ExecutionDocument {
	instance: InstanceFacts;
	progress: { done: number; total: number };
	ops: DocOp[];
	contingency_ops: DocOp[];
	issues: IssueRow[];
	holds: HoldEntry[];
	roster: RosterEntry[];
	my_cursor_order: number | null;
	kit: {
		items: KitRow[];
		struck: StruckKitRow[];
		tooling: ToolingRow[];
		unplanned: UnplannedRow[];
	};
	consumptions: DocConsumption[];
	/** Every unit the work order acts on. */
	units: ExecUnit[];
	outputs: OutputRow[];
	productions: ProductionRow[];
	kit_relevant: boolean;
	material_relevant: boolean;
	can_finalize: boolean;
	reference_attachments: DocAttachment[];
	attachments: DocAttachment[];
	data_rows: DataRow[];
	labor: DocLabor[];
	generated_at: string;
}

/** GET /state: the light poll payload. */
export interface ExecutionState {
	instance: {
		id: number;
		status: InstanceStatus;
		progress: { done: number; total: number };
		updated_at: string;
	};
	steps: {
		order: number;
		status: string;
		cursors: DocCursor[];
		holds: { issue_id: number; issue_number: string; disposition_state: string; kind: string }[];
		attachments: number;
		consumed: number;
		units: string;
		notes: number;
		signed: number;
		redline: string | null;
	}[];
	stock_moves: number;
	roster: RosterEntry[];
	holds: HoldEntry[];
	issue_count: number;
	labor: DocLabor[];
	generated_at: string;
}

/** One step of the redline form, as its inputs hold it. */
export interface RedlineStepText {
	title: string;
	instructions: string;
	requires_signoff: boolean;
	kit: { part_id: number; label: string; uom: string; quantity: string }[];
}

/** Everything typed into the redline form. `struck` holds `step:part` keys of the kit lines it replaces. */
export interface RedlineText {
	issueId: string;
	title: string;
	steps: RedlineStepText[];
	struck: string[];
}
