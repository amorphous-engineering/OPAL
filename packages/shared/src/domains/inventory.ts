/**
 * Inventory: stock records (one per physical lot or serial at a location) and the
 * `stock_move` ledger. A record has no quantity column. Its balance is the sum of its moves.
 */
import { z } from 'zod';
import { op, zId, zOk, zPage, zPageInput } from '../op.ts';
import { zQty } from '../qty.ts';
import { zTimestamp } from '../time.ts';
import { MAX_SHORT, MAX_TEXT } from '../limits.ts';

export const MOVE_KINDS = ['receive', 'consume', 'produce', 'adjust', 'count', 'transfer'] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];

export const STOCK_SOURCES = ['purchase', 'production', 'manual', 'transfer'] as const;
export type StockSource = (typeof STOCK_SOURCES)[number];

/** Reasons a person can give an adjustment. `cycle_count` writes a count move instead. */
export const ADJUST_REASONS = ['found', 'correction', 'damage', 'scrap', 'cycle_count'] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

export const STOCK_TEST_RESULTS = ['pass', 'fail', 'pending'] as const;
export const STOCK_TEST_TYPES = ['boolean', 'numeric', 'text'] as const;
export const CALIBRATION_STATUSES = ['ok', 'due_soon', 'overdue'] as const;
export type CalibrationStatus = (typeof CALIBRATION_STATUSES)[number];

export const STOCK_SORT_KEYS = [
	'opalNumber',
	'part',
	'name',
	'location',
	'quantity',
	'lotNumber',
	'expirationDate',
	'createdAt'
] as const;
export const STOCK_BY_PART_SORT_KEYS = ['part', 'name', 'quantity', 'recordCount'] as const;

/** Days ahead that count as "expiring soon" and "calibration due soon". */
export const STOCK_ATTENTION_DAYS = 30;

/** A stored expiry. Shape only: older rows may hold a day that is not on the calendar, and must still open. */
export const zStockDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
/** An expiry someone sends: a day that exists. */
const zStockDateInput = z.iso.date('Use a calendar date, YYYY-MM-DD');

/** Query strings carry booleans as text. */
export const zStockFlag = z
	.union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
	.transform((v) => v === true || v === 'true' || v === '1');

/** Link columns other areas add to a move (purchase line, execution, step). Non-null ones only. */
export const zStockMoveLinks = z.record(z.string(), z.number().int());

export const zStockRecord = z.object({
	id: z.number().int(),
	opalNumber: z.string(),
	partId: z.number().int(),
	partInternalPn: z.string(),
	partName: z.string(),
	partExternalPn: z.string().nullable(),
	partUom: z.string(),
	partTrackingType: z.enum(['serialized', 'bulk']),
	partIsTooling: z.boolean(),
	/** Sum of the record's moves. */
	balance: zQty,
	location: z.string(),
	lotNumber: z.string().nullable(),
	serialNumber: z.string().nullable(),
	alias: z.string().nullable(),
	sourceType: z.enum(STOCK_SOURCES),
	expirationDate: zStockDate.nullable(),
	isExpired: z.boolean(),
	daysUntilExpiration: z.number().int().nullable(),
	lastCountedAt: zTimestamp.nullable(),
	lastCalibratedAt: zTimestamp.nullable(),
	calibrationDueAt: zTimestamp.nullable(),
	calibrationStatus: z.enum(CALIBRATION_STATUSES).nullable(),
	createdAt: zTimestamp,
	updatedAt: zTimestamp
});
export type StockRecord = z.infer<typeof zStockRecord>;

/** One label sheet: a few hundred labels. Each label costs a synchronous QR draw. */
export const LABEL_MAX_ENTRIES = 300;
export const LABEL_ENTRY_MAX_CHARS = 40;
const LABEL_LIST_MAX_CHARS = LABEL_MAX_ENTRIES * (LABEL_ENTRY_MAX_CHARS + 1);

const zStockPage = zPage(zStockRecord).extend({ total: z.number().int() });

