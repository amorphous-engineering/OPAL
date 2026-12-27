<script lang="ts">
	// Debounced search box bound to the `q` URL parameter. `/` focuses it from anywhere
	// outside a text field.
	import { onDestroy } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { Input } from '#lib/components/ui/input/index.js';
	import { cn } from '#lib/utils.js';
	import { setQuery } from './listquery.js';

	let {
		label,
		placeholder,
		param = 'q',
		class: className
	}: { label: string; placeholder: string; param?: string; class?: string } = $props();

	const fromUrl = () => page.url.searchParams.get(param) ?? '';
	/** The query this box last asked for or took from the URL. */
	let sent = fromUrl();
	let value = $state(sent);
	let el = $state<HTMLInputElement | null>(null);
	let timer: ReturnType<typeof setTimeout> | undefined;

	function oninput() {
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (value.trim() === sent) return;
			sent = value.trim();
			setQuery({ [param]: sent }, { replace: true });
		}, 250);
	}
	// The box's own query lands trimmed, and later than the keys typed since, so it must not
	// write the box. Any other query (CLEAR, Back, a link) does.
	afterNavigate(() => {
		if (fromUrl() === sent) return;
		clearTimeout(timer);
		value = sent = fromUrl();
	});
	onDestroy(() => clearTimeout(timer));

	function onkeydown(e: KeyboardEvent) {
		if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
		const t = e.target as HTMLElement | null;
		if (t?.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return;
		e.preventDefault();
		el?.focus();
	}
</script>

<svelte:window {onkeydown} />

<Input
	bind:ref={el}
	bind:value
	{oninput}
	type="search"
	placeholder="{placeholder}    /"
	aria-label={label}
	class={cn('h-7 w-72', className)}
/>
