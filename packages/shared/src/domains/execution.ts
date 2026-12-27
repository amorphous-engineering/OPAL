/**
 * Contracts for the execution area: executions (work orders), step execution state, sign-offs,
 * notes, holds, redlines, kitting and consumption, production, the document view model, the
 * report.
 *
 * Rules:
 *   - a step's content has one home, the published snapshot (or the redline row for an ad-hoc
 *     step). An execution holds only state;
 *   - the key of a step in every execution path is the id of its step execution row
 *     (`stepId` in the paths below). The document also carries the snapshot step id
 *     (`templateStepId`) for links back to the procedure;
 *   - holds are derived from issues, never stored.
 */
import { z } from 'zod';
import { op, zId, zOk, zPage, zPageInput } from '../op.ts';
import { zQty } from '../qty.ts';
import { zTimestamp } from '../time.ts';
import { zPersonRef } from './org.ts';
import { CALLOUT_KINDS, zProcedureDataSchema } from './procedures.ts';
import { MAX_MARKDOWN, MAX_SHORT, MAX_TEXT, MAX_TIMESTAMP, MAX_TOKEN, zJsonObject } from '../limits.ts';
import { zRoleMark } from '../role-marks.ts';

/**
 * Status follows from the work done. `void` and `closed_short` are the two strikes: a work order
 * nobody started is voided, a started one that cannot finish is closed short. Work does not abort.
 */
export const EXECUTION_STATUSES = ['cut', 'in_work', 'completed', 'void', 'closed_short'] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];
export const EXECUTION_ACTIVE_STATUSES = ['cut', 'in_work'] as const;
export const EXECUTION_PRIORITIES = ['normal', 'high', 'urgent'] as const;
export type ExecutionPriority = (typeof EXECUTION_PRIORITIES)[number];
/**
 * Step states. `awaiting_signoff`: the first slot is signed and later slots wait. A step on
 * hold is still `pending` (a hold is derived from an issue and shows as a blocker).
 */
export const EXEC_STEP_STATUSES = ['pending', 'awaiting_signoff', 'completed', 'skipped'] as const;
export type ExecStepStatus = (typeof EXEC_STEP_STATUSES)[number];
export const EXEC_TERMINAL_STATUSES: readonly string[] = ['completed', 'skipped'];
export const EXECUTION_SORT_KEYS = ['workOrder', 'procedure', 'status', 'created', 'lastAction', 'target', 'priority'] as const;
export const EXEC_BLOCKER_KINDS = [
	'nc',
	'sequence',
	'dependency',
	'redline',
	'children',
	'hold',
	'signoff',
	'role',
	'out_of_spec',
	'same_person',
	'units'
] as const;
export const PRODUCTION_STATUSES = ['planned', 'wip', 'completed'] as const;
export const EXEC_USAGES = ['consume', 'tooling'] as const;

// ---------------------------------------------------------------- shared shapes

export const zExecBlocker = z.object({
	kind: z.enum(EXEC_BLOCKER_KINDS),
	message: z.string(),
	issueId: z.number().int().nullable(),
	issueNumber: z.string().nullable()
});
export type ExecBlocker = z.infer<typeof zExecBlocker>;

export const zExecHold = z.object({
	issueId: z.number().int(),
	issueNumber: z.string(),
	title: z.string(),
	kind: z.enum(['raised', 'bound']),
	dispositionState: z.string(),
	ticketState: z.string()
});
export type ExecHold = z.infer<typeof zExecHold>;

export const zExecCursor = z.object({
	userId: z.number().int(),
	name: z.string().nullable(),
	avatarUrl: z.string().nullable(),
	initials: z.string(),
	focusedAt: zTimestamp.nullable(),
	stale: z.boolean()
});
export type ExecCursor = z.infer<typeof zExecCursor>;

export const zExecRosterEntry = zExecCursor.extend({
	stepId: z.number().int().nullable(),
	stepNumber: z.string().nullable()
});
export type ExecRosterEntry = z.infer<typeof zExecRosterEntry>;

/**
 * Time one person worked on one OP. `seconds` counts finished clock-ins. `since`: the start of
 * the clock-in that is still open (the client adds the time from then to now), else null.
 */
export const zLaborRow = z.object({
	opId: z.number().int(),
	userId: z.number().int(),
	name: z.string().nullable(),
	avatarUrl: z.string().nullable(),
	seconds: z.number().int(),
	since: zTimestamp.nullable()
});
export type LaborRow = z.infer<typeof zLaborRow>;

/** One execution in a list. */
/** Why a struck work order stopped: who, when, why, and the issue a closed-short one cites. */
export const zExecClosure = z.object({
	reason: z.string().nullable(),
	by: z.string().nullable(),
	at: zTimestamp.nullable(),
	issueId: z.number().int().nullable(),
	issueNumber: z.string().nullable()
});
export type ExecClosure = z.infer<typeof zExecClosure>;

export const zExecutionRow = z.object({
	id: z.number().int(),
	woNumber: z.string(),
	projectId: z.number().int(),
	projectCode: z.string(),
	procedureId: z.number().int(),
	procedureNumber: z.string(),
	procedureName: z.string(),
	versionId: z.number().int(),
	versionNumber: z.number().int(),
	status: z.enum(EXECUTION_STATUSES),
	priority: z.enum(EXECUTION_PRIORITIES),
	createdAt: zTimestamp,
	startedAt: zTimestamp.nullable(),
	completedAt: zTimestamp.nullable(),
	/** The latest act by a person: a step, sign-off, note, comment, clock-in or the closing strike. */
	lastActionAt: zTimestamp,
	scheduledStartAt: zTimestamp.nullable(),
	targetCompletionAt: zTimestamp.nullable(),
	createdBy: z.string().nullable(),
	progressDone: z.number().int(),
	progressTotal: z.number().int(),
	heldBy: z.array(z.string()),
	working: z.array(
		z.object({
			userId: z.number().int(),
			name: z.string().nullable(),
			avatarUrl: z.string().nullable(),
			stepNumber: z.string().nullable()
		})
	)
});
export type ExecutionRow = z.infer<typeof zExecutionRow>;

export const zExecutionList = zPage(zExecutionRow).extend({
	total: z.number().int(),
	/** Per status, for the active filters except status. */
	counts: z.record(z.string(), z.number().int())
});

/** The state of one step, as the execution record shows it. */
export const zExecStepState = z.object({
	id: z.number().int(),
	number: z.string(),
	title: z.string(),
	level: z.number().int(),
	parentId: z.number().int().nullable(),
	status: z.enum(EXEC_STEP_STATUSES),
	dataCaptured: z.record(z.string(), z.unknown()).nullable(),
	skipReason: z.string().nullable(),
	startedAt: zTimestamp.nullable(),
	completedAt: zTimestamp.nullable(),
	completedBy: z.string().nullable(),
	isAdHoc: z.boolean()
});