export const zStockByPart = z.object({
	partId: z.number().int(),
	internalPn: z.string(),
	externalPn: z.string().nullable(),
	name: z.string(),
	unitOfMeasure: z.string(),
	trackingType: z.enum(['serialized', 'bulk']),
	reorderPoint: zQty.nullable(),
	/** Sum over the records that match the filters. */
	balance: zQty,
	recordCount: z.number().int(),
	/** Locations that hold stock of the part. */
	locations: z.array(z.string()),
	isLowStock: z.boolean()
});
export type StockByPart = z.infer<typeof zStockByPart>;

export const zStockLocation = z.object({
	location: z.string(),
	recordCount: z.number().int(),
	partCount: z.number().int()
});
export type StockLocation = z.infer<typeof zStockLocation>;

export const zStockLedgerRow = z.object({
	id: z.number().int(),
	kind: z.enum(MOVE_KINDS),
	at: zTimestamp,
	/** Signed. Zero for a whole-record relocation and for tooling use. */
	qty: zQty,
	/** Balance of the record after this move. */
	balance: zQty,
	reason: z.string().nullable(),
	notes: z.string().nullable(),
	actorName: z.string().nullable(),
	fromLocation: z.string().nullable(),
	toLocation: z.string().nullable(),
	fromLot: z.string().nullable(),
	toLot: z.string().nullable(),
	/** OPAL number of the other record of a transfer. */
	counterpartOpal: z.string().nullable(),
	/** Non-null link columns: purchaseLineId, executionId, ... Added by the areas that own them. */
	links: zStockMoveLinks
});
export type StockLedgerRow = z.infer<typeof zStockLedgerRow>;

export const zStockMoveRow = zStockLedgerRow.omit({ balance: true }).extend({
	opalNumber: z.string(),
	partId: z.number().int(),
	partInternalPn: z.string(),
	partName: z.string()
});
export type StockMoveRow = z.infer<typeof zStockMoveRow>;

/**
 * Completed work orders of one procedure that acted on a unit, or on an assembly it was in at
 * the time. Derived, never stored.
 */
export const zUseCount = z.object({
	procedureId: z.number().int(),
	procedureNumber: z.string(),
	procedureName: z.string(),
	count: z.number().int()
});
export type UseCount = z.infer<typeof zUseCount>;

export const zStockGenealogyRow = z.object({
	/** 1 = direct component (or direct assembly). 2 = one level further. */
	depth: z.number().int(),
	/** The OPAL number this row hangs from: the assembly for components, the component for used-in. */
	viaOpal: z.string(),
	opalNumber: z.string(),
	partId: z.number().int(),
	partInternalPn: z.string(),
	partName: z.string(),
	qtyUsed: zQty,
	/** Time of the first consume move that links the pair. */
	at: zTimestamp,
	/** Taken out again by work orders. `qtyUsed` less this is what is in it now. */
	qtyRemoved: zQty,
	/** The last time the pair was linked (a replacement installs again). */
	installedAt: zTimestamp,
	/** Last removal, when some was taken out. */
	removedAt: zTimestamp.nullable(),
	removedWoNumber: z.string().nullable(),
	/** Uses of the assembly while this was in it, since `installedAt`, by procedure. */
	usesSinceInstalled: z.array(zUseCount)
});
export type StockGenealogyRow = z.infer<typeof zStockGenealogyRow>;

/** A work order that acted on this unit, or on an assembly it was in at the time (`via`). */
export const zUnitWorkOrder = z.object({
	executionId: z.number().int(),
	woNumber: z.string(),
	status: z.enum(['cut', 'in_work', 'completed', 'void', 'closed_short']),
	procedureId: z.number().int(),
	procedureNumber: z.string(),
	procedureName: z.string(),
	slotLabel: z.string().nullable(),
	/** The assembly the work order named, when it named this unit only through it. */
	viaOpal: z.string().nullable(),
	recordedAt: zTimestamp,
	completedAt: zTimestamp.nullable(),
	/** It adds to the use counts: completed. */
	counted: z.boolean()
});
export type UnitWorkOrder = z.infer<typeof zUnitWorkOrder>;

export const zStockGenealogy = z.object({
	opalNumber: z.string(),
	components: z.array(zStockGenealogyRow),
	usedIn: z.array(zStockGenealogyRow)
});

