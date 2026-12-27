<script lang="ts">
	import { page } from '$app/state';
	import {
		Avatar,
		DataTable,
		FilterBar,
		FilterSelect,
		FilterToggle,
		ListFrame,
		PageHeader,
		Pagination,
		SearchInput,
		State,
		Timestamp,
		hasParams,
		setQuery,
		urlSort,
		type Column
	} from '#lib/components/opal/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { cn } from '#lib/utils.js';
	import type { ExecutionRow } from '@opal/shared';
	import type { PageProps } from './$types';

	const PAGE_SIZE = 50;
	let { data }: PageProps = $props();
	const overview = $derived(data.executions);

	const sort = urlSort({ key: 'lastAction', dir: 'desc' });
	const status = $derived(page.url.searchParams.get('status') ?? 'all');
	const counts = $derived({
		cut: 0,
		in_work: 0,
		completed: 0,
		void: 0,
		closed_short: 0,
		...overview.counts
	});
	const FILTERS = ['q', 'procedure', 'project', 'mine', 'held'];
	const filtered = $derived.by(() => {
		void page.url.search;
		return hasParams(FILTERS) || status !== 'all';
	});

	const chips = $derived([
		{
			id: 'all',
			label: 'All',
			n: counts.cut + counts.in_work + counts.completed + counts.closed_short + counts.void
		},
		{ id: 'active', label: 'Active', n: counts.cut + counts.in_work },
		{ id: 'cut', label: 'Cut', n: counts.cut },
		{ id: 'in_work', label: 'In work', n: counts.in_work },
		{ id: 'completed', label: 'Completed', n: counts.completed },
		{ id: 'closed_short', label: 'Closed short', n: counts.closed_short },
		{ id: 'void', label: 'Void', n: counts.void }
	]);

	const columns: Column<ExecutionRow>[] = [
		{ key: 'workOrder', label: 'Work order', sortable: true, width: '7rem' },
		{ key: 'project', label: 'Project', width: '9rem' },
		{ key: 'procedure', label: 'Procedure', sortable: true },
		{ key: 'status', label: 'Status', sortable: true, width: '7rem' },
		{ key: 'progress', label: 'Progress', width: '10rem' },
		{ key: 'working', label: 'Working' },
		{ key: 'heldBy', label: 'Held by', width: '7rem' },
		{ key: 'lastAction', label: 'Last action', sortable: true, width: '7rem', align: 'right' },
		{ key: 'created', label: 'Cut', sortable: true, width: '5rem', align: 'right' },
		{ key: 'target', label: 'Target', sortable: true, width: '8rem' }
	];
</script>