export const zExecution = zExecutionRow.extend({
	procedureType: z.enum(['op', 'build']),
	versionCreatedAt: zTimestamp,
	durationSeconds: z.number().int().nullable(),
	active: z.boolean(),
	/** Null unless the work order is void or closed short. */
	closure: zExecClosure.nullable(),
	steps: z.array(zExecStepState)
});
export type Execution = z.infer<typeof zExecution>;

// ---------------------------------------------------------------- cut preview

export const zPreviewPart = z.object({
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	uom: z.string(),
	perWorkOrder: zQty,
	required: zQty,
	available: zQty,
	isAvailable: z.boolean(),
	usage: z.enum(EXEC_USAGES).nullable()
});
export const zCutPreview = z.object({
	procedureId: z.number().int(),
	procedureNumber: z.string(),
	procedureName: z.string(),
	procedureType: z.enum(['op', 'build']),
	projectId: z.number().int(),
	versions: z.array(
		z.object({ id: z.number().int(), number: z.number().int(), createdAt: zTimestamp, isCurrent: z.boolean() })
	),
	versionId: z.number().int(),
	versionNumber: z.number().int(),
	stepCount: z.number().int(),
	opCount: z.number().int(),
	quantity: z.number().int(),
	outputs: z.array(
		z.object({
			partId: z.number().int(),
			partNumber: z.string(),
			partName: z.string(),
			quantityEach: zQty,
			serials: z.array(z.string())
		})
	),
	kit: z.array(zPreviewPart),
	stepKit: z.array(zPreviewPart),
	allAvailable: z.boolean()
});
export type CutPreview = z.infer<typeof zCutPreview>;

// ---------------------------------------------------------------- the document

/**
 * A later slot that the person who could sign it set aside, because the only signature it waited
 * on was their own second one. A record of its own, never a signature: it reads as a line written
 * on the slot. It stands as written; a correction is a note on the step.
 */
export const zSignoffWaiver = z.object({
	by: zPersonRef.nullable(),
	at: zTimestamp,
	reason: z.string()
});
export type SignoffWaiver = z.infer<typeof zSignoffWaiver>;

/**
 * How a waiver reads wherever the slot is shown or printed, like a line written on the form:
 * `Secondary buyoff waived: no second tech on shift, Ada Lane, 2026-11-17 14:02`. The caller
 * formats the time its own way. `waivedText` is the same line after the label, for a row that
 * already names the slot.
 */
export function waivedText(w: { by: string | null; at: string; reason: string }): string {
	return `waived: ${w.reason.trim()}, ${w.by ?? 'unknown'}, ${w.at}`;
}

export function waiverLine(label: string, w: { by: string | null; at: string; reason: string }): string {
	return `${label} ${waivedText(w)}`;
}

export const zDocSignoff = z.object({
	slot: z.number().int(),
	label: z.string(),
	role: z.string().nullable(),
	signedBy: zPersonRef.nullable(),
	signedAt: zTimestamp.nullable(),
	waived: zSignoffWaiver.nullable(),
	canSign: z.boolean(),
	/** The viewer could sign this slot but for having signed an earlier one: they may waive it. */
	canWaive: z.boolean(),
	blockers: z.array(zExecBlocker)
});

export const zDocNoteFile = z.object({
	id: z.number().int(),
	filename: z.string(),
	mimeType: z.string(),
	sizeBytes: z.number().int(),
	url: z.string(),
	isImage: z.boolean()
});

export const zDocNote = z.object({
	id: z.number().int(),
	author: zPersonRef.nullable(),
	createdAt: zTimestamp,
	body: z.string(),
	attachments: z.array(zDocNoteFile)
});

export const zDocAttachment = z.object({
	id: z.number().int(),
	filename: z.string(),
	mimeType: z.string(),
	sizeBytes: z.number().int(),
	kind: z.string().nullable(),
	note: z.string().nullable(),
	uploadedBy: z.string().nullable(),
	createdAt: zTimestamp
});

export const zDocConsumption = z.object({
	id: z.number().int(),
	stockId: z.number().int(),
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	opalNumber: z.string(),
	quantity: zQty,
	uom: z.string(),
	lotNumber: z.string().nullable(),
	location: z.string(),
	usage: z.enum(EXEC_USAGES),
	stepId: z.number().int().nullable(),
	stepNumber: z.string().nullable(),
	/** A later removal on this work order put the unit back in stock, so it is installed no more. */
	putBack: z.boolean()
});
export type DocConsumption = z.infer<typeof zDocConsumption>;

export const zDocStepKit = z.object({
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	quantity: zQty,
	uom: z.string(),
	usage: z.enum(EXEC_USAGES),
	notes: z.string().nullable(),
	/** The released redline that replaced this line, by number. */
	struckBy: z.string().nullable(),
	/** The unit slot this line installs into, by key. */
	into: z.string().nullable()
});

/**
 * A unit the work order acts on: an existing serialized stock record, or borrowed gear OPAL does
 * not hold (text only). Recorded on an OP; pencil while that step is workable, pen after.
 */
export const zExecUnit = z.object({
	id: z.number().int(),
	/** The step execution it was recorded on. */
	stepId: z.number().int(),
	stepNumber: z.string(),
	/** The declared slot's key, or null for hardware the procedure did not list. */
	slot: z.string().nullable(),
	slotLabel: z.string().nullable(),
	stockId: z.number().int().nullable(),
	opalNumber: z.string().nullable(),
	partId: z.number().int().nullable(),
	partNumber: z.string().nullable(),
	partName: z.string().nullable(),
	serialNumber: z.string().nullable(),
	borrowed: z.object({ name: z.string(), serial: z.string().nullable(), lentBy: z.string().nullable() }).nullable(),
	recordedBy: z.string().nullable(),
	recordedAt: zTimestamp,
	/** It can still be changed: its step is workable and the work order open. */
	pencil: z.boolean()
});
export type ExecUnit = z.infer<typeof zExecUnit>;

/** A component taken out of a unit the work order acts on. */
export const zComponentRemoval = z.object({
	id: z.number().int(),
	stepId: z.number().int(),
	stepNumber: z.string(),
	assemblyStockId: z.number().int(),
	assemblyOpal: z.string(),
	stockId: z.number().int(),
	opalNumber: z.string(),
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	serialNumber: z.string().nullable(),
	quantity: zQty,
	uom: z.string(),
	/** scrap: gone. stock: back on the shelf at `location`, same OPAL number (serialized units only). */
	disposition: z.enum(['scrap', 'stock']),
	location: z.string().nullable(),
	notes: z.string().nullable(),
	removedBy: z.string().nullable(),
	at: zTimestamp
});
export type ComponentRemoval = z.infer<typeof zComponentRemoval>;

