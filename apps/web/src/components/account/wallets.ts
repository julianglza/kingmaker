"use client";

import type { SolanaSignInFeature, SolanaSignMessageFeature } from "@solana/wallet-standard-features";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { StandardConnectFeature } from "@wallet-standard/features";
import type { EthereumWallet, SolanaWallet } from "@supabase/supabase-js";
import type { Chain } from "@/lib/identity";

/** A wallet found in this browser, ready to sign a sign-in message. */
export interface FoundWallet {
  id: string;
  name: string;
  icon: string | null;
  chain: Chain;
  /**
   * Ask the wallet for what Supabase needs to verify the sign-in. `plain` skips a Solana wallet's
   * one-step "Sign in" and uses connect and sign-message instead.
   */
  prepare(opts?: { plain?: boolean }): Promise<{ chain: "solana"; wallet: SolanaWallet } | { chain: "ethereum"; wallet: EthereumWallet }>;
  /** Ask the wallet which address it holds, to watch it. It connects; nothing is signed. */
  address(): Promise<string>;
}

/**
 * Solana wallets announce themselves through the Wallet Standard. Prefer the one-step "Sign in with
 * Solana" a wallet offers (connect and sign in one prompt); otherwise connect, then sign a message.
 */
function solana(w: Wallet): FoundWallet {
  return {
    id: `sol:${w.name}`,
    name: w.name,
    icon: w.icon ?? null,
    chain: "solana",
    async address() {
      const connect = (w.features as Partial<StandardConnectFeature>)["standard:connect"];
      if (!connect) throw new Error(`${w.name} cannot share an address`);
      const { accounts } = await connect.connect();
      const account = accounts.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ?? accounts[0];
      if (!account) throw new Error(`${w.name} did not share an account`);
      return account.address;
    },
    async prepare(opts) {
      const signIn = (w.features as Partial<SolanaSignInFeature>)["solana:signIn"];
      if (signIn && !opts?.plain) return { chain: "solana", wallet: { signIn: (...inputs) => signIn.signIn(...(inputs as never[])) as never } };
      const connect = (w.features as Partial<StandardConnectFeature>)["standard:connect"];
      const sign = (w.features as Partial<SolanaSignMessageFeature>)["solana:signMessage"];
      if (!connect || !sign) throw new Error(`${w.name} cannot sign messages`);
      const { accounts } = await connect.connect();
      const account: WalletAccount | undefined = accounts.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ?? accounts[0];
      if (!account) throw new Error(`${w.name} did not share an account`);
      return {
        chain: "solana",
        wallet: {
          publicKey: { toBase58: () => account.address },
          signMessage: async (message: Uint8Array) => (await sign.signMessage({ account, message }))[0]!.signature,
        },
      };
    },
  };
}

/**
 * An Ethereum wallet is asked to connect here, before Supabase asks it to sign. Supabase makes the
 * same request but replaces whatever the wallet answers with one fixed error, so a person who said
 * no, a locked wallet and a request already waiting all looked alike. Asked here, the wallet's own
 * answer reaches walletError; once connected, Supabase's request returns at once.
 */
async function ethereum(provider: EthereumWallet): Promise<{ chain: "ethereum"; wallet: EthereumWallet }> {
  await ethereumAddress(provider);
  return { chain: "ethereum", wallet: provider };
}

/** The account an Ethereum wallet is connected with, asking it to connect if it is not yet. */
async function ethereumAddress(provider: EthereumWallet): Promise<string> {
  const accounts = (await (provider as unknown as { request(args: { method: string }): Promise<unknown> }).request({ method: "eth_requestAccounts" })) as string[] | undefined;
  if (!accounts?.[0]) throw new Error("No accounts available");
  return accounts[0];
}

interface Eip6963Detail {
  info: { uuid: string; name: string; icon: string; rdns: string };
  provider: EthereumWallet;
}

/**
 * Every wallet in the browser, kept current as extensions load (they can announce themselves after
 * the page). Solana wallets come through the Wallet Standard, Ethereum-style ones through EIP-6963;
 * an older Ethereum wallet that only sets window.ethereum is listed as "Browser wallet".
 */
export function watchWallets(onChange: (wallets: FoundWallet[]) => void): () => void {
  const evm = new Map<string, FoundWallet>();
  const standard = getWallets();

  const emit = () => {
    const sol = standard
      .get()
      .filter((w) => w.chains.some((c) => c.startsWith("solana:")))
      .map(solana);
    const eth = [...evm.values()];
    const legacy = (window as unknown as { ethereum?: EthereumWallet }).ethereum;
    if (eth.length === 0 && legacy) {
      eth.push({ id: "eth:injected", name: "Browser wallet", icon: null, chain: "ethereum", prepare: () => ethereum(legacy), address: () => ethereumAddress(legacy) });
    }
    onChange([...sol, ...eth]);
  };

  const onAnnounce = (e: Event) => {
    const { info, provider } = (e as CustomEvent<Eip6963Detail>).detail;
    if (!info?.uuid || evm.has(info.rdns)) return;
    evm.set(info.rdns, { id: `eth:${info.rdns}`, name: info.name, icon: info.icon, chain: "ethereum", prepare: () => ethereum(provider), address: () => ethereumAddress(provider) });
    emit();
  };
  window.addEventListener("eip6963:announceProvider", onAnnounce);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  const offRegister = standard.on("register", emit);
  const offUnregister = standard.on("unregister", emit);
  emit();
  return () => {
    window.removeEventListener("eip6963:announceProvider", onAnnounce);
    offRegister();
    offUnregister();
  };
}

/** Whether the person said no in the wallet, as opposed to something going wrong. */
export function walletDeclined(err: unknown): boolean {
  const e = err as { code?: number; message?: string } | null;
  return e?.code === 4001 || /reject|denied|cancel|declin|closed/i.test(e?.message ?? String(err));
}

/** Plain words for what went wrong. */
export function walletError(err: unknown, name: string): string {
  const e = err as { code?: number; message?: string } | null;
  const message = e?.message ?? String(err);
  if (walletDeclined(err)) return `You cancelled in ${name}.`;
  // The wallet still has an earlier request on screen and will not take another until it is answered.
  if (e?.code === -32002 || /already (pending|processing)/i.test(message)) return `${name} already has a request open. Open ${name}, answer or dismiss it, then try again.`;
  if (/eth_requestAccounts is missing or invalid|no accounts available/i.test(message)) return `${name} didn't connect. Unlock it and approve the connection, then try again.`;
  if (/provider is disabled|web3/i.test(message) && /disabled/i.test(message)) return "Wallet sign-in isn't switched on for this app yet.";
  if (/rate limit/i.test(message)) return "Too many attempts. Wait a minute and try again.";
  return `${name} couldn't sign in. Try again.`;
}

/**
 * On a phone with no wallet extension, open this page inside the wallet's own browser. The address
 * carries a marker, so the page opens there with the sign-in sheet already on the list of wallets
 * instead of leaving the person to find Sign in a second time.
 */
export function mobileWalletLinks(url: string) {
  const page = new URL(url);
  page.searchParams.set("signin", "wallet");
  const target = page.toString();
  const u = encodeURIComponent(target);
  const ref = encodeURIComponent(page.origin);
  return [
    { name: "Phantom", href: `https://phantom.app/ul/browse/${u}?ref=${ref}` },
    { name: "Solflare", href: `https://solflare.com/ul/v1/browse/${u}?ref=${ref}` },
    { name: "MetaMask", href: `https://metamask.app.link/dapp/${target.replace(/^https?:\/\//, "")}` },
  ];
}
