# Kingmaker

**Use it: https://kingmaker.to/join/3flrihlr**  
**Demo video: https://youtu.be/RiQrrPrUpmg**

Kingmaker is on a private waitlist for now to keep API usage under control. The "Use it" link lets
your browser past it: look around without an account, or sign in with a Solana wallet or email and the
account is let in at once.

Every trade call from the people you follow, priced and tracked. Kingmaker reads X accounts, video
shows, newsletters and tracked Hyperliquid wallets, pulls out each call and take with Claude, prices
it with the CoinGecko API at the moment it was made, and marks it to market from then on. You see
who said what, where they agree, where talk and money disagree, and what it means for the tokens in
your own Solana wallet.

![Home: the brief, the feed, the leaderboard, confluence and tracked positions](docs/screenshots/home.jpg)

| | |
|---|---|
| ![Markets: what the sources think, set against the market](docs/screenshots/markets.jpg) | ![A coin's page: its chart with every call marked where it was made](docs/screenshots/asset.jpg) |
| ![Research: the daily brief beside an agent that answers from the feed](docs/screenshots/research.jpg) | |

## What it does

- **Feed.** Calls and takes from every source in one list, each with the price since it was made.
  A call opens in place with its chart, entry, target and stop, and the original post or clip.
- **Scoring.** Each call is marked 1 hour, 24 hours, 7 days and 30 days later and at its own
  horizon, then resolved as a hit or a miss.
- **Confluence.** Where several people stand on the same asset, and where what people say and what
  tracked wallets hold point in different directions.
- **Markets.** A screener over the coins your sources talk about, sectors, derivatives, stablecoins
  and tokenized assets, all from CoinGecko.
- **Your wallet.** Sign in with a Solana wallet and its holdings are matched against the feed.
- **Research.** A daily brief, and an agent that answers questions from the feed and live prices.

## Layout

| Path | What |
|---|---|
| `supabase/migrations` | Postgres schema |
| `packages/core` | Database access, budget guard and usage ledger, shared helpers |
| `apps/web` | Next.js app: feed, prices, trends, analytics, alerts, research agent, daily brief, Solana wallet |
| `apps/worker` | Ingestion (X list, RSS/Atom, YouTube transcripts, Hyperliquid wallets via Hyperdash), LLM extraction, CoinGecko pricing and marking, scheduler, CLI |

## Setup

Requires Node 22 or newer.

```bash
npm install
cp .env.example .env
npm run db:migrate
```

With no `DATABASE_URL`, an embedded Postgres in `./.data` is used, so nothing else needs installing.

Put these in `.env` (every other value there is optional and explained in `.env.example`):

| Key | For |
|---|---|
| `COINGECKO_API_KEY` | Prices, charts, market data and Solana onchain data |
| `ANTHROPIC_API_KEY` | Extracting calls, the brief and the research agent |
| `X_BEARER_TOKEN` | Reading an X list. Leave it out to run on shows and newsletters only |

Then, to see it working with one show and no X access:

```bash
npm run cli -- feed:add youtube @SomeShow
npm run cli -- ingest && npm run cli -- extract && npm run cli -- price && npm run cli -- mark
npm run web        # http://localhost:3000
```

## Commands

```bash
npm run cli -- feed:add x_list <list-id> --name "Traders"
npm run cli -- feed:add rss https://example.com/feed
npm run cli -- feed:add youtube @SomeShow
npm run cli -- traders:sync  # track the wallets in apps/worker/seeds/hyperdash-wallets.json
npm run cli -- ingest        # poll every feed once
npm run cli -- extract       # extract calls and takes from new items with Claude
npm run cli -- read          # write our read of recent X posts that produced a call or take
npm run cli -- price         # resolve assets and the price at the time of each call
npm run cli -- mark          # mark open calls to market
npm run cli -- signals       # recent signals
npm run cli -- x:check       # check that displayed X posts are still on X; remove the ones that are gone
npm run cli -- x:remove <post url or id>  # remove one X post on request, for good
npm run worker               # poll continuously
npm run cli -- budget        # spend against limits
npm run cli -- runs          # recent ingestion runs
npm run cli -- brief         # write today's brief
npm run web                  # the app, at http://localhost:3000
npm test
```

Run `npm run cli` with no arguments for the full list.

## Spend limits

Every paid call is reserved against a daily ceiling and a monthly cap before it is made, and is
refused if it would exceed either. The actual cost is then written to `usage_ledger`.

```bash
npm run cli -- budget:set x --daily 2 --monthly 30
npm run cli -- budget:set x --enabled false     # stop all X spend
```

Defaults: X 2 USD a day and 30 USD a month; Anthropic 2 USD and 40 USD; CoinGecko and Hyperdash
15,000 and 450,000 credits each. Also set a spending limit in the X developer console as a backstop: the
ledger is this app's estimate of the bill, not the bill itself.

X list options (`--config '<json>'`): `initialBackfill` (default 20), `maxPagesPerRun` (3),
`expandQuotes` (false; each quoted post is billed as another read), `includeReposts` (false).

## How a call is scored

An extracted call is priced with CoinGecko at the time it was made, then again 1 hour, 24 hours,
7 days and 30 days later and at its own horizon (an estimate from the kind of trade when the source gave no timeframe (7 days as the last fallback)). At
its horizon it resolves: a hit if the direction-adjusted return is positive, otherwise a miss.
Stocks and commodities are priced through tokenized versions, preferring Solana xStocks. Takes
are never scored. A position imported from a Hyperliquid wallet is a call with the trader's real
entry and leverage, resolved by the real exit and PnL when the position closes.

## The app

`npm run web` starts the app. It reads the same database and `.env` as the worker. Without the
Supabase values below there is no sign-in: one person uses it and owns everything, which is the
way to run it locally.

| Page | What it shows |
|---|---|
| Home | A grid of modules you arrange: the feed (calls and takes, Hyperliquid positions counted as calls, each opening in place with its chart and numbers), watchlist, trader positions, liquidations, fear & greed, ETF flows and more |
| Markets | Overview (market state, what your sources think, sectors, movers), Coins (a screener over your sources' coins, the top 250 or DEX pools, with Overview, Sources, Returns and Valuation columns), Sectors (CoinGecko categories weighted by market cap: a week of performance, sizes, movers, members), Derivatives, and Capital (stablecoin supply and pegs, tokenized stocks and commodities, corporate treasuries, each over a year) |
| Research | The daily brief beside an agent (Claude Opus 5.5) that answers from the feed and live market data |
| Sources | Every source in the feed: X lists, shows with their hosts and guests, and tracked traders, with the calls and takes each has made; signed in, you choose which to hide |
| Profile | Name, handle and photo, sign-in methods, wallets, and the Solana portfolio matched against the feed |
| Settings | Alert rules; for the admin, spend against limits and who has an account |

Each coin and each source also has its own profile, reached by clicking it anywhere in the app. A
coin's page has its market, returns (against the dollar and bitcoin), perpetuals and all-time figures
beside its chart and what your sources said about it.

### Accounts

With `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` set, people sign in with
a wallet (any Solana wallet, or any Ethereum-style one: MetaMask, Rabby, Coinbase Wallet), a code
sent by email, or Google when the Supabase project has it switched on. A wallet signs a one-line
message; no transaction is sent. A wallet with an account on both chains (Phantom, MetaMask) lets
you pick which to sign in with. Signing in for the first time creates the account, and a short first
step asks for a name and handle.

- The first account becomes the admin and takes over what the install kept before sign-in: home
  layout, watchlist, wallet and alerts. Only the admin adds sources, changes spend limits and
  triggers fetches.
- `SIGNUP_MODE=waitlist` (the default) makes the app invite-only. The waitlist page's email box is
  the front door: an address the admin invited from Settings (or an account already let in) gets its
  sign-in code, and any other address goes on the waitlist with no code and no account. Wallet and
  Google sign-ins from someone not let in are signed out and turned away the same way. Inviting an
  address (or letting in a waiting account) emails them a "You're in" note through Resend when
  `RESEND_API_KEY` and `INVITE_EMAIL_FROM` are set.
  `SIGNUP_MODE=open` lets everyone in at once.
- `INVITE_CODE` gives an invite link for the waitlist period: `<site>/join/<code>` lets that browser
  look around, and an account made from it is let in at once, up to `INVITE_MAX_ACCOUNTS` (50 by
  default). Changing or removing the code ends the link.
- Without an account, people can look around the app; edits to the home screen stay in that browser
  and come along when they sign in for the first time.
- An account keeps up to five wallets: the one it signed in with, and others added by address or by
  `.sol` or `.eth` name to watch.
- The server reads Postgres directly, so Supabase's REST API exposes nothing: every table has row
  level security on with no policies, and the public roles have no grants.

In the Supabase dashboard: under Authentication, Sign In / Providers, turn on Email, Google and Web3
Wallet (Solana and Ethereum). Put `{{ .Token }}` in the Magic Link email template (the code is as long as the project's Email OTP
Length, 8 here; set `NEXT_PUBLIC_EMAIL_CODE_LENGTH` if you change it), send
mail through your own SMTP (Supabase's built-in sender is for testing only), and add
`<site>/auth/callback` to the redirect URLs.

### Keeping it fresh

While the app is open, the Refresh button's automatic mode asks every minute whether any feed is
due, and a run starts only when one is, polling just those feeds: the X list every 15 minutes,
shows and Hyperliquid traders hourly (each feed's own interval, set with `feed:set --interval`).
X bills per post read and does not re-bill a post read earlier the same UTC day, so polling often
costs about the same as polling rarely; the cost follows how much the list posts. Prices and the
returns of open calls are read live from CoinGecko every 30 to 60 seconds, so they never wait on a
run. A click on Refresh fetches every source at once. Automatic mode can be turned off in the
button's card.

### Trader pictures

A tracked Hyperliquid wallet can name its owner's X handle (`"x"` in
`apps/worker/seeds/hyperdash-wallets.json`); the trader then shows that X account's picture and
handle. `npm run cli -- avatars:sync` links them, taking the picture from the X list when the account
is on it and looking it up on X otherwise.

## How CoinGecko API is used

- Price at the time of each call (`/coins/{id}/market_chart/range`) and at every mark horizon.
- Asset resolution from tickers and contract addresses (`/search`, onchain token lookup).
- Live prices, 7-day sparklines and charts (`/coins/markets`, `/coins/{id}/market_chart`).
- Tokenized stocks and gold as the price source for stock and commodity calls.
- Onchain data for Solana: trending pools, pool candles for long-tail tokens, and token prices and
  pool liquidity for wallet holdings (a token CoinGecko does not list is only counted when its pools
  hold real money).
- Markets: the coin screener, sectors from CoinGecko categories, derivatives, stablecoins, tokenized
  stocks and commodities, public treasuries, trending coins, and total market cap as the benchmark
  for takes about the market as a whole.

Every request is counted against a daily and monthly credit budget before it is made, and reads
that every open page repeats are shared between visitors, so usage follows the data, not the
audience. Data provided by [CoinGecko](https://www.coingecko.com); on-chain data provided by
[GeckoTerminal](https://www.geckoterminal.com).

## How Solana is used

- Stock calls are priced through Solana tokenized stocks (xStocks) where one exists.
- Long-tail tokens are identified by Solana mint address and priced from Solana DEX pools.
- The Solana pools module and the Onchain tab show pools trending on Solana DEXes.
- Sign in with Solana: Phantom, Solflare, Backpack or any Wallet Standard wallet signs a
  one-line message (no transaction), verified by Supabase Auth. The account is the wallet.
- The wallet you sign in with becomes your portfolio: its holdings, read from Solana and priced
  through CoinGecko, are matched against the feed, so the Profile page and the Holdings module show
  what your sources have said about the tokens you hold. Other addresses can be added to watch,
  by address or by `.sol` name.
- Holdings are read straight from a Solana RPC node (`SOLANA_RPC_URL`; the public endpoint by
  default): the SOL balance and every SPL and Token-2022 account, with NFTs left out.
- On a phone, the sign-in sheet opens the app inside Phantom or Solflare, already on the wallet step.

## Posts from X

Posts are read through the X API and shown as X's display requirements ask: the author's picture,
name and @username linking to their profile, the text as written, the time linking to the post, and
the X logo. Accounts on X are not given a hit rate or a track record. Kingmaker is not affiliated
with X.

## License

Copyright (c) 2026. All rights reserved. The source is published for review; it is not licensed for
reuse.
