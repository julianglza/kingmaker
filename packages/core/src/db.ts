import { readdir, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { SUPABASE_ROOT_CA } from './supabase-ca';

export interface Queryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Db extends Queryable {
  /** Run several statements with no parameters (migrations). */
  exec(sql: string): Promise<void>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Stand-ins for what Supabase provides, so the same migrations run on a plain or embedded Postgres. */
const LOCAL_SHIM = `
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key default gen_random_uuid(), email text);
create table if not exists auth.identities (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, provider text not null, provider_id text, identity_data jsonb, created_at timestamptz not null default now());
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
do $$ begin
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
end $$;
`;

/**
 * `postgres://...` connects to a real Postgres (Supabase in production).
 * `pglite://<dir>` or `pglite://memory` runs an embedded Postgres in this process, for local use and tests.
 */
export async function createDb(url: string, opts: { sslCaFile?: string } = {}): Promise<Db> {
  if (url.startsWith('pglite://')) return createPgliteDb(url.slice('pglite://'.length));
  return createPgDb(url, opts.sslCaFile);
}

async function createPgDb(connectionString: string, sslCaFile?: string): Promise<Db> {
  const { default: pg } = await import('pg');
  const host = new URL(connectionString).hostname;
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  // Remote connections use TLS with the server certificate verified. Supabase signs with its own
  // CA, so its certificate file (dashboard: Database settings, SSL configuration) must be supplied.
  const ssl = local
    ? undefined
    : sslCaFile
      ? { ca: await readFile(sslCaFile, 'utf8') }
      : host.endsWith('.supabase.com') || host.endsWith('.supabase.co')
        ? { ca: SUPABASE_ROOT_CA }
        : true;
  // DATABASE_POOL_MAX: connections this process may hold. Hosted, many copies of the app run at once,
  // so each keeps few (and the database URL should be Supabase's transaction pooler, port 6543).
  const max = Math.max(1, Math.min(20, Number(process.env.DATABASE_POOL_MAX) || 5));
  const pool = new pg.Pool({ connectionString, max, ssl, idleTimeoutMillis: 10_000 });
  return {
    query: (text, params) => pool.query(text, params as unknown[]) as never,
    exec: async (sql) => {
      await pool.query(sql);
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const out = await fn({ query: (t, p) => client.query(t, p as unknown[]) as never });
        await client.query('commit');
        return out;
      } catch (err) {
        await client.query('rollback').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function createPgliteDb(dir: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const inMemory = dir === 'memory' || dir === '';
  if (!inMemory) await mkdir(dir, { recursive: true });
  const lite = new PGlite(inMemory ? undefined : dir);
  await lite.exec(LOCAL_SHIM);
  return {
    query: (text, params) => lite.query(text, params as unknown[]) as never,
    exec: async (sql) => {
      await lite.exec(sql);
    },
    tx: (fn) => lite.transaction((t) => fn({ query: (text, params) => t.query(text, params as unknown[]) as never })),
    close: () => lite.close(),
  };
}

/** Apply every not-yet-applied .sql file in `dir`, in filename order, each in its own transaction. */
export async function migrate(db: Db, dir: string): Promise<string[]> {
  await db.exec(
    'create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())',
  );
  const { rows } = await db.query<{ name: string }>('select name from _migrations');
  const done = new Set(rows.map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(dir, file), 'utf8');
    await db.exec(`begin;\n${sql}\n;insert into _migrations (name) values ('${file.replace(/'/g, "''")}');\ncommit;`);
    applied.push(file);
  }
  return applied;
}
