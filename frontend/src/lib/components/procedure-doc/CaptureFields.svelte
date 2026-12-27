<script lang="ts">
	// Data capture for a step, from its schema. Values live in the controller
	// (drafts), never in this component, so a document refresh cannot clobber
	// what the operator is typing. Saved with the first sign-off.
	import { newFieldKey } from './author/field-key.js';
	import { focusWhenDrawn } from './author/focus.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import { NativeSelect } from '#lib/components/ui/native-select/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import * as InputGroup from '#lib/components/ui/input-group/index.js';
	import { toastError } from '#lib/components/opal/index.js';
	import { cn } from '#lib/utils.js';
	import { useDoc } from './controller.js';
	import FieldEditor from './author/FieldEditor.svelte';
	import { attachmentUrl, gallery } from './viewer.js';
	import { limitsText, outOfSpec, unitOf } from './spec.js';
	import type { DocStep } from './types.js';

	let { step }: { step: DocStep } = $props();
	const ctl = useDoc();

	const fields = $derived(step.data_schema?.fields ?? []);
	const authoring = $derived(ctl.mode === 'author');

	/** A new field starts unlabelled with its label box focused. Its key is internal. */
	export function addField() {
		const name = newFieldKey(fields.map((f) => f.name));
		const at = fields.length;
		ctl.author?.edit(step, {
			data_schema: {
				...(step.data_schema ?? {}),
				fields: [...fields, { name, label: '', type: 'text' }]
			}
		});
		focusWhenDrawn(`fld-${step.order}-${at}-label`);
	}
	const errors = $derived(ctl.fieldErrors(step));
	const filled = (v: unknown) =>
		v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);
	const required = $derived(fields.filter((f) => f.required));
	const recorded = $derived(required.filter((f) => filled(ctl.fieldValue(step, f.name))).length);
	let uploading = $state(false);

	const ids = (v: unknown): number[] =>
		Array.isArray(v) ? (v as number[]) : typeof v === 'number' ? [v] : [];
	const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));

	async function pick(name: string, multiple: boolean, e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []).filter((f) => f.type.startsWith('image/'));
		input.value = '';
		if (!files.length || !ctl.actions.uploadPhotos) return;
		uploading = true;
		try {
			const added = await ctl.actions.uploadPhotos(step, files);
			const current = ids(ctl.fieldValue(step, name));
			ctl.setField(step, name, multiple ? [...current, ...added] : added.slice(-1));
		} catch (err) {
			toastError(err, 'Photo upload failed');
		} finally {
			uploading = false;
		}
	}

	function removePhoto(name: string, id: number) {
		ctl.setField(
			step,
			name,
			ids(ctl.fieldValue(step, name)).filter((x) => x !== id)
		);
	}
</script>

