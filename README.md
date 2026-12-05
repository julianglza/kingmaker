# Kingmaker

A personal feed of trade calls and takes, extracted from an X list, newsletters and video shows,
priced and marked to market with the CoinGecko API.

Status: steps 1 to 3 of 5 are built: ingestion and storage; extraction with price lookup, mark to
market and Hyperliquid trader import; and the web app with every module. Tuning and polish remain.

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

`npm run web` starts the app. It reads the same database and `.env` as the worker. There is no
sign-in yet: it is a single-owner install, so do not expose it publicly as is.

| Page | What it shows |
|---|---|
| Home | A grid of modules you arrange: the feed (calls and takes, Hyperliquid positions counted as calls, each opening in place with its chart and numbers), watchlist, trader positions, liquidations, fear & greed, ETF flows and more |
| Markets | Overview (market state, what your sources think, sectors, movers), Coins (a screener over your sources' coins, the top 250 or DEX pools, with Overview, Sources, Returns and Valuation columns), Sectors (CoinGecko categories weighted by market cap: a week of performance, sizes, movers, members), Derivatives, and Capital (stablecoin supply and pegs, tokenized stocks and commodities, corporate treasuries, each over a year) |
| Research | The daily brief beside an agent (Claude Opus 5.5) that answers from the feed and live market data |
| Sources | Track record for shows, their guests and tracked traders |
| Settings | Alert rules, spend against limits, source health, and a read-only Solana wallet |

Each coin and each source also has its own profile, reached by clicking it anywhere in the app. A
coin's page has its market, returns (against the dollar and bitcoin), perpetuals and all-time figures
beside its chart and what your sources said about it.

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
- Onchain data for Solana: trending pools, pool candles for long-tail tokens, token prices for wallet holdings.
- Trending coins.

Every request is counted against a daily and monthly credit budget. Market data is by
[CoinGecko](https://www.coingecko.com/en/api).

## How Solana is used

- Stock calls are priced through Solana tokenized stocks (xStocks) where one exists.
- Long-tail tokens are identified by Solana mint address and priced from Solana DEX pools.
- The Solana pools module and the Onchain tab show pools trending on Solana DEXes.
- A Solana wallet (Phantom or a pasted address, read-only) is matched against the feed: the
  Holdings module shows what your sources have said about the tokens it holds.
