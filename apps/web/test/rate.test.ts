import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { accountKey, tooMany, tooManyFor } = await import('../src/lib/rate');

const from = (ip: string) => new Request('https://app.example/api/x', { headers: { 'x-forwarded-for': ip } });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('tooManyFor', () => {
  it('lets a key through up to the limit, then refuses until the window ends', async () => {
    for (let i = 0; i < 3; i++) expect(tooManyFor('ana', 't1', 3)).toBeNull();
    const refused = tooManyFor('ana', 't1', 3);
    expect(refused?.status).toBe(429);
    expect(refused?.headers.get('retry-after')).toBe('60');
    expect(await refused?.json()).toEqual({ error: 'Too many requests. Wait a moment and try again.' });

    vi.advanceTimersByTime(60_001);
    expect(tooManyFor('ana', 't1', 3)).toBeNull();
  });

  it('counts each key and each bucket on its own', () => {
    expect(tooManyFor('ana', 't2', 1)).toBeNull();
    expect(tooManyFor('ana', 't2', 1)?.status).toBe(429);
    expect(tooManyFor('ben', 't2', 1)).toBeNull();
    expect(tooManyFor('ana', 't2-other', 1)).toBeNull();
  });

  it('counts an account across addresses, where the per-address brake would not', () => {
    for (const ip of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) expect(tooMany(from(ip), 't3', 1)).toBeNull();
    expect(tooManyFor('ana', 't3-account', 2)).toBeNull();
    expect(tooManyFor('ana', 't3-account', 2)).toBeNull();
    expect(tooManyFor('ana', 't3-account', 2)?.status).toBe(429);
  });
});

describe('tooMany', () => {
  it('still counts per calling address', () => {
    expect(tooMany(from('9.9.9.9'), 't4', 1)).toBeNull();
    expect(tooMany(from('9.9.9.9'), 't4', 1)?.status).toBe(429);
    expect(tooMany(from('8.8.8.8'), 't4', 1)).toBeNull();
  });
});

describe('accountKey', () => {
  it('is the account id, or one fixed key for the local owner', () => {
    expect(accountKey('11111111-1111-4111-8111-111111111111')).toBe('11111111-1111-4111-8111-111111111111');
    expect(accountKey(null)).toBe('local');
  });
});
