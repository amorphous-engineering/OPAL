import { describe, expect, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { hashPassword, loginThrottle, verifyPassword } from '../../src/auth/tokens.ts';
import { signPayload, verifyPayload } from '../../src/auth/signing.ts';
import { session, user } from '../../src/db/schema/index.ts';
import { adminSession, ADMIN, cookieOf, harness, type Harness, makeUser, signIn } from './helpers.ts';

async function twoUsers(h: Harness) {
	const admin = await adminSession(h);
	const bea = makeUser(h, { username: 'bea', passwordHash: await hashPassword('bea-password-1') });
	return { admin, bea, beaCookie: await signIn(h, 'bea', 'bea-password-1') };
}

describe('signed payloads', () => {
	test('a payload round trips and a tampered one fails', () => {
		const value = signPayload({ kind: 'x', uid: 7 });
		expect(verifyPayload(value)).toEqual({ kind: 'x', uid: 7 });
		expect(verifyPayload(value.slice(0, -1) + (value.endsWith('a') ? 'b' : 'a'))).toBeNull();
		expect(verifyPayload('garbage')).toBeNull();
		expect(verifyPayload(null)).toBeNull();
	});

	test('an expired payload fails', () => {
		expect(verifyPayload(signPayload({ kind: 'x' }, -1000))).toBeNull();
	});

	test('a payload from the Python release verifies (same wire format)', () => {
		// Made with legacy sign_payload and the secret test-secret-for-signing.
		const raw = JSON.stringify({ kind: 'account-claim', uid: 9, __exp: Date.now() / 1000 + 600 });
		const sig = new Bun.CryptoHasher('sha256', 'test-secret-for-signing').update(raw).digest('hex');
		const padded = Buffer.from(raw).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
		expect(verifyPayload(`${padded}.${sig}`)).toEqual({ kind: 'account-claim', uid: 9 });
	});
});

describe('claim links', () => {
	async function passwordless(h: Harness) {
		const admin = await adminSession(h);
		const u = makeUser(h, { username: 'oldtimer', passwordHash: null });
		return { admin, u };
	}

	test('only an admin issues a claim link', async () => {
		const h = await harness();
		const { u } = await passwordless(h);
		makeUser(h, { username: 'bea', passwordHash: await hashPassword('bea-password-1') });
		const bea = await signIn(h, 'bea', 'bea-password-1');
		expect((await h.call('POST', '/auth/claim-links', { userId: u.id }, { cookie: bea })).status).toBe(403);
		expect((await h.call('POST', '/auth/claim-links', { userId: u.id })).status).toBe(401);
		expect(h.db.select().from(user).where(eq(user.id, u.id)).get()!.passwordHash).toBeNull();
	});

	test('the owner sets a password once through the link', async () => {
		const h = await harness();
		const { admin, u } = await passwordless(h);
		const issued = await h.call('POST', '/auth/claim-links', { userId: u.id }, { cookie: admin });
		expect(issued.status).toBe(201);
		const { token, expiresAt } = await issued.json();
		expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(6 * 86_400_000);

		expect(await (await h.call('GET', `/auth/claim?token=${encodeURIComponent(token)}`)).json()).toEqual({ username: 'oldtimer' });
		const short = await h.call('POST', '/auth/claim', { token, password: 'short' });
		expect(short.status).toBe(422);
		const ok = await h.call('POST', '/auth/claim', { token, password: 'new-password-1' });
		expect(ok.status).toBe(200);
		expect(cookieOf(ok, 'opal_session')).toStartWith('opal_session=');
		const row = h.db.select().from(user).where(eq(user.id, u.id)).get()!;
		expect(await verifyPassword(row.passwordHash, 'new-password-1')).toBe(true);

		// A spent link cannot claim the now password-holding account again.
		expect((await h.call('GET', `/auth/claim?token=${encodeURIComponent(token)}`)).status).toBe(404);
		expect((await h.call('POST', '/auth/claim', { token, password: 'stolen-pass-1' })).status).toBe(404);
	});

	test('invalid, forged and wrong-kind links look the same', async () => {
		const h = await harness();
		const { u } = await passwordless(h);
		const wrongKind = signPayload({ kind: 'something-else', uid: u.id });
		const missing = signPayload({ kind: 'account-claim', uid: 9999 });
		const messages = new Set<string>();
		for (const token of ['nonsense', wrongKind, missing]) {
			const res = await h.call('GET', `/auth/claim?token=${encodeURIComponent(token)}`);
			expect(res.status).toBe(404);
			messages.add((await res.json()).message);
		}
		expect(messages.size).toBe(1);
	});

	test('an expired link is refused', async () => {
		const h = await harness();
		const { u } = await passwordless(h);
		const token = signPayload({ kind: 'account-claim', uid: u.id }, -1000);
		expect((await h.call('GET', `/auth/claim?token=${encodeURIComponent(token)}`)).status).toBe(404);
	});

	test('a claim link names one account instance, not a reusable user id', async () => {
		const h = await harness();
		const { u } = await passwordless(h);
		const url = (t: string) => `/auth/claim?token=${encodeURIComponent(t)}`;
		const other = signPayload({ kind: 'account-claim', uid: u.id, born: '2001-01-01T00:00:00.000Z', rev: u.updatedAt }, 60_000);
		expect((await h.call('GET', url(other))).status).toBe(404);
		const bare = signPayload({ kind: 'account-claim', uid: u.id }, 60_000);
		expect((await h.call('GET', url(bare))).status).toBe(404);
	});

	test('a claim link dies when the password is reset', async () => {
		const h = await harness();
		const { admin, u } = await passwordless(h);
		const { token } = await (await h.call('POST', '/auth/claim-links', { userId: u.id }, { cookie: admin })).json();
		await Bun.sleep(5);
		// Give the account a password, then reset it: it is passwordless again, with a new state.
		h.db.update(user).set({ passwordHash: await hashPassword('some-password-1') }).where(eq(user.id, u.id)).run();
		expect((await h.call('POST', `/users/${u.id}/reset-password`, {}, { cookie: admin })).status).toBe(200);
		expect(h.db.select().from(user).where(eq(user.id, u.id)).get()!.passwordHash).toBeNull();
		expect((await h.call('GET', `/auth/claim?token=${encodeURIComponent(token)}`)).status).toBe(404);
		const fresh = await (await h.call('POST', '/auth/claim-links', { userId: u.id }, { cookie: admin })).json();
		expect((await h.call('GET', `/auth/claim?token=${encodeURIComponent(fresh.token)}`)).status).toBe(200);
	});

	test('a link for a deactivated account is refused', async () => {
		const h = await harness();
		const { admin, u } = await passwordless(h);
		const { token } = await (await h.call('POST', '/auth/claim-links', { userId: u.id }, { cookie: admin })).json();
		h.db.update(user).set({ isActive: false }).where(eq(user.id, u.id)).run();
		expect((await h.call('GET', `/auth/claim?token=${encodeURIComponent(token)}`)).status).toBe(404);
	});

	test('no link is issued for an account that has a password', async () => {
		const h = await harness();
		const admin = await adminSession(h);
		const bea = makeUser(h, { username: 'bea', passwordHash: await hashPassword('bea-password-1') });
		const res = await h.call('POST', '/auth/claim-links', { userId: bea.id }, { cookie: admin });
		expect(res.status).toBe(400);
		expect((await res.json()).message).toContain('already has a password');
		expect((await h.call('POST', '/auth/claim-links', { userId: 999 }, { cookie: admin })).status).toBe(404);
	});

	test('a passwordless account is not a claim oracle at the login form', async () => {
		const h = await harness();
		const { u } = await passwordless(h);
		const res = await h.call('POST', '/auth/login', { username: 'oldtimer', password: 'x' });
		expect(res.status).toBe(401);
		expect((await res.json()).message).toBe('Invalid username or password');
		expect(h.db.select().from(user).where(eq(user.id, u.id)).get()!.passwordHash).toBeNull();
	});

	test('a claim link is single use under audit without leaking the hash', async () => {
		const h = await harness();
		const { admin, u } = await passwordless(h);
		const { token } = await (await h.call('POST', '/auth/claim-links', { userId: u.id }, { cookie: admin })).json();
		await h.call('POST', '/auth/claim', { token, password: 'new-password-1' });
		const { auditLog } = await import('../../src/db/schema/index.ts');
		const text = JSON.stringify(h.db.select().from(auditLog).all());
		expect(text).not.toContain('$argon2');
	});
});

describe('password change', () => {
	test('it ends the other sessions and keeps the current one', async () => {
		const h = await harness();
		const first = await adminSession(h);
		const second = await signIn(h, 'abby', ADMIN.password);
		const res = await h.call(
			'POST',
			'/auth/password',
			{ currentPassword: ADMIN.password, newPassword: 'brand-new-password-1' },
			{ cookie: first }
		);
		expect(res.status).toBe(200);
		expect((await res.json()).otherSessionsRevoked).toBe(1);
		expect((await h.call('GET', '/auth/me', undefined, { cookie: second })).status).toBe(401);
		expect((await h.call('GET', '/auth/me', undefined, { cookie: first })).status).toBe(200);
		expect(await signIn(h, 'abby', 'brand-new-password-1')).toStartWith('opal_session=');
	});

	test('it needs the current password', async () => {
		const h = await harness();
		const cookie = await adminSession(h);
		const wrong = await h.call('POST', '/auth/password', { currentPassword: 'wrong', newPassword: 'brand-new-password-1' }, { cookie });
		expect(wrong.status).toBe(403);
		const missing = await h.call('POST', '/auth/password', { newPassword: 'brand-new-password-1' }, { cookie });
		expect(missing.status).toBe(403);
	});

	test('it takes 10 wrong current passwords in 5 minutes, then refuses the right one too', async () => {
		const h = await harness();
		await adminSession(h);
		const bob = makeUser(h, { username: 'bob', passwordHash: await hashPassword('bobs-password-1') });
		const [one, two] = [await signIn(h, 'bob', 'bobs-password-1'), await signIn(h, 'bob', 'bobs-password-1')];
		loginThrottle.reset(`change:${bob.id}`);
		const change = (currentPassword: string, cookie: string) =>
			h.call('POST', '/auth/password', { currentPassword, newPassword: 'brand-new-password-1' }, { cookie });
		try {
			// Sent at once and from two sessions: neither gives more tries.
			const tries = await Promise.all(Array.from({ length: 14 }, (_, i) => change(`wrong-${i}`, i % 2 ? one : two)));
			expect(tries.filter((r) => r.status === 403)).toHaveLength(10);
			expect(tries.filter((r) => r.status === 429)).toHaveLength(4);
			const right = await change('bobs-password-1', one);
			expect(right.status).toBe(429);
			expect((await right.json()).message).toStartWith('Too many failed attempts. Try again in');
			loginThrottle.reset(`change:${bob.id}`);
			expect((await change('bobs-password-1', one)).status).toBe(200);
		} finally {
			loginThrottle.reset(`change:${bob.id}`);
		}
	});

	test('checking the current password does not hold up the writes of other people', async () => {
		const h = await harness();
		const admin = await adminSession(h);
		makeUser(h, { username: 'bob', passwordHash: await hashPassword('bobs-password-1') });
		const cookie = await signIn(h, 'bob', 'bobs-password-1');
		let finish!: () => void;
		const held = new Promise<void>((r) => (finish = r));
		const spy = spyOn(Bun.password, 'verify').mockImplementation((async () => {
			await held;
			return true;
		}) as never);
		try {
			const changing = h.call('POST', '/auth/password', { currentPassword: 'bobs-password-1', newPassword: 'brand-new-password-1' }, { cookie });
			const write = h.call('POST', '/auth/tokens', { name: 'other' }, { cookie: admin });
			expect(await Promise.race([write.then((r) => r.status), Bun.sleep(3000).then(() => 'waiting')])).toBe(201);
			finish();
			expect((await changing).status).toBe(200);
		} finally {
			finish();
			spy.mockRestore();
		}
	});

	test('of two changes sent at once, one wins and the other needs the new password', async () => {
		const h = await harness();
		const cookie = await adminSession(h);
		const both = await Promise.all(
			['brand-new-password-1', 'brand-new-password-2'].map((newPassword) =>
				h.call('POST', '/auth/password', { currentPassword: ADMIN.password, newPassword }, { cookie })
			)
		);
		expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
	});

	test('the new password must be strong enough', async () => {
		const h = await harness();
		const cookie = await adminSession(h);
		const res = await h.call('POST', '/auth/password', { currentPassword: ADMIN.password, newPassword: 'short' }, { cookie });
		expect(res.status).toBe(422);
		expect(Object.keys((await res.json()).fields)).toEqual(['newPassword']);
	});

	test('a common password is refused, whatever its case', async () => {
		const h = await harness();
		const cookie = await adminSession(h);
		for (const newPassword of ['1234567890', 'QwertyUiop', 'PASSWORD123']) {
			const res = await h.call('POST', '/auth/password', { currentPassword: ADMIN.password, newPassword }, { cookie });
			expect(res.status).toBe(422);
			expect((await res.json()).fields.newPassword).toBe('That password is too common. Choose another.');
		}
		expect(await signIn(h, 'abby', ADMIN.password)).toStartWith('opal_session=');
	});

	test('an account that already has a common password can still sign in and change it', async () => {
		const h = await harness();
		await adminSession(h);
		makeUser(h, { username: 'older', passwordHash: await hashPassword('1234567890') });
		const cookie = await signIn(h, 'older', '1234567890');
		const res = await h.call('POST', '/auth/password', { currentPassword: '1234567890', newPassword: 'brand-new-password-1' }, { cookie });
		expect(res.status).toBe(200);
	});

	test('setup and an administrator creating a person refuse a common password too', async () => {
		const h = await harness();
		const setup = await h.call('POST', '/auth/setup', { username: 'first', name: 'First', password: '1234567890' });
		expect(setup.status).toBe(422);
		expect((await setup.json()).fields.password).toBe('That password is too common. Choose another.');
		const cookie = await adminSession(h);
		const created = await h.call('POST', '/users', { name: 'New Person', password: '1234567890' }, { cookie });
		expect(created.status).toBe(400);
		expect((await created.json()).error).toBe('weak_password');
	});

	test('an account with no password sets its first one without a current password', async () => {
		const h = await harness();
		await adminSession(h);
		const sso = makeUser(h, { username: 'sso', passwordHash: null });
		const { mintSession } = await import('../../src/services/auth/sessions.ts');
		const raw = mintSession(h.ctx, sso, 'oidc');
		const cookie = `opal_session=${raw}`;
		const res = await h.call('POST', '/auth/password', { newPassword: 'first-password-1' }, { cookie });
		expect(res.status).toBe(200);
		expect(await signIn(h, 'sso', 'first-password-1')).toStartWith('opal_session=');
	});

	test("changing your own password keeps your API tokens: agents must not break on a routine change", async () => {
		const h = await harness();
		const cookie = await adminSession(h);
		const { token } = await (await h.call('POST', '/auth/tokens', { name: 'agent' }, { cookie })).json();
		const res = await h.call('POST', '/auth/password', { currentPassword: ADMIN.password, newPassword: 'brand-new-password-1' }, { cookie });
		expect(res.status).toBe(200);
		expect((await h.call('GET', '/auth/me', undefined, { authorization: `Bearer ${token}` })).status).toBe(200);
	});

	test('an API token cannot change a password', async () => {
		const h = await harness();
		const cookie = await adminSession(h);
		const { token } = await (await h.call('POST', '/auth/tokens', { name: 'ci' }, { cookie })).json();
		const res = await h.call(
			'POST',
			'/auth/password',
			{ currentPassword: ADMIN.password, newPassword: 'brand-new-password-1' },
			{ authorization: `Bearer ${token}` }
		);
		expect(res.status).toBe(403);
	});
});

describe('sessions', () => {
	test('a user lists their live sessions and sees which one is current', async () => {
		const h = await harness();
		const first = await adminSession(h);
		await signIn(h, 'abby', ADMIN.password);
		const list = (await (await h.call('GET', '/auth/sessions', undefined, { cookie: first })).json()).items;
		expect(list).toHaveLength(2);
		expect(list.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
		expect(list[0]).toHaveProperty('method', 'password');
	});

	test('revoked and expired sessions are not listed', async () => {
		const h = await harness();
		const first = await adminSession(h);
		await signIn(h, 'abby', ADMIN.password);
		await signIn(h, 'abby', ADMIN.password);
		const rows = h.db.select().from(session).all();
		h.db.update(session).set({ revokedAt: new Date().toISOString() }).where(eq(session.id, rows[1]!.id)).run();
		h.db.update(session).set({ expiresAt: new Date(Date.now() - 1000).toISOString() }).where(eq(session.id, rows[2]!.id)).run();
		const list = (await (await h.call('GET', '/auth/sessions', undefined, { cookie: first })).json()).items;
		expect(list).toHaveLength(1);
	});

	test('a user ends one of their own sessions, not another user\'s', async () => {
		const h = await harness();
		const { admin, beaCookie } = await twoUsers(h);
		const mine = (await (await h.call('GET', '/auth/sessions', undefined, { cookie: beaCookie })).json()).items[0].id;
		const adminSessionId = h.db.select().from(session).where(eq(session.userId, 1)).get()!.id;
		expect((await h.call('DELETE', `/auth/sessions/${adminSessionId}`, undefined, { cookie: beaCookie })).status).toBe(404);
		expect((await h.call('DELETE', `/auth/sessions/${mine}`, undefined, { cookie: beaCookie })).status).toBe(200);
		expect((await h.call('GET', '/auth/me', undefined, { cookie: beaCookie })).status).toBe(401);
		expect((await h.call('GET', '/auth/me', undefined, { cookie: admin })).status).toBe(200);
	});

	test('sign out others ends every session except the current one', async () => {
		const h = await harness();
		const first = await adminSession(h);
		const second = await signIn(h, 'abby', ADMIN.password);
		const third = await signIn(h, 'abby', ADMIN.password);
		const res = await h.call('POST', '/auth/sessions/revoke-others', {}, { cookie: first });
		expect(await res.json()).toEqual({ ok: true, revoked: 2 });
		expect((await h.call('GET', '/auth/me', undefined, { cookie: first })).status).toBe(200);
		expect((await h.call('GET', '/auth/me', undefined, { cookie: second })).status).toBe(401);
		expect((await h.call('GET', '/auth/me', undefined, { cookie: third })).status).toBe(401);
	});

	test('sessions of other users are untouched by sign out others', async () => {
		const h = await harness();
		const { admin, beaCookie } = await twoUsers(h);
		await h.call('POST', '/auth/sessions/revoke-others', {}, { cookie: admin });
		expect((await h.call('GET', '/auth/me', undefined, { cookie: beaCookie })).status).toBe(200);
	});

	test('session routes need a signed-in user', async () => {
		const h = await harness();
		expect((await h.call('GET', '/auth/sessions')).status).toBe(401);
		expect((await h.call('POST', '/auth/sessions/revoke-others', {})).status).toBe(401);
	});
});
