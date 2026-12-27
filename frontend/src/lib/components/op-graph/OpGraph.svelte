<script lang="ts" module>
	import type OpGraphImpl from './OpGraphImpl.svelte';

	let cachedImpl: typeof OpGraphImpl | null = null;
	let loadingImpl: Promise<typeof OpGraphImpl> | null = null;

	function loadImpl(): Promise<typeof OpGraphImpl> {
		if (cachedImpl) return Promise.resolve(cachedImpl);
		if (!loadingImpl) {
			loadingImpl = import('./OpGraphImpl.svelte').then((m) => {
				cachedImpl = m.default;
				return m.default;
			});
		}
		return loadingImpl;
	}
</script>

<script lang="ts">
	// Lazy wrapper: @xyflow/svelte + dagre (~340 KB) only load when a sequence graph mounts.
	import type { Snippet } from 'svelte';
	import type { GraphEdge, GraphNode } from './types.js';

	let {
		nodes,
		edges,
		editable = false,
		selected = null,
		onconnect,
		ondisconnect,
		onselect,
		nodeActions,
		class: className = ''
	}: {
		nodes: GraphNode[];
		edges: GraphEdge[];
		editable?: boolean;
		selected?: number | null;
		onconnect?: (from: number, to: number) => void | Promise<void>;
		ondisconnect?: (from: number, to: number) => void | Promise<void>;
		onselect?: (id: number) => void;
		nodeActions?: Snippet<[GraphNode]>;
		class?: string;
	} = $props();

	let Impl = $state<typeof OpGraphImpl | null>(cachedImpl);

	$effect(() => {
		if (!Impl) {
			void loadImpl().then((comp) => {
				Impl = comp;
			});
		}
	});
</script>

{#if Impl}
	<Impl
		{nodes}
		{edges}
		{editable}
		{selected}
		{onconnect}
		{ondisconnect}
		{onselect}
		{nodeActions}
		class={className}
	/>
{:else}
	<div class={['min-h-[240px] w-full bg-card', className]}></div>
{/if}
