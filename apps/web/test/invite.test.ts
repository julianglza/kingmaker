import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { holdsInvite, inviteCap, inviteToken } = await import('../src/lib/invite');

const CODE = 'a-long-enough-code';

afterEach(() => {
  delete process.env.INVITE_CODE;
  delete process.env.INVITE_MAX_ACCOUNTS;
});

describe('the invite code', () => {
  it('gives a cookie for the right code only, and the cookie is not the code', () => {
    process.env.INVITE_CODE = CODE;
    const token = inviteToken(CODE);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(token).not.toContain(CODE);
    expect(inviteToken('a-long-enough-codf')).toBeNull();
    expect(inviteToken('')).toBeNull();
    expect(holdsInvite(token!)).toBe(true);
    expect(holdsInvite('0'.repeat(64))).toBe(false);
    expect(holdsInvite('not-hex')).toBe(false);
    expect(holdsInvite(undefined)).toBe(false);
  });

  it('stops working when the code changes or is removed', () => {
    process.env.INVITE_CODE = CODE;
    const token = inviteToken(CODE)!;
    process.env.INVITE_CODE = 'another-long-code';
    expect(holdsInvite(token)).toBe(false);
    delete process.env.INVITE_CODE;
    expect(holdsInvite(token)).toBe(false);
    expect(inviteToken(CODE)).toBeNull();
  });

  it('treats a code that is short or only digits as not set', () => {
    for (const weak of ['short', 'k7m2x9q', '12345678', '1234567890123456']) {
      process.env.INVITE_CODE = weak;
      expect(inviteToken(weak)).toBeNull();
    }
    process.env.INVITE_CODE = 'k7m2x9qp';
    expect(inviteToken('k7m2x9qp')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('caps accounts at 50 unless told otherwise', () => {
    expect(inviteCap()).toBe(50);
    process.env.INVITE_MAX_ACCOUNTS = '5';
    expect(inviteCap()).toBe(5);
    process.env.INVITE_MAX_ACCOUNTS = 'many';
    expect(inviteCap()).toBe(50);
  });
});
