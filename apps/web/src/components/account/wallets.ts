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
      eth.push({ id: "eth:injected", name: "Browser wallet", icon: null, chain: "ethereum", prepare: async () => ({ chain: "ethereum", wallet: legacy }) });
    }
    onChange([...sol, ...eth]);
  };

  const onAnnounce = (e: Event) => {
    const { info, provider } = (e as CustomEvent<Eip6963Detail>).detail;
    if (!info?.uuid || evm.has(info.rdns)) return;
    evm.set(info.rdns, { id: `eth:${info.rdns}`, name: info.name, icon: info.icon, chain: "ethereum", prepare: async () => ({ chain: "ethereum", wallet: provider }) });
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

/** Plain words for what went wrong. */
export function walletError(err: unknown, name: string): string {
  const e = err as { code?: number; message?: string } | null;
  const message = e?.message ?? String(err);
  if (e?.code === 4001 || /reject|denied|cancel|declin|closed/i.test(message)) return `You cancelled in ${name}.`;
  if (/provider is disabled|web3/i.test(message) && /disabled/i.test(message)) return "Wallet sign-in isn't switched on for this app yet.";
  if (/rate limit/i.test(message)) return "Too many attempts. Wait a minute and try again.";
  return `${name} couldn't sign in. Try again.`;
}

/** On a phone with no wallet extension, open this page inside the wallet's own browser. */
export function mobileWalletLinks(url: string) {
  const u = encodeURIComponent(url);
  const ref = encodeURIComponent(new URL(url).origin);
  return [
    { name: "Phantom", href: `https://phantom.app/ul/browse/${u}?ref=${ref}` },
    { name: "Solflare", href: `https://solflare.com/ul/v1/browse/${u}?ref=${ref}` },
    { name: "MetaMask", href: `https://metamask.app.link/dapp/${url.replace(/^https?:\/\//, "")}` },
  ];
}