/** A component installed in a unit now: consumed into it, less what was removed. */
export const zInstalledComponent = z.object({
	stockId: z.number().int(),
	opalNumber: z.string(),
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	serialNumber: z.string().nullable(),
	serialized: z.boolean(),
	quantity: zQty,
	uom: z.string(),
	installedAt: zTimestamp
});
export type InstalledComponent = z.infer<typeof zInstalledComponent>;

/** A declared slot on an OP, with what fills it. */
export const zDocUnitSlot = z.object({
	key: z.string(),
	label: z.string(),
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	required: z.boolean(),
	unit: zExecUnit.nullable()
});
export type DocUnitSlot = z.infer<typeof zDocUnitSlot>;

export const zDocImage = z.object({ sha256: z.string(), filename: z.string(), caption: z.string().nullable() });

export const zDocStep = z.object({
	/** Step execution id: the key of the step in every execution path. */
	id: z.number().int(),
	/** The snapshot step, null for a redline step. */
	templateStepId: z.number().int().nullable(),
	number: z.string(),
	title: z.string(),
	level: z.number().int(),
	isOp: z.boolean(),
	parentId: z.number().int().nullable(),
	status: z.enum(EXEC_STEP_STATUSES),
	instructions: z.string().nullable(),
	callouts: z.array(z.object({ kind: z.enum(CALLOUT_KINDS), text: z.string() })),
	/** The role of the first sign-off slot. */
	role: z.string().nullable(),
	/** The role that does the step, as its mark. Gates nothing. */
	performer: zRoleMark.nullable(),
	requiresSignoff: z.boolean(),
	isContingency: z.boolean(),
	estimatedDurationMinutes: z.number().int().nullable(),
	images: z.array(zDocImage),
	stepKit: z.array(zDocStepKit),
	dataSchema: zProcedureDataSchema.nullable(),
	dataCaptured: z.record(z.string(), z.unknown()).nullable(),
	skipReason: z.string().nullable(),
	startedAt: zTimestamp.nullable(),
	completed: z.object({ by: z.string().nullable(), initials: z.string(), at: zTimestamp.nullable() }).nullable(),
	signedOff: z.object({ by: z.string().nullable(), at: zTimestamp.nullable() }).nullable(),
	durationSeconds: z.number().int().nullable(),
	cursors: z.array(zExecCursor),
	holds: z.array(zExecHold),
	issueHistory: z.array(
		z.object({
			issueId: z.number().int(),
			issueNumber: z.string(),
			state: z.string(),
			ticketState: z.string(),
			dispositionType: z.string().nullable()
		})
	),
	/** Everything that refuses the step's complete. A non-empty list makes the control inert. */
	completeBlockers: z.array(zExecBlocker),
	skipBlockers: z.array(zExecBlocker),
	notes: z.array(zDocNote),
	signoffs: z.array(zDocSignoff),
	attachments: z.array(zDocAttachment),
	consumptions: z.array(zDocConsumption),
	/** OPs only: the declared unit slots, with what fills each. */
	unitSlots: z.array(zDocUnitSlot),
	/** Units recorded on this step that fill no declared slot. */
	extraUnits: z.array(zExecUnit),
	removals: z.array(zComponentRemoval),
	/** "WAITING ON OP 2" / "WAITING ON 1.1 +1" */
	waiting: z.string().nullable()
});
export type DocStepOut = z.infer<typeof zDocStep>;

export const zDocOp = z.object({
	id: z.number().int(),
	number: z.string(),
	title: z.string(),
	status: z.enum(EXEC_STEP_STATUSES),
	instructions: z.string().nullable(),
	callouts: z.array(z.object({ kind: z.enum(CALLOUT_KINDS), text: z.string() })),
	role: z.string().nullable(),
	performer: zRoleMark.nullable(),
	signoffs: z.array(zDocSignoff),
	strictSequence: z.boolean(),
	isContingency: z.boolean(),
	isAdHoc: z.boolean(),
	redline: z
		.object({
			issueId: z.number().int(),
			issueNumber: z.string().nullable(),
			title: z.string().nullable(),
			hostId: z.number().int().nullable(),
			dispositionType: z.string().nullable(),
			/** Null while the redline is a draft. */
			releasedAt: zTimestamp.nullable(),
			releasedBy: z.string().nullable(),
			/** Kit lines it replaces, struck once released. */
			strikes: z.array(
				z.object({
					stepId: z.number().int().nullable(),
					stepNumber: z.string().nullable(),
					partId: z.number().int(),
					partNumber: z.string(),
					partName: z.string(),
					quantity: zQty,
					uom: z.string()
				})
			),
			/** The viewer may release this draft now: its disposition is signed and the gate is theirs. */
			canRelease: z.boolean(),
			/** The viewer may edit this draft. */
			canEdit: z.boolean(),
			/** The viewer may delete this draft, also once its issue is void: it still gates its host. */
			canDelete: z.boolean()
		})
		.nullable(),
	/** The OPs this one waits on, by id, whether or not they are done. */
	dependsOn: z.array(z.number().int()),
	/** The numbers of those that are not done yet. */
	waitingOnOps: z.array(z.string()),
	holds: z.array(zExecHold),
	openNcs: z.array(z.object({ id: z.number().int(), issueNumber: z.string(), title: z.string() })),
	progress: z.object({ done: z.number().int(), total: z.number().int() }),
	/** The OP's own row; the only row when `steps` is empty. */
	step: zDocStep,
	steps: z.array(zDocStep)
});
export type DocOpOut = z.infer<typeof zDocOp>;

export const zDocIssue = z.object({
	id: z.number().int(),
	issueNumber: z.string(),
	title: z.string(),
	issueType: z.string(),
	priority: z.string(),
	status: z.string(),
	state: z.string(),
	ticketState: z.string(),
	containment: z.string(),
	dispositionType: z.string().nullable(),
	isBlocking: z.boolean(),
	raisedStepNumber: z.string().nullable(),
	/**
	 * Where its hold lands: the step or OP it must be dispositioned by, or the work order. `now`
	 * when nothing earlier is left to do, so the hold is what stops the work. Null: it holds nothing.
	 */
	holdsAt: z
		.object({
			kind: z.enum(['step', 'op', 'wo']),
			stepNumber: z.string().nullable(),
			opId: z.number().int().nullable(),
			opNumber: z.string().nullable(),
			/** Document order of the step or OP, for sorting. */
			seq: z.number().int(),
			now: z.boolean()
		})
		.nullable(),
	createdAt: zTimestamp
});

export const zDocHoldSummary = z.object({
	issueId: z.number().int(),
	issueNumber: z.string(),
	title: z.string(),
	dispositionState: z.string(),
	ticketState: z.string(),
	blocks: z.array(z.string())
});

