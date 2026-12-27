<script lang="ts">
	import IssueView from './IssueView.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<!-- Re-created per issue, so an open editor or an unposted text never lands on the next one. -->
{#key data.issue.id}
	<IssueView {data} />
{/key}
