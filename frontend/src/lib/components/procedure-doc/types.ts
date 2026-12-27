/**
 * Procedure document model. One shape for a procedure rendered as a document:
 * the execution page fills the execution fields (status, captured data, notes,
 * gates), the template editor will fill only the authoring fields and leave the
 * rest at their empty defaults.
 */
import {
	isShortStep,
	type ComponentRemoval,
	type DocUnitSlot,
	type ExecUnit,
	type RoleMark,
	type Spec,
	type UnitSlot
} from '@opal/shared';

/**
 * execute: operator controls. readonly: facts only. author: the template editor; every
 * element edits in place through `controller.author`. In author mode `order` is the
 * template step's id (stable across renumbering) and `number` its display number.
 */
export type DocMode = 'execute' | 'author' | 'readonly';

export type StepStatus =
	| 'pending'
	| 'in_progress'
	| 'on_hold'
	| 'completed'
	| 'awaiting_signoff'
	| 'signed_off'
	| 'skipped';

export const TERMINAL_STATUSES: readonly string[] = ['completed', 'signed_off', 'skipped'];

export interface DocField {
	name: string;
	label?: string;
	type: 'text' | 'number' | 'boolean' | 'select' | 'textarea' | 'photo' | string;
	required?: boolean;
	/** A registry unit code; older templates hold free text. */
	unit?: string;
	spec?: Spec;
	min?: number;
	max?: number;
	step?: number | string;
	options?: string[];
	placeholder?: string;
	rows?: number;
	multiple?: boolean;
}

export interface DocSchema {
	fields?: DocField[];
}

export interface DocImage {
	/** StepImage id; present when authoring. */
	id?: number;
	attachment_id: number;
	/** Blob hash. When present the image is served from `/api/blobs/<sha256>`. */
	sha256?: string;
	caption: string | null;
}

export type Callout = { kind: 'warning' | 'caution' | 'info'; text: string };

export interface DocStepKitItem {
	/** StepKit id; present when authoring. */
	id?: number;
	part_id: number;
	part_name: string;
	part_number: string | null;
	quantity_required: number;
	/** Absent when authoring. */
	uom?: string | null;
	usage_type: 'consume' | 'tooling' | string;
	notes: string | null;
	/** The released redline that replaced this line. Execution only. */
	struck_by?: string | null;
	/** The unit slot key this line installs into. */
	into?: string | null;
}

export interface DocBlocker {
	kind: string;
	message: string;
	issue_id: number | null;
	issue_number: string | null;
}

export interface DocHold {
	issue_id: number;
	issue_number: string;
	title: string;
	kind: 'raised' | 'bound';
	disposition_state: string;
}

/** Time one person worked on one OP (`op_order`). `since`: open clock-in start, else null. */
export interface DocLabor {
	op_order: number;
	user_id: number;
	name: string | null;
	avatar_url: string | null;
	seconds: number;
	since: string | null;
}

export interface DocCursor {
	user_id: number;
	name: string | null;
	initials: string;
	avatar_url?: string | null;
	focused_at: string | null;
	stale: boolean;
}

export interface DocNoteFile {
	id: number;
	filename: string;
	mime_type: string;
	size_bytes: number;
	url: string;
	is_image: boolean;
}

export interface DocNote {
	id: number;
	author: { id: number; name: string; avatar_url?: string | null } | null;
	created_at: string;
	/** Markdown. */
	body: string;
	attachments: DocNoteFile[];
}

/** One sign-off slot of a step or OP. The server decides `can_sign` and `blockers`. */
export interface DocSignoff {
	slot: number;
	label: string;
	role: string | null;
	signed_by: { id: number; name: string; avatar_url?: string | null } | null;
	signed_at: string | null;
	/** Set aside by the one person there, with a reason: a written line, never a signature. */
	waived: { by: { id: number; name: string } | null; at: string; reason: string } | null;
	can_sign: boolean;
	/** The viewer signed an earlier slot and could otherwise sign this one. */
	can_waive: boolean;
	blockers: DocBlocker[];
}

/** An authored sign-off definition (template). */
export interface SignoffDef {
	label: string;
	role: string | null;
}

export interface DocAttachment {
	id: number;
	filename: string;
	mime_type: string;
	size_bytes: number;
	kind: string | null;
	note: string | null;
	uploaded_by: string | null;
	created_at: string;
}

export interface DocConsumption {
	id: number;
	part_id: number;
	part_number: string | null;
	part_name: string;
	opal_number: string | null;
	quantity: number;
	uom: string | null;
	lot_number: string | null;
	location: string;
	usage_type: string;
	step_execution_id: number | null;
	step_number: string | null;
	/** Taken out again and back in stock. */
	put_back: boolean;
}