export const zStockTestTemplate = z.object({
	id: z.number().int(),
	partId: z.number().int(),
	name: z.string(),
	description: z.string().nullable(),
	required: z.boolean(),
	testType: z.enum(STOCK_TEST_TYPES),
	minValue: zQty.nullable(),
	maxValue: zQty.nullable(),
	unit: z.string().nullable(),
	sortOrder: z.number().int(),
	createdAt: zTimestamp
});
export type StockTestTemplate = z.infer<typeof zStockTestTemplate>;

export const zStockTestTemplateCreate = z.object({
	name: z.string().trim().min(1).max(255),
	description: z.string().max(MAX_TEXT).nullable().optional(),
	required: z.boolean().default(false),
	testType: z.enum(STOCK_TEST_TYPES).default('boolean'),
	minValue: zQty.nullable().optional(),
	maxValue: zQty.nullable().optional(),
	unit: z.string().trim().max(50).nullable().optional(),
	sortOrder: z.number().int().default(0)
});

export const zStockTestResult = z.object({
	id: z.number().int(),
	stockId: z.number().int(),
	templateId: z.number().int().nullable(),
	testName: z.string(),
	result: z.enum(STOCK_TEST_RESULTS),
	value: z.string().nullable(),
	notes: z.string().nullable(),
	testedAt: zTimestamp.nullable(),
	testedByName: z.string().nullable(),
	/** Set when a result was struck: it stays listed and leaves the test status. */
	struck: z.object({ at: zTimestamp, byName: z.string().nullable(), reason: z.string() }).nullable(),
	createdAt: zTimestamp
});
export type StockTestResult = z.infer<typeof zStockTestResult>;

export const zStockTestResultInput = z.object({
	testName: z.string().trim().min(1).max(255),
	templateId: z.number().int().nullable().optional(),
	result: z.enum(STOCK_TEST_RESULTS).default('pending'),
	value: z.string().max(255).nullable().optional(),
	notes: z.string().max(MAX_TEXT).nullable().optional()
});

export const zStockTestStatus = z.object({
	stockId: z.number().int(),
	total: z.number().int(),
	passed: z.number().int(),
	failed: z.number().int(),
	pending: z.number().int(),
	requiredPassed: z.boolean(),
	missingRequired: z.array(z.string()),
	overall: z.enum(STOCK_TEST_RESULTS)
});
export type StockTestStatus = z.infer<typeof zStockTestStatus>;

/** A correction of lot, serial or expiry, read from the audit log. The ledger shows it in line. */
export const zStockCorrection = z.object({
	at: zTimestamp,
	userName: z.string().nullable(),
	field: z.enum(['lotNumber', 'serialNumber', 'expirationDate']),
	old: z.string().nullable(),
	new: z.string().nullable(),
	reason: z.string().nullable()
});
export type StockCorrection = z.infer<typeof zStockCorrection>;

export const zStockDetail = z.object({
	record: zStockRecord,
	part: z.object({
		id: z.number().int(),
		internalPn: z.string(),
		externalPn: z.string().nullable(),
		name: z.string(),
		unitOfMeasure: z.string(),
		trackingType: z.enum(['serialized', 'bulk']),
		isTooling: z.boolean(),
		tier: z.number().int(),
		tierName: z.string().nullable(),
		state: z.enum(['draft', 'active', 'obsolete'])
	}),
	source: z.object({
		type: z.enum(STOCK_SOURCES),
		/** Links on the move that created the record. */
		links: zStockMoveLinks,
		transferredFromOpal: z.string().nullable()
	}),
	/** Oldest first, with a running balance. */
	ledger: z.array(zStockLedgerRow),
	/** Oldest first. Shown in the ledger beside the moves; they hold no quantity. */
	corrections: z.array(zStockCorrection),
	components: z.array(zStockGenealogyRow),
	usedIn: z.array(zStockGenealogyRow),
	/** Serialized units: completed work orders that acted on it, by procedure. */
	uses: z.array(zUseCount),
	workOrders: z.array(zUnitWorkOrder),
	tests: z.array(zStockTestResult),
	testTemplates: z.array(zStockTestTemplate),
	testStatus: zStockTestStatus
});
export type StockDetail = z.infer<typeof zStockDetail>;

