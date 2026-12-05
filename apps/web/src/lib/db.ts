import "server-only";
import { existsSync } from "node:fs";
import path from "node:path";
import { connection } from "next/server";
import { createDb, type Db } from "@app/core";

/** Repo root, whether the server was started from the root or from apps/web. */
function root(): string {
  const cwd = process.cwd();
  return existsSync(path.join(cwd, "supabase")) ? cwd : path.resolve(cwd, "../..");
}

let db: Promise<Db> | undefined;

/** One shared connection pool for the server. Reads the same .env as the worker. */
export function getDb(): Promise<Db> {
  if (!db) {
    const envFile = path.join(root(), ".env");
    if (!process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);
    const url = process.env.DATABASE_URL ?? `pglite://${path.join(root(), ".data/pg")}`;
    const ca = process.env.DATABASE_SSL_CA;
    db = createDb(url, { sslCaFile: ca ? path.resolve(root(), ca) : undefined });
  }
  return db;
}

/** Read live data. Marks the calling component as rendered per request, never prerendered. */
export async function query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]> {
  await connection();
  return (await (await getDb()).query<T>(text, params)).rows;
}
