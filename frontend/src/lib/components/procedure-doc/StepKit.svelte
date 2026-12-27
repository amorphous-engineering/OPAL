<script lang="ts">
	// Parts a step uses. Execute mode picks the stock record each part is drawn
	// from and consumes it against the step; tooling is recorded, not deducted.
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { State } from '#lib/components/opal/index.js';
	import { qtyLeft, qtyUnit } from '#lib/format.js';
	import { useDoc, type StockRecord } from './controller.js';
	import StockPicker, { type StockOption } from './StockPicker.svelte';
	import KitEditor from './author/KitEditor.svelte';
	import type { DocStep, DocStepKitItem } from './types.js';

	let { step }: { step: DocStep } = $props();
	const ctl = useDoc();

	const workable = $derived(
		ctl.active &&
			!!ctl.actions.consume &&
			(step.status === 'pending' || step.status === 'in_progress')
	);
	/**
	 * What the step still needs of a line. A unit put back in stock is needed again. Tooling is used
	 * once, whatever quantity was recorded.
	 */
	const left = (k: DocStepKitItem) => {
		const used = step.consumptions.filter((c) => c.part_id === k.part_id);
		if (k.usage_type === 'tooling') return used.length ? 0 : k.quantity_required;
		return qtyLeft(
			k.quantity_required,
			used.filter((c) => !c.put_back).map((c) => c.quantity)
		);
	};
	const open = $derived(workable ? step.step_kit.filter((k) => !k.struck_by && left(k) > 0) : []);
	/** Lines a released redline replaced: struck, never drawn from. */
	const struck = $derived(step.step_kit.filter((k) => k.struck_by));

	let stock = $state<Record<number, StockRecord[]>>({});
	let pick = $state<Record<number, { record: string; qty: string }>>({});
	/** The remainder each line was filled in for. Not state: only the effect below reads it. */
	const filled: Record<number, number> = {};
	let busy = $state(false);

	// "INTO CHASSIS OPAL-0042": the slot's label and the unit named there, once there is one.
	const intoText = (key: string) => {
		const u = ctl.actions.units?.named().find((x) => x.slot === key);
		return `INTO ${(u?.slotLabel ?? key).toUpperCase()}${u?.opalNumber ? ` ${u.opalNumber}` : ''}`;
	};

	const options = (records: StockRecord[] | undefined): StockOption[] | undefined =>
		records?.map((r) => ({ ...r, uom: r.part_uom }));

	$effect(() => {
		if (!workable || !ctl.actions.loadStock) return;
		for (const k of open) {
			const need = left(k);
			// A line starts over when its remainder changed, and keeps what was typed until then.
			if (filled[k.part_id] === need) continue;
			ctl.actions.loadStock(k.part_id).then((records) => {
				if (left(k) !== need || filled[k.part_id] === need) return;
				filled[k.part_id] = need;
				const usable = records.filter((r) => Number(r.quantity) > 0);
				stock[k.part_id] = usable;
				// Oldest stock first. Draw what it holds, and the rest comes from the next oldest.
				// A part with no stock draws 0, so it does not hold back the other lines.
				const oldest = usable[0];
				const held = k.usage_type === 'tooling' ? need : Number(oldest?.quantity);
				pick[k.part_id] = oldest
					? { record: String(oldest.id), qty: String(Math.min(need, held)) }
					: { record: '', qty: '0' };
			});
		}
	});

	const drawing = $derived(open.some((k) => Number(pick[k.part_id]?.qty) > 0));
	async function consume() {
		const items = open
			.map((k) => ({ k, p: pick[k.part_id] }))
			.filter(({ p }) => p && Number(p.qty) > 0)
			.map(({ k, p }) => ({
				inventory_record_id: Number(p.record),
				quantity: Number(p.qty),
				usage_type: k.usage_type,
				into: k.into ?? null
			}));
		if (!items.length || items.some((i) => !i.inventory_record_id) || !ctl.actions.consume) return;
		busy = true;
		try {
			await ctl.actions.consume(step, items);
		} finally {
			busy = false;
		}
	}
