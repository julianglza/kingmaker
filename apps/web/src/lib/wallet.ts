import "server-only";
import { cacheLife } from "next/cache";
import { cg, markets, solanaTokens } from "./cg";
import { query } from "./db";
import { chainBalances, EVM_CHAINS, isEvmAddress } from "./evm";
import { shown } from "./visibility";
import { ShownError } from "./errors";

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

/** Dollar-pegged tokens: held as cash, so nobody's view on them is news. */
const STABLES = new Set(["USDC", "USDT", "DAI", "USDE", "USDS", "PYUSD", "FDUSD", "USD1", "TUSD", "USDB", "USDG", "RLUSD", "FRAX", "LUSD", "GHO", "CRVUSD", "USDC.E", "USDBC", "EURC"]);

export type WalletNetwork = "solana" | "ethereum";

export const isSolanaAddress = (value: string) => SOLANA_ADDRESS.test(value);
export { isEvmAddress };

/** Which network an address belongs to, from its shape. */
export function networkOf(address: string): WalletNetwork | null {
  if (isEvmAddress(address)) return "ethereum";
  if (isSolanaAddress(address)) return "solana";
  return null;
}

export interface Token {
  /** Unique within a wallet: a Solana mint, "SOL", or "<chain>:<contract|native>" on EVM. */
  mint: string;
  symbol: string;
  name: string | null;
  image: string | null;
  amount: number;
  priceUsd: number | null;
  valueUsd: number | null;
  /** Where it sits: solana, ethereum, base, arbitrum, optimism or bsc. */
  chain: string;
  /** CoinGecko id when known: how holdings are matched to the feed without guessing from tickers. */
  coingeckoId: string | null;
  change24h: number | null;
  stable: boolean;
}

export interface WalletCall {
  id: string;
  type: string;
  direction: string | null;
  thesis: string;
  outcome: string;
  return_pct: number | null;
  called_at: string;
  symbol: string;
  coingecko_id: string | null;
  who: string;
}

export interface WalletRead {
  address: string;
  network: WalletNetwork;
  tokens: Token[];
  calls: WalletCall[];
}

async function solanaRpc<T>(method: string, params: unknown[]): Promise<T> {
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

const finish = (tokens: Token[]) =>
  tokens
    .filter((t) => t.symbol && (t.valueUsd ?? 0) >= 1)
    .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
    .slice(0, 40);

async function solanaHoldings(address: string): Promise<Token[]> {
  const [lamports, ...accounts] = await Promise.all([
    solanaRpc<{ value: number }>("getBalance", [address]),
    ...PROGRAMS.map((programId) => solanaRpc<TokenAccounts>("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed" }])),
  ]);
  const held = new Map<string, number>();
  for (const { value } of accounts) {
    for (const { account } of value) {
      const { mint, tokenAmount } = account.data.parsed.info;
      if (tokenAmount.uiAmount && tokenAmount.uiAmount > 0) held.set(mint, (held.get(mint) ?? 0) + tokenAmount.uiAmount);
    }
  }
  const mints = [...held.keys()].slice(0, 90);
  const info = await solanaTokens(mints);
  // 24h change comes from CoinGecko's coin data for every mint it knows.
  const ids = ["solana", ...[...info.values()].map((t) => t.coingeckoId).filter((id): id is string => !!id)];
  const live = new Map((await markets(ids)).map((m) => [m.id, m]));
  const sol = live.get("solana");
  const solAmount = lamports.value / 1e9;
  const solPrice = sol?.current_price ?? null;
  return finish([
    { mint: "SOL", symbol: "SOL", name: "Solana", image: sol?.image ?? null, amount: solAmount, priceUsd: solPrice, valueUsd: solPrice === null ? null : solAmount * solPrice, chain: "solana", coingeckoId: "solana", change24h: sol?.price_change_percentage_24h ?? null, stable: false },
    ...mints.map((mint) => {
      const t = info.get(mint);
      const amount = held.get(mint)!;
      const m = t?.coingeckoId ? live.get(t.coingeckoId) : undefined;
      const priceUsd = t?.priceUsd ?? m?.current_price ?? null;
      const symbol = (t?.symbol ?? "").toUpperCase();
      return { mint, symbol, name: t?.name ?? null, image: t?.image ?? m?.image ?? null, amount, priceUsd, valueUsd: priceUsd ? amount * priceUsd : null, chain: "solana", coingeckoId: t?.coingeckoId ?? null, change24h: m?.price_change_percentage_24h ?? null, stable: STABLES.has(symbol) };
    }),
  ]);
}

