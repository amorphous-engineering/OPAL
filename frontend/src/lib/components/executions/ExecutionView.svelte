<script lang="ts">
	// The execution document page: header and blocking state over the live
	// document, the OP index and roster in a left sidebar, the surrounding
	// record (issues, evidence, facts) in the DETAILS tab.
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		askReason,
		EditToggle,
		ErrorBanner,
		isEditing,
		MoreMenu,
		PageHeader,
		State,
		TabStrip,
		Timestamp,
		toastError,
		type MoreItem
	} from '#lib/components/opal/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { cn } from '#lib/utils.js';
	import { ProcedureDocument } from '#lib/components/procedure-doc/index.js';
	import type { ExecutionDocument as ApiExecutionDocument } from '@opal/shared';
	import { session } from '#lib/session.svelte.js';
	import { ExecutionStore } from '#lib/execution/store.svelte.js';
	import CloseShortPanel from './CloseShortPanel.svelte';
	import DataPanel from './DataPanel.svelte';
	import EditForm from './EditForm.svelte';
	import ExecutionGraph from './ExecutionGraph.svelte';
	import ExecutionNav from './ExecutionNav.svelte';
	import ExecutionSide from './ExecutionSide.svelte';
	import ExecutionRecord from './ExecutionRecord.svelte';
	import MaterialPanel from './MaterialPanel.svelte';
	import RedlineForm from './RedlineForm.svelte';

	let {
		id,
		initialDoc = null,
		initialError = null
	}: {
		id: number;
		initialDoc?: ApiExecutionDocument | null;
		initialError?: string | null;
	} = $props();

	// svelte-ignore state_referenced_locally
	const store = new ExecutionStore(id, session.user?.id ?? null, initialDoc, initialError);

	onMount(() => {
		store.start().then(() => {
			// Deep links: ?step=N (snapshot order) or ?op=N jump and expand; with
			// ?redline_issue=ID the redline form opens on that OP, linked to the NC.
			const q = page.url.searchParams;
			const target = Number(q.get('step')) || Number(q.get('op'));
			const issueId = Number(q.get('redline_issue'));
			const opOrder = Number(q.get('op'));
			if (issueId && opOrder && store.active) {
				const hit = store.allOps.find((o) => o.order === opOrder);
				if (hit?.open_ncs.some((n) => n.id === issueId)) {
					// The form brings itself into view above the OP; a jump would scroll past it.
					store.panel = { kind: 'redline', op: hit, issueId };
					return;
				}
				if (hit) toastError(new Error('That issue is not an open NC on this OP'));
			}
			if (target) store.jumpTo(target);
		});
		return () => store.stop();
	});

	const doc = $derived(store.doc);
	const inst = $derived(doc?.instance);
	const hasData = $derived(
		!!doc &&
			(doc.data_rows.length > 0 ||
				[...doc.ops, ...doc.contingency_ops].some((o) =>
					[o.step, ...o.steps].some((s) => (s.data_schema?.fields?.length ?? 0) > 0)
				))
	);
	const tabs = $derived([
		{ id: 'document', label: 'Document' },
		{ id: 'sequence', label: 'Sequence' },
		...(hasData ? [{ id: 'data', label: 'Data' }] : []),
		...(doc?.material_relevant ? [{ id: 'material', label: 'Material' }] : []),
		{ id: 'details', label: 'Details' }
	]);
	const tab = $derived(
		tabs.find((t) => t.id === page.url.searchParams.get('tab'))?.id ?? 'document'
	);

	function setTab(value: string) {
		const url = new URL(page.url.href);
		if (value === 'document') url.searchParams.delete('tab');
		else url.searchParams.set('tab', value);
		return goto(url, { replace: true, reset: false });
	}

	/** Jump to a row in the document, switching to the document tab first. */
	async function jump(order: number) {
		if (tab !== 'document') {
			await setTab('document');
			await tick();
		}
		store.jumpTo(order);
	}

	async function voidOrder() {
		if (!inst) return;
		const reason = await askReason({
			title: `Void ${inst.work_order ?? 'work order'}?`,
			body: 'Nobody can work it again. It stays on the record, struck through.',
			action: 'VOID',
			destructive: true
		});
		if (reason === null) return;
		try {
			await store.voidOrder(reason);
		} catch (e) {
			toastError(e, 'Failed to void');
		}
	}

	const more = $derived<MoreItem[]>([
		{ label: 'VOID', strike: true, when: inst?.can_void, onselect: voidOrder },
		{
			label: 'CLOSE SHORT',
			strike: true,
			when: inst?.can_close_short,
			onselect: () => (store.panel = { kind: 'closeShort' })
		}
	]);
</script>

<svelte:window onkeydown={(e) => store.handleKey(e)} />

