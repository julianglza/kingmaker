import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, migrate, type Db } from '@app/core';

// account.ts runs on the server only and reads through the app's pool; here both point at an
// embedded Postgres with the real migrations.
let db: Db;
vi.mock('server-only', () => ({}));
vi.mock('../src/lib/db', () => ({
  getDb: async () => db,
  query: async (text: string, params?: unknown[]) => (await db.query(text, params)).rows,
}));

const { ensureProfile, readHome, saveHome, signInWallet, deleteAccount, userWallets, updateProfile, handleTaken, inviteFromWaitlist, setAccess } = await import('../src/lib/account');
const { randomName } = await import('../src/lib/identity');

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../supabase/migrations');

async function user(id: string, email: string | null = null) {
  await db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
}

/** A wallet sign-in as Supabase records it: an identity the person cannot edit. */
async function walletIdentity(id: string, address: string, chain = 'solana') {
  await db.query(`insert into auth.identities (user_id, provider, provider_id, identity_data) values ($1, 'web3', $2, $3::jsonb)`, [
    id,
    `web3:${chain}:${address}`,
    JSON.stringify({ custom_claims: { address, chain } }),
  ]);
}

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SOL = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const EVM = '0x52908400098527886E0F7030069857D2E4169EE7';

beforeEach(async () => {
  db = await createDb('pglite://memory');
  await migrate(db, MIGRATIONS);
  delete process.env.SIGNUP_MODE;
});

describe('signInWallet', () => {
  it('reads the address and chain however Supabase stores them', () => {
    expect(signInWallet({ sub: A, user_metadata: { custom_claims: { address: SOL, chain: 'solana' } } })).toEqual({ chain: 'solana', address: SOL });
    expect(signInWallet({ sub: A, user_metadata: { sub: `web3:solana:${SOL}` } })).toEqual({ chain: 'solana', address: SOL });
    expect(signInWallet({ sub: A, user_metadata: { sub: `web3:ethereum:${EVM}` } })).toEqual({ chain: 'ethereum', address: EVM });
    expect(signInWallet({ sub: A, user_metadata: { full_name: 'Ana' } })).toBeNull();
  });
});

describe('ensureProfile', () => {
  it('makes the first account the admin and hands it what the install kept before sign-in', async () => {
    await db.query(`insert into app_settings (key, value) values ('home2', '{"layout":[{"i":"feed","x":0,"y":0,"w":6,"h":20}],"config":{}}')`);
    await db.query(`insert into wallets (network, address) values ('solana', $1)`, [SOL]);
    await db.query(`insert into alerts (kind, rule) values ('new_call', '{}')`);
    await user(A, 'ana@example.com');

    const p = await ensureProfile({ sub: A, email: 'ana@example.com', user_metadata: { full_name: 'Ana Lima', avatar_url: 'https://x/a.png' } });
    expect(p).toMatchObject({ role: 'admin', access: 'active', displayName: 'Ana Lima', avatarUrl: 'https://x/a.png', onboardedAt: null });

    const home = await readHome(A, false);
    expect(home?.layout[0]?.i).toBe('feed');
    expect((await db.query(`select count(*)::int as n from alerts where user_id = $1`, [A])).rows[0]).toEqual({ n: 1 });
    expect(await userWallets(A)).toMatchObject([{ address: SOL, is_primary: true, verified: false }]);
    expect((await db.query(`select count(*)::int as n from wallets where user_id is null`)).rows[0]).toEqual({ n: 0 });
  });

  it('puts later accounts on the waitlist unless sign-up is open, and gives them nothing of the admin', async () => {
    await user(A);
    await ensureProfile({ sub: A });
    await saveHome(A, { layout: [], config: { watchlist: { ids: 'x' } } } as never);

    await user(B);
    await walletIdentity(B, SOL);
    const waiting = await ensureProfile({ sub: B });
    expect(waiting).toMatchObject({ role: 'member', access: 'waitlist', displayName: randomName(SOL).name, seed: SOL });
    expect(waiting.displayName).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    expect(await readHome(B, false)).toBeNull();
    expect(await userWallets(B)).toMatchObject([{ network: 'solana', address: SOL, verified: true, is_primary: true }]);

    const C = '33333333-3333-4333-8333-333333333333';
    process.env.SIGNUP_MODE = 'open';
    await user(C);
    expect(await ensureProfile({ sub: C })).toMatchObject({ role: 'member', access: 'active' });
  });

  it('never takes a wallet from metadata the person can edit: only a recorded wallet sign-in is proven', async () => {
    await user(A);
    await ensureProfile({ sub: A });
    await user(B);
    const claimed = await ensureProfile({ sub: B, user_metadata: { custom_claims: { address: SOL, chain: 'solana' }, address: SOL, sub: `web3:solana:${SOL}` } });
    expect(claimed.seed).toBe(B);
    expect(await userWallets(B)).toEqual([]);
  });

  it('keeps only an https picture and a short name from what the sign-in provider sends', async () => {
    await user(A);
    const p = await ensureProfile({ sub: A, user_metadata: { full_name: 'N'.repeat(200), avatar_url: 'javascript:alert(1)' } });
    expect(p.displayName).toHaveLength(40);
    expect(p.avatarUrl).toBeNull();
  });

  it('is idempotent: a second visit returns the same profile', async () => {
    await user(A);
    const first = await ensureProfile({ sub: A, user_metadata: { name: 'Ana' } });
    const again = await ensureProfile({ sub: A, user_metadata: { name: 'Someone else' } });
    expect(again).toEqual(first);
    expect((await db.query(`select count(*)::int as n from profiles`)).rows[0]).toEqual({ n: 1 });
  });
});

