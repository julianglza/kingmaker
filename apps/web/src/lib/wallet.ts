import "server-only";
import { cacheLife } from "next/cache";
import { cg, FAILED, markets, solanaTokens, type SolanaToken } from "./cg";
import { getDb, query } from "./db";
import { chainBalances, ensAddress, EVM_CHAINS, isEvmAddress } from "./evm";
import { shown } from "./visibility";
import { ShownError } from "./errors";
import { shared } from "./shared";

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

/**
 * Currency-pegged tokens, by CoinGecko id: held as cash, so nobody's view on them is news. They are
 * told by id because a ticker proves nothing: anyone can mint a token and call it USDC.
 */
const STABLE_IDS = new Set([
  "usd-coin",
  "tether",
  "dai",
  "paypal-usd",
  "first-digital-usd",
  "ethena-usde",
  "usds",
  "true-usd",
  "pax-dollar",
  "usd1-wlfi",
  "usdb",
  "global-dollar",
  "ripple-usd",
  "frax",
  "liquity-usd",
  "gho",
  "crvusd",
  "bridged-usd-coin-base",
  "euro-coin",
]);

/** Whether a coin is one of the pegged ones. A token CoinGecko has no id for never is. */
export const isStable = (coingeckoId: string | null | undefined) => !!coingeckoId && STABLE_IDS.has(coingeckoId);

/** Pools must hold at least this many dollars of a token CoinGecko does not list before its price is believed. */
export const MIN_LIQUIDITY_USD = 10_000;

/**
 * The price to believe for a Solana token. One CoinGecko lists as a coin takes its pool price, else
 * the coin's market price. One it does not list is priced only when real money sits in its pools:
 * anyone can mint a token, open a tiny pool at any price and send it to a wallet, where it would
 * otherwise show as a fortune. With no price it has no value, and is left out of the holdings.
 */
export function trustedPrice(token: Pick<SolanaToken, "priceUsd" | "liquidityUsd" | "coingeckoId"> | undefined, marketPrice: number | null): number | null {
  if (!token) return null;
  if (token.coingeckoId) return token.priceUsd ?? marketPrice;
  return (token.liquidityUsd ?? 0) >= MIN_LIQUIDITY_USD ? token.priceUsd : null;
}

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
  /** Networks that could not be read just now, by name ("Base"): their tokens are missing from `tokens`. */
  failed?: string[];
}

/** The network itself refused the address: the person's mistake, not an outage. */
export class BadAddress extends ShownError {}

/** One Solana RPC call. A node that does not answer within eight seconds fails like any other error. */
async function solanaRpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  });
  const body = (await res.json()) as { result?: T; error?: { code?: number; message: string } };
  // "Invalid params": the address is the only thing sent that varies, so it is the address that is wrong.
  // It can have the right shape and still not be a public key.
  if (body.error && (body.error.code === -32602 || /invalid param|pubkey|public key/i.test(body.error.message))) throw new BadAddress("That is not a valid Solana address.");
  if (!res.ok || body.error || body.result === undefined) throw new Error(body.error?.message ?? `Solana RPC ${res.status}`);
  return body.result;
}

export interface TokenAccounts {
  value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null; decimals: number } } } } } }[];
}

/** How many different tokens of one Solana wallet are priced: each thirty is one paid lookup. */
const MAX_MINTS = 150;

/**
 * What a wallet holds of each mint, from its token accounts. Empty accounts and tokens that cannot be
 * divided (NFTs) are left out here, before the number of mints is capped, so a wallet full of
 * collectibles and closed positions does not crowd out the tokens that are worth something.
 */