<PageHeader title="Executions">
	{#snippet meta()}
		<span class="mono">{overview.total} work {overview.total === 1 ? 'order' : 'orders'}</span>
	{/snippet}
	{#snippet actions()}
		<Button size="sm" href="/executions/new">+ CUT WO</Button>
	{/snippet}
</PageHeader>

<ListFrame>
	<FilterBar clear={[...FILTERS, 'status']}>
		<SearchInput label="Search executions" placeholder="Work order, template number or name" />
		<div class="flex flex-wrap gap-y-1" role="group" aria-label="Status">
			{#each chips as c (c.id)}
				<button
					type="button"
					class={cn(
						'-ml-px inline-flex h-7 items-center gap-1.5 border border-border px-2.5 font-mono text-xs font-medium tracking-wider uppercase first:ml-0 hover:bg-accent',
						status === c.id && 'bg-foreground text-background hover:bg-foreground'
					)}
					aria-pressed={status === c.id}
					onclick={() => setQuery({ status: c.id === 'all' ? null : c.id })}
				>
					{c.label}<span class={status === c.id ? '' : 'text-muted-foreground'}>{c.n}</span>
				</button>
			{/each}
		</div>
		<FilterSelect
			param="procedure"
			label="Procedure"
			allLabel="All procedures"
			options={data.procedures.map((p) => ({
				value: String(p.id),
				label: `${p.templateNumber} ${p.name}`
			}))}
		/>
		<FilterSelect
			param="project"
			label="Project"
			allLabel="All projects"
			options={data.projects.map((p) => ({ value: String(p.id), label: p.code }))}
		/>
		<FilterToggle param="mine" label="Mine" />
		<FilterToggle param="held" label="Held" />
	</FilterBar>

	<DataTable
		rows={overview.items}
		{columns}
		bind:sort={() => sort.value, sort.set}
		serverSort
		href={(r) => `/executions/${r.id}`}
		key={(r) => r.id}
		emptyLabel="EXECUTIONS"
	>
		{#snippet emptyAction()}
			{#if filtered}
				<a
					href={page.url.pathname}
					class="font-mono text-xs font-medium tracking-wide text-info hover:underline"
					>CLEAR FILTERS</a
				>
			{:else}
				<a
					href="/executions/new"
					class="font-mono text-xs font-medium tracking-wide text-info hover:underline">+ CUT WO</a
				>
			{/if}
		{/snippet}
		{#snippet cell(r, col)}
			{#if col.key === 'workOrder'}
				<span class="font-mono font-medium text-info">{r.woNumber}</span>
				{#if r.priority !== 'normal'}
					<State
						value="priority"
						tone={r.priority === 'urgent' ? 'error' : 'warn'}
						label={r.priority.toUpperCase()}
						class="ml-1.5"
					/>
				{/if}
			{:else if col.key === 'project'}
				<span class="font-mono text-xs text-quiet">{r.projectCode}</span>
			{:else if col.key === 'procedure'}
				<!-- A record that is over falls back; a completed one still reads. -->
				<span class={['void', 'closed_short'].includes(r.status) ? 'text-quiet' : ''}>
					<span class="font-mono text-muted-foreground">{r.procedureNumber}</span>
					{r.procedureName}
					<span class="font-mono text-muted-foreground">v{r.versionNumber}</span>
				</span>
			{:else if col.key === 'status'}
				<State value={r.status} />
			{:else if col.key === 'progress'}
				<span class="flex items-center gap-2">
					<span class="h-1.5 w-16 bg-desk" aria-hidden="true"
						><span
							class={[
								'block h-full',
								r.progressTotal > 0 && r.progressDone >= r.progressTotal
									? 'bg-ok'
									: ['void', 'closed_short'].includes(r.status)
										? 'bg-quiet'
										: 'bg-foreground'
							]}
							style:width={`${r.progressTotal ? (r.progressDone / r.progressTotal) * 100 : 0}%`}
						></span></span
					>
					<span class="font-mono text-xs tabular-nums">{r.progressDone}/{r.progressTotal}</span>
				</span>
			{:else if col.key === 'working'}
				{#if r.working.length}
					<span class="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs">
						{#each r.working as w (w.userId)}
							<span class="inline-flex items-center gap-1.5 whitespace-nowrap">
								<Avatar user={{ id: w.userId, name: w.name, avatarUrl: w.avatarUrl }} size="xs" />
								{w.name ?? '?'}{#if w.stepNumber}<span class="text-muted-foreground">
										OP {w.stepNumber}</span
									>{/if}
							</span>
						{/each}
					</span>
				{:else}<span class="text-quiet">—</span>{/if}
			{:else if col.key === 'heldBy'}
				{#if r.heldBy.length}
					<span class="font-mono text-xs text-error">{r.heldBy.join(', ')}</span>
				{:else}<span class="text-quiet">—</span>{/if}
			{:else if col.key === 'lastAction'}
				<Timestamp value={r.lastActionAt} relative />
			{:else if col.key === 'created'}
				<span class="text-quiet"><Timestamp value={r.createdAt} relative /></span>
			{:else if col.key === 'target'}
				<Timestamp value={r.targetCompletionAt} dateOnly />
			{/if}
		{/snippet}
	</DataTable>
	<Pagination total={overview.total} pageSize={PAGE_SIZE} />
</ListFrame>
