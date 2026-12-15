import "server-only";
import { getDb, query } from "./db";
import { isEvmAddress, randomName, shortAddress, type Chain } from "./identity";
import { inviteCap } from "./invite";
import type { HomeState } from "./types";

export interface Profile {
  userId: string;
  displayName: string | null;
  handle: string | null;
  avatarUrl: string | null;
  role: "admin" | "member";
  access: "active" | "waitlist";
  plan: string;
  onboardedAt: string | null;
  createdAt: string;
  /** What a photo-less avatar's colours are drawn from: the sign-in wallet, or the account id. */
  seed: string;
}

interface ProfileRow {
  user_id: string;
  display_name: string | null;
  handle: string | null;
  avatar_url: string | null;
  role: "admin" | "member";
  access: "active" | "waitlist";
  plan: string;
  onboarded_at: Date | null;
  created_at: Date;
  seed: string | null;
}

const PROFILE = `select p.user_id, p.display_name, p.handle, p.avatar_url, p.role, p.access, p.plan, p.onboarded_at, p.created_at,
       (select w.address from wallets w where w.user_id = p.user_id and w.verified order by w.created_at limit 1) as seed
  from profiles p where p.user_id = $1`;

const toProfile = (r: ProfileRow): Profile => ({
  userId: r.user_id,
  displayName: r.display_name,
  handle: r.handle,
  avatarUrl: r.avatar_url,
  role: r.role,
  access: r.access,
  plan: r.plan,
  onboardedAt: r.onboarded_at ? new Date(r.onboarded_at).toISOString() : null,
  createdAt: new Date(r.created_at).toISOString(),
  seed: r.seed ?? r.user_id,
});

/** The claims Supabase puts in the session token. */
export interface Claims {
  sub: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * The wallet a person signed in with. Supabase keeps it in the user's metadata, as an address and
 * chain or inside an id like `web3:solana:<address>`; any of these is accepted.
 */
export function signInWallet(claims: Claims): { chain: Chain; address: string } | null {
  const meta = claims.user_metadata ?? {};
  const custom = (meta.custom_claims ?? {}) as Record<string, unknown>;
  const chainHint = str(custom.chain) ?? str(meta.chain);
  for (const raw of [custom.address, meta.address, meta.sub, meta.provider_id]) {
    const value = str(raw);
    if (!value) continue;
    const parts = value.replace(/^web3:/, "").split(":");
    const address = parts[parts.length - 1]!;
    const hint = (parts.length > 1 ? parts[0] : chainHint)?.toLowerCase() ?? "";
    if (isEvmAddress(address)) return { chain: "ethereum", address };
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) && (hint === "" || hint.startsWith("sol"))) return { chain: "solana", address };
  }
  return null;
}

/**
 * The wallet a person signed in with, from Supabase's own record of that sign-in. The session's
 * metadata is not asked: a signed-in person can rewrite it, and a wallet read from there would be
 * marked as proven to be theirs when it was only typed in.
 */
async function identityWallet(userId: string): Promise<{ chain: Chain; address: string } | null> {
  const rows = await query<{ provider_id: string | null; identity_data: Record<string, unknown> | null }>(
    `select provider_id, identity_data from auth.identities where user_id = $1 and provider = 'web3' order by created_at limit 1`,
    [userId],
  ).catch(() => []);
  const found = rows[0];
  if (!found) return null;
  return signInWallet({ sub: userId, user_metadata: { provider_id: found.provider_id } }) ?? signInWallet({ sub: userId, user_metadata: found.identity_data ?? {} });
}

/**
 * The person's profile, made on their first visit after signing in. The very first account becomes
 * the admin and takes over what the app kept before accounts existed: the home layout and
 * watchlist, the saved wallet and the alerts. Later accounts start fresh, let in at once or put on
 * the waitlist depending on SIGNUP_MODE.
 *
 * `viaLink`: the browser opened the invite link. A new account is then let in, and one already
 * waiting is let in now, while the link has room (see inviteCap). Each account once: one the admin
 * later moves back to the waitlist stays there.
 */
