import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, migrate, type Db } from '@app/core';

// wallet.ts runs on the server only. Its database is an embedded Postgres with the real migrations,
// and every test that would reach the network answers from a stand-in for fetch instead.
let db: Db;
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ cacheLife: () => {} }));
vi.mock('../src/lib/visibility', () => ({ shown: () => 'true' }));
vi.mock('../src/lib/db', () => ({
  getDb: async () => db,
  query: async (text: string, params?: unknown[]) => (await db.query(text, params)).rows,
}));

const { fungibleBalances, isStable, isWalletName, MAX_WALLETS, MIN_LIQUIDITY_USD, repriced, resolveWalletName, saveWallet, trustedPrice } = await import('../src/lib/wallet');
type Token = import('../src/lib/wallet').Token;

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../supabase/migrations');
const A = '11111111-1111-4111-8111-111111111111';
const SOL = 'Fw1ETanDZafof7xEULsnq9UY6o71Tpds89tNwPkWLb1v';
const EVM = '0xd8da6bf26964af9d7eed9e03e53415d37aa96045';

afterEach(() => vi.unstubAllGlobals());

describe('trustedPrice', () => {
  const unlisted = { coingeckoId: null, priceUsd: 2 };

  it('prices a token CoinGecko does not list only when its pools hold real money', () => {
    expect(trustedPrice({ ...unlisted, liquidityUsd: MIN_LIQUIDITY_USD }, null)).toBe(2);
    expect(trustedPrice({ ...unlisted, liquidityUsd: MIN_LIQUIDITY_USD - 1 }, null)).toBeNull();
    expect(trustedPrice({ ...unlisted, liquidityUsd: null }, null)).toBeNull();
    // A market price cannot stand in: there is no coin to take it from.
    expect(trustedPrice({ ...unlisted, liquidityUsd: 0 }, 5)).toBeNull();
  });

  it('prices a listed coin whatever its pools hold, from the pool or else the market', () => {
    expect(trustedPrice({ coingeckoId: 'jupiter-exchange-solana', priceUsd: 0.2, liquidityUsd: 50 }, 0.21)).toBe(0.2);
    expect(trustedPrice({ coingeckoId: 'jupiter-exchange-solana', priceUsd: null, liquidityUsd: null }, 0.21)).toBe(0.21);
  });

  it('has no price for a token nothing is known about', () => {
    expect(trustedPrice(undefined, 3)).toBeNull();
  });
});

describe('isStable', () => {
  it('goes by the coin, never by what a token calls itself', () => {
    for (const id of ['usd-coin', 'tether', 'dai', 'paypal-usd', 'first-digital-usd', 'ethena-usde', 'usds', 'true-usd', 'pax-dollar']) expect(isStable(id)).toBe(true);
    expect(isStable('solana')).toBe(false);
    expect(isStable('USDC')).toBe(false);
    expect(isStable(null)).toBe(false);
    expect(isStable(undefined)).toBe(false);
  });
});

describe('fungibleBalances', () => {
  const account = (mint: string, uiAmount: number | null, decimals: number) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { uiAmount, decimals } } } } } });

  it('adds up a mint across accounts and programs, leaving out NFTs and empty accounts', () => {
    const held = fungibleBalances([
      { value: [account('usdc', 10, 6), account('nft', 1, 0), account('closed', 0, 6), account('unknown', null, 9)] },
      { value: [account('usdc', 2.5, 6), account('jup', 7, 6)] },
    ]);
    expect([...held]).toEqual([
      ['usdc', 12.5],
      ['jup', 7],
    ]);
  });
});

describe('repriced', () => {
  const token: Token = { mint: 'ethereum:native', symbol: 'ETH', name: 'Ethereum', image: null, amount: 2, priceUsd: 3000, valueUsd: 6000, chain: 'ethereum', coingeckoId: 'ethereum', change24h: 1, stable: false };

  it('takes the live price and change, and works the value out again', () => {
    expect(repriced(token, { current_price: 3100, price_change_percentage_24h: -2 })).toMatchObject({ priceUsd: 3100, valueUsd: 6200, change24h: -2 });
  });

  it('keeps what the token had when the live answer is missing or empty', () => {
    expect(repriced(token, undefined)).toEqual(token);
    expect(repriced(token, { current_price: null, price_change_percentage_24h: null })).toEqual(token);
  });
});

describe('isWalletName', () => {
  it('takes plain .eth and .sol names, whatever the case', () => {
    for (const name of ['vitalik.eth', 'Vitalik.ETH', 'bonfida.sol', 'pay.some-name.eth', 'a_b.sol', '123.eth']) expect(isWalletName(name)).toBe(true);
  });

  it('turns away addresses, other endings and anything that is not a plain name', () => {
    for (const name of [SOL, EVM, 'vitalik', '.eth', 'eth', 'vitalik.xyz', 'vitalik.eth.', 'vita lik.eth', 'vitalik.eth/../x', 'vitalik..eth', 'ví.eth', `${'a'.repeat(64)}.eth`, `${'a.'.repeat(49)}eth`, '']) {
      expect(isWalletName(name)).toBe(false);
    }
  });
});