export interface DocStep {
	/** Snapshot order: the step's identity within the document. */
	order: number;
	/** Row id of the execution record; absent when authoring. */
	execution_id?: number;
	/** Display number, "2.1". */
	number: string;
	title: string;
	level: number;
	is_op: boolean;
	parent_order: number | null;
	status: StepStatus | string;
	instructions: string | null;
	callouts: Callout[];
	/** The role of the first sign-off slot. */
	role: string | null;
	/** The role that does the step, as its mark. Gates nothing. */
	performer?: RoleMark | null;
	requires_signoff: boolean;
	is_contingency: boolean;
	estimated_duration_minutes?: number | null;
	/** Template step id (authoring). */
	id?: number;
	/** Default workcenter (authoring). */
	workcenter_id?: number | null;
	images: DocImage[];
	step_kit: DocStepKitItem[];
	/** OPs, authoring: the unit slots the OP declares, with their part named. */
	units?: (UnitSlot & { partNumber?: string; partName?: string })[];
	/** OPs, execute: the declared slots and what fills them; any step: removals recorded on it. */
	unit_record?: { slots: DocUnitSlot[]; extras: ExecUnit[]; removals: ComponentRemoval[] };
	data_schema: DocSchema | null;
	data_captured: Record<string, unknown> | null;
	skip_reason: string | null;
	started_at?: string | null;
	completed: { by: string | null; initials: string; at: string | null } | null;
	signed_off: { by: string | null; at: string | null } | null;
	duration_seconds?: number | null;
	cursors: DocCursor[];
	holds: DocHold[];
	issue_history: {
		issue_id: number;
		issue_number: string;
		state: string;
		disposition_type: string | null;
	}[];
	/** Everything refusing this step's COMPLETE; non-empty renders the control inert with a reason. */
	complete_blockers: DocBlocker[];
	skip_blockers: DocBlocker[];
	notes: DocNote[];
	/** Sign-off slots in order; a step is complete when every slot is signed. */
	signoffs: DocSignoff[];
	/** Authored sign-off definitions (authoring mode). */
	signoff_defs?: SignoffDef[];
	attachments: DocAttachment[];
	consumptions: DocConsumption[];
	/** "WAITING ON OP 2" / "WAITING ON 1.1 +1" */
	waiting: string | null;
}

export interface DocOp {
	order: number;
	number: string;
	title: string;
	status: StepStatus | string;
	instructions: string | null;
	callouts: Callout[];
	role: string | null;
	strict_sequence: boolean;
	is_contingency: boolean;
	is_ad_hoc: boolean;
	redline: {
		issue_id: number;
		issue_number: string | null;
		title: string | null;
		host_order: number | null;
		disposition_type: string | null;
		/** Null while a draft: pencil, which the floor cannot work. */
		released_at: string | null;
		released_by: string | null;
		/** Planned kit lines it replaces. */
		strikes: {
			step_order: number | null;
			step_number: string | null;
			part_id: number;
			part_number: string;
			part_name: string;
			quantity: number;
			uom: string;
		}[];
		can_release: boolean;
		can_edit: boolean;
		can_delete: boolean;
	} | null;
	waiting_on_ops: string[];
	/** OP ids this OP waits on, done or not (`waiting_on_ops` carries the numbers). */
	depends_on?: number[];
	holds: DocHold[];
	open_ncs: { id: number; issue_number: string; title: string }[];
	progress: { done: number; total: number };
	/** The OP's own row; the only row when `steps` is empty. */
	step: DocStep;
	steps: DocStep[];
}

/**
 * Rows a keyboard cursor can visit, in document order: a leaf OP is one row, an
 * OP with sub-steps is its header row followed by its steps while it is open.
 */
export function visibleRows(
	ops: DocOp[],
	isOpOpen: (op: DocOp) => boolean
): { op: DocOp; step: DocStep }[] {
	const rows: { op: DocOp; step: DocStep }[] = [];
	for (const op of ops) {
		rows.push({ op, step: op.step });
		if (op.steps.length && isOpOpen(op)) for (const s of op.steps) rows.push({ op, step: s });
	}
	return rows;
}

export function isTerminal(status: string): boolean {
	return TERMINAL_STATUSES.includes(status);
}

/** Blockers that mean "nothing to do here yet": a hold, a sequence or OP wait, a redline. */
const WAIT_KINDS = ['nc', 'sequence', 'dependency', 'redline'];

/** A step (or leaf OP) that is open for work but cannot be acted on yet. */
export function isBlocked(step: DocStep): boolean {
	return (
		!isTerminal(step.status) && step.complete_blockers.some((b) => WAIT_KINDS.includes(b.kind))
	);
}

/**
 * Routine work: a leaf with only the default slot. One action, COMPLETE, and no signature row. A role
 * on the slot, a second slot, or a slot on an OP with sub-steps is an author's declared sign-off.
 */
export function isRoutine(step: DocStep, op: DocOp): boolean {
	const leaf = step.order !== op.order || op.steps.length === 0;
	const slots = step.signoffs ?? [];
	return leaf && slots.length === 1 && !slots[0].role;
}

/**
 * A short step: a sub-step with a title and nothing else (the rule is `isShortStep` in shared, which
 * the printed traveler asks too). It is one row with a tick; notes, file, SKIP and + ISSUE open
 * behind the row. An OP's own row is never short, and neither is a leaf OP.
 */
export function isShort(step: DocStep, op: DocOp): boolean {
	return (
		step.order !== op.order &&
		isShortStep({
			instructions: step.instructions,
			callouts: step.callouts,
			images: step.images,
			fieldCount: step.data_schema?.fields?.length ?? 0,
			kitCount: step.step_kit.length,
			signoffs: step.signoffs
		})
	);
}

/** Can the operator work this step right now? */
export function isActionable(step: DocStep): boolean {
	return (step.status === 'pending' || step.status === 'in_progress') && !isBlocked(step);
}
