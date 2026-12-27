<script lang="ts" module>
	import type MarkdownFieldImpl from './MarkdownFieldImpl.svelte';

	let cachedImpl: typeof MarkdownFieldImpl | null = null;
	let loadingImpl: Promise<typeof MarkdownFieldImpl> | null = null;

	function loadImpl(): Promise<typeof MarkdownFieldImpl> {
		if (cachedImpl) return Promise.resolve(cachedImpl);
		if (!loadingImpl) {
			loadingImpl = import('./MarkdownFieldImpl.svelte').then((m) => {
				cachedImpl = m.default;
				return m.default;
			});
		}
		return loadingImpl;
	}
</script>

<script lang="ts">
	// Lazy wrapper: CodeMirror (~500 KB) is only loaded when a markdown editor actually mounts,
	// keeping read-mode record pages free of editor code.
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.js';

	let {
		value = $bindable(''),
		onchange,
		id,
		label,
		ariaLabel,
		placeholder,
		minRows = 4,
		maxHeight,
		autofocus = false,
		onsubmit,
		onfiles,
		toolbarEnd,
		toolbarTail,
		between,
		class: className
	}: {
		value: string;
		onchange?: (v: string) => void;
		id?: string;
		label?: string;
		ariaLabel?: string;
		placeholder?: string;
		minRows?: number;
		maxHeight?: string;
		autofocus?: boolean;
		onsubmit?: () => void;
		onfiles?: (files: File[]) => void;
		toolbarEnd?: Snippet;
		toolbarTail?: Snippet;
		between?: Snippet;
		class?: string;
	} = $props();

	let Impl = $state<typeof MarkdownFieldImpl | null>(cachedImpl);
	let inner = $state<ReturnType<typeof MarkdownFieldImpl> | null>(null);
	let pendingFocus = false;
	let pendingInserts: string[] = [];

	$effect(() => {
		if (!Impl) {
			void loadImpl().then((comp) => {
				Impl = comp;
			});
		}
	});

	$effect(() => {
		if (!inner) return;
		if (pendingInserts.length) {
			for (const text of pendingInserts) inner.insert(text);
			pendingInserts = [];
		}
		if (pendingFocus) {
			pendingFocus = false;
			inner.focus();
		}
	});

	export function insert(text: string): void {
		if (inner) inner.insert(text);
		else pendingInserts.push(text);
	}

	export function focus(): void {
		if (inner) inner.focus();
		else pendingFocus = true;
	}
</script>

{#if Impl}
	<Impl
		bind:this={inner}
		bind:value
		{onchange}
		{id}
		{label}
		{ariaLabel}
		{placeholder}
		{minRows}
		{maxHeight}
		{autofocus}
		{onsubmit}
		{onfiles}
		{toolbarEnd}
		{toolbarTail}
		{between}
		class={className}
	/>
{:else}
	<div class={cn('grid grid-cols-1 gap-2', className)}>
		{@render between?.()}
		<textarea
			{id}
			aria-label={label ?? ariaLabel ?? 'Markdown'}
			{placeholder}
			bind:value
			oninput={(e) => onchange?.(e.currentTarget.value)}
			style:min-height={`${minRows * 1.625 + 1}em`}
			class="w-full resize-none border border-dashed border-border bg-background p-2 font-sans text-sm outline-none"
		></textarea>
	</div>
{/if}