describe('resolveWalletName', () => {
  const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
  const ensResult = (address: string) => ({ jsonrpc: '2.0', id: 1, result: `0x${'40'.padStart(64, '0')}${'0'.repeat(64)}${'20'.padStart(64, '0')}${address.padStart(64, '0')}` });

  it('never asks about something that is not a name', async () => {
    const fetch = answer({ s: 'ok', result: SOL });
    vi.stubGlobal('fetch', fetch);
    expect(await resolveWalletName(SOL)).toBeNull();
    expect(await resolveWalletName('evil.sol/../../x')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gives the address of a .sol name, and remembers it', async () => {
    const fetch = answer({ s: 'ok', result: SOL });
    vi.stubGlobal('fetch', fetch);
    expect(await resolveWalletName('Remembered.sol')).toBe(SOL);
    expect(await resolveWalletName('remembered.sol')).toBe(SOL);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('believes a .sol answer only when it is a Solana address', async () => {
    for (const [i, body] of [{ s: 'ok', result: EVM }, { s: 'ok', result: 'https://evil.example' }, { s: 'ok', result: { address: SOL } }, { s: 'error', result: 'Domain not found' }, null].entries()) {
      vi.stubGlobal('fetch', answer(body));
      expect(await resolveWalletName(`odd-${i}.sol`)).toBeNull();
    }
    vi.stubGlobal('fetch', answer({ s: 'ok', result: SOL }, 500));
    expect(await resolveWalletName('odd-status.sol')).toBeNull();
  });

  it('gives the address of a .eth name read from Ethereum', async () => {
    vi.stubGlobal('fetch', answer(ensResult(EVM.slice(2))));
    expect(await resolveWalletName('some-name.eth')).toBe(EVM);
  });

  it('finds nothing when a .eth name points nowhere or the node refuses', async () => {
    vi.stubGlobal('fetch', answer(ensResult('0')));
    expect(await resolveWalletName('nowhere.eth')).toBeNull();
    vi.stubGlobal('fetch', answer({ jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted' } }));
    expect(await resolveWalletName('reverts.eth')).toBeNull();
  });

  it('asks again about a name that was not found, or when the lookup fails', async () => {
    vi.stubGlobal('fetch', answer({ s: 'error', result: 'Domain not found' }));
    expect(await resolveWalletName('later.sol')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('timed out'))));
    expect(await resolveWalletName('later.sol')).toBeNull();
    vi.stubGlobal('fetch', answer({ s: 'ok', result: SOL }));
    expect(await resolveWalletName('later.sol')).toBe(SOL);
  });
});

describe('saveWallet', () => {
  const address = (i: number) => `0x${String(i).padStart(40, '0')}`;
  const saved = async (owner: string | null) => (await db.query<{ address: string; is_primary: boolean }>(`select address, is_primary from wallets where user_id is not distinct from $1 order by created_at, address`, [owner])).rows;

  beforeEach(async () => {
    db = await createDb('pglite://memory');
    await migrate(db, MIGRATIONS);
    await db.query(`insert into auth.users (id) values ($1)`, [A]);
  });

  it('remembers a wallet and makes the latest one primary', async () => {
    expect(await saveWallet(A, 'solana', SOL)).toBe(true);
    expect(await saveWallet(A, 'ethereum', EVM)).toBe(true);
    expect(await saved(A)).toEqual(expect.arrayContaining([{ address: SOL, is_primary: false }, { address: EVM, is_primary: true }]));
  });

  it('keeps one row for a wallet added again, in any case, and makes it primary', async () => {
    await saveWallet(A, 'ethereum', EVM);
    await saveWallet(A, 'solana', SOL);
    expect(await saveWallet(A, 'ethereum', EVM.toUpperCase().replace('0X', '0x'))).toBe(true);
    const rows = await saved(A);
    expect(rows).toHaveLength(2);
    expect(rows.find((w) => w.is_primary)?.address).toBe(EVM);
  });

  it('refuses a new wallet past the limit, but still takes one already saved', async () => {
    for (let i = 0; i < MAX_WALLETS; i++) expect(await saveWallet(A, 'ethereum', address(i))).toBe(true);
    expect(await saveWallet(A, 'solana', SOL)).toBe(false);
    const rows = await saved(A);
    expect(rows).toHaveLength(MAX_WALLETS);
    // Refusing changed nothing: the last wallet added is still the primary one.
    expect(rows.find((w) => w.is_primary)?.address).toBe(address(MAX_WALLETS - 1));

    expect(await saveWallet(A, 'ethereum', address(0))).toBe(true);
    expect((await saved(A)).find((w) => w.is_primary)?.address).toBe(address(0));
  });

  it('holds the limit when several adds arrive together', async () => {
    const results = await Promise.all(Array.from({ length: MAX_WALLETS + 4 }, (_, i) => saveWallet(A, 'ethereum', address(i))));
    expect(results.filter(Boolean)).toHaveLength(MAX_WALLETS);
    const rows = await saved(A);
    expect(rows).toHaveLength(MAX_WALLETS);
    expect(rows.filter((w) => w.is_primary)).toHaveLength(1);
  });

  it('counts the local owner and each account separately', async () => {
    for (let i = 0; i < MAX_WALLETS; i++) await saveWallet(null, 'ethereum', address(i));
    expect(await saveWallet(null, 'solana', SOL)).toBe(false);
    expect(await saveWallet(A, 'solana', SOL)).toBe(true);
    expect(await saved(null)).toHaveLength(MAX_WALLETS);
  });
});
