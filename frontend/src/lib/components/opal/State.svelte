<script lang="ts">
	// State text in state colour. Badge form only where the state is exceptional
	// or actionable (register rule 2); plain text otherwise.
	import { cn } from '#lib/utils.js';
	import { stateLabel } from '#lib/format.js';
	import { toneBox, toneFor, toneText, type Tone } from './tone.js';

	let {
		value,
		tone,
		badge = false,
		label,
		class: className
	}: {
		value: string | null | undefined;
		tone?: Tone;
		badge?: boolean;
		label?: string;
		class?: string;
	} = $props();

	const draft = $derived(value?.toLowerCase() === 'draft');
	const t = $derived(draft ? 'draft' : (tone ?? toneFor(value)));
	const text = $derived(label ?? stateLabel(value));
	const boxBase =
		'inline-flex h-5 items-center border px-1.5 font-mono text-xs font-medium tracking-wide whitespace-nowrap';
	const textBase = 'font-mono text-xs font-medium tracking-wide whitespace-nowrap';
	const boxClass = $derived(
		className
			? cn(boxBase, toneBox[t], draft && 'border-dashed border-tan px-1.5', className)
			: `${boxBase} ${toneBox[t]}${draft ? ' border-dashed border-tan' : ''}`
	);
	const plainClass = $derived(
		className ? cn(textBase, toneText[t], className) : `${textBase} ${toneText[t]}`
	);
</script>

{#if badge}
	<span class={boxClass}>{text}</span>
{:else}
	<span class={plainClass}>{text}</span>
{/if}