interface EvmCoin {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  price: number | null;
  change24h: number | null;
  /** Contract address per chain id, lowercase. */
  contracts: Record<string, string>;
}

/**
 * The tokens an EVM wallet is checked for: the 500 largest coins by market cap that have a contract
 * on one of the chains, plus the native gas tokens. Without an indexer there is no way to list every
 * token an address holds, so obscure tokens outside this list are not seen. Refreshed every few hours;
 * only the small per-chain list is cached, not CoinGecko's full coin list.
 */
async function evmCoins(): Promise<EvmCoin[]> {
  "use cache";
  cacheLife("hours");
  type Row = { id: string; symbol: string; name: string; image: string; current_price: number | null; price_change_percentage_24h: number | null };
  const [p1, p2, list] = await Promise.all([
    cg<Row[]>("wallet_coins", "/coins/markets", { vs_currency: "usd", order: "market_cap_desc", per_page: "250", page: "1" }),
    cg<Row[]>("wallet_coins", "/coins/markets", { vs_currency: "usd", order: "market_cap_desc", per_page: "250", page: "2" }),
    cg<{ id: string; platforms?: Record<string, string> }[]>("wallet_coins", "/coins/list", { include_platform: "true" }),
  ]);
  const platforms = new Map((list ?? []).map((c) => [c.id, c.platforms ?? {}]));
  const out: EvmCoin[] = [];
  for (const m of [...(p1 ?? []), ...(p2 ?? [])]) {
    const contracts: Record<string, string> = {};
    for (const chain of EVM_CHAINS) {
      const address = platforms.get(m.id)?.[chain.platform];
      if (address && /^0x[0-9a-fA-F]{40}$/.test(address)) contracts[chain.id] = address.toLowerCase();
    }
    const native = EVM_CHAINS.some((c) => c.native === m.id);
    if (Object.keys(contracts).length > 0 || native) out.push({ id: m.id, symbol: m.symbol.toUpperCase(), name: m.name, image: m.image ?? null, price: m.current_price, change24h: m.price_change_percentage_24h, contracts });
  }
  return out;
}

async function evmHoldings(address: string): Promise<Token[]> {
  const coins = await evmCoins();
  if (coins.length === 0) throw new ShownError("Token prices are unavailable right now, so the wallet can't be read.");
  const byId = new Map(coins.map((c) => [c.id, c]));
  const results = await Promise.allSettled(
    EVM_CHAINS.map(async (chain) => {
      const list = coins.filter((c) => c.contracts[chain.id]);
      const { native, tokens } = await chainBalances(chain, address, list.map((c) => c.contracts[chain.id]!));
      const out: Token[] = [];
      const gas = byId.get(chain.native);
      if (native > 0 && gas) out.push({ mint: `${chain.id}:native`, symbol: gas.symbol, name: gas.name, image: gas.image, amount: native, priceUsd: gas.price, valueUsd: gas.price === null ? null : native * gas.price, chain: chain.id, coingeckoId: gas.id, change24h: gas.change24h, stable: false });
      for (const c of list) {
        const amount = tokens.get(c.contracts[chain.id]!);
        if (!amount) continue;
        out.push({ mint: `${chain.id}:${c.contracts[chain.id]}`, symbol: c.symbol, name: c.name, image: c.image, amount, priceUsd: c.price, valueUsd: c.price === null ? null : amount * c.price, chain: chain.id, coingeckoId: c.id, change24h: c.change24h, stable: STABLES.has(c.symbol) });
      }
      return out;
    }),
  );
  const tokens = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  if (tokens.length === 0 && results.every((r) => r.status === "rejected")) throw new ShownError("The EVM networks didn't answer. Try again in a moment.");
  return finish(tokens);
}

