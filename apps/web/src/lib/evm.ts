/**
 * Reading EVM balances with plain JSON-RPC: no indexer and no API key. Standard RPC has no call
 * that lists every token an address holds (Solana does), so balances are asked for a known list of
 * token contracts in one Multicall3 request per chain. Pure functions, no app imports, so they can
 * be tested on their own.
 */

export interface EvmChain {
  /** Our name for the chain. */
  id: string;
  /** CoinGecko's asset platform id, used to find token contracts on this chain. */
  platform: string;
  /** CoinGecko coin id of the chain's native gas token. */
  native: string;
  rpc: string;
}

export const EVM_CHAINS: EvmChain[] = [
  { id: "ethereum", platform: "ethereum", native: "ethereum", rpc: process.env.ETHEREUM_RPC_URL ?? "https://ethereum-rpc.publicnode.com" },
  { id: "base", platform: "base", native: "ethereum", rpc: process.env.BASE_RPC_URL ?? "https://base-rpc.publicnode.com" },
  { id: "arbitrum", platform: "arbitrum-one", native: "ethereum", rpc: process.env.ARBITRUM_RPC_URL ?? "https://arbitrum-one-rpc.publicnode.com" },
  { id: "optimism", platform: "optimistic-ethereum", native: "ethereum", rpc: process.env.OPTIMISM_RPC_URL ?? "https://optimism-rpc.publicnode.com" },
  { id: "bsc", platform: "binance-smart-chain", native: "binancecoin", rpc: process.env.BSC_RPC_URL ?? "https://bsc-rpc.publicnode.com" },
];

/** Deployed at the same address on every chain above. */
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE3 = "82ad56cb"; // aggregate3((address,bool,bytes)[])
const BALANCE_OF = "70a08231"; // balanceOf(address)
const DECIMALS = "313ce567"; // decimals()

export const isEvmAddress = (value: string) => /^0x[0-9a-fA-F]{40}$/.test(value);

const word = (hex: string) => hex.padStart(64, "0");
const num = (n: number) => word(n.toString(16));

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = (await res.json().catch(() => ({}))) as { result?: T; error?: { message: string } };
  if (!res.ok || body.error || body.result === undefined) throw new Error(body.error?.message ?? `RPC ${res.status}`);
  return body.result;
}

/** ABI-encode aggregate3 for calls that all carry the same small calldata length. */
export function encodeAggregate3(calls: { target: string; data: string }[]): string {
  const tuples = calls.map(({ target, data }) => {
    const bytes = data.replace(/^0x/, "");
    const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0");
    // target, allowFailure = true, offset of the bytes within the tuple (three words in), then the bytes.
    return word(target.slice(2).toLowerCase()) + num(1) + num(0x60) + num(bytes.length / 2) + padded;
  });
  let offset = calls.length * 32;
  const offsets = tuples.map((t) => {
    const at = offset;
    offset += t.length / 2;
    return num(at);
  });
  return `0x${AGGREGATE3}${num(0x20)}${num(calls.length)}${offsets.join("")}${tuples.join("")}`;
}

/** Decode aggregate3's (bool success, bytes returnData)[] into one value per call, null where it failed. */
export function decodeAggregate3(hex: string): (string | null)[] {
  const data = hex.replace(/^0x/, "");
  const at = (byte: number) => parseInt(data.slice(byte * 2, byte * 2 + 64), 16);
  const array = at(0);
  const count = at(array);
  const base = array + 32;
  const out: (string | null)[] = [];
  for (let i = 0; i < count; i++) {
    const tuple = base + at(base + i * 32);
    const ok = at(tuple) === 1;
    const bytesAt = tuple + at(tuple + 32);
    const length = at(bytesAt);
    out.push(ok && length > 0 ? data.slice((bytesAt + 32) * 2, (bytesAt + 32 + length) * 2) : null);
  }
  return out;
}

const toUnits = (raw: bigint, decimals: number) => Number(raw) / 10 ** decimals;

/** Raw balances for the given contracts on one chain: only the nonzero ones, with decimals applied. */
export async function chainBalances(chain: EvmChain, owner: string, contracts: string[]): Promise<{ native: number; tokens: Map<string, number> }> {
  const addr = word(owner.slice(2).toLowerCase());
  const nativeHex = await rpc<string>(chain.rpc, "eth_getBalance", [owner, "latest"]);
  const tokens = new Map<string, number>();
  const held: { contract: string; raw: bigint }[] = [];
  // Chunks keep each request well under public RPCs' gas and size caps.
  for (let i = 0; i < contracts.length; i += 150) {
    const batch = contracts.slice(i, i + 150);
    const result = await rpc<string>(chain.rpc, "eth_call", [{ to: MULTICALL3, data: encodeAggregate3(batch.map((target) => ({ target, data: BALANCE_OF + addr }))) }, "latest"]);
    decodeAggregate3(result).forEach((value, j) => {
      if (!value) return;
      const raw = BigInt(`0x${value.slice(0, 64)}`);
      if (raw > BigInt(0)) held.push({ contract: batch[j]!, raw });
    });
  }
  if (held.length > 0) {
    const result = await rpc<string>(chain.rpc, "eth_call", [{ to: MULTICALL3, data: encodeAggregate3(held.map((h) => ({ target: h.contract, data: DECIMALS }))) }, "latest"]);
    decodeAggregate3(result).forEach((value, j) => {
      const decimals = value ? parseInt(value.slice(0, 64), 16) : NaN;
      if (Number.isFinite(decimals) && decimals <= 36) tokens.set(held[j]!.contract.toLowerCase(), toUnits(held[j]!.raw, decimals));
    });
  }
  return { native: toUnits(BigInt(nativeHex), 18), tokens };
}
