# Deploying Kingmaker

Three pieces, each in its own place:

| Piece | Where | What it does | Cost |
|---|---|---|---|
| Database and sign-in | Supabase (already set up, Oregon `us-west-2`) | Everything is stored here; both pieces below read and write it | Free plan |
| Web app | Vercel, region `pdx1` (Oregon, next to the database) | The site people use: feed, research, markets, sources | Free (Hobby) while it is non-commercial; Pro is $20 a month once it is sold |
| Worker | An always-on container (Railway recommended), or your Mac | Fetches sources on their schedules, reads them with Claude, prices and marks calls, writes the daily brief, runs any refresh asked for in the app | About $5 a month on Railway; free on your Mac while it stays on |

The paid APIs (X, Claude, CoinGecko, Hyperdash) are spent by the same budget limits as now, wherever
the pieces run. See `npm run cli -- budget`.

## 1. Database connection strings (Supabase)

Supabase dashboard → Connect → Connection string. Two kinds:

- **Transaction pooler, port 6543**: for the web app. Hosted, many copies of the app run at once; this
  pooler shares a few database connections between all of them. The session pooler (port 5432) allows
  only 15 connections in total and fails with "max clients reached" as soon as several copies run.
- **Session pooler, port 5432**: fine for the worker (one long-running process), and for migrations.

The Supabase root certificate is built in, so `DATABASE_SSL_CA` is not needed on either host.

Sign-in: Authentication → URL Configuration. Set **Site URL** to the Vercel address
(`https://<project>.vercel.app` or your domain) and add `https://<that address>/auth/callback` to
**Redirect URLs**. Keep `http://localhost:3000/auth/callback` for local work.

## 2. The worker (Railway)

Railway builds from the code on GitHub, so the worker files (`Dockerfile.worker`, `railway.json`)
must be pushed first. `railway.json` already points Railway at `Dockerfile.worker` and restarts the
worker if it crashes.

1. railway.com → sign up with GitHub → choose the **Hobby** plan ($5 a month, which includes $5 of
   usage; this worker uses less).
2. New Project → Deploy from GitHub repo → give Railway access to this repository → select it.
   It is a background worker: do not add a domain or a port.
3. Variables → Raw Editor: paste these lines with the values from your `.env` (you paste them;
   they never go in the repository):

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | Session pooler (port 5432) or transaction pooler (6543) string |
   | `DATABASE_POOL_MAX` | `3` |
   | `ANTHROPIC_API_KEY`, `X_BEARER_TOKEN`, `COINGECKO_API_KEY`, `HYPERDASH_API_KEY` | as in `.env` |
   | `IMAP_HOST`, `IMAP_PASSWORD` | the newsletter inbox, as in `.env` (the login is the inbox address the email feed follows) |
   | `BRIEF_HOUR_UTC` | optional, default `12` |

4. Deploy (Railway starts one as soon as the variables are saved). The log shows `worker serving`,
   then a line whenever a pass finds calls or a refresh is asked for.
5. Turn automatic refresh back on in the app (Home → Refresh). While it is off the worker only runs
   when someone presses Refresh.

It runs `npm run worker` (`cli.ts serve`): a pass over whatever is due every minute (X lists every
5 minutes, YouTube lives every 5, newsletters every 2, Hyperliquid traders every 30, other shows
every 15 to 60), and a full refresh within about 5 seconds whenever an admin presses Refresh in the
app. Turning automatic refresh off in the app pauses the scheduled passes.

Only one worker should run at a time: stop any `npm run worker` on your Mac once the hosted one is up.

**Check after the first hour:** YouTube sometimes refuses caption requests from data-centre
addresses. If new episodes stay on "pending transcript" (Sources → Manage), run the worker on your
Mac instead, where captions work.

**Free alternative:** run `npm run worker` on your Mac and keep it awake and online (System Settings
→ Battery → prevent sleep on power adapter). Same behaviour; it stops when the Mac sleeps.

## 3. The web app (Vercel)

1. vercel.com → Add New → Project → import this repository.
2. **Root Directory**: `apps/web` (Framework: Next.js is detected). Leave "Include files outside the
   root directory" on: the app uses `packages/core`.
3. The region comes from `apps/web/vercel.json` (`pdx1`, Oregon). Check it under Settings → Functions.
4. Environment Variables:

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | **Transaction pooler (port 6543)** string |
   | `DATABASE_POOL_MAX` | `2` |
   | `REFRESH_RUNNER` | `worker` |
   | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | as in `.env` |
   | `ANTHROPIC_API_KEY`, `COINGECKO_API_KEY`, `HYPERDASH_API_KEY` | as in `.env` (the app has no use for the X token or the inbox) |
   | `SIGNUP_MODE` | `open` to let anyone sign up (otherwise new accounts wait for approval) |
   | `INVITE_CODE`, `INVITE_MAX_ACCOUNTS` | optional: an invite link at `/join/<code>` that skips the waitlist, for up to 50 accounts by default (code: 8 or more characters, letters and digits mixed) |
   | `CONTACT_EMAIL` | shown on the privacy and terms pages |
   | `RESEARCH_DAILY_QUESTIONS`, `MEMBER_AI_SHARE` | optional, defaults 20 and 0.5 |

5. Deploy, then sign in once with your own account first: the first account to sign in becomes the
   admin.

## 4. After deploying

- Open the site signed out (a new visitor's first view), then signed in; check Home, Research, Markets,
  Sources, a call's chart, and Refresh (admin) moving through its steps.
- `npm run cli -- budget` from your Mac shows spend against the limits for everything, hosted or not.
- Prices on screen come from CoinGecko (the price every 10 seconds at most, the market list every
  minute); they do not depend on the worker.
