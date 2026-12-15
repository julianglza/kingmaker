import "server-only";
import { cookies } from "next/headers";
import { isPrivate } from "./access";
import { getDb, query } from "./db";
import { holdsInvite, inviteCap, INVITE_COOKIE } from "./invite";

/**
 * The front door while Kingmaker is invite-only (see isPrivate). Sign-in is for people who may come
 * in: the admin, an account that was let in, an address invited from the waitlist, or a browser that
 * opened the invite link. Everyone else is put on the waitlist instead of being given an account
 * they cannot use. Once sign-up is open, everyone may come in.
 */

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** The waitlist stops growing past this, whatever happens. */
const MAX_WAITLIST = 50_000;

/**
 * This browser opened the invite link, and the link still has room for another account. Once it is
 * full, a new account from the link would only wait, so it is turned away like any other.
 */
async function viaInviteLink(): Promise<boolean> {
  if (!holdsInvite((await cookies()).get(INVITE_COOKIE)?.value)) return false;
  const rows = await query<{ n: number }>(`select count(*)::int as n from profiles where invited_via = 'link'`);
  return (rows[0]?.n ?? 0) < inviteCap();
}

/** Whether this address may sign in now. Asked before a code is sent, so nobody waits on one for nothing. */
export async function emailMayEnter(email: string): Promise<boolean> {
  if (!isPrivate() || (await viaInviteLink())) return true;
  const rows = await query<{ ok: boolean }>(
    `select exists (select 1 from auth.users u join profiles p on p.user_id = u.id
                     where lower(u.email) = $1 and (p.role = 'admin' or p.access = 'active'))
         or exists (select 1 from waitlist where lower(email) = $1 and invited_at is not null)
         -- A new install: the first person to sign in becomes the admin.
         or not exists (select 1 from profiles where role = 'admin') as ok`,
    [email.trim().toLowerCase()],
  );
  return rows[0]?.ok ?? false;
}

/** Whether a person who has just signed in (by wallet or Google) may stay. */
export async function userMayEnter(userId: string, email: string | null): Promise<boolean> {
  if (!isPrivate() || (await viaInviteLink())) return true;
  const rows = await query<{ ok: boolean }>(
    `select coalesce((select role = 'admin' or access = 'active' from profiles where user_id = $1), false)
         or not exists (select 1 from profiles where role = 'admin') as ok`,
    [userId],
  );
  if (rows[0]?.ok) return true;
  return email ? emailMayEnter(email) : false;
}

/** Put an address on the waitlist. Already there is fine. */
export async function joinWaitlist(email: string): Promise<void> {
  await (await getDb()).query(
    `insert into waitlist (email) select $1 where (select count(*) from waitlist) < $2 on conflict do nothing`,
    [email.trim().toLowerCase(), MAX_WAITLIST],
  );
}

/**
 * Someone signed in who may not come in yet: their address goes on the waitlist and the account the
 * sign-in just made is removed, so nobody is left holding one they cannot use. An admin's or a
 * let-in account is never touched. The caller ends the session.
 */
export async function turnAway(userId: string, email: string | null): Promise<void> {
  if (email && EMAIL.test(email)) await joinWaitlist(email);
  await (await getDb()).query(
    `delete from auth.users where id = $1
        and not exists (select 1 from profiles where user_id = $1 and (role = 'admin' or access = 'active'))`,
    [userId],
  );
}