export const zStockCreate = z.object({
	partId: zId,
	quantity: zQty,
	location: z.string().trim().min(1).max(255),
	lotNumber: z.string().trim().max(100).nullable().optional(),
	serialNumber: z.string().trim().max(100).nullable().optional(),
	alias: z.string().trim().max(100).nullable().optional(),
	expirationDate: zStockDateInput.nullable().optional(),
	/** The part tier's receiving rules apply unless this is false (data migration). */
	enforceTierRules: z.boolean().default(true)
});

/** Lot, serial and expiry are facts of the record: they change only through a correction. */
export const zStockUpdate = z.object({
	id: zId,
	alias: z.string().trim().max(100).nullable().optional(),
	/** These change only through `correct`, with a reason. Refuse them here, so a stale caller is not told it worked. */
	lotNumber: z.never().optional(),
	serialNumber: z.never().optional(),
	expirationDate: z.never().optional()
});

export const zStockCorrect = z.object({
	id: zId,
	lotNumber: z.string().trim().max(100).nullable().optional(),
	serialNumber: z.string().trim().max(100).nullable().optional(),
	expirationDate: zStockDateInput.nullable().optional(),
	reason: z.string().trim().min(1, 'Give a reason').max(500)
});



export const zStockTransferInput = z.object({
	sourceId: zId,
	targetLocation: z.string().trim().min(1).max(255),
	quantity: zQty,
	targetLotNumber: z.string().trim().max(100).nullable().optional(),
	notes: z.string().max(MAX_TEXT).nullable().optional()
});

export const zReceivingRules = z.object({
	partId: z.number().int(),
	requireLot: z.boolean(),
	autoSerial: z.boolean(),
	tierName: z.string().nullable()
});

export const zLowStockPart = z.object({
	partId: z.number().int(),
	internalPn: z.string(),
	name: z.string(),
	unitOfMeasure: z.string(),
	onHand: zQty,
	reorderPoint: zQty
});

export const zCalibrationReport = z.object({
	overdue: z.array(zStockRecord),
	dueSoon: z.array(zStockRecord)
});

export const zPartStockSummary = z.object({
	partId: z.number().int(),
	partName: z.string(),
	internalPn: z.string(),
	tier: z.number().int(),
	totalQty: zQty,
	recordCount: z.number().int(),
	byLocation: z.array(
		z.object({ location: z.string(), qty: zQty, opalNumber: z.string() })
	),
	isTooling: z.boolean(),
	calibrationDueAt: zTimestamp.nullable(),
	calibrationStatus: z.enum(['ok', 'overdue', 'unknown']).nullable(),
	calibrationIntervalDays: z.number().int().nullable()
});

export const zStockLabel = z.object({
	key: z.string(),
	kind: z.enum(['stock', 'part']),
	/** OPAL number for stock, part number for parts. */
	primary: z.string(),
	secondary: z.string().nullable(),
	name: z.string(),
	lotNumber: z.string().nullable(),
	serialNumber: z.string().nullable(),
	location: z.string().nullable(),
	balance: zQty.nullable(),
	unitOfMeasure: z.string(),
	trackingType: z.enum(['serialized', 'bulk']),
	expirationDate: zStockDate.nullable(),
	tier: z.number().int().nullable(),
	tierName: z.string().nullable(),
	partState: z.enum(['draft', 'active', 'obsolete']).nullable(),
	/** The scan target, encoded in the QR code. */
	url: z.string(),
	qrSvg: z.string()
});
export type StockLabel = z.infer<typeof zStockLabel>;

const stockFilters = z.object({
	partId: zId.optional(),
	location: z.string().max(MAX_SHORT).optional(),
	q: z.string().max(MAX_SHORT).optional(),
	lowStock: zStockFlag.optional()
});

