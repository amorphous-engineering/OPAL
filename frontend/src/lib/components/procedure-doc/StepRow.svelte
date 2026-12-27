<script lang="ts" module>
	// Where the last press landed. A phone moves a tap that lands beside a button onto the button, and
	// only the point of the press still tells the two apart.
	let press = { x: 0, y: 0 };
	document.addEventListener('pointerdown', (e) => (press = { x: e.clientX, y: e.clientY }), true);

	const pressedOn = (el: Element) => {
		const r = el.getBoundingClientRect();
		return press.x >= r.left && press.x <= r.right && press.y >= r.top && press.y <= r.bottom;
	};
</script>

<script lang="ts">
	// One step: a single dense line (number, title, what stops it, evidence, stamp) that expands
	// into its body. The host decides `open`. Actions live in the body, not on the line.
	// In author mode the title is a field and the line carries structure tools.
	import CaretRight from 'phosphor-svelte/lib/CaretRight';
	import { RoleMark } from '#lib/components/opal/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { cn } from '#lib/utils.js';
	import { useDoc } from './controller.js';
	import GateReason from './GateReason.svelte';
	import CursorChips from './CursorChips.svelte';
	import StepBody from './StepBody.svelte';
	import StepBadges from './StepBadges.svelte';
	import StepStamp from './StepStamp.svelte';
	import AuthorChips from './author/AuthorChips.svelte';
	import RowTools from './author/RowTools.svelte';
	import SaveBadge from './author/SaveBadge.svelte';
	import TitleInput from './author/TitleInput.svelte';
	import { dragOver, dropHere, dropMarker } from './author/dnd.js';
	import { isBlocked, isShort, isTerminal, type DocOp, type DocStep } from './types.js';

	let {
		step,
		op,
		bodyless = false
	}: {
		step: DocStep;
		op: DocOp;
		/** Render only the line (the OP card shows the body for a leaf OP itself). */
		bodyless?: boolean;
	} = $props();

	const ctl = useDoc();
	const au = $derived(ctl.mode === 'author' ? ctl.author : undefined);
	const terminal = $derived(isTerminal(step.status));
	const key = $derived(`step:${step.order}`);
	// A step with nothing to act on yet (held, waiting) folds to its line.
	const blocked = $derived(ctl.mode === 'execute' && isBlocked(step));
	const open = $derived(ctl.isOpen(key, terminal, blocked));
	// Wide enough for the longest number in the OP (C903.13), so titles start in one column and a
	// long number never runs into its title. The extra character is room for the current mark.
	const numberWidth = $derived(`${Math.max(5.5, ...op.steps.map((s) => s.number.length + 1))}ch`);
	const focused = $derived(ctl.focusedOrder === step.order);
	// You are here: the next thing to do.
	const current = $derived(ctl.mode === 'execute' && ctl.currentOrder === step.order);
	const nAtt = $derived(step.attachments.length);
	const nNote = $derived(step.notes.length);
	const count = 'shrink-0 font-mono text-xs whitespace-nowrap text-muted-foreground';

	// A short step (title and nothing else) completes from one box on its row. The box is a blank to
	// fill in: empty on every open step, the current one too, so it never reads as done. It shows when
	// it will work, and when it will not it shows, inert with the reason, only on the step the work is
	// waiting on.
	const slot = $derived(step.signoffs?.[0]);
	const workable = $derived(step.status === 'pending' || step.status === 'in_progress');
	const short = $derived(ctl.mode === 'execute' && isShort(step, op));
	const canTick = $derived(
		short && ctl.active && workable && !!ctl.actions.sign && !!slot && (slot.can_sign || current)
	);
	// Steps of an OP that is gated as a whole: the OP's row already says what it waits on.
	const quietWait = $derived(
		ctl.active && op.waiting_on_ops.length > 0 && step.waiting === op.step.waiting
	);
	let busy = $state(false);

	async function tick(e: MouseEvent & { currentTarget: HTMLElement }) {
		if (!ctl.actions.sign || busy) return;
		// Only a press on the box completes the step. The keyboard sends a click with no press (detail 0).
		if (e.detail > 0 && !pressedOn(e.currentTarget)) return;
		// Nor does the second click of a double click, on whatever box moved under the pointer.
		if (e.detail > 1) return;
		busy = true;
		try {
			await ctl.actions.sign(step, 0);
		} finally {
			busy = false;
		}
	}
</script>

