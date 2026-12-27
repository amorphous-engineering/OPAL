<script lang="ts">
	import { goto, refreshAll } from '$app/navigation';
	import { page } from '$app/state';
	import {
		Avatar,
		confirm,
		MoreMenu,
		PageHeader,
		State,
		toast,
		toastError
	} from '#lib/components/opal/index.js';
	import { opal } from '#lib/api.js';
	import { session } from '#lib/session.svelte.js';
	import ActivitySection from '#lib/components/users/ActivitySection.svelte';
	import ClaimSection from '#lib/components/users/ClaimSection.svelte';
	import PasskeysSection from '#lib/components/users/PasskeysSection.svelte';
	import PasswordSection from '#lib/components/users/PasswordSection.svelte';
	import PreferencesSection from '#lib/components/users/PreferencesSection.svelte';
	import ProfileSection from '#lib/components/users/ProfileSection.svelte';
	import SessionsSection from '#lib/components/users/SessionsSection.svelte';
	import TokensSection from '#lib/components/users/TokensSection.svelte';
	import RolesSection from '#lib/components/users/RolesSection.svelte';
	import type { UserRecord } from '#lib/components/users/types.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// Follows the loaded data; edits assign over it until the next reload.
	let profile = $derived<UserRecord>(data.profile);

	const isAdmin = $derived(!!session.user?.is_admin);
	const isSelf = $derived(data.isSelf);
	const canEdit = $derived(isAdmin || isSelf);
	/** Bumped when something changes the account's sessions. */
	let sessionsVersion = $state(0);
	let passkeysEnabled = $state(true);
	/** Reset or a fresh account leaves it passwordless: show the claim section. */
	const needsClaim = $derived(profile.isActive && !profile.hasPassword && !isSelf);
	const autoIssue = $derived(page.url.searchParams.get('claim') === '1');

	$effect(() => {
		if (!isSelf) return;
		opal.auth
			.config({})
			.then((c) => (passkeysEnabled = c.passkeysEnabled))
			.catch(() => {});
	});

	async function patch(body: { isAdmin?: boolean; isActive?: boolean }, done: string) {
		try {
			profile = await opal.org.users.update({ id: profile.id, ...body });
			toast.success(done);
			await refreshAll();
		} catch (err) {
			toastError(err);
		}
	}

	async function toggleAdmin() {
		const grant = !profile.isAdmin;
		const ok = await confirm({
			title: grant
				? `Make ${profile.name} an administrator?`
				: `Remove ${profile.name} as administrator?`,
			body: grant
				? 'Administrators manage users, organization settings and instance settings.'
				: 'They lose access to user management, project configuration and instance settings.',
			action: grant ? 'MAKE ADMIN' : 'REMOVE ADMIN',
			destructive: !grant
		});
		if (ok)
			await patch({ isAdmin: grant }, grant ? 'Administrator added' : 'Administrator removed');
	}

	async function toggleActive() {
		if (profile.isActive) {
			const ok = await confirm({
				title: `Deactivate ${profile.name}?`,
				body: 'They are signed out everywhere and cannot sign in. Their history stays.',
				action: 'DEACTIVATE',
				destructive: true
			});
			if (ok) await patch({ isActive: false }, 'Account deactivated');
		} else {
			await patch({ isActive: true }, 'Account reactivated');
		}
	}

	async function resetPassword() {
		const ok = await confirm({
			title: `Reset the password for ${profile.name}?`,
			body: 'Their password is cleared and every session ends. They set a new one through a claim link you hand over.',
			action: 'RESET PASSWORD',
			destructive: true
		});
		if (!ok) return;
		try {
			await opal.org.users.resetPassword({ id: profile.id });
			await goto(`/users/${profile.id}?claim=1`, { replace: true, refreshAll: true });
			toast.success('Password cleared');
		} catch (err) {
			toastError(err);
		}
	}

	async function deactivateSelf() {
		const ok = await confirm({
			title: 'Deactivate your account?',
			body: 'You are signed out everywhere and cannot sign back in until an administrator reactivates the account. Your history stays.',
			action: 'DEACTIVATE MY ACCOUNT',
			destructive: true,
			typeToConfirm: profile.username
		});
		if (!ok) return;
		try {
			await opal.org.users.deactivate({ id: profile.id });
			session.set(null);
			await goto('/login');
		} catch (err) {
			toastError(err);
		}
	}
</script>

<PageHeader
	title={profile.name}
	identifier={profile.username}
	crumbs={isAdmin
		? [{ label: 'System' }, { label: 'Users', href: '/users' }, { label: profile.name }]
		: [{ label: 'Profile' }]}
>
	{#snippet heading()}
		<span class="flex items-center gap-2">
			<Avatar user={profile} size="md" />
			<h1 class="text-lg font-semibold tracking-tight">{profile.name}</h1>
		</span>
	{/snippet}
	{#snippet state()}
		{#if !profile.isActive}<State value="inactive" tone="muted" badge />{/if}
	{/snippet}
	{#snippet actions()}
		{#if isAdmin || isSelf}
			<MoreMenu
				items={[
					{
						label: profile.isAdmin ? 'REMOVE ADMIN' : 'MAKE ADMIN',
						onselect: toggleAdmin,
						strike: profile.isAdmin,
						when: isAdmin
					},
					{
						label: 'RESET PASSWORD',
						onselect: resetPassword,
						strike: true,
						when: isAdmin && !isSelf && profile.isActive && profile.hasPassword
					},
					{
						label: profile.isActive ? 'DEACTIVATE' : 'REACTIVATE',
						onselect: toggleActive,
						strike: profile.isActive,
						when: isAdmin && !isSelf
					},
					{
						label: 'DEACTIVATE MY ACCOUNT',
						onselect: deactivateSelf,
						strike: true,
						when: isSelf
					}
				]}
			/>
		{/if}
	{/snippet}
</PageHeader>

<div class="grid grid-cols-1 items-start gap-4 p-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
	<div class="grid min-w-0 grid-cols-1 gap-4">
		<!-- An open form belongs to one account: it must not follow a link to another. -->
		{#key profile.id}
			<ProfileSection
				{profile}
				{canEdit}
				{isSelf}
				onupdate={(u) => {
					profile = u;
					if (isSelf && session.user)
						session.set({ ...session.user, name: u.name, avatar_url: u.avatarUrl });
					refreshAll();
				}}
			/>
		{/key}
		<RolesSection userId={profile.id} roles={profile.roles} {isAdmin} />
		{#if needsClaim}
			{#key profile.id}
				<ClaimSection userId={profile.id} {autoIssue} />
			{/key}
		{/if}
		{#if isSelf}
			<PasswordSection hasPassword={profile.hasPassword} onchanged={() => sessionsVersion++} />
			<PreferencesSection />
		{/if}
	</div>
	<div class="grid min-w-0 grid-cols-1 gap-4">
		{#if isSelf}
			<PasskeysSection enabled={passkeysEnabled} onchanged={() => refreshAll()} />
			<SessionsSection version={sessionsVersion} />
			<TokensSection />
		{/if}
		<ActivitySection entries={data.activity} userId={profile.id} />
	</div>
</div>
