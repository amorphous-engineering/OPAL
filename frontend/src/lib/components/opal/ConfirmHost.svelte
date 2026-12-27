<script lang="ts">
	import { beforeNavigate, onNavigate } from '$app/navigation';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { confirmState } from './confirm.svelte';

	let typed = $state('');
	const o = $derived(confirmState.options);
	const blocked = $derived(
		(!!o.typeToConfirm && typed !== o.typeToConfirm) ||
			(confirmState.needsReason && !confirmState.reason.trim())
	);

	$effect(() => {
		if (confirmState.open) typed = '';
	});

	// The question belongs to the page that asked it, so leaving that page answers no. The second
	// hook covers a question asked while the next page was still loading.
	const dismiss = () => confirmState.settle(false);
	beforeNavigate(dismiss);
	onNavigate(dismiss);
</script>

<AlertDialog.Root
	open={confirmState.open}
	onOpenChange={(v) => {
		if (!v) confirmState.settle(false);
	}}
>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>{o.title}</AlertDialog.Title>
			{#if o.body}<AlertDialog.Description class="whitespace-pre-line"
					>{o.body}</AlertDialog.Description
				>{/if}
		</AlertDialog.Header>
		{#if o.typeToConfirm}
			<label class="grid grid-cols-1 gap-1.5 text-xs">
				<span class="label"
					>Type <span class="font-mono text-foreground normal-case">{o.typeToConfirm}</span></span
				>
				<Input bind:value={typed} autocomplete="off" />
			</label>
		{/if}
		{#if confirmState.needsReason}
			<label class="grid grid-cols-1 gap-1.5 text-xs">
				<span class="label">{o.reasonLabel ?? 'Reason'}</span>
				<Textarea id="confirm-reason" bind:value={confirmState.reason} rows={2} />
			</label>
		{/if}
		<AlertDialog.Footer>
			<AlertDialog.Cancel onclick={() => confirmState.settle(false)}>CANCEL</AlertDialog.Cancel>
			<AlertDialog.Action
				disabled={blocked}
				class={o.destructive ? 'bg-error-fill text-error-on shadow-key hover:bg-error-fill' : ''}
				onclick={() => confirmState.settle(true)}>{o.action ?? 'CONFIRM'}</AlertDialog.Action
			>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