export function fungibleBalances(accounts: TokenAccounts[]): Map<string, number> {
  const held = new Map<string, number>();
  for (const { value } of accounts) {
    for (const { account } of value) {
      const { mint, tokenAmount } = account.data.parsed.info;
      if (tokenAmount.decimals === 0 || !tokenAmount.uiAmount || tokenAmount.uiAmount <= 0) continue;
      held.set(mint, (held.get(mint) ?? 0) + tokenAmount.uiAmount);
    }
  }
  return held;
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
  const held = fungibleBalances(accounts);
  const mints = [...held.keys()].slice(0, MAX_MINTS);
  const info = await solanaTokens(mints);
  // 24h change comes from CoinGecko's coin data for every mint it knows.
  const ids = ["solana", ...[...info.values()].map((t) => t.coingeckoId).filter((id): id is string => !!id)];
  const live = new Map((await markets(ids)).map((m) => [m.id, m]));
  const sol = live.get("solana");
  // SOL always has a price: without one CoinGecko is not answering, and a wallet shown empty would be a wrong answer.
  if (!sol?.current_price) throw new ShownError("Prices are unavailable right now. Try again in a minute.");
  const solAmount = lamports.value / 1e9;
  const solPrice = sol.current_price;
  return finish([
    { mint: "SOL", symbol: "SOL", name: "Solana", image: sol.image ?? null, amount: solAmount, priceUsd: solPrice, valueUsd: solAmount * solPrice, chain: "solana", coingeckoId: "solana", change24h: sol.price_change_percentage_24h ?? null, stable: false },
    ...mints.map((mint) => {
      const t = info.get(mint);
      const amount = held.get(mint)!;
      const m = t?.coingeckoId ? live.get(t.coingeckoId) : undefined;
      const priceUsd = trustedPrice(t, m?.current_price ?? null);
      const symbol = (t?.symbol ?? "").toUpperCase();
      return { mint, symbol, name: t?.name ?? null, image: t?.image ?? m?.image ?? null, amount, priceUsd, valueUsd: priceUsd ? amount * priceUsd : null, chain: "solana", coingeckoId: t?.coingeckoId ?? null, change24h: m?.price_change_percentage_24h ?? null, stable: isStable(t?.coingeckoId) };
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
 * only the small per-chain list is cached, not CoinGecko's full coin list. The prices in it are a
 * fallback: what a wallet holds is priced live afterwards.
 */
async function evmCoins(): Promise<EvmCoin[]> {
  "use cache";
  type Row = { id: string; symbol: string; name: string; image: string; current_price: number | null; price_change_percentage_24h: number | null };
  const [p1, p2, list] = await Promise.all([
    cg<Row[]>("wallet_coins", "/coins/markets", { vs_currency: "usd", order: "market_cap_desc", per_page: "250", page: "1" }),
    cg<Row[]>("wallet_coins", "/coins/markets", { vs_currency: "usd", order: "market_cap_desc", per_page: "250", page: "2" }),
    cg<{ id: string; platforms?: Record<string, string> }[]>("wallet_coins", "/coins/list", { include_platform: "true" }),
  ]);
  // A list missing any of its three parts is built again within a minute, not kept for hours.
  if (p1 && p2 && list) cacheLife("hours");
  else cacheLife(FAILED);
  // Without the contracts only gas tokens could be looked for, and the wallet would pass for a nearly empty one.
  if (!list) return [];
  const platforms = new Map(list.map((c) => [c.id, c.platforms ?? {}]));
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

/** A token at the price and 24h change CoinGecko has now, keeping what it had where there is no fresh answer. */
export function repriced(token: Token, now: { current_price: number | null; price_change_percentage_24h: number | null } | undefined): Token {
  const priceUsd = now?.current_price ?? token.priceUsd;
  return { ...token, priceUsd, valueUsd: priceUsd === null ? null : token.amount * priceUsd, change24h: now?.price_change_percentage_24h ?? token.change24h };
}

/** Live prices for the coins actually held, laid over the hours-old ones from the coin list. */
async function livePrices(tokens: Token[]): Promise<Token[]> {
  const ids = tokens.map((t) => t.coingeckoId).filter((id): id is string => !!id);
  const live = new Map((await markets(ids).catch(() => [])).map((m) => [m.id, m]));
  return tokens.map((t) => repriced(t, t.coingeckoId ? live.get(t.coingeckoId) : undefined));
}

/** What one wallet holds, and the networks (by name) that could not be read for it. */
interface Holdings {
  tokens: Token[];
  failed: string[];
}

async function evmHoldings(address: string): Promise<Holdings> {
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
        out.push({ mint: `${chain.id}:${c.contracts[chain.id]}`, symbol: c.symbol, name: c.name, image: c.image, amount, priceUsd: c.price, valueUsd: c.price === null ? null : amount * c.price, chain: chain.id, coingeckoId: c.id, change24h: c.change24h, stable: isStable(c.id) });
      }
      return out;
    }),
  );
  if (results.every((r) => r.status === "rejected")) throw new ShownError("The EVM networks didn't answer. Try again in a moment.");
  const tokens = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  // Networks that answered are kept; the ones that did not are named, so a missing token is not taken for a sold one.
  const failed = EVM_CHAINS.filter((_, i) => results[i]!.status === "rejected").map((chain) => chain.name);
  return { tokens: finish(await livePrices(tokens)), failed };
}

/** A read that got only some networks: handed to whoever is waiting on it, but read again next time. */
class PartialRead extends Error {
  constructor(readonly holdings: Holdings) {
    super("Some networks could not be read.");
  }
}

/** How long one wallet's holdings are reused. */
const HOLDINGS_MS = 60_000;

/**
 * One wallet's holdings, read once a minute at most however many places ask: the profile, the
 * Holdings module and the brief showing the same wallet cost one read between them. Only a complete
 * read is reused; a failed or partial one is tried again by the next to ask.
 */
function holdingsOf(network: WalletNetwork, raw: string): Promise<Holdings> {
  // EVM addresses are case-insensitive: one spelling, one read.
  const address = network === "ethereum" ? raw.toLowerCase() : raw;
  return shared(`wallet:${network}:${address}`, HOLDINGS_MS, async () => {
    const holdings = network === "solana" ? { tokens: await solanaHoldings(address), failed: [] } : await evmHoldings(address);
    if (holdings.failed.length > 0) throw new PartialRead(holdings);
    return holdings;
  }).catch((err: unknown) => {
    if (err instanceof PartialRead) return err.holdings;
    throw err;
  });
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
  const { tokens, failed } = await holdingsOf(network, address);
  return { address, network, tokens, calls: await callsOn(tokens, 90, hidden), ...(failed.length > 0 ? { failed } : {}) };
}

const WALLET_NAME = /^(?:[a-z0-9_-]{1,63}\.)+(?:eth|sol)$/;
const NAME_MS = 5000;
const HOUR_MS = 3_600_000;

/** Whether this is a wallet name that can be looked up: an ENS name (.eth) or a Solana one (.sol), in plain characters. */
export const isWalletName = (value: string) => value.length <= 100 && WALLET_NAME.test(value.toLowerCase());

/** Who a .sol name points to, asked of the Solana Name Service's own lookup. */
async function solAddress(name: string): Promise<string | null> {
  const res = await fetch(`https://sdk-proxy.sns.id/resolve/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(NAME_MS) });
  const body = (await res.json()) as { s?: unknown; result?: unknown } | null;
  return res.ok && body?.s === "ok" && typeof body.result === "string" ? body.result : null;
}

/**
 * The address behind an ENS (.eth) or Solana (.sol) name, or null when there is none or the lookup
 * fails. ENS is read from Ethereum itself; .sol names from the Solana Name Service. Either way the
 * answer is believed only as far as being a well-formed address of the right network. A name that
 * resolved is remembered for an hour; one that did not is asked about again.
 */
export function resolveWalletName(value: string): Promise<string | null> {
  const name = value.trim().toLowerCase();
  if (!isWalletName(name)) return Promise.resolve(null);
  const ens = name.endsWith(".eth");
  return shared(`wallet-name:${name}`, HOUR_MS, async () => {
    const address = ens ? await ensAddress(name, NAME_MS) : await solAddress(name);
    if (!address || !(ens ? isEvmAddress(address) : isSolanaAddress(address))) throw new Error("No wallet for that name.");
    return address;
  }).catch(() => null);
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
  /** Networks, by name, that could not be read for a wallet that otherwise was: its tokens there are missing. */
  failedNetworks?: string[];
}

/** How many wallets a person can keep: every one of them is read each time their holdings are shown. */
export const MAX_WALLETS = 5;

/**
 * Remember a wallet and make it the owner's primary one. False when it is not saved yet and they
 * already keep MAX_WALLETS: the limit is checked by the same statement that adds the row, with one
 * add at a time per owner, so several adds arriving together cannot each slip under it.
 */
export async function saveWallet(owner: string | null, network: WalletNetwork, address: string): Promise<boolean> {
  return (await getDb()).tx(async (q) => {
    await q.query(`select pg_advisory_xact_lock(hashtext($1))`, [`kingmaker.wallets:${owner ?? "local"}`]);
    // A wallet used to sign in may be saved in checksum case: match it either way.
    const same = `user_id is not distinct from $1 and network = $2 and lower(address) = lower($3)`;
    await q.query(
      `insert into wallets (user_id, network, address)
       select $1, $2, $3
        where not exists (select 1 from wallets where ${same})
          and (select count(*) from wallets where user_id is not distinct from $1) < $4
       on conflict do nothing`,
      [owner, network, address, MAX_WALLETS],
    );
    const { rows } = await q.query(`select 1 from wallets where ${same}`, [owner, network, address]);
    if (rows.length === 0) return false;
    await q.query(`update wallets set is_primary = (network = $2 and lower(address) = lower($3)) where user_id is not distinct from $1`, [owner, network, address]);
    return true;
  });
}

/**
 * Everything a person holds across their saved wallets (up to MAX_WALLETS), merged by coin so the same
 * token on two chains or in two wallets is one position. Used by the brief and the research agent.
 */
export async function readPortfolio(owner: string | null): Promise<Portfolio> {
  const rows = await query<{ address: string; network: WalletNetwork }>(
    `select address, network from wallets where user_id is not distinct from $1 and network in ('solana', 'ethereum') order by is_primary desc, created_at desc limit $2`,
    [owner, MAX_WALLETS],
  );
  const reads = await Promise.allSettled(rows.map((w) => holdingsOf(w.network, w.address)));
  const merged = new Map<string, Token>();
  for (const r of reads) {
    if (r.status !== "fulfilled") continue;
    for (const t of r.value.tokens) {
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
  const failedNetworks = [...new Set(reads.flatMap((r) => (r.status === "fulfilled" ? r.value.failed : [])))];
  return {
    wallets: rows,
    tokens,
    totalUsd: tokens.reduce((n, t) => n + (t.valueUsd ?? 0), 0),
    failed: rows.filter((_, i) => reads[i]!.status === "rejected").map((w) => w.address),
    ...(failedNetworks.length > 0 ? { failedNetworks } : {}),
  };
}