export const zKitRow = z.object({
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	uom: z.string(),
	qtyRequired: zQty,
	qtyConsumed: zQty,
	/** What the procedure kit itself still needs. The rest of the part is drawn at the steps that list it. */
	qtyKitLeft: zQty,
	variance: zQty,
	/** The released redline whose steps call for this part, by number. Null: the procedure's own kit. */
	addedBy: z.string().nullable()
});
/** A planned kit line a released redline replaced. Consumption at its step before that stays here. */
export const zStruckKitRow = z.object({
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	uom: z.string(),
	quantity: zQty,
	qtyConsumed: zQty,
	stepNumber: z.string().nullable(),
	redline: z.string(),
	redlineStepId: z.number().int()
});
/** A procedure kit line that is used and returned, so nothing is consumed against it. */
export const zToolingRow = z.object({
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	uom: z.string(),
	quantity: zQty
});
export const zUnplannedRow = z.object({
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	uom: z.string(),
	qtyConsumed: zQty
});
export const zOutputRow = z.object({
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	uom: z.string(),
	quantity: zQty
});
export const zProductionRow = z.object({
	id: z.number().int(),
	stockId: z.number().int(),
	partId: z.number().int(),
	partNumber: z.string(),
	partName: z.string(),
	serialNumber: z.string().nullable(),
	opalNumber: z.string(),
	quantity: zQty,
	uom: z.string(),
	lotNumber: z.string().nullable(),
	location: z.string(),
	status: z.enum(PRODUCTION_STATUSES)
});
export type ProductionRow = z.infer<typeof zProductionRow>;

export const zDataRow = z.object({
	stepNumber: z.string(),
	stepId: z.number().int(),
	field: z.string(),
	/** The unit symbol ("in·lbf"), not the stored code. */
	unit: z.string().nullable(),
	value: z.string(),
	/** The field's spec as text ("12.125 – 12.25 in"), or null. */
	spec: z.string().nullable().optional(),
	/** The value is outside the spec. */
	outOfSpec: z.boolean().optional(),
	by: z.string().nullable(),
	at: zTimestamp.nullable()
});

export const zExecutionDocument = z.object({
	execution: z.object({
		id: z.number().int(),
		woNumber: z.string(),
		status: z.enum(EXECUTION_STATUSES),
		active: z.boolean(),
		priority: z.enum(EXECUTION_PRIORITIES),
		projectId: z.number().int(),
		projectCode: z.string(),
		projectName: z.string(),
		procedure: z.object({
			id: z.number().int(),
			templateNumber: z.string(),
			name: z.string(),
			type: z.enum(['op', 'build'])
		}),
		version: z.object({
			id: z.number().int(),
			number: z.number().int(),
			createdAt: zTimestamp,
			createdBy: z.string().nullable()
		}),
		createdAt: zTimestamp,
		createdBy: z.string().nullable(),
		startedAt: zTimestamp.nullable(),
		completedAt: zTimestamp.nullable(),
		scheduledStartAt: zTimestamp.nullable(),
		targetCompletionAt: zTimestamp.nullable(),
		lastActivityAt: zTimestamp.nullable(),
		durationSeconds: z.number().int().nullable(),
		closure: zExecClosure.nullable(),
		/** The viewer can strike it now: the server would accept these. */
		canVoid: z.boolean(),
		canCloseShort: z.boolean()
	}),
	progress: z.object({ done: z.number().int(), total: z.number().int() }),
	ops: z.array(zDocOp),
	contingencyOps: z.array(zDocOp),
	issues: z.array(zDocIssue),
	holds: z.array(zDocHoldSummary),
	roster: z.array(zExecRosterEntry),
	myCursorId: z.number().int().nullable(),
	kit: z.object({ items: z.array(zKitRow), struck: z.array(zStruckKitRow), tooling: z.array(zToolingRow), unplanned: z.array(zUnplannedRow) }),
	consumptions: z.array(zDocConsumption),
	/** Every unit the work order acts on, in the order recorded. */
	units: z.array(zExecUnit),
	outputs: z.array(zOutputRow),
	productions: z.array(zProductionRow),
	kitRelevant: z.boolean(),
	materialRelevant: z.boolean(),
	canFinalize: z.boolean(),
	referenceAttachments: z.array(zDocAttachment),
	attachments: z.array(zDocAttachment),
	dataRows: z.array(zDataRow),
	labor: z.array(zLaborRow),
	generatedAt: zTimestamp
});
export type ExecutionDocument = z.infer<typeof zExecutionDocument>;

/** The light poll: enough to tell whether the document changed, plus presence. */
export const zExecutionState = z.object({
	execution: z.object({
		id: z.number().int(),
		status: z.enum(EXECUTION_STATUSES),
		progress: z.object({ done: z.number().int(), total: z.number().int() }),
		/** Changes with the header: priority, project, dates. */
		updatedAt: zTimestamp
	}),
	steps: z.array(
		z.object({
			id: z.number().int(),
			number: z.string(),
			title: z.string(),
			status: z.enum(EXEC_STEP_STATUSES),
			cursors: z.array(zExecCursor),
			holds: z.array(zExecHold),
			attachments: z.number().int(),
			consumed: z.number().int(),
			notes: z.number().int(),
			/** Changes whenever a unit is named or taken back, or a component removed, at this step. */
			units: z.string(),
			/** Sign-off slots signed or waived. */
			signed: z.number().int(),
			/** Changes whenever the redline this row belongs to is edited or released. Null on a published step. */
			redline: z.string().nullable()
		})
	),
	/** Stock moves of the work order: parts consumed at a step or from the kit, and outputs booked. */
	stockMoves: z.number().int(),
	roster: z.array(zExecRosterEntry),
	holds: z.array(zDocHoldSummary),
	/** Issues on this work order. An advisory one holds nothing but still changes the page. */
	issueCount: z.number().int(),
	labor: z.array(zLaborRow),
	generatedAt: zTimestamp
});
export type ExecutionState = z.infer<typeof zExecutionState>;

export const zExecutionHolds = z.object({
	executionId: z.number().int(),
	held: z.boolean(),
	holds: z.array(
		z.object({
			issueId: z.number().int(),
			issueNumber: z.string(),
			title: z.string(),
			priority: z.string(),
			containment: z.string(),
			ticketState: z.string(),
			raisedStepId: z.number().int().nullable(),
			containmentStepId: z.number().int().nullable(),
			blocks: z.array(z.string())
		})
	)
});

// ---------------------------------------------------------------- step writes