{#if store.loading}
	<div class="p-4"><div class="h-24 animate-pulse bg-muted"></div></div>
{:else if store.error || !doc || !inst}
	<div class="p-4">
		<ErrorBanner message={store.error ?? 'Execution not found'} />
		<p class="mt-2 text-xs">
			<a class="text-info hover:underline" href="/executions">Back to executions</a>
		</p>
	</div>
{:else}
	<!-- On wide screens the page is locked to the viewport: header, progress strip and
	     tabs stay put; only the tab content scrolls, beside the fixed-height sidebar. -->
	<div class="flex min-w-0 flex-col lg:h-[calc(100svh-var(--shell-h))]">
		<div class="shrink-0">
			<PageHeader
				identifier={inst.work_order ?? 'EXECUTION'}
				title={inst.procedure.name}
				crumbs={[
					{ label: 'Executions', href: '/executions' },
					{ label: inst.work_order ?? 'Execution' }
				]}
			>
				{#snippet heading()}
					<h1
						class={cn(
							'text-lg font-semibold tracking-tight',
							inst.closure && 'text-muted-foreground',
							inst.status === 'void' && 'line-through'
						)}
					>
						{inst.procedure.name}
					</h1>
				{/snippet}
				{#snippet meta()}
					<span class="font-mono text-xs">
						<a
							class="hover:underline"
							href={`/procedures/${inst.procedure.id}`}
							title={inst.procedure.name}>{inst.procedure.template_number}</a
						>
						v{inst.version.number}
						<a
							class="ml-2 hover:underline"
							href={`/projects/${inst.project.id}`}
							title={inst.project.name}>{inst.project.code}</a
						>
					</span>
				{/snippet}
				{#snippet state()}
					<State value={inst.status} badge />
					{#if inst.priority !== 'normal'}
						<span class="font-mono text-xs font-medium tracking-wide text-warn"
							>{inst.priority.toUpperCase()}</span
						>
					{/if}
				{/snippet}
				{#snippet actions()}
					{#if inst.active}<EditToggle />{/if}
					{#if !inst.active}
						<Button size="sm" href={`/executions/${inst.id}/report`} target="_blank" rel="noopener"
							>REPORT</Button
						>
					{/if}
					<MoreMenu items={more} />
				{/snippet}
			</PageHeader>

			{#if inst.closure}
				<div
					class="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border px-4 py-2 font-mono text-xs text-muted-foreground"
					data-closure
				>
					{#if inst.closure.at}<Timestamp value={inst.closure.at} />{/if}
					{#if inst.closure.by}<span>{inst.closure.by}</span>{/if}
					{#if inst.closure.reason}<span class="font-sans text-sm text-foreground"
							>{inst.closure.reason}</span
						>{/if}
					{#if inst.closure.issue_id}<a
							class="text-info hover:underline"
							href={`/issues/${inst.closure.issue_id}`}>{inst.closure.issue_number}</a
						>{/if}
				</div>
			{/if}
			{#if inst.active && isEditing(page.url)}<EditForm {store} facts={inst} />{/if}
			{#if inst.active && store.panel?.kind === 'closeShort'}<CloseShortPanel {store} />{/if}
		</div>
		<div
			class="grid min-h-0 flex-1 grid-cols-1 items-start gap-4 p-4 lg:grid-cols-[20%_minmax(0,1fr)_20%] lg:grid-rows-[minmax(0,1fr)] lg:items-stretch lg:pb-0"
		>
			<aside
				class="min-w-0 overflow-x-hidden lg:h-full lg:min-h-0 lg:overflow-y-hidden lg:pb-4"
				aria-label="Operations"
			>
				<ExecutionNav {store} onjump={jump} />
			</aside>
			<!-- On DOCUMENT the tab bar and the first OP card share an edge (no gap, square
			     joint), so a pinned OP title bar sits flush under the tabs. -->
			<div class={cn('flex min-h-0 min-w-0 flex-col', tab === 'document' ? 'gap-0' : 'gap-3')}>
				<TabStrip {tabs} value={tab} onchange={setTab} class="shrink-0">
					{#snippet end()}
						{#if tab === 'document'}
							<button
								type="button"
								class={cn(
									'px-3 font-mono text-xs font-medium tracking-wider uppercase outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
									store.focusMode
										? 'bg-foreground text-background hover:bg-foreground'
										: 'text-muted-foreground hover:text-foreground'
								)}
								aria-pressed={store.focusMode}
								title="Show only the operation selected in the sidebar"
								onclick={() => store.setFocusMode(!store.focusMode)}>Focus</button
							>
						{/if}
					{/snippet}
				</TabStrip>
				<div
					id="exec-scroll"
					class="min-h-0 min-w-0 flex-1 lg:overflow-y-auto lg:pb-4 [&_[data-doc-mode]>section:first-of-type]:rounded-t-none [&_[data-doc-mode]>section:first-of-type]:border-t-0"
				>
					{#if tab === 'document'}
						<ProcedureDocument
							controller={store}
							ops={doc.ops.filter((o) => store.shownOps.includes(o))}
							contingency={doc.contingency_ops.filter((o) => store.shownOps.includes(o))}
							hide={(op) =>
								store.panel?.kind === 'redline' && store.panel.draft?.order === op.order}
						>
							{#snippet before(op)}
								{@const p = store.panel}
								<!-- A redline is written where it will sit: above the OP it gates, or in place of the draft. -->
								{#if inst.active && p?.kind === 'redline' && (p.draft ? p.draft.order === op.order : p.op.order === op.order)}
									<RedlineForm {store} op={p.op} preselect={p.issueId} draft={p.draft} />
								{/if}
							{/snippet}
						</ProcedureDocument>
					{:else if tab === 'sequence'}
						<ExecutionGraph {store} onopen={jump} />
					{:else if tab === 'data'}
						<DataPanel {store} />
					{:else if tab === 'material'}
						<MaterialPanel {store} />
					{:else if tab === 'details'}
						<ExecutionRecord {store} onjump={jump} />
					{/if}
				</div>
			</div>
			<aside
				class="min-w-0 overflow-x-hidden lg:h-full lg:min-h-0 lg:overflow-y-hidden lg:pb-4"
				aria-label="Online, issues and reference documents"
			>
				<ExecutionSide {store} onjump={jump} />
			</aside>
		</div>
	</div>
{/if}
