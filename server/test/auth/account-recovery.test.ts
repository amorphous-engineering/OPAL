import { describe, expect, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { apiToken, auditLog, passkeyCredential, session, user } from '../../src/db/schema/index.ts';
import { hashPassword } from '../../src/auth/tokens.ts';
import { adminSession, harness, makeUser, signIn } from './helpers.ts';

/** An admin, plus a person with a password, a session, an API token and a passkey. */
async function team() {
	const h = await harness();
	const admin = await adminSession(h);
	const bob = makeUser(h, { username: 'bob', passwordHash: await hashPassword('bobs-password-1') });
	const cookie = await signIn(h, 'bob', 'bobs-password-1');
	const { token } = await (await h.call('POST', '/auth/tokens', { name: 'agent' }, { cookie })).json();
	const ts = new Date().toISOString();
	h.db
		.insert(passkeyCredential)
		.values({ userId: bob.id, credentialId: Buffer.from('cred-1'), publicKey: Buffer.from('pk'), name: 'Laptop', createdAt: ts, updatedAt: ts })
		.run();
	const me = (t: string) => h.call('GET', '/auth/me', undefined, { authorization: `Bearer ${t}` });
	return { h, admin, bob, token, me };
}

describe('account recovery', () => {
	test('an admin password reset ends the API tokens and removes the passkeys of the account', async () => {
		const { h, admin, bob, token, me } = await team();
		expect((await me(token)).status).toBe(200);
		const res = await h.call('POST', `/users/${bob.id}/reset-password`, undefined, { cookie: admin });
		expect(res.status).toBe(200);
		expect((await me(token)).status).toBe(401);
		expect(h.db.select().from(passkeyCredential).where(eq(passkeyCredential.userId, bob.id)).all()).toHaveLength(0);
		const audited = h.db.select().from(auditLog).all();
		expect(audited.some((a) => a.entity === 'api_token' && a.action === 'update')).toBe(true);
		expect(audited.some((a) => a.entity === 'passkey_credential' && a.action === 'delete')).toBe(true);
	});

	test('deactivating a person ends their API tokens for good, and reactivating does not bring them back', async () => {
		const { h, admin, bob, token, me } = await team();
		expect((await h.call('PATCH', `/users/${bob.id}`, { isActive: false }, { cookie: admin })).status).toBe(200);
		expect(h.db.select().from(apiToken).where(eq(apiToken.userId, bob.id)).get()?.revokedAt).not.toBeNull();
		expect((await h.call('PATCH', `/users/${bob.id}`, { isActive: true }, { cookie: admin })).status).toBe(200);
		expect((await me(token)).status).toBe(401);
	});

	test('deactivating through the delete route also ends the API tokens', async () => {
		const { h, admin, bob, token, me } = await team();
		expect((await h.call('DELETE', `/users/${bob.id}`, undefined, { cookie: admin })).status).toBe(200);
		await h.call('PATCH', `/users/${bob.id}`, { isActive: true }, { cookie: admin });
		expect((await me(token)).status).toBe(401);
	});

	test('a reset leaves the tokens of other people working', async () => {
		const { h, admin, bob } = await team();
		const { token: adminToken } = await (await h.call('POST', '/auth/tokens', { name: 'admin-agent' }, { cookie: admin })).json();
		await h.call('POST', `/users/${bob.id}/reset-password`, undefined, { cookie: admin });
		expect((await h.call('GET', '/auth/me', undefined, { authorization: `Bearer ${adminToken}` })).status).toBe(200);
	});
});

describe('a password sign-in still being checked when the account changes', () => {
	/** Starts bob's sign-in, runs `change` while the password check is still going, then lets it finish. */
	async function signInDuring(change: (t: Awaited<ReturnType<typeof team>>) => unknown) {
		const t = await team();
		const verify = Bun.password.verify.bind(Bun.password);
		let started!: () => void;
		let finish!: () => void;
		const running = new Promise<void>((r) => (started = r));
		const held = new Promise<void>((r) => (finish = r));
		const spy = spyOn(Bun.password, 'verify').mockImplementation((async (password: string, hash: string) => {
			const ok = await verify(password, hash);
			started();
			await held;
			return ok;
		}) as never);
		try {
			const before = t.h.db.select().from(session).all().length;
			const login = t.h.call('POST', '/auth/login', { username: 'bob', password: 'bobs-password-1' });
			await running;
			await change(t);
			finish();
			return { status: (await login).status, made: t.h.db.select().from(session).all().length - before };
		} finally {
			finish();
			spy.mockRestore();
		}
	}

	test('gives no session after an admin reset the password', async () => {
		expect(await signInDuring(({ h, admin, bob }) => h.call('POST', `/users/${bob.id}/reset-password`, undefined, { cookie: admin }))).toEqual({
			status: 401,
			made: 0
		});
	});

	test('gives no session after the password changed or the account was deactivated', async () => {
		const passwordHash = await hashPassword('bobs-password-2');
		const set = (over: Partial<typeof user.$inferInsert>) =>
			signInDuring(({ h, bob }) => h.db.update(user).set(over).where(eq(user.id, bob.id)).run());
		expect(await set({ passwordHash })).toEqual({ status: 401, made: 0 });
		expect(await set({ isActive: false })).toEqual({ status: 401, made: 0 });
	});

	test('gives a session when nothing changed', async () => {
		expect(await signInDuring(() => undefined)).toEqual({ status: 200, made: 1 });
	});
});
