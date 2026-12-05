import "server-only";
import { markets, solanaTokens } from "./cg";
import { query } from "./db";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (!res.ok || body.error || body.result === undefined) throw new Error(body.error?.message ?? `Solana RPC ${res.status}`);
  return body.result;
}

interface TokenAccounts {
  value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null } } } } } }[];
}

export const isSolanaAddress = (value: string) => ADDRESS.test(value);

/** Balances of a Solana wallet, priced, with the calls our sources made on what it holds. Read-only. */
export async function readWallet(address: string) {
    const [lamports, ...accounts] = await Promise.all([
    rpc<{ value: number }>("getBalance", [address]),
    ...PROGRAMS.map((programId) => rpc<TokenAccounts>("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed" }])),
  ]);
  const held = new Map<string, number>();
  for (const { value } of accounts) {
    for (const { account } of value) {
      const { mint, tokenAmount } = account.data.parsed.info;
      if (tokenAmount.uiAmount && tokenAmount.uiAmount > 0) held.set(mint, (held.get(mint) ?? 0) + tokenAmount.uiAmount);
    }
  }
  const mints = [...held.keys()].slice(0, 90);
  const [info, sol] = await Promise.all([solanaTokens(mints), markets(["solana"])]);
  const solAmount = lamports.value / 1e9;
  const solPrice = sol[0]?.current_price ?? null;
  const tokens = [
    { mint: "SOL", symbol: "SOL", name: "Solana", image: sol[0]?.image ?? null, amount: solAmount, priceUsd: solPrice, valueUsd: solPrice === null ? null : solAmount * solPrice },
    ...mints.map((mint) => {
      const t = info.get(mint);
      const amount = held.get(mint)!;
      return { mint, symbol: t?.symbol ?? null, name: t?.name ?? null, image: t?.image ?? null, amount, priceUsd: t?.priceUsd ?? null, valueUsd: t?.priceUsd ? amount * t.priceUsd : null };
    }),
  ]
    .filter((t) => t.symbol && (t.valueUsd ?? 0) >= 1)
    .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
    .slice(0, 40);

  // Calls on what the wallet holds: matched by mint address where we know it, otherwise by ticker.
  const calls = await query(
    `select s.id, s.type, s.direction, s.thesis, s.outcome, s.return_pct::float8 as return_pct, s.called_at,
            a.symbol, coalesce(p.name, src.name) as who
       from signals s join assets a on a.id = s.asset_id join sources src on src.id = s.source_id
       left join sources p on p.id = s.speaker_source_id
      where s.status = 'active'
        and ((a.network = 'solana' and a.contract_address = any($1::text[])) or upper(a.symbol) = any($2::text[]))
      order by s.called_at desc limit 40`,
    [tokens.map((t) => t.mint), tokens.map((t) => t.symbol!.toUpperCase())],
  );
  return { address, tokens, calls };
}

/** The Solana wallet whose holdings are shown: the primary one, else the most recent. */
export async function savedWallet(owner: string | null): Promise<string | null> {
  const rows = await query<{ address: string }>(
    `select address from wallets where user_id is not distinct from $1 and network = 'solana' order by is_primary desc, created_at desc limit 1`,
    [owner],
  );
  return rows[0]?.address ?? null;
}