export async function ensureProfile(claims: Claims, viaLink = false): Promise<Profile> {
  const existing = await query<ProfileRow>(PROFILE, [claims.sub]);
  if (existing[0]) {
    if (!viaLink || existing[0].access !== "waitlist" || existing[0].role === "admin") return toProfile(existing[0]);
    const db = await getDb();
    await db.tx(async (q) => {
      await q.query(`select pg_advisory_xact_lock(hashtext('kingmaker.accounts'))`);
      await q.query(
        `update profiles set access = 'active', invited_via = 'link', updated_at = now()
          where user_id = $1 and access = 'waitlist' and role <> 'admin' and invited_via is null
            and (select count(*) from profiles where invited_via = 'link') < $2`,
        [claims.sub, inviteCap()],
      );
    });
    return toProfile((await query<ProfileRow>(PROFILE, [claims.sub]))[0]!);
  }

  const meta = claims.user_metadata ?? {};
  const wallet = await identityWallet(claims.sub);
  // A real name when Google gives one; otherwise a friendly random one ("Amber Falcon"), never an
  // address or an email. The first-visit step lets people change it.
  const name = (str(meta.full_name) ?? str(meta.name) ?? randomName(wallet?.address ?? claims.sub).name).slice(0, 40);
  const picture = str(meta.avatar_url) ?? str(meta.picture);
  const avatar = picture && picture.length <= 500 && /^https:\/\//.test(picture) ? picture : null;

  const db = await getDb();
  await db.tx(async (q) => {
    // One account at a time, so two first sign-ins cannot both become the admin.
    await q.query(`select pg_advisory_xact_lock(hashtext('kingmaker.accounts'))`);
    const again = await q.query(`select 1 from profiles where user_id = $1`, [claims.sub]);
    if (again.rows.length > 0) return;
    const { rows } = await q.query<{ n: number }>(`select count(*)::int as n from profiles where role = 'admin'`);
    const first = rows[0]!.n === 0;
    const open = (process.env.SIGNUP_MODE ?? "waitlist").toLowerCase() === "open";
    // An address the admin invited from the waitlist goes straight in.
    const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    const invited = email
      ? (await q.query(`select 1 from waitlist where lower(email) = $1 and invited_at is not null`, [email])).rows.length > 0
      : false;
    // Otherwise the invite link, while it has room.
    const link =
      viaLink && !first && !open && !invited
        ? (await q.query<{ n: number }>(`select count(*)::int as n from profiles where invited_via = 'link'`)).rows[0]!.n < inviteCap()
        : false;
    await q.query(
      `insert into profiles (user_id, display_name, avatar_url, role, access, invited_via) values ($1, $2, $3, $4, $5, $6)`,
      [claims.sub, name, avatar, first ? "admin" : "member", first || open || invited || link ? "active" : "waitlist", link ? "link" : null],
    );
    if (wallet) {
      await q.query(
        `insert into wallets (user_id, network, address, verified, is_primary) values ($1, $2, $3, true, true)
         on conflict (user_id, network, address) do update set verified = true`,
        [claims.sub, wallet.chain, wallet.address],
      );
    }
    if (first) {
      // Wallets the owner saved before; skip any the sign-in just added.
      await q.query(
        `update wallets w set user_id = $1, is_primary = false
          where w.user_id is null and not exists (select 1 from wallets x where x.user_id = $1 and x.network = w.network and x.address = w.address)`,
        [claims.sub],
      );
      await q.query(`delete from wallets where user_id is null`);
      // One primary: the sign-in wallet if there is one, else the most recently saved.
      await q.query(
        `update wallets set is_primary = true
          where id = (select id from wallets where user_id = $1 order by verified desc, created_at desc limit 1)
            and not exists (select 1 from wallets where user_id = $1 and is_primary)`,
        [claims.sub],
      );
      await q.query(`update alerts set user_id = $1 where user_id is null`, [claims.sub]);
      await q.query(`update alert_events set user_id = $1 where user_id is null`, [claims.sub]);
      await q.query(
        `insert into user_settings (user_id, settings)
         select $1, jsonb_build_object('home', value) from app_settings where key = 'home2'
         on conflict (user_id) do nothing`,
        [claims.sub],
      );
    }
  });
  const made = await query<ProfileRow>(PROFILE, [claims.sub]);
  return toProfile(made[0]!);
}

/** The home layout and module settings: the local owner's, or the signed-in person's. */
export async function readHome(owner: string | null, guest: boolean): Promise<HomeState | null> {
  if (guest) return null;
  if (owner === null) {
    const rows = await query<{ value: HomeState }>(`select value from app_settings where key = 'home2'`);
    return rows[0]?.value ?? null;
  }
  const rows = await query<{ home: HomeState | null }>(`select settings->'home' as home from user_settings where user_id = $1`, [owner]);
  return rows[0]?.home ?? null;
}

