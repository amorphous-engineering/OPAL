<script lang="ts">
	// Publish the draft as a new immutable version. Draft parts in the kit or
	// outputs refuse the publish with a structured 409; the refusal is shown
	// here with a per-part ACTIVATE, and the publish retries once none remain.
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { opal, ApiError } from '#lib/api.js';
	import { toast, toastError } from '#lib/components/opal/index.js';

	/** One draft part named by the refusal: the id and the server's sentence about it. */
	interface DraftPart {
		id: number;
		text: string;
	}

	let {
		open = $bindable(false),
		procedureId,
		nextVersion,
		unchanged,
		settle,
		onpublished
	}: {
		open: boolean;
		procedureId: number;
		nextVersion: number;
		/** Draft equals the current version: nothing new to publish. */
		unchanged: boolean;
		/** Send the editor's unsent edits. Null when all are saved, else what is not and why. */
		settle: () => Promise<string | null>;
		onpublished: () => void | Promise<void>;
	} = $props();

	let note = $state('');
	let busy = $state(false);
	let drafts = $state<DraftPart[]>([]);
	let activating = $state<number | null>(null);

	$effect(() => {
		if (open) {
			note = '';
			drafts = [];
		}
	});

	async function publish() {
		busy = true;
		try {
			// A version is immutable: it must hold what is on screen, not the last draft that saved.
			const unsaved = await settle();
			if (unsaved) throw new Error(`Not published. ${unsaved}`);
			const v = await opal.procedures.versions.publish({
				id: procedureId,
				changeNote: note.trim() || null
			});
			open = false;
			toast.success(`Published v${v.versionNumber}`);
			await onpublished();
		} catch (e) {
			if (
				e instanceof ApiError &&
				(e.detail as { error?: string } | null)?.error === 'draft_parts_blocked' &&
				e.fields
			) {
				// The refusal's fields are `part.<id>` -> "<number> <name> is a draft".
				drafts = Object.entries(e.fields).map(([k, text]) => ({
					id: Number(k.split('.')[1]),
					text
				}));
			} else toastError(e);
		} finally {
			busy = false;
		}
	}

	async function activate(p: DraftPart) {
		activating = p.id;
		try {
			await opal.parts.activate({
				id: p.id,
				cause: `activated for publish of procedure ${procedureId}`
			});
			drafts = drafts.filter((d) => d.id !== p.id);
			if (drafts.length === 0) await publish();
		} catch (e) {
			toastError(e);
		} finally {
			activating = null;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>Publish v{nextVersion}</Dialog.Title>
			<Dialog.Description>
				{#if unchanged}No changes since the current version. Publishing creates an identical
					version.{:else}Freezes the current steps, kit and outputs. Published versions never
					change.{/if}
			</Dialog.Description>
		</Dialog.Header>
		<form
			class="grid grid-cols-1 gap-3"
			onsubmit={(e) => {
				e.preventDefault();
				publish();
			}}
		>
			<div class="grid grid-cols-1 gap-1.5">
				<Label for="change-note">Change note</Label>
				<Textarea id="change-note" rows={3} bind:value={note} maxlength={2000} />
			</div>
			{#if drafts.length}
				<div role="alert" class="border border-warn-fill bg-warn-fill p-2 text-xs text-warn-on">
					<p class="mb-1.5 font-mono font-semibold uppercase">Draft parts block publish</p>
					<ul class="grid grid-cols-1 gap-1">
						{#each drafts as p (p.id)}
							<li class="flex items-center gap-2">
								<span class="truncate font-mono">{p.text}</span>
								<Button
									type="button"
									size="sm"
									variant="outline"
									class="ml-auto"
									disabled={activating !== null}
									onclick={() => activate(p)}>ACTIVATE &amp; CONTINUE</Button
								>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)}>CANCEL</Button>
				<Button type="submit" disabled={busy || drafts.length > 0}>PUBLISH</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
