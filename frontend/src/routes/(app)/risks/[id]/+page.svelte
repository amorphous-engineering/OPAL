<script lang="ts">
	import RiskView from './RiskView.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<!-- Re-created per risk, so an open editor or an unposted text never lands on the next one. -->
{#key data.risk.id}
	<RiskView {data} />
{/key}
