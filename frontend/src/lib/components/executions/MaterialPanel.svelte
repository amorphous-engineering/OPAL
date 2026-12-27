<script lang="ts">
	// Material in and out of the work order: kit against consumption, the consumption ledger
	// with provenance, and the productions it yields. Every quantity carries its unit. CONSUME PARTS
	// draws the procedure kit, and what a finished step still lacks, which it books at that step. A
	// part planned at a step that is still open is listed here and drawn there.
	import { untrack } from 'svelte';
	import { opal } from '#lib/api.js';
	import {
		confirm,
		DataTable,
		EmptyLine,
		Section,
		State,
		toastError
	} from '#lib/components/opal/index.js';
	import type { Column } from '#lib/components/opal/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { qtyLeft, qtyUnit } from '#lib/format.js';
	import {
		StockPicker,
		stepKitLeft,
		type DocConsumption,
		type DocOp,
		type DocStep,
		type DocStepKitItem,
		type StockOption
	} from '#lib/components/procedure-doc/index.js';
	import type { ExecutionStore } from '#lib/execution/store.svelte.js';
	import type { KitRow, ProductionRow } from '#lib/execution/types.js';

	let { store }: { store: ExecutionStore } = $props();
	const doc = $derived(store.doc!);
	const inst = $derived(doc.instance);
	const canConsume = $derived(inst.status === 'in_work');

	/** Quantity on hand per part, for the parts the kit check covers. */
	let onHand = $state<Record<number, number>>({});
	/** Stock per part, oldest first. */
	let stock = $state<Record<number, StockOption[]>>({});
	/** What to draw per share. `need` is what the share still needed when the line was filled in. */
	let pick = $state<Record<string, { record: string; qty: string; need: number }>>({});
	let busy = $state(false);

	const remaining = (k: KitRow) => qtyLeft(k.qty_required, [k.qty_consumed]);

	// ---- where each part is drawn

	/** A part this tab draws: the procedure kit's, or what a finished step still lacks. */
	interface Share {
		key: string;
		part_id: number;
		name: string;
		uom: string | null;
		need: number;
		at?: { step: DocStep; line: DocStepKitItem; left: number };
	}
	const stepName = (s: DocStep) => `${s.is_op ? 'OP' : 'STEP'} ${s.number}`;
	const isDone = (s: DocStep) => s.status === 'completed' || s.status === 'awaiting_signoff';
	const slotUnit = (key: string) => store.actions.units?.named().find((u) => u.slot === key);
	/** Draft redlines and contingency OPs nobody worked on ask for nothing. */
	const asks = (o: DocOp) => {
		if (o.redline) return !!o.redline.released_at;
		return (
			!o.step.is_contingency ||
			[o.step, ...o.steps].some(
				(s) => isDone(s) || s.consumptions.some((c) => c.usage_type !== 'tooling')
			)
		);
	};
	const shortLines = $derived(
		store.allOps
			.filter(asks)
			.flatMap((o) => [o.step, ...o.steps])
			.filter((s) => s.status !== 'skipped')
			.flatMap((step) =>
				step.step_kit
					.filter((x) => x.usage_type !== 'tooling' && stepKitLeft(step, x) > 0)
					.map((line) => ({
						step,
						line,
						left: stepKitLeft(step, line),
						// A step takes its parts while it is open. A line that installs waits for its unit.
						here: isDone(step) && (!line.into || !!slotUnit(line.into))
					}))
			)
	);
	/** The OPs and steps where a part is still to be drawn, and not here. */
	const drawnAt = (k: KitRow) =>
		shortLines.filter((x) => x.line.part_id === k.part_id && !x.here).map((x) => stepName(x.step));
	const kitShare = (k: KitRow): Share => ({
		key: `kit:${k.part_id}`,
		part_id: k.part_id,
		name: k.part_name,
		uom: k.uom,
		need: k.qty_kit_left
	});
	function stepShares(k: KitRow): Share[] {
		const lines = shortLines.filter((x) => x.line.part_id === k.part_id);
		// Parts can be booked on the order in place of a step, so the finished steps together ask for no
		// more than what the order still lacks after the kit and the open steps.
		let room = qtyLeft(remaining(k), [
			k.qty_kit_left,
			...lines.filter((x) => !x.here).map((x) => x.left)
		]);
		return lines
			.filter((x) => x.here)
			.map(({ step, line, left }) => {
				const need = Math.min(left, room);
				room = qtyLeft(room, [need]);
				return {
					key: `${step.order}:${k.part_id}`,
					part_id: k.part_id,
					name: `${k.part_name} at ${stepName(step)}`,
					uom: k.uom,
					need,
					at: { step, line, left }
				};
			})
			.filter((s) => s.need > 0);
	}
	const shares = $derived(
		canConsume
			? doc.kit.items.flatMap((k) => [
					...(k.qty_kit_left > 0 ? [kitShare(k)] : []),
					...stepShares(k)
				])
			: []
	);
	const intoText = (key: string) => {
		const u = slotUnit(key);
		return `INTO ${(u?.slotLabel ?? key).toUpperCase()}${u?.opalNumber ? ` ${u.opalNumber}` : ''}`;
	};

	// Like a correction on paper: a line a redline replaced stays, struck, and what replaced it is
	// written directly under it. The planned kit comes first; each redline's changes follow.
	type KitLine =
		| { kind: 'item'; k: KitRow; indent: boolean }
		| { kind: 'struck'; x: (typeof doc.kit.struck)[number] };
	const kitRows = $derived.by((): KitLine[] => {
		const plain = doc.kit.items.filter((k) => !k.added_by);
		const redlines = [
			...new Set([
				...doc.kit.struck.map((x) => x.redline),
				...doc.kit.items.flatMap((k) => (k.added_by ? [k.added_by] : []))
			])
		];
		return [
			...plain.map((k) => ({ kind: 'item' as const, k, indent: false })),
			...redlines.flatMap((r) => [
				...doc.kit.struck
					.filter((x) => x.redline === r)
					.map((x) => ({ kind: 'struck' as const, x })),
				...doc.kit.items
					.filter((k) => k.added_by === r)
					.map((k) => ({ kind: 'item' as const, k, indent: true }))
			])
		];
	});
	const lineKey = (l: KitLine) =>
		l.kind === 'item' ? `i${l.k.part_id}` : `s${l.x.redline}:${l.x.step_number}:${l.x.part_id}`;

	async function loadAvailability() {
		if (!doc.kit.items.length) return;
		try {
			const k = await opal.execution.kit({ id: store.id });
			onHand = Object.fromEntries(k.items.map((i) => [i.partId, Number(i.quantityAvailable)]));
			const found: Record<number, StockOption[]> = Object.fromEntries(
				k.items.map((i) => [
					i.partId,
					i.locations.map((l) => ({
						id: l.stockId,
						opal_number: l.opalNumber,
						location: l.location,
						lot_number: l.lotNumber,
						quantity: l.quantity,
						uom: null
					}))
				])
			);
			for (const id of new Set(shares.map((s) => s.part_id))) {
				if (found[id]) continue;
				const records = (await store.actions.loadStock?.(id)) ?? [];
				found[id] = records.filter((r) => Number(r.quantity) > 0).map((r) => ({ ...r, uom: null }));
			}
			stock = found;
			for (const s of shares) {
				const records = found[s.part_id] ?? [];
				// A line starts over when its remainder changed or its source no longer holds it. The
				// others keep what was typed.
				const p = pick[s.key];
				const holds = records.some(
					(r) => String(r.id) === p?.record && Number(r.quantity) >= Number(p.qty)
				);
				if (p?.need === s.need && holds) continue;
				// Oldest stock first, less what the other lines of the part take from it. Draw what it
				// holds, and the rest comes from the next oldest. A part with no stock draws 0, so it does
				// not hold back the other lines.
				const others = shares.filter((o) => o.part_id === s.part_id && o.key !== s.key);
				const free = (r: StockOption) =>
					qtyLeft(
						Number(r.quantity),
						others.flatMap((o) => {
							const x = pick[o.key];
							return x?.need === o.need && x.record === String(r.id) ? [Number(x.qty) || 0] : [];
						})
					);
				const oldest = records.find((r) => free(r) > 0);
				// The step had this part and somebody took it out, so nobody may want another in.
				const takenOut = s.at?.step.consumptions.some((c) => c.put_back && c.part_id === s.part_id);
				pick[s.key] = {
					record: oldest ? String(oldest.id) : '',
					qty: String(oldest && !takenOut ? Math.min(s.need, free(oldest)) : 0),
					need: s.need
				};
			}
		} catch {
			/* availability is advisory */
		}
	}
	// Someone else can consume a line while this tab is open, so a new remainder fills it in again.
	const left = $derived(
		JSON.stringify([
			doc.kit.items.map((k) => [k.part_id, remaining(k)]),
			shares.map((s) => [s.key, s.need])
		])
	);
	$effect(() => {
		void left;
		untrack(loadAvailability);
	});

	async function consumeParts() {
		const items = shares
			.map((s) => ({ s, p: pick[s.key] }))
			.filter(({ p }) => p && Number(p.qty) > 0)
			.map(({ s, p }) => ({
				at: s.at,
				inventory_record_id: Number(p.record),
				quantity: Number(p.qty)
			}));
		if (!items.length) {
			toastError(new Error('Enter a quantity for at least one part'));
			return;
		}
		if (items.some((i) => !i.inventory_record_id)) {
			toastError(new Error('Select a source for every part'));
			return;
		}
		busy = true;
		try {
			// Each share is booked where it is planned: the kit's on the order, a step's at its step.
			const kit = items.filter((i) => !i.at);
			if (kit.length) await store.consumeKit(kit);
			for (const step of new Set(items.flatMap((i) => (i.at ? [i.at.step] : [])))) {
				const booked = await store.actions.consume?.(
					step,
					items.flatMap(({ at, ...i }) =>
						at?.step === step
							? [{ ...i, usage_type: at.line.usage_type, into: at.line.into ?? null }]
							: []
					)
				);
				if (!booked) break;
			}
			await loadAvailability();
		} catch (e) {
			toastError(e, 'Failed to consume parts');
		} finally {
			busy = false;
		}
	}

	const consumedCols: Column<DocConsumption>[] = [
		{ key: 'part_number', label: 'PN', mono: true },
		{ key: 'part_name', label: 'Name' },
		{ key: 'opal_number', label: 'OPAL #', mono: true },
		{ key: 'quantity', label: 'Qty', align: 'right', mono: true },
		{ key: 'lot_number', label: 'Lot', mono: true },
		{ key: 'location', label: 'Location', mono: true },
		{ key: 'step_number', label: 'Step', mono: true },
		{ key: 'usage_type', label: 'Type' }
	];

	const prodCols: Column<ProductionRow>[] = [
		{ key: 'part', label: 'PN', mono: true },
		{ key: 'part_name', label: 'Name' },
		{ key: 'serial_number', label: 'Serial', mono: true },
		{ key: 'opal_number', label: 'OPAL #', mono: true },
		{ key: 'quantity', label: 'Qty', align: 'right', mono: true },
		{ key: 'lot_number', label: 'Lot (WO)', mono: true },
		{ key: 'location', label: 'Location', mono: true },
		{ key: 'status', label: 'Status' }
	];

	let location = $state('');
	async function finalize() {
		if (!location.trim()) return;
		if (
			!(await confirm({
				title: 'Finalize production?',
				body: 'Output quantities and locations are set and assembly genealogy is recorded from the consumed parts.',
				action: 'FINALIZE'
			}))
		)
			return;
		busy = true;
		try {
			await store.finalize(location.trim());
		} catch (e) {
			toastError(e, 'Failed to finalize production');
		} finally {
			busy = false;
		}
	}

	let out = $state<Record<number, { qty: string; loc: string; lot: string; serial: string }>>({});
	const o = (id: number, dflt: number) =>
		(out[id] ??= { qty: String(dflt), loc: '', lot: '', serial: '' });
	// Rows exist before the template reads them (the template must not create state).
	$effect.pre(() => {
		for (const x of doc.outputs) o(x.part_id, x.quantity);
	});
	async function produce() {
		const items = doc.outputs
			.map((x) => ({ x, v: o(x.part_id, x.quantity) }))
			.filter(({ v }) => Number(v.qty) > 0)
			.map(({ x, v }) => ({
				part_id: x.part_id,
				quantity: Number(v.qty),
				location: v.loc.trim(),
				lot_number: v.lot.trim() || null,
				serial_number: v.serial.trim() || null
			}));
		if (items.some((i) => !i.location)) {
			toastError(new Error('Enter a location for every output'));
			return;
		}
		busy = true;
		try {
			await store.produce(items);
		} catch (e) {
			toastError(e, 'Failed to record output');
		} finally {
			busy = false;
		}
	}
