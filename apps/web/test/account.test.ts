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

const { ensureProfile, readHome, saveHome, signInWallet, deleteAccount, userWallets } = await import('../src/lib/account');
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