export async function saveHome(owner: string | null, home: HomeState): Promise<void> {
  const db = await getDb();
  if (owner === null) {
    await db.query(
      `insert into app_settings (key, value, updated_at) values ('home2', $1::jsonb, now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [JSON.stringify(home)],
    );
    return;
  }
  await db.query(
    `insert into user_settings (user_id, settings, updated_at) values ($1, jsonb_build_object('home', $2::jsonb), now())
     on conflict (user_id) do update set settings = user_settings.settings || jsonb_build_object('home', $2::jsonb), updated_at = now()`,
    [owner, JSON.stringify(home)],
  );
}

export async function handleTaken(handle: string, except: string): Promise<boolean> {
  const rows = await query(`select 1 from profiles where lower(handle) = lower($1) and user_id <> $2`, [handle, except]);
  return rows.length > 0;
}

/** Change the name, handle or photo. Finishing the first-visit step stamps onboarded_at. */
export async function updateProfile(userId: string, patch: { displayName?: string; handle?: string; avatarUrl?: string | null; onboard?: boolean }) {
  await (await getDb()).query(
    `update profiles set
        display_name = coalesce($2, display_name),
        handle = coalesce($3, handle),
        avatar_url = case when $4::boolean then $5 else avatar_url end,
        onboarded_at = case when $6::boolean then coalesce(onboarded_at, now()) else onboarded_at end,
        updated_at = now()
      where user_id = $1`,
    [userId, patch.displayName ?? null, patch.handle ?? null, patch.avatarUrl !== undefined, patch.avatarUrl ?? null, patch.onboard === true],
  );
}

export interface SignInMethod {
  provider: "google" | "email" | "wallet";
  label: string;
  chain?: Chain;
  address?: string;
  since: string;
}

/** How a person can sign in, from Supabase's identities. */
export async function signInMethods(userId: string): Promise<SignInMethod[]> {
  const rows = await query<{ provider: string; identity_data: Record<string, unknown> | null; created_at: Date; email: string | null }>(
    `select i.provider, i.identity_data, i.created_at, u.email from auth.identities i join auth.users u on u.id = i.user_id where i.user_id = $1 order by i.created_at`,
    [userId],
  );
  return rows.map((r) => {
    const since = new Date(r.created_at).toISOString();
    const data = r.identity_data ?? {};
    if (r.provider === "google") return { provider: "google" as const, label: str(data.email) ?? r.email ?? "Google", since };
    if (r.provider === "email") return { provider: "email" as const, label: str(data.email) ?? r.email ?? "Email", since };
    const wallet = signInWallet({ sub: userId, user_metadata: data });
    return { provider: "wallet" as const, label: wallet ? shortAddress(wallet.address) : "Wallet", chain: wallet?.chain, address: wallet?.address, since };
  });
}

export interface WalletRow {
  id: string;
  network: Chain;
  address: string;
  label: string | null;
  verified: boolean;
  is_primary: boolean;
}

export async function userWallets(owner: string | null): Promise<WalletRow[]> {
  return query<WalletRow>(
    `select id, network, address, label, verified, is_primary from wallets where user_id is not distinct from $1 order by is_primary desc, verified desc, created_at`,
    [owner],
  );
}

/**
 * Close the account. Deleting the Supabase user removes the profile, settings, wallets and alerts
 * with it (they reference the user and cascade). The last admin cannot leave without a successor.
 */
export async function deleteAccount(userId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await getDb();
  const { rows } = await db.query<{ role: string; admins: number; others: number }>(
    `select p.role, (select count(*)::int from profiles where role = 'admin') as admins, (select count(*)::int from profiles where user_id <> $1) as others
       from profiles p where p.user_id = $1`,
    [userId],
  );
  const me = rows[0];
  // The only admin stays, even alone: with no admin left, the next person to sign up would become one.
  if (me?.role === "admin" && me.admins <= 1) return { ok: false, reason: me.others > 0 ? "Make someone else admin first: you are the only one." : "You are the only admin, and the app needs one." };
  await db.query(`delete from auth.users where id = $1`, [userId]);
  return { ok: true };
}

export interface Member {
  user_id: string;
  display_name: string | null;
  handle: string | null;
  email: string | null;
  role: "admin" | "member";
  access: "active" | "waitlist";
  /** Let in by the invite link rather than by the admin. */
  invited_via: "link" | null;
  created_at: string;
}

/** Everyone with an account, waitlist first. For the admin. */
export async function members(): Promise<Member[]> {
  return query<Member>(
    `select p.user_id, p.display_name, p.handle, u.email, p.role, p.access, p.invited_via, p.created_at
       from profiles p left join auth.users u on u.id = p.user_id
      order by (p.access = 'waitlist') desc, p.created_at desc limit 200`,
  );
}

export interface WaitlistEntry {
  id: string;
  email: string;
  created_at: string;
  invited_at: string | null;
  /** Has signed in since (with this address), and whether they are in. */
  account: "active" | "waitlist" | null;
}

/** Emails left on the waitlist page, newest first. For the admin. */
export async function waitlistEntries(): Promise<WaitlistEntry[]> {
  return query<WaitlistEntry>(
    `select w.id::text as id, w.email, w.created_at, w.invited_at,
            (select p.access from auth.users u join profiles p on p.user_id = u.id where lower(u.email) = lower(w.email) limit 1) as account
       from waitlist w order by w.invited_at is not null, w.created_at desc limit 1000`,
  );
}

/**
 * Invite an address from the waitlist: signing in with it lets them straight in, and if they
 * already have an account waiting, it is let in now.
 */
export async function inviteFromWaitlist(id: string): Promise<string | null> {
  if (!/^\d+$/.test(id)) return null;
  let email: string | null = null;
  await (await getDb()).tx(async (q) => {
    const { rows } = await q.query<{ email: string }>(`update waitlist set invited_at = coalesce(invited_at, now()) where id = $1 returning email`, [id]);
    if (!rows[0]) return;
    email = rows[0].email;
    await q.query(
      `update profiles set access = 'active', updated_at = now()
        where role <> 'admin' and user_id in (select id from auth.users where lower(email) = lower($1))`,
      [rows[0].email],
    );
  });
  // Set inside the transaction above.
  return email as string | null;
}

export async function setAccess(userId: string, access: "active" | "waitlist"): Promise<void> {
  await (await getDb()).query(`update profiles set access = $2, updated_at = now() where user_id = $1 and role <> 'admin'`, [userId, access]);
}