</script>

{#if ctl.mode === 'author'}
	<KitEditor {step} />
{:else if step.step_kit.length || step.consumptions.length}
	<div class="grid grid-cols-1 gap-1.5">
		<span class="label">Step parts</span>
		{#if open.length}
			<table class="w-full border-collapse text-xs">
				<thead>
					<tr class="border-b border-border bg-muted/60 text-left">
						{#each ['PN', 'NAME', 'REQ', 'TYPE', 'SOURCE', 'QTY'] as h (h)}
							<th
								class="h-7 px-2 font-mono text-xs font-medium tracking-wider text-muted-foreground"
								>{h}</th
							>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each open as k (k.part_id)}
						<tr class="border-b border-border">
							<td class="px-2 py-1 font-mono whitespace-nowrap">{k.part_number ?? ''}</td>
							<td class="px-2 py-1"
								>{k.part_name}{#if k.notes}<span class="text-muted-foreground">
										({k.notes})</span
									>{/if}</td
							>
							<td class="px-2 py-1 font-mono whitespace-nowrap"
								>{qtyUnit(k.quantity_required, k.uom)}</td
							>
							<td class="px-2 py-1"
								>{#if k.into}<span class="font-mono text-xs whitespace-nowrap"
										>{intoText(k.into)}</span
									>{:else}<State
										value={k.usage_type}
										tone={k.usage_type === 'tooling' ? 'info' : 'muted'}
									/>{/if}</td
							>
							<td class="px-2 py-1">
								<StockPicker
									records={options(stock[k.part_id])}
									value={pick[k.part_id]?.record ?? ''}
									label={`Source for ${k.part_name}`}
									onpick={(record) => (pick[k.part_id] = { ...pick[k.part_id], record })}
								/>
							</td>
							<td class="px-2 py-1">
								<Input
									type="number"
									min="0"
									step="any"
									class="h-7 w-24 font-mono"
									aria-label={`Quantity of ${k.part_name}`}
									value={pick[k.part_id]?.qty ?? String(k.quantity_required)}
									oninput={(e) =>
										(pick[k.part_id] = { ...pick[k.part_id], qty: e.currentTarget.value })}
								/>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
			<div>
				<Button size="sm" variant="outline" disabled={busy || !drawing} onclick={consume}
					>CONSUME PARTS</Button
				>
			</div>
		{:else if !step.consumptions.length}
			<ul class="m-0 list-none p-0 font-mono text-xs text-muted-foreground">
				{#each step.step_kit.filter((k) => !k.struck_by) as k (k.part_id)}
					<li>
						{k.part_number ?? ''}
						{k.part_name} × {qtyUnit(k.quantity_required, k.uom)}
						{k.usage_type === 'tooling' ? '(TOOLING)' : ''}
						{k.into ? intoText(k.into) : ''}
					</li>
				{/each}
			</ul>
		{/if}
		{#each struck as k (k.part_id)}
			<div class="font-mono text-xs text-muted-foreground">
				<span class="line-through"
					>{k.part_number ?? ''}
					{k.part_name} × {qtyUnit(k.quantity_required, k.uom)}</span
				>
				replaced by {k.struck_by}
			</div>
		{/each}
		{#each step.consumptions as c (c.id)}
			<div class="font-mono text-xs text-muted-foreground">
				<span class="text-ok">{c.usage_type === 'tooling' ? 'USED' : 'CONSUMED'}</span>
				{c.part_number ?? ''}
				{c.part_name}{c.usage_type === 'tooling' ? '' : ` × ${qtyUnit(c.quantity, c.uom)}`} from
				{#if c.opal_number}<a class="text-info" href={`/inventory/opal/${c.opal_number}`}
						>{c.opal_number}</a
					>{/if}
				{c.location}{c.usage_type === 'tooling' ? ' (TOOLING)' : ''}
			</div>
		{/each}
	</div>
{/if}