describe('deleteAccount', () => {
  it('removes the account and everything saved with it, but always keeps the only admin', async () => {
    await user(A);
    await ensureProfile({ sub: A });
    await user(B);
    await walletIdentity(B, SOL);
    await ensureProfile({ sub: B });

    expect(await deleteAccount(A)).toMatchObject({ ok: false });
    expect(await deleteAccount(B)).toEqual({ ok: true });
    expect((await db.query(`select count(*)::int as n from wallets where user_id = $1`, [B])).rows[0]).toEqual({ n: 0 });
    expect((await db.query(`select count(*)::int as n from profiles`)).rows[0]).toEqual({ n: 1 });
    // The only admin stays even when alone: with none left, the next sign-up would become the admin.
    expect(await deleteAccount(A)).toMatchObject({ ok: false });
    expect((await db.query(`select count(*)::int as n from profiles where role = 'admin'`)).rows[0]).toEqual({ n: 1 });
  });
});

describe('the waitlist', () => {
  it('lets an invited address straight in, and an account already waiting once it is invited', async () => {
    await user(A, 'ana@example.com');
    await ensureProfile({ sub: A, email: 'ana@example.com' });
    await db.query(`insert into waitlist (email, invited_at) values ('Bea@Example.com', now()), ('cy@example.com', null)`);

    await user(B, 'bea@example.com');
    expect(await ensureProfile({ sub: B, email: 'bea@example.com' })).toMatchObject({ role: 'member', access: 'active' });

    const C = '33333333-3333-4333-8333-333333333333';
    await user(C, 'cy@example.com');
    expect((await ensureProfile({ sub: C, email: 'cy@example.com' })).access).toBe('waitlist');
    const { rows } = await db.query<{ id: string }>(`select id::text as id from waitlist where email = 'cy@example.com'`);
    await inviteFromWaitlist(rows[0]!.id);
    expect((await ensureProfile({ sub: C, email: 'cy@example.com' })).access).toBe('active');
  });

  it('never takes the admin off: access changes only apply to members', async () => {
    await user(A);
    await ensureProfile({ sub: A });
    await setAccess(A, 'waitlist');
    expect((await ensureProfile({ sub: A })).access).toBe('active');
  });
});

describe('the invite link', () => {
  const C = '33333333-3333-4333-8333-333333333333';
  const D = '44444444-4444-4444-8444-444444444444';

  it('lets a new account in and marks it, up to the limit', async () => {
    process.env.INVITE_MAX_ACCOUNTS = '1';
    for (const id of [A, B, C]) await user(id);
    await ensureProfile({ sub: A });
    expect(await ensureProfile({ sub: B }, true)).toMatchObject({ role: 'member', access: 'active' });
    // The link is full: the next one waits like anyone else.
    expect((await ensureProfile({ sub: C }, true)).access).toBe('waitlist');
    const { rows } = await db.query<{ user_id: string; invited_via: string | null }>(`select user_id, invited_via from profiles order by created_at`);
    expect(rows.map((r) => r.invited_via)).toEqual([null, 'link', null]);
    delete process.env.INVITE_MAX_ACCOUNTS;
  });

  it('lets in an account that was already waiting, once', async () => {
    for (const id of [A, B, D]) await user(id);
    await ensureProfile({ sub: A });
    expect((await ensureProfile({ sub: B })).access).toBe('waitlist');
    expect((await ensureProfile({ sub: B }, true)).access).toBe('active');
    // Moved back by the admin, it stays on the waitlist however often the link is used.
    await setAccess(B, 'waitlist');
    expect((await ensureProfile({ sub: B }, true)).access).toBe('waitlist');
    // Without the link nothing changes.
    expect((await ensureProfile({ sub: D })).access).toBe('waitlist');
  });

  it('does not count the admin or an open sign-up against the link', async () => {
    for (const id of [A, B]) await user(id);
    expect((await ensureProfile({ sub: A }, true)).role).toBe('admin');
    process.env.SIGNUP_MODE = 'open';
    await ensureProfile({ sub: B }, true);
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from profiles where invited_via = 'link'`);
    expect(rows[0]!.n).toBe(0);
  });
});

describe('updateProfile', () => {
  it('finishes the first-visit step once and keeps handles unique whatever their case', async () => {
    await user(A);
    await user(B);
    await ensureProfile({ sub: A });
    await ensureProfile({ sub: B });

    await updateProfile(A, { displayName: 'Ana', handle: 'ana', onboard: true });
    const first = await ensureProfile({ sub: A });
    expect(first).toMatchObject({ displayName: 'Ana', handle: 'ana' });
    expect(first.onboardedAt).not.toBeNull();
    await updateProfile(A, { displayName: 'Ana Lima' });
    expect((await ensureProfile({ sub: A })).onboardedAt).toBe(first.onboardedAt);

    expect(await handleTaken('ANA', B)).toBe(true);
    expect(await handleTaken('ana', A)).toBe(false);
    await expect(updateProfile(B, { handle: 'Ana' })).rejects.toThrow();
  });
});

describe('a session that outlives its account', () => {
  it('fails to make a profile with a foreign-key error, which the viewer reads as signed out', async () => {
    await user(A);
    await ensureProfile({ sub: A });
    await user(B);
    await ensureProfile({ sub: B });
    expect(await deleteAccount(B)).toEqual({ ok: true });
    await expect(ensureProfile({ sub: B })).rejects.toMatchObject({ code: '23503' });
  });
});