/**
 * Calls and takes on what a wallet holds. Matched by CoinGecko id, which names one coin exactly; a
 * bare ticker is used only for tokens CoinGecko has no id for, and only when the feed's asset with
 * that ticker has no id of its own either, so a memecoin sharing a ticker with a large coin is not
 * credited with the large coin's calls.
 */
export async function callsOn(tokens: Token[], days = 90, hidden: string[] = []): Promise<WalletCall[]> {
  const ids = [...new Set(tokens.map((t) => t.coingeckoId).filter((id): id is string => !!id))];
  const tickers = [...new Set(tokens.filter((t) => !t.coingeckoId).map((t) => t.symbol.toUpperCase()))];
  if (ids.length === 0 && tickers.length === 0) return [];
  return query<WalletCall>(
    `select s.id, s.type, s.direction, s.thesis, s.outcome, s.return_pct::float8 as return_pct, s.called_at,
            a.symbol, a.coingecko_id, coalesce(p.name, src.name) as who
       from signals s join assets a on a.id = s.asset_id join sources src on src.id = s.source_id
       left join sources p on p.id = s.speaker_source_id
      where s.status = 'active' and ${shown(4)} and s.called_at > now() - $3 * interval '1 day'
        and (a.coingecko_id = any($1::text[]) or (a.coingecko_id is null and upper(a.symbol) = any($2::text[])))
      order by s.called_at desc limit 60`,
    [ids, tickers, days, hidden],
  );
}

/** Balances of one wallet, Solana or EVM, priced, with the calls our sources made on what it holds. Read-only. */
export async function readWallet(address: string, hidden: string[] = []): Promise<WalletRead> {
  const network = networkOf(address);
  if (!network) throw new ShownError("That is not a Solana or EVM address.");
  const tokens = network === "solana" ? await solanaHoldings(address) : await evmHoldings(address);
  return { address, network, tokens, calls: await callsOn(tokens, 90, hidden) };
}

/** The wallet whose holdings are shown: the primary one, else the most recent. */
export async function savedWallet(owner: string | null): Promise<string | null> {
  const rows = await query<{ address: string }>(
    `select address from wallets where user_id is not distinct from $1 and network in ('solana', 'ethereum') order by is_primary desc, created_at desc limit 1`,
    [owner],
  );
  return rows[0]?.address ?? null;
}

export interface Portfolio {
  wallets: { address: string; network: WalletNetwork }[];
  /** Holdings merged across every wallet, one row per coin. */
  tokens: Token[];
  totalUsd: number;
  /** Wallets that could not be read just now. */
  failed: string[];
}

/** How many wallets a person can keep: every one of them is read each time their holdings are shown. */
export const MAX_WALLETS = 5;

/**
 * Everything a person holds across their saved wallets (up to MAX_WALLETS), merged by coin so the same
 * token on two chains or in two wallets is one position. Used by the brief and the research agent.
 */
export async function readPortfolio(owner: string | null): Promise<Portfolio> {
  const rows = await query<{ address: string; network: WalletNetwork }>(
    `select address, network from wallets where user_id is not distinct from $1 and network in ('solana', 'ethereum') order by is_primary desc, created_at desc limit $2`,
    [owner, MAX_WALLETS],
  );
  const reads = await Promise.allSettled(rows.map((w) => (w.network === "solana" ? solanaHoldings(w.address) : evmHoldings(w.address))));
  const merged = new Map<string, Token>();
  for (const r of reads) {
    if (r.status !== "fulfilled") continue;
    for (const t of r.value) {
      const key = t.coingeckoId ?? `${t.chain}:${t.symbol}`;
      const prev = merged.get(key);
      if (!prev) merged.set(key, { ...t });
      else {
        prev.amount += t.amount;
        prev.valueUsd = (prev.valueUsd ?? 0) + (t.valueUsd ?? 0);
        if (!prev.chain.split(",").includes(t.chain)) prev.chain = `${prev.chain},${t.chain}`;
      }
    }
  }
  const tokens = [...merged.values()].sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  return {
    wallets: rows,
    tokens,
    totalUsd: tokens.reduce((n, t) => n + (t.valueUsd ?? 0), 0),
    failed: rows.filter((_, i) => reads[i]!.status === "rejected").map((w) => w.address),
  };
}