export const inventory = {
	list: op({
		name: 'inventory.list',
		method: 'GET',
		path: '/inventory',
		summary:
			'List stock records with balances. Filter by part, location, lot, text, source, depletion, low stock, expiry and calibration.',
		input: zPageInput.merge(stockFilters).extend({
			lotNumber: z.string().max(MAX_SHORT).optional(),
			sourceType: z.enum(STOCK_SOURCES).optional(),
			hasStock: zStockFlag.optional(),
			expired: zStockFlag.optional(),
			expiringSoon: zStockFlag.optional(),
			calibrationOverdue: zStockFlag.optional(),
			attention: zStockFlag.optional(),
			sort: z.enum(STOCK_SORT_KEYS).optional(),
			order: z.enum(['asc', 'desc']).default('asc')
		}),
		output: zStockPage,
		access: 'signed-in',
		mcp: true
	}),
	byPart: op({
		name: 'inventory.byPart',
		method: 'GET',
		path: '/inventory/by-part',
		summary: 'On-hand stock grouped by part.',
		input: zPageInput.merge(stockFilters).extend({
			sort: z.enum(STOCK_BY_PART_SORT_KEYS).default('part'),
			order: z.enum(['asc', 'desc']).default('asc')
		}),
		output: zPage(zStockByPart).extend({ total: z.number().int() }),
		access: 'signed-in',
		mcp: true
	}),
	locations: op({
		name: 'inventory.locations',
		method: 'GET',
		path: '/inventory/locations',
		summary: 'Stock locations with record and part counts.',
		input: z.object({}),
		output: z.array(zStockLocation),
		access: 'signed-in',
		mcp: true
	}),
	labels: op({
		name: 'inventory.labels',
		method: 'GET',
		path: '/inventory/labels',
		summary:
			'StockLabel data with QR codes. `inventory` and `part` are comma lists of OPAL numbers and part ids. `origin` is the web address the QR codes point at.',
		input: z
			.object({
				inventory: z.string().max(LABEL_LIST_MAX_CHARS).optional(),
				part: z.string().max(LABEL_LIST_MAX_CHARS).optional(),
				// Same bound as parts.qrcode: the origin goes into every QR code.
				origin: z.string().max(200).optional()
			})
			.superRefine((v, ctx) => {
				const entries = [...(v.inventory ?? '').split(','), ...(v.part ?? '').split(',')].map((s) => s.trim()).filter(Boolean);
				if (entries.length > LABEL_MAX_ENTRIES)
					ctx.addIssue({ code: 'custom', message: `At most ${LABEL_MAX_ENTRIES} labels per request` });
				if (entries.some((e) => e.length > LABEL_ENTRY_MAX_CHARS))
					ctx.addIssue({ code: 'custom', message: `A label entry is at most ${LABEL_ENTRY_MAX_CHARS} characters` });
			}),
		output: z.object({ labels: z.array(zStockLabel), failures: z.array(z.string()) }),
		access: 'signed-in',
		mcp: false
	}),
	receivingRules: op({
		name: 'inventory.receivingRules',
		method: 'GET',
		path: '/inventory/receiving-rules',
		summary: 'What the part tier requires when stock is received: a lot number, or generated serials.',
		input: z.object({ partId: zId }),
		output: zReceivingRules,
		access: 'signed-in',
		mcp: true
	}),
	calibration: op({
		name: 'inventory.calibration',
		method: 'GET',
		path: '/inventory/calibration',
		summary: 'Tooling records whose calibration is overdue or due within 30 days.',
		input: z.object({}),
		output: zCalibrationReport,
		access: 'signed-in',
		mcp: true
	}),
	lowStock: op({
		name: 'inventory.lowStock',
		method: 'GET',
		path: '/inventory/low-stock',
		summary: 'Parts whose total on-hand is below their reorder point.',
		input: z.object({}),
		output: z.array(zLowStockPart),
		access: 'signed-in',
		mcp: true
	}),
	moves: op({
		name: 'inventory.moves',
		method: 'GET',
		path: '/inventory/moves',
		summary: 'The stock ledger across records, newest first. Filter by part, location, kind.',
		input: zPageInput.extend({
			partId: zId.optional(),
			location: z.string().max(MAX_SHORT).optional(),
			kind: z.enum(MOVE_KINDS).optional()
		}),
		output: zPage(zStockMoveRow),
		access: 'signed-in',
		mcp: true
	}),
	create: op({
		name: 'inventory.create',
		method: 'POST',
		path: '/inventory',
		summary:
			'Receive stock by hand. A serialized part gets one record per unit; a bulk part gets one record. Each record has its own OPAL number.',
		input: zStockCreate,
		output: z.object({ items: z.array(zStockRecord) }),
		access: 'signed-in',
		mcp: true
	}),
	transfer: op({
		name: 'inventory.transfer',
		method: 'POST',
		path: '/inventory/transfer',
		summary:
			'Move stock to another location. A whole move keeps the OPAL number. A partial move creates a record with a new OPAL number, or merges into the stock already there if it matches. A record with no lot can take one here. A record with a lot keeps it: a lot change goes through `inventory.correct`.',
		input: zStockTransferInput,
		output: z.object({ source: zStockRecord, target: zStockRecord }),
		access: 'signed-in',
		mcp: true
	}),
	getByOpal: op({
		name: 'inventory.getByOpal',
		method: 'GET',
		path: '/inventory/opal/:opalNumber',
		summary: 'Look up a stock record by OPAL number.',
		input: z.object({ opalNumber: z.string().max(MAX_SHORT) }),
		output: zStockRecord,
		access: 'signed-in',
		mcp: true
	}),
	detail: op({
		name: 'inventory.detail',
		method: 'GET',
		path: '/inventory/opal/:opalNumber/detail',
		summary:
			'Everything the record page shows: record, part, source, ledger, genealogy both ways, tests.',
		input: z.object({ opalNumber: z.string().max(MAX_SHORT) }),
		output: zStockDetail,
		access: 'signed-in',
		mcp: true
	}),
	history: op({
		name: 'inventory.history',
		method: 'GET',
		path: '/inventory/opal/:opalNumber/history',
		summary: 'The ledger of one OPAL number, oldest first, with a running balance.',
		input: z.object({ opalNumber: z.string().max(MAX_SHORT) }),
		output: z.array(zStockLedgerRow),
		access: 'signed-in',
		mcp: true
	}),
	genealogy: op({
		name: 'inventory.genealogy',
		method: 'GET',
		path: '/inventory/opal/:opalNumber/genealogy',
		summary:
			'Components that went into this item and assemblies it went into. `depth` follows the tree further (1 to 8).',
		input: z.object({ opalNumber: z.string().max(MAX_SHORT), depth: z.coerce.number().int().min(1).max(8).default(1) }),
		output: zStockGenealogy,
		access: 'signed-in',
		mcp: true
	}),
	partSummary: op({
		name: 'inventory.partSummary',
		method: 'GET',
		path: '/inventory/parts/:partId/summary',
		summary: 'Stock summary of a part: total on hand, records by location, calibration status.',
		input: z.object({ partId: zId }),
		output: zPartStockSummary,
		access: 'signed-in',
		mcp: true
	}),
	templates: {
		list: op({
			name: 'inventory.templates.list',
			method: 'GET',
			path: '/inventory/parts/:partId/test-templates',
			summary: 'Test templates of a part.',
			input: z.object({ partId: zId }),
			output: z.array(zStockTestTemplate),
			access: 'signed-in',
			mcp: true
		}),
		create: op({
			name: 'inventory.templates.create',
			method: 'POST',
			path: '/inventory/parts/:partId/test-templates',
			summary: 'Add a test template to a part.',
			input: zStockTestTemplateCreate.extend({ partId: zId }),
			output: zStockTestTemplate,
			access: 'signed-in',
			mcp: true
		}),
		delete: op({
			name: 'inventory.templates.delete',
			method: 'DELETE',
			path: '/inventory/parts/:partId/test-templates/:templateId',
			summary: 'Delete a test template. Results already recorded keep their test name.',
			input: z.object({ partId: zId, templateId: zId }),
			output: zOk,
			access: 'signed-in',
			mcp: true
		})
	},
	get: op({
		name: 'inventory.get',
		method: 'GET',
		path: '/inventory/:id',
		summary: 'Get one stock record.',
		input: z.object({ id: zId }),
		output: zStockRecord,
		access: 'signed-in',
		mcp: true
	}),
	update: op({
		name: 'inventory.update',
		method: 'PATCH',
		path: '/inventory/:id',
		summary: 'Edit the alias. Lot, serial and expiry change through correct. Quantity changes only through adjust, count and transfer.',
		input: zStockUpdate,
		output: zStockRecord,
		access: 'signed-in',
		mcp: true
	}),
	correct: op({
		name: 'inventory.correct',
		method: 'POST',
		path: '/inventory/:id/correct',
		summary:
			'Correct lot, serial or expiry. A reason is required and the old value stays in the ledger. Human only.',
		input: zStockCorrect,
		output: zStockRecord,
		access: 'signed-in',
		mcp: true,
		humanOnly: true
	}),
	adjust: op({
		name: 'inventory.adjust',
		method: 'POST',
		path: '/inventory/:id/adjust',
		summary:
			'Add or remove stock with a reason. `found` must add. `damage` and `scrap` must remove. Scrap needs a note that says why. The balance cannot go below zero. An empty record is refused.',
		input: z.object({
			id: zId,
			adjustment: zQty,
			reason: z.enum(ADJUST_REASONS),
			notes: z.string().max(MAX_TEXT).nullable().optional()
		}),
		output: zStockRecord,
		access: 'signed-in',
		mcp: true
	}),
	count: op({
		name: 'inventory.count',
		method: 'POST',
		path: '/inventory/:id/count',
		summary: 'Record a physical count. The difference to the balance becomes a count move. An empty record is refused.',
		input: z.object({ id: zId, countedQuantity: zQty, notes: z.string().max(MAX_TEXT).nullable().optional() }),
		output: zStockRecord,
		access: 'signed-in',
		mcp: true
	}),
	calibrate: op({
		name: 'inventory.calibrate',
		method: 'POST',
		path: '/inventory/:id/calibrate',
		summary:
			'Record a calibration of a tooling item: a person attests it was done. The next due date follows the part interval. Human only.',
		input: z.object({ id: zId }),
		output: zStockRecord,
		access: 'signed-in',
		mcp: false,
		humanOnly: true
	}),
	tests: {
		list: op({
			name: 'inventory.tests.list',
			method: 'GET',
			path: '/inventory/:id/tests',
			summary: 'Test results of a stock record, newest first.',
			input: z.object({ id: zId }),
			output: z.array(zStockTestResult),
			access: 'signed-in',
			mcp: true
		}),
		create: op({
			name: 'inventory.tests.create',
			method: 'POST',
			path: '/inventory/:id/tests',
			summary: 'Record a test result against a stock record.',
			input: zStockTestResultInput.extend({ id: zId }),
			output: zStockTestResult,
			access: 'signed-in',
			mcp: true
		}),
		update: op({
			name: 'inventory.tests.update',
			method: 'PATCH',
			path: '/inventory/:id/tests/:testId',
			summary: 'Fill in a pending test. A result already given stays as it is: strike it and record a new one.',
			input: zStockTestResultInput.extend({ id: zId, testId: zId }),
			output: zStockTestResult,
			access: 'signed-in',
			mcp: true
		}),
		delete: op({
			name: 'inventory.tests.delete',
			method: 'DELETE',
			path: '/inventory/:id/tests/:testId',
			summary: 'Delete a pending test. A result already given is struck instead.',
			input: z.object({ id: zId, testId: zId }),
			output: zOk,
			access: 'signed-in',
			mcp: true
		}),
		strike: op({
			name: 'inventory.tests.strike',
			method: 'POST',
			path: '/inventory/:id/tests/:testId/strike',
			summary:
				'Strike a test result that should not count. It stays on the record with who, when and why, and leaves the test status. A reason is required. Human only.',
			input: z.object({
				id: zId,
				testId: zId,
				reason: z.string().trim().min(1, 'a reason is required').max(2000)
			}),
			output: zStockTestResult,
			access: 'signed-in',
			mcp: false,
			humanOnly: true
		}),
		status: op({
			name: 'inventory.tests.status',
			method: 'GET',
			path: '/inventory/:id/test-status',
			summary: 'Counts of passed, failed and pending tests, and whether the required tests passed.',
			input: z.object({ id: zId }),
			output: zStockTestStatus,
			access: 'signed-in',
			mcp: true
		})
	}
};