export const zSignResult = z.object({
	step: zExecStepState,
	slot: z.number().int(),
	stepCompleted: z.boolean(),
	executionStarted: z.boolean(),
	executionCompleted: z.boolean(),
	signoffs: z.array(
		z.object({
			slot: z.number().int(),
			label: z.string(),
			role: z.string().nullable(),
			signedBy: zPersonRef.nullable(),
			signedAt: zTimestamp.nullable(),
			waived: zSignoffWaiver.nullable()
		})
	)
});
export type SignResult = z.infer<typeof zSignResult>;

export const zStepNote = z.object({
	id: z.number().int(),
	stepId: z.number().int(),
	author: zPersonRef.nullable(),
	createdAt: zTimestamp,
	body: z.string()
});

export const zExecutionComment = z.object({
	id: z.number().int(),
	executionId: z.number().int(),
	author: zPersonRef.nullable(),
	createdAt: zTimestamp,
	body: z.string()
});
export type ExecutionComment = z.infer<typeof zExecutionComment>;

export const zConsumeLine = z.object({
	stockId: zId,
	quantity: zQty,
	usage: z.enum(EXEC_USAGES).default('consume'),
	/** A unit slot key: the material goes into the unit this work order bound there. */
	into: z.string().trim().min(1).max(100).nullish()
});

export const zConsumptionRow = z.object({
	id: z.number().int(),
	stockId: z.number().int(),
	partId: z.number().int(),
	partName: z.string(),
	quantity: zQty,
	location: z.string(),
	lotNumber: z.string().nullable()
});

export const zKitAvailability = z.object({
	executionId: z.number().int(),
	allAvailable: z.boolean(),
	items: z.array(
		z.object({
			partId: z.number().int(),
			partNumber: z.string(),
			partName: z.string(),
			uom: z.string(),
			quantityRequired: zQty,
			quantityAvailable: zQty,
			isAvailable: z.boolean(),
			locations: z.array(
				z.object({
					stockId: z.number().int(),
					opalNumber: z.string(),
					location: z.string(),
					lotNumber: z.string().nullable(),
					quantity: zQty
				})
			)
		})
	)
});

export const zBomReconciliation = z.object({
	kitItems: z.array(zKitRow),
	struck: z.array(zStruckKitRow),
	tooling: z.array(zToolingRow),
	unplanned: z.array(zUnplannedRow),
	outputs: z.array(zProductionRow)
});

/** A part a redline step consumes. */
export const zRedlineKitLine = z.object({ partId: zId, quantity: zQty });
export type RedlineKitLine = z.infer<typeof zRedlineKitLine>;
/**
 * A planned kit line a redline replaces: the part on one step's kit (`stepId`, a step id of this
 * execution) or on the procedure kit (`stepId` null). Struck once the redline is released.
 */
export const zRedlineStrike = z.object({ stepId: z.number().int().nullable(), partId: z.number().int() });
export type RedlineStrike = z.infer<typeof zRedlineStrike>;

export const zRedlineStepInput = z.object({
	title: z.string().trim().min(1).max(255),
	instructions: z.string().max(MAX_MARKDOWN).nullish(),
	dataSchema: zProcedureDataSchema.nullish(),
	requiresSignoff: z.boolean().default(false),
	kit: z.array(zRedlineKitLine).max(50).default([])
});

export const zRedline = z.object({
	id: z.number().int(),
	executionId: z.number().int(),
	issueId: z.number().int(),
	issueNumber: z.string().nullable(),
	hostId: z.number().int().nullable(),
	opStepId: z.number().int(),
	number: z.string(),
	title: z.string(),
	status: z.enum(EXEC_STEP_STATUSES),
	createdAt: zTimestamp,
	/** Null while the redline is a draft. */
	releasedAt: zTimestamp.nullable(),
	strikes: z.array(zRedlineStrike),
	steps: z.array(zExecStepState)
});
export type Redline = z.infer<typeof zRedline>;

export const zParticipant = z.object({
	userId: z.number().int(),
	name: z.string(),
	joinedAt: zTimestamp,
	lastStepId: z.number().int().nullable()
});
export const zParticipants = z.object({ executionId: z.number().int(), participants: z.array(zParticipant) });

/** The completed-execution report. */
export const zExecutionReport = z.object({
	execution: z.object({
		id: z.number().int(),
		woNumber: z.string(),
		status: z.string(),
		projectCode: z.string(),
		procedureId: z.number().int(),
		procedureName: z.string(),
		versionNumber: z.number().int(),
		operator: z.string().nullable(),
		startedAt: zTimestamp.nullable(),
		completedAt: zTimestamp.nullable(),
		closure: zExecClosure.nullable()
	}),
	generatedAt: zTimestamp,
	/** The existing units the work order acted on, and components taken out of them. */
	units: z.array(zExecUnit),
	removals: z.array(zComponentRemoval),
	endItems: z.array(
		z.object({
			partId: z.number().int(),
			partName: z.string(),
			partNumber: z.string(),
			opalNumber: z.string().nullable(),
			serialNumber: z.string().nullable(),
			quantity: zQty,
			status: z.string()
		})
	),
	operations: z.array(
		z.object({
			stepNumber: z.string(),
			level: z.number().int(),
			title: z.string(),
			status: z.string(),
			startedAt: zTimestamp.nullable(),
			completedAt: zTimestamp.nullable(),
			operator: z.string().nullable(),
			signoffs: z.array(
				z.object({
					slot: z.number().int(),
					label: z.string(),
					role: z.string().nullable(),
					signedBy: z.string().nullable(),
					signedAt: zTimestamp.nullable(),
					waived: z.object({ by: z.string().nullable(), at: zTimestamp, reason: z.string() }).nullable()
				})
			)
		})
	),
	dataCollects: z.array(
		z.object({
			stepNumber: z.string(),
			stepTitle: z.string(),
			rows: z.array(
				z.object({
					label: z.string(),
					value: z.string(),
					unit: z.string().nullable(),
					spec: z.string().nullable().optional(),
					outOfSpec: z.boolean().optional()
				})
			)
		})
	),
	chartDatasets: z.array(
		z.object({
			datasetId: z.number().int(),
			name: z.string(),
			chartFields: z.array(z.object({ name: z.string(), label: z.string().optional(), unit: z.string().optional() })),
			fields: z.array(z.object({ name: z.string(), label: z.string().optional(), unit: z.string().optional() })),
			points: z.array(z.object({ recordedAt: zTimestamp, values: z.record(z.string(), z.unknown()) }))
		})
	),
	issues: z.array(
		z.object({
			id: z.number().int(),
			issueNumber: z.string(),
			issueType: z.string(),
			priority: z.string(),
			status: z.string(),
			title: z.string(),
			rootCause: z.string().nullable(),
			dispositionType: z.string().nullable(),
			createdAt: zTimestamp
		})
	),
	closeoutAttachments: z.array(z.object({ id: z.number().int(), filename: z.string(), createdAt: zTimestamp }))
});
export type ExecutionReport = z.infer<typeof zExecutionReport>;