{#if authoring}
	{#if fields.length}
		<!-- Authoring: the definitions only. The operator's inputs are what Preview shows. -->
		<section class="border border-border bg-muted/40" aria-label="Data capture">
			<header class="flex h-8 items-center gap-3 border-b border-border px-3">
				<span class="label text-foreground">Data</span>
				<span class="ml-auto"
					><Button size="sm" variant="outline" onclick={addField}>+ FIELD</Button></span
				>
			</header>
			<!-- By name: the editor of a field holds half-typed limits, which move with the field. -->
			{#each fields as f, i (f.name)}
				<div class="border-t border-dotted px-3 [header+&]:border-t-0">
					<FieldEditor {step} index={i} />
				</div>
			{/each}
		</section>
	{/if}
{:else if fields.length}
	<!-- Data capture is its own panel: one field per row, label and spec on the
	     left, the input on the right, so it never reads as part of the prose. -->
	<section
		class="overflow-hidden border border-border bg-muted/40 sm:grid sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]"
		aria-label="Data capture"
	>
		<header class="flex h-8 items-center gap-3 border-b border-border px-3 sm:col-span-full">
			<span class="label text-foreground">Data</span>
			{#if required.length}
				<span
					class={cn(
						'font-mono text-xs',
						recorded === required.length ? 'text-ok' : 'text-muted-foreground'
					)}>{recorded}/{required.length} required recorded</span
				>
			{:else if fields.length}
				<span class="font-mono text-xs text-muted-foreground"
					>{fields.length} {fields.length === 1 ? 'field' : 'fields'}</span
				>
			{/if}
		</header>
		{#each fields as f (f.name)}
			{@const id = `cap-${step.order}-${f.name}`}
			{@const err = errors[f.name]}
			<div
				class="grid grid-cols-1 items-start gap-x-6 gap-y-1.5 border-t border-dotted px-3 py-1.5 sm:col-span-full sm:grid-cols-subgrid [header+&]:border-t-0"
			>
				<div class="grid grid-cols-1 gap-0.5 sm:pt-1.5">
					<Label for={id} class="block text-sm leading-normal font-medium text-foreground">
						{f.label ?? f.name}{#if f.required}<span class="text-error" title="Required">
								*</span
							>{/if}
					</Label>
					{#if limitsText(f)}
						<span class="font-mono text-xs text-muted-foreground">{limitsText(f)}</span>
					{/if}
				</div>
				<div class="grid min-w-0 grid-cols-1 gap-1 sm:max-w-[26rem]">
					{#if f.type === 'number'}
						{@const typed = text(ctl.fieldValue(step, f.name))}
						{@const bad = typed !== '' && outOfSpec(f, Number(typed))}
						<div class="flex items-center gap-2">
							<InputGroup.Root class="min-w-0 flex-1">
								<InputGroup.Input
									{id}
									type="number"
									min={f.min}
									max={f.max}
									step={f.step ?? 'any'}
									class="font-mono"
									aria-invalid={!!err || bad}
									value={typed}
									oninput={(e) => {
										// The text as typed: a number in its place ("1.0" to 1) would rewrite the box mid-edit.
										const v = (e.currentTarget as HTMLInputElement).value;
										ctl.setField(step, f.name, v || null);
									}}
								/>
								{#if unitOf(f)}
									<InputGroup.Addon align="inline-end">
										<InputGroup.Text class="font-mono">{unitOf(f)}</InputGroup.Text>
									</InputGroup.Addon>
								{/if}
							</InputGroup.Root>
							{#if bad}
								<Badge
									variant="outline"
									class="shrink-0 border-error-fill bg-error-fill font-mono tracking-wider text-error-on dark:bg-error-fill"
									>OUT OF SPEC</Badge
								>
							{/if}
						</div>
					{:else if f.type === 'boolean'}
						{@const b = ctl.fieldValue(step, f.name)}
						<!-- An explicit choice: unset until the operator picks TRUE or FALSE. -->
						<ToggleGroup.Root
							type="single"
							variant="outline"
							size="sm"
							spacing={0}
							class="w-fit font-mono"
							{id}
							aria-label={f.label ?? f.name}
							aria-invalid={!!err}
							value={b === true ? 'true' : b === false ? 'false' : ''}
							onValueChange={(v: string) =>
								ctl.setField(step, f.name, v === 'true' ? true : v === 'false' ? false : null)}
						>
							<ToggleGroup.Item
								value="true"
								class="px-3 data-[state=on]:bg-foreground data-[state=on]:text-background"
								>TRUE</ToggleGroup.Item
							>
							<ToggleGroup.Item
								value="false"
								class="px-3 data-[state=on]:bg-foreground data-[state=on]:text-background"
								>FALSE</ToggleGroup.Item
							>
						</ToggleGroup.Root>
					{:else if f.type === 'select'}
						<NativeSelect
							{id}
							class="w-full"
							aria-invalid={!!err}
							value={text(ctl.fieldValue(step, f.name))}
							onchange={(e) => ctl.setField(step, f.name, e.currentTarget.value || null)}
						>
							<option value="">—</option>
							{#each f.options ?? [] as opt (opt)}<option value={opt}>{opt}</option>{/each}
						</NativeSelect>
					{:else if f.type === 'textarea'}
						<Textarea
							{id}
							rows={f.rows ?? 2}
							aria-invalid={!!err}
							value={text(ctl.fieldValue(step, f.name))}
							oninput={(e) => ctl.setField(step, f.name, e.currentTarget.value || null)}
						/>
					{:else if f.type === 'photo'}
						{@const photos = ids(ctl.fieldValue(step, f.name))}
						<div class="grid grid-cols-1 gap-1.5">
							{#if photos.length}
								<div class="flex flex-wrap gap-2" use:gallery>
									{#each photos as pid (pid)}
										<div class="grid grid-cols-1 gap-1">
											<a
												data-pswp
												href={attachmentUrl(pid)}
												data-pswp-caption={f.label ?? f.name}
												class="block aspect-[4/3] h-16 overflow-hidden border border-border bg-muted"
												aria-label={`Enlarge ${f.label ?? f.name}`}
											>
												<img
													loading="lazy"
													src={attachmentUrl(pid)}
													alt={f.label ?? f.name}
													class="size-full object-cover"
												/>
											</a>
											<Button
												size="sm"
												variant="outline"
												onclick={() => removePhoto(f.name, pid)}
												aria-label={`Remove photo ${pid}`}>REMOVE</Button
											>
										</div>
									{/each}
								</div>
							{/if}
							<Input
								{id}
								type="file"
								accept="image/*"
								capture="environment"
								multiple={!!f.multiple}
								disabled={uploading || authoring}
								onchange={(e) => pick(f.name, !!f.multiple, e)}
							/>
						</div>
					{:else}
						<Input
							{id}
							type="text"
							placeholder={f.placeholder}
							aria-invalid={!!err}
							value={text(ctl.fieldValue(step, f.name))}
							oninput={(e) => ctl.setField(step, f.name, e.currentTarget.value || null)}
						/>
					{/if}
					{#if err}<p class="text-xs text-error">{err}</p>{/if}
				</div>
			</div>
		{/each}
	</section>
{/if}
