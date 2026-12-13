/**
 * Reading EVM balances with plain JSON-RPC: no indexer and no API key. Standard RPC has no call
 * that lists every token an address holds (Solana does), so balances are asked for a known list of
 * token contracts in one Multicall3 request per chain. Pure functions, no app imports, so they can
 * be tested on their own.
 */

export interface EvmChain {
  /** Our name for the chain. */
  id: string;
  /** The name people know it by, for messages. */
  name: string;
  /** CoinGecko's asset platform id, used to find token contracts on this chain. */
  platform: string;
  /** CoinGecko coin id of the chain's native gas token. */
  native: string;
  rpc: string;
}

export const EVM_CHAINS: EvmChain[] = [
  { id: "ethereum", name: "Ethereum", platform: "ethereum", native: "ethereum", rpc: process.env.ETHEREUM_RPC_URL ?? "https://ethereum-rpc.publicnode.com" },
  { id: "base", name: "Base", platform: "base", native: "ethereum", rpc: process.env.BASE_RPC_URL ?? "https://base-rpc.publicnode.com" },
  { id: "arbitrum", name: "Arbitrum", platform: "arbitrum-one", native: "ethereum", rpc: process.env.ARBITRUM_RPC_URL ?? "https://arbitrum-one-rpc.publicnode.com" },
  { id: "optimism", name: "Optimism", platform: "optimistic-ethereum", native: "ethereum", rpc: process.env.OPTIMISM_RPC_URL ?? "https://optimism-rpc.publicnode.com" },
  { id: "bsc", name: "BNB Chain", platform: "binance-smart-chain", native: "binancecoin", rpc: process.env.BSC_RPC_URL ?? "https://bsc-rpc.publicnode.com" },
];

/** Deployed at the same address on every chain above. */
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE3 = "82ad56cb"; // aggregate3((address,bool,bytes)[])
const BALANCE_OF = "70a08231"; // balanceOf(address)
const DECIMALS = "313ce567"; // decimals()

export const isEvmAddress = (value: string) => /^0x[0-9a-fA-F]{40}$/.test(value);

const word = (hex: string) => hex.padStart(64, "0");
const num = (n: number) => word(n.toString(16));

/** One JSON-RPC call. A node that does not answer within `timeoutMs` fails like any other error. */
async function rpc<T>(url: string, method: string, params: unknown[], timeoutMs = 8000): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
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

const MASK64 = (BigInt(1) << BigInt(64)) - BigInt(1);
const rotl = (x: bigint, n: number) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK64);

/** The Keccak-f[1600] permutation over 25 lanes of 64 bits, lane (x, y) at index x + 5y. */
function permute(s: bigint[]): void {
  let lfsr = 1;
  for (let round = 0; round < 24; round++) {
    const columns = [0, 1, 2, 3, 4].map((x) => s[x]! ^ s[x + 5]! ^ s[x + 10]! ^ s[x + 15]! ^ s[x + 20]!);
    for (let x = 0; x < 5; x++) {
      const d = columns[(x + 4) % 5]! ^ rotl(columns[(x + 1) % 5]!, 1);
      for (let y = 0; y < 25; y += 5) s[x + y] = s[x + y]! ^ d;
    }
    let x = 1;
    let y = 0;
    let moving = s[1]!;
    for (let t = 0; t < 24; t++) {
      [x, y] = [y, (2 * x + 3 * y) % 5];
      const next = s[x + 5 * y]!;
      s[x + 5 * y] = rotl(moving, (((t + 1) * (t + 2)) / 2) % 64);
      moving = next;
    }
    for (let row = 0; row < 25; row += 5) {
      const lanes = s.slice(row, row + 5);
      for (let i = 0; i < 5; i++) s[row + i] = lanes[i]! ^ (~lanes[(i + 1) % 5]! & lanes[(i + 2) % 5]!);
    }
    for (let j = 0; j < 7; j++) {
      lfsr = ((lfsr << 1) ^ ((lfsr >> 7) * 0x71)) % 256;
      if (lfsr & 2) s[0] = s[0]! ^ (BigInt(1) << BigInt((1 << j) - 1));
    }
  }
}

/**
 * Keccak-256, the hash Ethereum names are built on, as 64 hex characters. Node's own "sha3-256" is
 * the later standard with different padding and gives different answers, so it is written out here.
 */
export function keccak256(input: Uint8Array): string {
  const rate = 136;
  const padded = new Uint8Array(Math.ceil((input.length + 1) / rate) * rate);
  padded.set(input);
  padded[input.length] = 0x01;
  padded[padded.length - 1] = padded[padded.length - 1]! | 0x80;
  const s: bigint[] = new Array<bigint>(25).fill(BigInt(0));
  for (let block = 0; block < padded.length; block += rate) {
    for (let i = 0; i < rate; i++) s[i >> 3] = s[i >> 3]! ^ (BigInt(padded[block + i]!) << BigInt(8 * (i & 7)));
    permute(s);
  }
  let out = "";
  for (let i = 0; i < 32; i++) out += Number((s[i >> 3]! >> BigInt(8 * (i & 7))) & BigInt(0xff)).toString(16).padStart(2, "0");
  return out;
}

const utf8 = (text: string) => new TextEncoder().encode(text);
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
const toHex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

/** ENS's id for a name: each label hashed into the one to its right, as 64 hex characters. */
export function namehash(name: string): string {
  let node = "0".repeat(64);
  for (const label of name.split(".").reverse()) node = keccak256(fromHex(node + keccak256(utf8(label))));
  return node;
}

/** A name as DNS writes it: each label behind its length, closed by a zero. Hex. */
export function dnsName(name: string): string {
  return name.split(".").map((label) => num(utf8(label).length).slice(-2) + toHex(utf8(label))).join("") + "00";
}

/**
 * ENS's Universal Resolver on Ethereum: one call that finds a name's resolver and asks it, which is
 * how ENS says names should be read. It is given the name and the question to put to the resolver.
 */
const ENS_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const RESOLVE = "9061b923"; // resolve(bytes name, bytes data)
const ADDR = "3b3b57de"; // addr(bytes32 node)

const bytesArg = (hex: string) => num(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");

/** The call that asks the Universal Resolver for a name's Ethereum address. */
export function encodeEnsResolve(name: string): string {
  const first = bytesArg(dnsName(name));
  return `0x${RESOLVE}${num(0x40)}${num(0x40 + first.length / 2)}${first}${bytesArg(ADDR + namehash(name))}`;
}

/** The address in the Universal Resolver's answer (bytes result, address resolver), or null when there is none. */
export function decodeEnsAddress(hex: string): string | null {
  const data = hex.replace(/^0x/, "");
  const at = (byte: number) => parseInt(data.slice(byte * 2, byte * 2 + 64), 16);
  const result = at(0);
  if (at(result) !== 32) return null;
  const address = `0x${data.slice((result + 32) * 2 + 24, (result + 64) * 2)}`;
  return isEvmAddress(address) && !/^0x0{40}$/.test(address) ? address : null;
}

/**
 * The address an ENS name points to, read from Ethereum itself, or null when it points nowhere.
 * Only plain names are handled (letters, digits, hyphens and underscores, already lowercase): the
 * caller checks that. Throws when the node fails or the name has no resolver.
 */
export async function ensAddress(name: string, timeoutMs = 5000): Promise<string | null> {
  const result = await rpc<string>(EVM_CHAINS[0]!.rpc, "eth_call", [{ to: ENS_RESOLVER, data: encodeEnsResolve(name) }, "latest"], timeoutMs);
  return decodeEnsAddress(result);
}