</script>

{#snippet source(s: Share)}
	<StockPicker
		records={stock[s.part_id]?.map((r) => ({ ...r, uom: s.uom }))}
		value={pick[s.key]?.record ?? ''}
		label={`Source for ${s.name}`}
		onpick={(record) => (pick[s.key] = { ...pick[s.key], record })}
	/>
{/snippet}

{#snippet quantity(s: Share)}
	<span class="flex items-center gap-1.5 whitespace-nowrap">
		<Input
			type="number"
			min="0"
			step="any"
			class="h-7 w-16 font-mono"
			aria-label={`Quantity of ${s.name}`}
			value={pick[s.key]?.qty ?? ''}
			oninput={(e) => (pick[s.key] = { ...pick[s.key], qty: e.currentTarget.value })}
		/>
		<span class="font-mono text-xs text-muted-foreground">{s.uom || 'ea'}</span>
	</span>
{/snippet}

<div class="grid grid-cols-1 gap-4">
	{#if doc.kit_relevant}
		<Section title="Kit" count={doc.kit.items.length || undefined}>
			{#snippet actions()}
				{#if shares.length}
					<Button size="sm" disabled={busy} onclick={consumeParts}>CONSUME PARTS</Button>
				{/if}
			{/snippet}
			{#if doc.kit.items.length}
				<div class="overflow-x-auto">
					<table class="w-full border-collapse text-sm">
						<thead>
							<tr class="border-b border-border bg-muted/60 text-left">
								{#each [['PN', ''], ['NAME', ''], ['REQUIRED', 'text-right'], ['AVAILABLE', 'text-right'], ['CONSUMED', 'text-right'], ['SOURCE', ''], ['QTY', '']] as [h, c] (h)}
									<th
										class={`h-8 px-3 font-mono text-xs font-medium tracking-wider text-muted-foreground ${c}`}
										>{h}</th
									>
								{/each}
							</tr>
						</thead>
						<tbody>
							{#each kitRows as line (lineKey(line))}
								{#if line.kind === 'struck'}
									{@const x = line.x}
									<tr class="border-b border-border align-top text-muted-foreground">
										<td class="px-3 py-1.5 font-mono whitespace-nowrap line-through"
											>{x.part_number}</td
										>
										<td class="min-w-48 px-3 py-1.5 line-through">{x.part_name}</td>
										<td class="px-3 py-1.5 text-right font-mono whitespace-nowrap line-through"
											>{qtyUnit(x.quantity, x.uom)}</td
										>
										<td class="px-3 py-1.5 text-right"><span class="text-quiet">—</span></td>
										<td class="px-3 py-1.5 text-right font-mono whitespace-nowrap"
											>{qtyUnit(x.qty_consumed, x.uom)}</td
										>
										<td class="px-3 py-1.5"></td>
										<td class="px-3 py-1.5"></td>
									</tr>
								{:else}
									{@const k = line.k}
									{@const held = onHand[k.part_id]}
									{@const steps = canConsume && remaining(k) > k.qty_kit_left ? drawnAt(k) : []}
									{@const draws = canConsume && k.qty_kit_left > 0}
									<tr class="border-b border-border align-top">
										<td class={['py-1.5 pr-3 whitespace-nowrap', line.indent ? 'pl-7' : 'pl-3']}
											><a class="font-mono text-info hover:underline" href={`/parts/${k.part_id}`}
												>{k.part_number}</a
											></td
										>
										<td class="min-w-48 px-3 py-1.5"
											>{k.part_name}{#if k.added_by}
												<span class="ml-2 font-mono text-xs text-muted-foreground"
													>{k.added_by}</span
												>{/if}</td
										>
										<td class="px-3 py-1.5 text-right font-mono whitespace-nowrap"
											>{qtyUnit(k.qty_required, k.uom)}</td
										>
										<td
											class="px-3 py-1.5 text-right font-mono whitespace-nowrap {held < remaining(k)
												? 'text-error'
												: ''}">{held === undefined ? '—' : qtyUnit(held, k.uom)}</td
										>
										<td class="px-3 py-1.5 text-right font-mono whitespace-nowrap"
											>{qtyUnit(k.qty_consumed, k.uom)}</td
										>
										<td class="max-w-64 px-3 py-1.5">
											{#if draws}{@render source(kitShare(k))}{:else if !steps.length}<span
													class="text-quiet">—</span
												>{/if}
											{#if steps.length}
												<span class="font-mono text-xs text-muted-foreground"
													>{steps.join(', ')}</span
												>
											{/if}
										</td>
										<td class="px-3 py-1.5">
											{#if draws}{@render quantity(kitShare(k))}{:else}<span class="text-quiet"
													>—</span
												>{/if}
										</td>
									</tr>
									{#each canConsume ? stepShares(k) : [] as s (s.key)}
										{@const { step, line: x, left: short } = s.at!}
										<tr class="border-b border-border align-top">
											<td
												class="py-1.5 pr-3 font-mono whitespace-nowrap text-muted-foreground {line.indent
													? 'pl-11'
													: 'pl-7'}">{stepName(step)}</td
											>
											<td class="px-3 py-1.5 font-mono text-muted-foreground"
												>{x.into ? intoText(x.into) : ''}</td
											>
											<td class="px-3 py-1.5 text-right font-mono whitespace-nowrap"
												>{qtyUnit(x.quantity_required, k.uom)}</td
											>
											<td class="px-3 py-1.5"></td>
											<td class="px-3 py-1.5 text-right font-mono whitespace-nowrap"
												>{qtyUnit(qtyLeft(x.quantity_required, [short]), k.uom)}</td
											>
											<td class="max-w-64 px-3 py-1.5">{@render source(s)}</td>
											<td class="px-3 py-1.5">{@render quantity(s)}</td>
										</tr>
									{/each}
								{/if}
							{/each}
						</tbody>
					</table>
				</div>
			{:else if !doc.kit.tooling.length}
				<EmptyLine label="Kit" />
			{/if}
			{#if doc.kit.tooling.length}
				<div class="border-t border-border">
					<div class="label px-3 py-1.5">Tooling</div>
					<table class="w-full border-collapse text-sm">
						<tbody>
							{#each doc.kit.tooling as t (t.part_id)}
								<tr class="border-t border-border">
									<td class="px-3 py-1 whitespace-nowrap"
										><a class="font-mono text-info hover:underline" href={`/parts/${t.part_id}`}
											>{t.part_number}</a
										></td
									>
									<td class="px-3 py-1">{t.part_name}</td>
									<td class="px-3 py-1 text-right font-mono whitespace-nowrap"
										>{qtyUnit(t.quantity, t.uom)}</td
									>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
			{#if doc.kit.unplanned.length}
				<div class="border-t border-border">
					<div class="label px-3 py-1.5 text-warn">Unplanned consumption</div>
					<table class="w-full border-collapse text-sm">
						<tbody>
							{#each doc.kit.unplanned as u (u.part_id)}
								<tr class="border-t border-border">
									<td class="px-3 py-1 whitespace-nowrap"
										><a class="font-mono text-info hover:underline" href={`/parts/${u.part_id}`}
											>{u.part_number ?? '—'}</a
										></td
									>
									<td class="px-3 py-1">{u.part_name}</td>
									<td class="px-3 py-1 text-right font-mono whitespace-nowrap"
										>{qtyUnit(u.qty_consumed, u.uom)}</td
									>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</Section>

		<Section title="Consumed" count={doc.consumptions.length || undefined}>
			<DataTable
				rows={doc.consumptions}
				columns={consumedCols}
				emptyLabel="Consumed"
				key={(r) => r.id}
			>
				{#snippet cell(r, col)}
					{#if col.key === 'part_number'}
						<a class="text-info hover:underline" href={`/parts/${r.part_id}`}
							>{r.part_number ?? '—'}</a
						>
					{:else if col.key === 'opal_number'}
						{#if r.opal_number}<a
								class="text-info hover:underline"
								href={`/inventory/opal/${r.opal_number}`}>{r.opal_number}</a
							>{:else}<span class="text-quiet">—</span>{/if}
					{:else if col.key === 'quantity'}
						{qtyUnit(r.quantity, r.uom)}
					{:else if col.key === 'usage_type'}
						<State value={r.usage_type} tone={r.usage_type === 'tooling' ? 'info' : 'muted'} />
					{:else}
						{@const v = (r as unknown as Record<string, unknown>)[col.key]}
						{#if v === null || v === undefined || v === ''}<span class="text-muted-foreground"
								>—</span
							>{:else}{v}{/if}
					{/if}
				{/snippet}
			</DataTable>
		</Section>
	{/if}

	{#if doc.productions.length}
		<Section title="Production" count={doc.productions.length}>
			<DataTable
				rows={doc.productions}
				columns={prodCols}
				emptyLabel="Production"
				key={(r) => r.id}
			>
				{#snippet cell(r, col)}
					{#if col.key === 'part'}
						<a class="text-info hover:underline" href={`/parts/${r.part_id}`}>{r.part_number}</a>
					{:else if col.key === 'part_name'}
						{r.part_name}
					{:else if col.key === 'opal_number'}
						{#if r.opal_number}<a
								class="text-info hover:underline"
								href={`/inventory/opal/${r.opal_number}`}>{r.opal_number}</a
							>{:else}<span class="text-quiet">—</span>{/if}
					{:else if col.key === 'quantity'}
						{r.status === 'completed'
							? qtyUnit(r.quantity, r.uom)
							: `(${qtyUnit(r.quantity, r.uom)})`}
					{:else if col.key === 'status'}
						<State
							value={r.status}
							tone={r.status === 'completed' ? 'ok' : r.status === 'wip' ? 'info' : 'muted'}
						/>
					{:else}
						{@const v = (r as unknown as Record<string, unknown>)[col.key]}
						{#if v === null || v === undefined || v === ''}<span class="text-muted-foreground"
								>—</span
							>{:else}{v}{/if}
					{/if}
				{/snippet}
			</DataTable>
			{#if doc.can_finalize}
				<form
					class="flex flex-wrap items-end gap-3 border-t border-border p-3"
					onsubmit={(e) => {
						e.preventDefault();
						finalize();
					}}
				>
					<label class="grid grid-cols-1 gap-1">
						<span class="label">Storage location <span class="text-error">*</span></span>
						<Input bind:value={location} class="w-64 font-mono" placeholder="SHELF-A1" required />
					</label>
					<Button type="submit" disabled={busy || !location.trim()}>FINALIZE PRODUCTION</Button>
				</form>
			{/if}
		</Section>
	{:else if doc.outputs.length}
		<Section title="Assembly output" count={doc.outputs.length}>
			<table class="w-full border-collapse text-sm">
				<thead>
					<tr class="border-b border-border bg-muted/60 text-left">
						{#each ['PN', 'NAME', 'EXPECTED', 'QTY', 'LOCATION', 'LOT', 'SERIAL'] as h (h)}
							<th
								class="h-8 px-3 font-mono text-xs font-medium tracking-wider text-muted-foreground"
								>{h}</th
							>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each doc.outputs as x (x.part_id)}
						{@const v = out[x.part_id]}
						{#if v}
							<tr class="border-b border-border">
								<td class="px-3 py-1.5 whitespace-nowrap"
									><a class="font-mono text-info hover:underline" href={`/parts/${x.part_id}`}
										>{x.part_number}</a
									></td
								>
								<td class="px-3 py-1.5">{x.part_name}</td>
								<td class="px-3 py-1.5 font-mono whitespace-nowrap">{qtyUnit(x.quantity, x.uom)}</td
								>
								<td class="px-3 py-1.5"
									><Input
										type="number"
										min="0"
										step="any"
										class="h-7 w-24 font-mono"
										bind:value={v.qty}
										aria-label="Quantity"
									/>
									<span class="ml-1 font-mono text-xs text-muted-foreground"
										>{(x.uom || 'ea').toUpperCase()}</span
									></td
								>
								<td class="px-3 py-1.5"
									><Input class="h-7 w-36 font-mono" bind:value={v.loc} aria-label="Location" /></td
								>
								<td class="px-3 py-1.5"
									><Input class="h-7 w-28 font-mono" bind:value={v.lot} aria-label="Lot" /></td
								>
								<td class="px-3 py-1.5"
									><Input
										class="h-7 w-32 font-mono"
										bind:value={v.serial}
										aria-label="Serial"
									/></td
								>
							</tr>
						{/if}
					{/each}
				</tbody>
			</table>
			{#if canConsume}
				<div class="border-t border-border p-3">
					<Button disabled={busy} onclick={produce}>RECORD OUTPUT</Button>
				</div>
			{/if}
		</Section>
	{/if}

	{#if !doc.material_relevant}
		<EmptyLine label="Material" />
	{/if}
</div>