// ---------------------------------------------------------------- inputs

const zStepPath = { id: zId, stepId: zId };
const zLocalTime = z.iso.datetime({ offset: true }).max(MAX_TIMESTAMP);

export const execution = {
	list: op({
		name: 'execution.list',
		method: 'GET',
		path: '/executions',
		summary:
			'List executions (work orders) with progress, holds and who is working. Filters: status (comma list), procedureId, projectId, q, mine, held.',
		input: zPageInput.extend({
			status: z.string().max(MAX_SHORT).optional(),
			procedureId: z.coerce.number().int().positive().optional(),
			projectId: z.coerce.number().int().positive().optional(),
			q: z.string().max(MAX_SHORT).optional(),
			mine: z.enum(['true', 'false']).optional(),
			held: z.enum(['true', 'false']).optional(),
			sort: z.enum(EXECUTION_SORT_KEYS).optional(),
			dir: z.enum(['asc', 'desc']).default('desc')
		}),
		output: zExecutionList,
		access: 'signed-in',
		mcp: true
	}),
	preview: op({
		name: 'execution.preview',
		method: 'GET',
		path: '/executions/preview',
		summary:
			'Cut preview: versions, the serials build outputs would get, and a kit check scaled by quantity. Allocates nothing.',
		input: z.object({
			procedureId: zId,
			versionId: z.coerce.number().int().positive().optional(),
			quantity: z.coerce.number().int().min(1).max(100).default(1)
		}),
		output: zCutPreview,
		access: 'signed-in',
		mcp: true
	}),
	create: op({
		name: 'execution.create',
		method: 'POST',
		path: '/executions',
		summary:
			'Cut execution(s) from a published procedure version. The project defaults to the procedure project. quantity above 1 cuts a batch; the result is the first, `cutIds` lists all.',
		input: z.object({
			procedureId: zId,
			versionId: zId.optional(),
			projectId: zId.optional(),
			quantity: z.number().int().min(1).max(100).default(1),
			priority: z.enum(EXECUTION_PRIORITIES).default('normal'),
			scheduledStartAt: zLocalTime.nullish(),
			targetCompletionAt: zLocalTime.nullish()
		}),
		output: zExecution.extend({ cutIds: z.array(z.number().int()) }),
		access: 'signed-in',
		mcp: true
	}),
	get: op({
		name: 'execution.get',
		method: 'GET',
		path: '/executions/:id',
		summary: 'One execution with the state of every step.',
		input: z.object({ id: zId }),
		output: zExecution,
		access: 'signed-in',
		mcp: true
	}),
	update: op({
		name: 'execution.update',
		method: 'PATCH',
		path: '/executions/:id',
		summary: 'Change the project, priority or dates of an active execution.',
		input: z.object({
			id: zId,
			projectId: zId.optional(),
			priority: z.enum(EXECUTION_PRIORITIES).optional(),
			scheduledStartAt: zLocalTime.nullish(),
			targetCompletionAt: zLocalTime.nullish()
		}),
		output: zExecution,
		access: 'signed-in',
		mcp: true
	}),
	void: op({
		name: 'execution.void',
		method: 'POST',
		path: '/executions/:id/void',
		summary: 'Strike a work order nobody has started. The reason goes on the record. A started one is closed short.',
		input: z.object({ id: zId, reason: z.string().trim().min(1).max(2000) }),
		output: zExecution,
		access: 'signed-in',
		mcp: true,
		humanOnly: true
	}),
	closeShort: op({
		name: 'execution.closeShort',
		method: 'POST',
		path: '/executions/:id/close-short',
		summary:
			'End a started work order that cannot finish. Needs a reason and an issue raised on this work order. The record stays as it stands.',
		input: z.object({ id: zId, reason: z.string().trim().min(1).max(2000), issueId: zId }),
		output: zExecution,
		access: 'execution.closeShort',
		mcp: true,
		humanOnly: true
	}),
	document: op({
		name: 'execution.document',
		method: 'GET',
		path: '/executions/:id/document',
		summary:
			'The execution document: OPs and steps with computed gates, holds, cursors, notes, evidence, kit and consumption. A pure read.',
		input: z.object({ id: zId }),
		output: zExecutionDocument,
		access: 'signed-in',
		mcp: false
	}),
	state: op({
		name: 'execution.state',
		method: 'GET',
		path: '/executions/:id/state',
		summary: 'Light state: step statuses, presence and holds. The poll doubles as a presence heartbeat.',
		input: z.object({ id: zId }),
		output: zExecutionState,
		access: 'signed-in',
		mcp: true
	}),
	holds: op({
		name: 'execution.holds',
		method: 'GET',
		path: '/executions/:id/holds',
		summary: 'Every undispositioned issue holding the execution, and what each blocks.',
		input: z.object({ id: zId }),
		output: zExecutionHolds,
		access: 'signed-in',
		mcp: true
	}),
	report: op({
		name: 'execution.report',
		method: 'GET',
		path: '/executions/:id/report',
		summary: 'Report content of a finished execution: completed, void or closed short.',
		input: z.object({ id: zId }),
		output: zExecutionReport,
		access: 'signed-in',
		mcp: true
	}),
	qr: op({
		name: 'execution.qr',
		method: 'GET',
		path: '/executions/:id/qr.svg',
		summary: 'QR code linking to the execution page. origin: the browser origin.',
		input: z.object({ id: zId, origin: z.string().max(MAX_TOKEN).optional() }),
		output: z.string(),
		access: 'signed-in',
		mcp: false,
		produces: 'image/svg+xml'
	}),
	focus: op({
		name: 'execution.focus',
		method: 'POST',
		path: '/executions/:id/focus',
		summary: 'Claim the OP a step belongs to (one claim per user per execution). Presence, not an event.',
		input: z.object({ id: zId, stepId: zId }),
		output: z.object({ stepId: z.number().int(), focusedAt: zTimestamp }),
		access: 'signed-in',
		mcp: true
	}),
	release: op({
		name: 'execution.release',
		method: 'DELETE',
		path: '/executions/:id/focus',
		summary: 'Release the claim.',
		input: z.object({ id: zId }),
		output: zOk,
		access: 'signed-in',
		mcp: true
	}),
	join: op({
		name: 'execution.join',
		method: 'POST',
		path: '/executions/:id/join',
		summary: 'Join an execution as a participant.',
		input: z.object({ id: zId }),
		output: zParticipants,
		access: 'signed-in',
		mcp: true
	}),
	leave: op({
		name: 'execution.leave',
		method: 'POST',
		path: '/executions/:id/leave',
		summary: 'Stop participating. The claim stays.',
		input: z.object({ id: zId }),
		output: zOk,
		access: 'signed-in',
		mcp: true
	}),
	participants: op({
		name: 'execution.participants',
		method: 'GET',
		path: '/executions/:id/participants',
		summary: 'Who joined the execution.',
		input: z.object({ id: zId }),
		output: zParticipants,
		access: 'signed-in',
		mcp: true
	}),
	complete: op({
		name: 'execution.complete',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/complete',
		summary:
			'Complete a step: stamps who and when (slot 0), with the captured data validated against the step data schema. Refused while a hold, sequence, dependency, redline or open sub-step stands.',
		input: z.object({
			...zStepPath,
			dataCaptured: zJsonObject().nullish(),
			notes: z.string().max(MAX_TEXT).nullish()
		}),
		output: zSignResult,
		access: 'signed-in',
		mcp: true,
		humanOnly: true
	}),
	sign: op({
		name: 'execution.sign',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/signoffs/:slot',
		summary:
			'Sign one slot of a step sign-off list. A step is complete when its last slot is signed or waived. Two slots need two different people. Data capture rides with slot 0.',
		input: z.object({
			...zStepPath,
			slot: z.coerce.number().int().min(0),
			dataCaptured: zJsonObject().nullish()
		}),
		output: zSignResult,
		access: 'signed-in',
		mcp: true,
		humanOnly: true
	}),
	waive: op({
		name: 'execution.waive',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/signoffs/:slot/waive',
		summary:
			'Waive a later sign-off slot when no second person is there to sign it. A reason is required. Only someone who could sign the slot but for having signed an earlier one may waive it: the first slot must be signed, holds and the slot role still apply. The waiver is recorded with who, when and why, and cannot be changed or removed. A step is complete when every slot is signed or waived.',
		input: z.object({
			...zStepPath,
			slot: z.coerce.number().int().min(1),
			reason: z.string().trim().min(1).max(2000)
		}),
		output: zSignResult,
		access: 'signed-in',
		mcp: true,
		humanOnly: true
	}),
	signoff: op({
		name: 'execution.signoff',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/signoff',
		summary: 'Sign the next unsigned slot of a step that awaits sign-off.',
		input: z.object(zStepPath),
		output: zSignResult,
		access: 'signed-in',
		mcp: true,
		humanOnly: true
	}),
	skip: op({
		name: 'execution.skip',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/skip',
		summary:
			'Skip a step (not applicable). A reason is required. Held scope and open redlines refuse it, and so does a step that is done and waits on sign-off. Required data or a declared sign-off needs execution.skipRequired.',
		input: z.object({ ...zStepPath, reason: z.string().trim().min(1).max(2000) }),
		output: zSignResult,
		access: 'signed-in',
		mcp: true,
		humanOnly: true
	}),
	addNote: op({
		name: 'execution.addNote',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/notes',
		summary:
			'Append a timestamped, authored note to a step. Any step state, any execution state. Attach files with POST /api/attachments (ownerType step_note).',
		input: z.object({ ...zStepPath, body: z.string().max(MAX_TEXT) }),
		output: zStepNote,
		access: 'signed-in',
		mcp: true
	}),
	listComments: op({
		name: 'execution.listComments',
		method: 'GET',
		path: '/executions/:id/comments',
		summary: 'The comment thread of a work order, oldest first. Step notes are separate (on each step).',
		input: z.object({ id: zId }),
		output: z.array(zExecutionComment),
		access: 'signed-in',
		mcp: true
	}),
	addComment: op({
		name: 'execution.addComment',
		method: 'POST',
		path: '/executions/:id/comments',
		summary: 'Add a comment to the thread of a work order. Any execution state. Markdown.',
		input: z.object({ id: zId, body: z.string().trim().min(1).max(4000) }),
		output: zExecutionComment,
		access: 'signed-in',
		mcp: true
	}),
	raiseNc: op({
		name: 'execution.raiseNc',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/nc',
		summary:
			'Raise a non-conformance from a step. The issue holds what its containment says until dispositioned. The project, execution and step come from the context.',
		input: z.object({
			...zStepPath,
			title: z.string().trim().min(1).max(255),
			description: z.string().max(MAX_MARKDOWN).nullish(),
			priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
			shouldBe: z.string().max(MAX_MARKDOWN).nullish(),
			actual: z.string().max(MAX_MARKDOWN).nullish(),
			containment: z.enum(['advisory', 'step', 'op', 'wo']).default('step'),
			containmentStepId: z.number().int().positive().nullish(),
			assignedToId: z.number().int().positive().nullish()
		}),
		output: z.object({
			id: z.number().int(),
			issueNumber: z.string(),
			title: z.string(),
			containment: z.string(),
			executionId: z.number().int(),
			stepId: z.number().int()
		}),
		access: 'signed-in',
		mcp: true
	}),
	consumptions: op({
		name: 'execution.consumptions',
		method: 'GET',
		path: '/executions/:id/consumptions',
		summary: 'Every consume move of the execution.',
		input: z.object({ id: zId }),
		output: z.array(zDocConsumption),
		access: 'signed-in',
		mcp: true
	}),
	stepConsumptions: op({
		name: 'execution.stepConsumptions',
		method: 'GET',
		path: '/executions/:id/steps/:stepId/consumptions',
		summary: 'Consume moves booked at one step.',
		input: z.object(zStepPath),
		output: z.array(zDocConsumption),
		access: 'signed-in',
		mcp: true
	}),
	kit: op({
		name: 'execution.kit',
		method: 'GET',
		path: '/executions/:id/kit',
		summary: 'Check the kit (procedure, steps and released redlines) against live stock, with the stock records to draw from.',
		input: z.object({ id: zId }),
		output: zKitAvailability,
		access: 'signed-in',
		mcp: true
	}),
	consume: op({
		name: 'execution.consume',
		method: 'POST',
		path: '/executions/:id/consume',
		summary: 'Consume stock for the execution as a whole (procedure level).',
		input: z.object({ id: zId, items: z.array(zConsumeLine).min(1), notes: z.string().max(MAX_TEXT).nullish() }),
		output: z.array(zConsumptionRow),
		access: 'signed-in',
		mcp: true
	}),
	consumeAtStep: op({
		name: 'execution.consumeAtStep',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/consume',
		summary: 'Consume stock at one step. Tooling is booked and returned (a zero move).',
		input: z.object({ ...zStepPath, items: z.array(zConsumeLine).min(1), notes: z.string().max(MAX_TEXT).nullish() }),
		output: z.array(zConsumptionRow),
		access: 'signed-in',
		mcp: true
	}),
	outputs: op({
		name: 'execution.outputs',
		method: 'GET',
		path: '/executions/:id/outputs',
		summary: 'The outputs the snapshot expects.',
		input: z.object({ id: zId }),
		output: z.array(zOutputRow),
		access: 'signed-in',
		mcp: true
	}),
	produce: op({
		name: 'execution.produce',
		method: 'POST',
		path: '/executions/:id/produce',
		summary: 'Produce output items now: a new stock record and a produce move linked to the execution.',
		input: z.object({
			id: zId,
			items: z
				.array(
					z.object({
						partId: zId,
						quantity: zQty,
						location: z.string().max(MAX_SHORT).trim().min(1),
						lotNumber: z.string().max(MAX_SHORT).nullish(),
						serialNumber: z.string().max(MAX_SHORT).nullish()
					})
				)
				.min(1),
			notes: z.string().max(MAX_TEXT).nullish()
		}),
		output: z.array(zProductionRow),
		access: 'signed-in',
		mcp: true
	}),
	productions: op({
		name: 'execution.productions',
		method: 'GET',
		path: '/executions/:id/productions',
		summary: 'Planned, in-work and completed production of the execution.',
		input: z.object({ id: zId }),
		output: z.array(zProductionRow),
		access: 'signed-in',
		mcp: true
	}),
	bom: op({
		name: 'execution.bom',
		method: 'GET',
		path: '/executions/:id/bom',
		summary: 'BOM reconciliation: kit against what was consumed, unplanned consumption, outputs.',
		input: z.object({ id: zId }),
		output: zBomReconciliation,
		access: 'signed-in',
		mcp: true
	}),
	finalize: op({
		name: 'execution.finalize',
		method: 'POST',
		path: '/executions/:id/finalize',
		summary:
			'After completion: book the planned outputs into stock at a location and record the genealogy of the consumed components.',
		input: z.object({ id: zId, location: z.string().max(MAX_SHORT).trim().min(1), notes: z.string().max(MAX_TEXT).nullish() }),
		output: z.object({ executionId: z.number().int(), productions: z.array(zProductionRow) }),
		access: 'signed-in',
		mcp: true
	}),
	units: op({
		name: 'execution.units',
		method: 'GET',
		path: '/executions/:id/units',
		summary: 'The existing units the work order acts on, and the components taken out of them.',
		input: z.object({ id: zId }),
		output: z.object({ units: z.array(zExecUnit), removals: z.array(zComponentRemoval) }),
		access: 'signed-in',
		mcp: true
	}),
	bindUnit: op({
		name: 'execution.bindUnit',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/units',
		summary:
			'Name a unit this work order acts on, on an OP that is still workable: a serialized stock record (stockId), or borrowed gear OPAL does not hold (borrowed). slot: a declared slot key; omit for hardware the procedure does not list. Completing the OP freezes it.',
		input: z.object({
			...zStepPath,
			slot: z.string().trim().min(1).max(100).nullish(),
			stockId: zId.optional(),
			borrowed: z
				.object({
					name: z.string().trim().min(1).max(MAX_SHORT),
					serial: z.string().trim().max(100).nullish(),
					lentBy: z.string().trim().max(MAX_SHORT).nullish()
				})
				.optional()
		}),
		output: zExecUnit,
		access: 'signed-in',
		mcp: true
	}),
	unbindUnit: op({
		name: 'execution.unbindUnit',
		method: 'DELETE',
		path: '/executions/:id/units/:unitId',
		summary: 'Take back a unit named on an OP that is still workable.',
		input: z.object({ id: zId, unitId: zId }),
		output: zOk,
		access: 'signed-in',
		mcp: true
	}),
	installed: op({
		name: 'execution.installed',
		method: 'GET',
		path: '/executions/:id/units/:unitId/components',
		summary: 'Components installed in a unit the work order acts on now, net of removals.',
		input: z.object({ id: zId, unitId: zId }),
		output: z.array(zInstalledComponent),
		access: 'signed-in',
		mcp: true
	}),
	removeComponent: op({
		name: 'execution.removeComponent',
		method: 'POST',
		path: '/executions/:id/steps/:stepId/removals',
		summary:
			'Take a component out of a unit this work order acts on, at a workable step. A serialized component may go back to stock at a location (it keeps its OPAL number); anything else is scrapped.',
		input: z.object({
			...zStepPath,
			unitId: zId,
			stockId: zId,
			quantity: zQty,
			location: z.string().trim().min(1).max(255).nullish(),
			notes: z.string().max(MAX_TEXT).nullish()
		}),
		output: zComponentRemoval,
		access: 'signed-in',
		mcp: true
	}),
	createRedline: op({
		name: 'execution.createRedline',
		method: 'POST',
		path: '/executions/:id/redlines',
		summary:
			'Draft a redline OP in a running execution for an open non-conformance raised at a step. It gates the host OP. The floor cannot work a draft: signing the issue\'s disposition releases it, or releaseRedline once the disposition is signed.',
		input: z.object({
			id: zId,
			issueId: zId,
			title: z.string().trim().min(1).max(255),
			steps: z.array(zRedlineStepInput).min(1),
			strikes: z.array(zRedlineStrike).max(50).default([])
		}),
		output: zRedline,
		access: 'signed-in',
		mcp: true
	}),
	updateRedline: op({
		name: 'execution.updateRedline',
		method: 'PUT',
		path: '/executions/:id/redlines/:redlineId',
		summary: 'Rewrite a draft redline: its title, its steps and the kit lines it replaces. A released redline is pen.',
		input: z.object({
			id: zId,
			redlineId: zId,
			title: z.string().trim().min(1).max(255),
			steps: z.array(zRedlineStepInput).min(1),
			strikes: z.array(zRedlineStrike).max(50).default([])
		}),
		output: zRedline,
		access: 'signed-in',
		mcp: true
	}),
	releaseRedline: op({
		name: 'execution.releaseRedline',
		method: 'POST',
		path: '/executions/:id/redlines/:redlineId/release',
		summary:
			'Release a draft redline written after its issue\'s disposition was signed. Drafts written before are released by the disposition signature.',
		input: z.object({ id: zId, redlineId: zId }),
		output: zRedline,
		access: 'issue.disposition',
		mcp: true,
		humanOnly: true
	}),
	listRedlines: op({
		name: 'execution.listRedlines',
		method: 'GET',
		path: '/executions/:id/redlines',
		summary: 'Redline OPs of the execution.',
		input: z.object({ id: zId }),
		output: z.array(zRedline),
		access: 'signed-in',
		mcp: true
	}),
	deleteRedline: op({
		name: 'execution.deleteRedline',
		method: 'DELETE',
		path: '/executions/:id/redlines/:redlineId',
		summary: 'Delete a redline OP (by its step id) and its steps, only while nothing in it started.',
		input: z.object({ id: zId, redlineId: zId }),
		output: zOk,
		access: 'signed-in',
		mcp: true
	})
};