<div
	id={`step-${step.order}`}
	data-order={step.order}
	role={au ? 'group' : undefined}
	data-status={step.status}
	data-drop-row={au ? '' : undefined}
	class={cn(
		'group/row border-b border-dotted last:border-b-0',
		current && 'border-y border-solid',
		focused && 'bg-accent/40 outline outline-1 -outline-offset-1 outline-foreground/25',
		au && dropMarker(au, step.order),
		au?.drag.id === step.order && 'opacity-40'
	)}
	ondragover={au ? (e) => dragOver(au, e, step.order) : undefined}
	ondrop={au ? (e) => dropHere(au, e, step.order) : undefined}
>
	<div
		class={cn(
			'sticky top-(--op-head) z-10 flex min-h-8 cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 bg-card px-3 py-1 hover:bg-accent',
			(terminal || blocked) && 'text-muted-foreground',
			// The box keeps the right end of the title's line, however far the title wraps.
			canTick && 'pr-13 pointer-coarse:pr-17',
			short && 'pointer-coarse:min-h-13'
		)}
		role="button"
		tabindex="-1"
		aria-expanded={open}
		onclick={() => {
			ctl.setFocus(step.order);
			ctl.toggle(key, terminal, blocked);
		}}
		onkeydown={(e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				ctl.toggle(key, terminal, blocked);
			}
		}}
	>
		<CaretRight
			weight="bold"
			class={cn(
				'size-3 shrink-0 text-muted-foreground transition-transform duration-150',
				open && 'rotate-90'
			)}
			aria-hidden="true"
		/>
		<span class="shrink-0 font-mono text-xs font-medium tabular-nums" style:width={numberWidth}
			><span class={cn(current && '-ml-1 bg-foreground px-1 py-px font-semibold text-background')}
				>{step.number}</span
			></span
		>
		{#if step.performer}<RoleMark mark={step.performer} />{/if}
		{#if au}
			<TitleInput {step} />
		{:else}
			<span
				class={cn(
					// A short step's title is the whole step, so it wraps in place instead of truncating.
					short ? 'min-w-0 flex-1 basis-40 text-sm sm:basis-64' : 'min-w-0 truncate text-sm',
					terminal && 'line-through',
					current && 'font-semibold'
				)}>{step.title}</span
			>
			<StepBadges {step} {quietWait} />
		{/if}
		{#if nNote}
			<span class={count} title="Operator notes">{nNote} {nNote === 1 ? 'NOTE' : 'NOTES'}</span>
		{/if}
		{#if nAtt}
			{#if ctl.actions.showEvidence}
				<a
					class={cn(count, 'hover:text-foreground')}
					href="#evidence"
					title="Attachments"
					onclick={(e: MouseEvent) => {
						e.preventDefault();
						e.stopPropagation();
						ctl.actions.showEvidence?.(step);
					}}>{nAtt} {nAtt === 1 ? 'FILE' : 'FILES'}</a
				>
			{:else}
				<span class={count} title="Attachments">{nAtt} {nAtt === 1 ? 'FILE' : 'FILES'}</span>
			{/if}
		{/if}
		{#if !au && !short}<span class="flex-1"></span>{/if}
		{#if au}<AuthorChips {step} />{/if}
		<CursorChips cursors={step.cursors} viewerId={ctl.viewerId} />
		{#if au}
			<SaveBadge {step} quiet />
			<RowTools {step} {op} isOp={false} />
		{:else}
			{#if canTick && slot}
				{#if !slot.can_sign}<GateReason blockers={slot.blockers} />{/if}
				<!-- The cell around the box takes the near misses, so they neither complete nor open the row. -->
				<span
					class="absolute top-0 right-0 flex cursor-default p-0.5 pr-3 pl-3 pointer-coarse:p-1 pointer-coarse:pr-3 pointer-coarse:pl-3"
					role="presentation"
					onclick={(e) => e.stopPropagation()}
					onkeydown={(e) => e.stopPropagation()}
					><Button
						size="icon"
						variant="outline"
						class="disabled:border-quiet! disabled:bg-transparent! pointer-coarse:size-11"
						disabled={!slot.can_sign || busy}
						aria-label={`Complete ${step.number}`}
						title="Complete"
						data-tick={step.order}
						onclick={tick}
					/></span
				>
			{/if}
			<StepStamp {step} />
		{/if}
	</div>
	{#if open && !bodyless}
		<div class="bg-background"><StepBody {step} {op} /></div>
	{/if}
</div>
