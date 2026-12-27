<script lang="ts">
	// Material in and out of the work order: kit against consumption, the consumption ledger
	// with provenance, and the productions it yields. Every quantity carries its unit. CONSUME PARTS
	// draws the procedure kit; a part planned at a step is listed here and drawn there.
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
		type DocConsumption
	} from '#lib/components/procedure-doc/index.js';
	import type { ExecutionStore } from '#lib/execution/store.svelte.js';
	import type { KitRow, ProductionRow } from '#lib/execution/types.js';

	let { store }: { store: ExecutionStore } = $props();
	const doc = $derived(store.doc!);
	const inst = $derived(doc.instance);
	const canConsume = $derived(inst.status === 'in_work');

	interface Availability {
		items: {
			part_id: number;
			quantity_available: number;
			available_locations: {
				inventory_record_id: number;
				opal_number: string | null;
				location: string;
				lot_number: string | null;
				quantity: number;
			}[];
		}[];
	}
	let avail = $state<Availability | null>(null);
	/** What to draw per part. `need` is what the procedure kit still needed when the line was filled in. */
	let pick = $state<Record<number, { record: string; qty: string; need: number }>>({});
	let busy = $state(false);

	const remaining = (k: KitRow) => qtyLeft(k.qty_required, [k.qty_consumed]);
	/** The OPs and steps where a part is still to be drawn. */
	const drawnAt = (k: KitRow) =>
		store.allOps
			.filter((o) => !o.redline || o.redline.released_at)
			.flatMap((o) => [o.step, ...o.steps])
			.filter((s) =>
				s.step_kit.some(
					(x) => x.part_id === k.part_id && x.usage_type !== 'tooling' && stepKitLeft(s, x) > 0
				)
			)
			.map((s) => `${s.is_op ? 'OP' : 'STEP'} ${s.number}`);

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
			avail = {
				items: k.items.map((i) => ({
					part_id: i.partId,
					quantity_available: Number(i.quantityAvailable),
					available_locations: i.locations.map((l) => ({
						inventory_record_id: l.stockId,
						opal_number: l.opalNumber,
						location: l.location,
						lot_number: l.lotNumber,
						quantity: Number(l.quantity)
					}))
				}))
			};
			for (const k of doc.kit.items) {
				const it = avail.items.find((x) => x.part_id === k.part_id);
				const need = k.qty_kit_left;
				const stock = it?.available_locations ?? [];
				// A line starts over when its remainder changed or its source is used up. The others
				// keep what was typed.
				const p = pick[k.part_id];
				const usable = !p?.record || stock.some((l) => String(l.inventory_record_id) === p.record);
				if (p?.need === need && usable) continue;
				// Oldest stock first. Draw what it holds, and the rest comes from the next oldest. A part
				// with no stock draws 0, so it does not hold back the other lines.
				const oldest = stock[0];
				pick[k.part_id] = {
					record: oldest ? String(oldest.inventory_record_id) : '',
					qty: String(oldest ? Math.min(need, oldest.quantity) : 0),
					need
				};
			}
		} catch {
			/* availability is advisory */
		}
	}
	// Someone else can consume a line while this tab is open, so a new remainder fills it in again.
	const left = $derived(
		JSON.stringify(doc.kit.items.map((k) => [k.part_id, remaining(k), k.qty_kit_left]))
	);
	$effect(() => {
		void left;
		untrack(loadAvailability);
	});

	async function consumeKit() {
		const items = doc.kit.items
			.filter((k) => k.qty_kit_left > 0)
			.map((k) => ({ k, p: pick[k.part_id] }))
			.filter(({ p }) => p && Number(p.qty) > 0)
			.map(({ p }) => ({ inventory_record_id: Number(p.record), quantity: Number(p.qty) }));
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
			await store.consumeKit(items);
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

<div class="grid grid-cols-1 gap-4">
	{#if doc.kit_relevant}
		<Section title="Kit" count={doc.kit.items.length || undefined}>
			{#snippet actions()}
				{#if canConsume && doc.kit.items.some((k) => k.qty_kit_left > 0)}
					<Button size="sm" disabled={busy} onclick={consumeKit}>CONSUME PARTS</Button>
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
									{@const it = avail?.items.find((x) => x.part_id === k.part_id)}
									{@const steps = canConsume && remaining(k) > k.qty_kit_left ? drawnAt(k) : []}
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
											class="px-3 py-1.5 text-right font-mono whitespace-nowrap {it &&
											it.quantity_available < remaining(k)
												? 'text-error'
												: ''}">{it ? qtyUnit(it.quantity_available, k.uom) : '—'}</td
										>
										<td class="px-3 py-1.5 text-right font-mono whitespace-nowrap"
											>{qtyUnit(k.qty_consumed, k.uom)}</td
										>
										<td class="max-w-64 px-3 py-1.5">
											{#if canConsume && k.qty_kit_left > 0}
												<StockPicker
													records={avail
														? (it?.available_locations ?? []).map((l) => ({
																id: l.inventory_record_id,
																opal_number: l.opal_number,
																location: l.location,
																lot_number: l.lot_number,
																quantity: l.quantity,
																uom: k.uom
															}))
														: undefined}
													value={pick[k.part_id]?.record ?? ''}
													label={`Source for ${k.part_name}`}
													onpick={(record) => (pick[k.part_id] = { ...pick[k.part_id], record })}
												/>
											{:else if !steps.length}<span class="text-quiet">—</span>{/if}
											{#if steps.length}
												<span class="font-mono text-xs text-muted-foreground"
													>{steps.join(', ')}</span
												>
											{/if}
										</td>
										<td class="px-3 py-1.5">
											{#if canConsume && k.qty_kit_left > 0}
												<span class="flex items-center gap-1.5 whitespace-nowrap">
													<Input
														type="number"
														min="0"
														step="any"
														class="h-7 w-16 font-mono"
														aria-label={`Quantity of ${k.part_name}`}
														value={pick[k.part_id]?.qty ?? ''}
														oninput={(e) =>
															(pick[k.part_id] = {
																...pick[k.part_id],
																qty: e.currentTarget.value
															})}
													/>
													<span class="font-mono text-xs text-muted-foreground"
														>{k.uom || 'ea'}</span
													>
												</span>
											{:else}<span class="text-quiet">—</span>{/if}
										</td>
									</tr>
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
