import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { charge, createDb, getBudgetStatus, migrate, removePost, setBudget, type Db, type Provider } from '@app/core';
import { evaluateAlerts } from './alerts';
import { syncSourcePictures } from './avatars';
import { generateBrief } from './brief';
import { draftCasts } from './extract/cast';
import { extractPending } from './extract/extract';
import { readPosts } from './extract/read';
import { createAnthropicExtractor } from './extract/llm';
import { resolveYoutubeChannelId, youtubeRef, type YoutubeUploads } from './ingest/rss';
import { createYoutubeTranscriber, processTranscripts } from './ingest/transcripts';
import { checkXPosts, xPostId } from './ingest/x-fresh';
import { backfillXList, backfillXWindow } from './ingest/x-list';
import { refresh, serveLoop } from './refresh';
import { getFeed, listEnabledFeeds, runFeed, runLoop } from './runner';
import { markSignals } from './signals/mark';
import { priceSignals } from './signals/price';
import type { Ctx, FeedKind } from './types';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const MIGRATIONS = path.join(ROOT, 'supabase/migrations');
const DEFAULT_INTERVAL: Record<FeedKind, number> = { x_list: 300, rss: 1800, youtube: 3600, hyperdash: 1800, podcast: 900, email: 120 };
/** Streams are looked for every five minutes: the feed is free, and a stream's calls are the freshest. */
const LIVES_INTERVAL = 300;
const UPLOADS: YoutubeUploads[] = ['all', 'videos', 'lives'];

const USAGE = `Usage: npm run cli -- <command>

  migrate                                   Apply database migrations
  feed:add x_list <list-id> [--name N]      Follow an X list
  feed:add rss <feed-url> [--name N]        Follow a newsletter or blog feed
  feed:add youtube <channel> [--name N]     Follow a YouTube channel (id, URL or @handle)
      [--uploads all|videos|lives]          Only the Videos tab or only the Live tab (default all)
  feed:add podcast <feed-url> [--name N]    Follow a podcast that publishes transcripts (podcast:transcript)
      config: channel (the YouTube channel it is the audio of), recapPattern, titleInclude, titleExclude
  feed:add email <inbox-address> [--name N]  Read email newsletters from a mailbox kept for them, over IMAP
      needs IMAP_HOST and IMAP_PASSWORD (and IMAP_USER when it is not the address); checked every 2 minutes
      options: --interval <seconds>  --config '<json>'
  feed:list                                 Show feeds and their state
  feed:set <feed-id> [--enabled true|false] [--interval <seconds>] [--config '<json>']
  traders:sync                              Track the wallets in apps/worker/seeds/hyperdash-wallets.json
  x:backfill --feed <feed-id> [--limit N]   Fetch the list's N most recent posts once (default 100)
  x:window --feed <feed-id> --from <ISO> --to <ISO>
                                            Fill a stretch the list can no longer reach from each member's timeline
  x:check [--limit N]                       Check that displayed X posts are still on X (N posts, default 60) and remove
                                            the ones X no longer has; free unless a post has to be confirmed through the API
  x:remove <post url or id>                 Remove one stored X post on request (from X or the account's owner):
                                            deletes its signals and empties its content, and it is never stored again
  ingest [--feed <feed-id>]                 Poll feeds once now, then fetch waiting transcripts
  extract [--posts N] [--long N]            Extract signals from N batches of posts and N long items
  reextract [--feed <feed-id>]              Discard extracted signals and queue their items again
  cast:draft [--source <id>] [--all]        Draft the cast of shows that have none (one show, or every show again)
  read [--days N] [--limit N]               Write our read of X posts from the last N days (default 7) that have none
  price                                     Resolve assets and entry prices for new signals
  mark                                      Mark open calls to market
  avatars:sync                              Fetch profile pictures for shows and tracked traders (a trader's X picture when the seed names a handle)
  signals [--limit N]                       Show recent signals
  brief [--date YYYY-MM-DD]                 Write today's brief now, or a missed day's as of 13:00 UTC that day
  alerts                                    Check alert rules now
  serve                                     The hosted worker: a pass over due sources every minute, and any refresh asked for in the app
  refresh [--due]                           One full pass now: fetch, read, price and mark (what the app's Refresh button runs);
                                            --due polls only feeds whose interval has passed (the app's automatic refresh)
  run                                       Poll continuously on each feed's schedule
  budget                                    Show spend against limits
  budget:set <x|anthropic|coingecko|hyperdash> [--daily N] [--monthly N] [--cycle-day 1-28] [--enabled true|false]
  runs [--limit N]                          Show recent ingestion runs
`;

function log(message: string, data?: Record<string, unknown>) {
  console.log(`${new Date().toISOString()} ${message}${data ? ` ${JSON.stringify(data)}` : ''}`);
}

function parseBool(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`Expected true or false, got "${value}"`);
}

function parseNumber(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} must be a non-negative number`);
  return n;
}

function parseJson(value: string | undefined): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  const parsed: unknown = JSON.parse(value);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('--config must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

async function main() {
  const envFile = path.join(ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      interval: { type: 'string' },
      config: { type: 'string' },
      enabled: { type: 'string' },
      feed: { type: 'string' },
      daily: { type: 'string' },
      monthly: { type: 'string' },
      'cycle-day': { type: 'string' },
      limit: { type: 'string' },
      days: { type: 'string' },
      posts: { type: 'string' },
      long: { type: 'string' },
      due: { type: 'boolean' },
      uploads: { type: 'string' },
      date: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      source: { type: 'string' },
      all: { type: 'boolean' },
    },
  });
  const [command, ...args] = positionals;
  if (!command || command === 'help') {
    console.log(USAGE);
    return;
  }

  const url = process.env.DATABASE_URL ?? `pglite://${path.join(ROOT, '.data/pg')}`;
  const caFile = process.env.DATABASE_SSL_CA;
  const db: Db = await createDb(url, { sslCaFile: caFile ? path.resolve(ROOT, caFile) : undefined });
  const ctx: Ctx = {
    db,
    fetch,
    env: process.env,
    now: () => new Date(),
    log,
    transcribe: createYoutubeTranscriber(fetch),
    llm: createAnthropicExtractor(process.env.ANTHROPIC_API_KEY),
  };

  try {
    switch (command) {
      case 'migrate': {
        const applied = await migrate(db, MIGRATIONS);
        console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
        break;
      }
      case 'feed:add': {
        const [kind, ref] = args as [FeedKind | undefined, string | undefined];
        if (!kind || !ref || !['x_list', 'rss', 'youtube', 'podcast', 'email'].includes(kind)) throw new Error('Usage: feed:add <x_list|rss|youtube|podcast|email> <ref>');
        const uploads = (values.uploads ?? 'all') as YoutubeUploads;
        if (!UPLOADS.includes(uploads)) throw new Error('--uploads must be all, videos or lives');
        const externalRef = kind === 'youtube' ? youtubeRef(await resolveYoutubeChannelId(fetch, ref), uploads) : ref;
        const { rows } = await db.query<{ id: string }>(
          `insert into feeds (kind, name, external_ref, poll_interval_seconds, config)
           values ($1, $2, $3, $4, $5::jsonb)
           on conflict (kind, external_ref) do update set name = excluded.name
           returning id`,
          [
            kind,
            values.name ?? `${kind} ${externalRef}`,
            externalRef,
            parseNumber(values.interval, 'interval') ?? (kind === 'youtube' && uploads === 'lives' ? LIVES_INTERVAL : DEFAULT_INTERVAL[kind]),
            JSON.stringify(parseJson(values.config) ?? {}),
          ],
        );
        console.log(`Feed ${rows[0]!.id} (${kind} ${externalRef})`);
        break;
      }
      case 'feed:list': {
        const { rows } = await db.query(
          `select f.id, f.kind, f.name, f.enabled, f.poll_interval_seconds as every_s, f.next_poll_at, f.last_error,
                  (select count(*)::int from items i where i.feed_id = f.id) as items
             from feeds f order by f.created_at`,
        );
        console.table(rows);
        break;
      }
      case 'feed:set': {
        const [id] = args;
        if (!id) throw new Error('Usage: feed:set <feed-id> [--enabled] [--interval] [--config]');
        const config = parseJson(values.config);
        const { rows } = await db.query(
          `update feeds
              set enabled = coalesce($2, enabled),
                  poll_interval_seconds = coalesce($3, poll_interval_seconds),
                  config = coalesce($4::jsonb, config),
                  updated_at = now()
            where id = $1 returning id`,
          [id, parseBool(values.enabled) ?? null, parseNumber(values.interval, 'interval') ?? null, config ? JSON.stringify(config) : null],
        );
        if (rows.length === 0) throw new Error(`No feed ${id}`);
        console.log('Updated.');
        break;
      }
      case 'ingest': {
        const feeds = values.feed ? [await getFeed(ctx, values.feed)] : await listEnabledFeeds(ctx);
        for (const feed of feeds) {
          if (!feed) throw new Error(`No feed ${values.feed}`);
          await runFeed(ctx, feed);
        }
        log('transcripts', await processTranscripts(ctx, 10));
        break;
      }
      case 'traders:sync': {
        const wallets: unknown = JSON.parse(readFileSync(path.join(ROOT, 'apps/worker/seeds/hyperdash-wallets.json'), 'utf8'));
        if (!Array.isArray(wallets)) throw new Error('hyperdash-wallets.json must be a list');
        const existing = await db.query<{ config: Record<string, unknown> }>(
          `select config from feeds where kind = 'hyperdash' and external_ref = 'traders'`,
        );
        const config = { ...(existing.rows[0]?.config ?? {}), wallets };
        await db.query(
          `insert into feeds (kind, name, external_ref, poll_interval_seconds, config)
           values ('hyperdash', 'Hyperliquid traders', 'traders', $1, $2::jsonb)
           on conflict (kind, external_ref) do update set config = excluded.config, updated_at = now()`,
          [parseNumber(values.interval, 'interval') ?? DEFAULT_INTERVAL.hyperdash, JSON.stringify(config)],
        );
        console.log(`Tracking ${wallets.length} wallets.`);
        break;
      }
      case 'x:backfill': {
        const feed = values.feed ? await getFeed(ctx, values.feed) : null;
        if (!feed || feed.kind !== 'x_list') throw new Error('Usage: x:backfill --feed <x-list-feed-id> [--limit N]');
        const result = await backfillXList(ctx, feed, parseNumber(values.limit, 'limit') ?? 100);
        log('x backfill', { fetched: result.fetched, added: result.added, cost: result.cost, stopped: result.denied?.reason });
        break;
      }
      case 'x:window': {
        const feed = values.feed ? await getFeed(ctx, values.feed) : null;
        const from = values.from ? new Date(values.from) : null;
        const to = values.to ? new Date(values.to) : null;
        if (!feed || feed.kind !== 'x_list' || !from || !to || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
          throw new Error('Usage: x:window --feed <x-list-feed-id> --from <ISO time> --to <ISO time>');
        }
        const result = await backfillXWindow(ctx, feed, from, to);
        log('x window', { accounts: result.accounts, fetched: result.fetched, added: result.added, cost: result.cost, stopped: result.denied?.reason });
        break;
      }
      case 'x:check': {
        const limit = parseNumber(values.limit, 'limit');
        if (limit !== undefined && limit < 1) throw new Error('--limit must be at least 1');
        log('x check', { ...(await checkXPosts(ctx, { limit })) });
        break;
      }
      case 'x:remove': {
        const postId = args[0] ? xPostId(args[0]) : null;
        if (!postId) throw new Error('Usage: x:remove <post url or id>  (https://x.com/name/status/123, or 123)');
        const { rows } = await db.query<{ id: string; removed_at: Date | null; removed_reason: string | null }>(
          `select id, removed_at, removed_reason from items where platform = 'x' and external_id = $1`,
          [postId],
        );
        const item = rows[0];
        if (!item) {
          console.log(`No stored post ${postId}: nothing to remove.`);
        } else if (await removePost(db, item.id, 'request')) {
          console.log(`Removed post ${postId}: its signals are deleted and its content is emptied. It will not be stored again.`);
        } else {
          console.log(`Post ${postId} was already removed${item.removed_at ? ` on ${new Date(item.removed_at).toISOString().slice(0, 10)} (${item.removed_reason})` : ''}.`);
        }
        break;
      }
      case 'extract': {
        const stats = await extractPending(ctx, {
          postBatches: parseNumber(values.posts, 'posts') ?? 3,
          longItems: parseNumber(values.long, 'long') ?? 2,
        });
        log('extract', { ...stats });
        break;
      }
      case 'reextract': {
        // Trades imported from wallets are facts, not extractions, and are left alone.
        const scope = values.feed ?? null;
        const removed = await db.query(
          `delete from signals s using items i
            where i.id = s.item_id and s.origin = 'extracted' and ($1::uuid is null or i.feed_id = $1)`,
          [scope],
        );
        const queued = await db.query(
          `update items set extraction_status = 'pending', extraction_attempts = 0, extraction_locked_until = null
            where extraction_status in ('done', 'failed', 'processing') and ($1::uuid is null or feed_id = $1)
            returning id`,
          [scope],
        );
        console.log(`Removed ${(removed as { rowCount?: number }).rowCount ?? 'the'} signals; queued ${queued.rows.length} items.`);
        break;
      }
      case 'cast:draft': {
        // One show (--source <id>), every show again (--all), or the shows that have no cast yet.
        if (values.all) await db.query(`update sources set meta = meta || '{"castRedraft": true}'::jsonb where kind = 'show' and not muted`);
        const result = await draftCasts(ctx, { limit: 100, sourceId: values.source });
        const shows = await db.query<{ name: string; cast: unknown }>(`select name, meta->'cast' as cast from sources where kind = 'show' order by name`);
        for (const show of shows.rows) console.log(`${show.name}: ${JSON.stringify(show.cast ?? null)}`);
        console.log(`Drafted ${result.drafted} casts for $${result.cost.toFixed(3)}.`);
        break;
      }
      case 'price': {
        log('price', { ...(await priceSignals(ctx, parseNumber(values.limit, 'limit') ?? 100)) });
        break;
      }
      case 'read': {
        log('read', { ...(await readPosts(ctx, { days: values.days ? Number(values.days) : 7, limit: values.limit ? Number(values.limit) : 200 })) });
        break;
      }
      case 'mark': {
        log('mark', { ...(await markSignals(ctx)) });
        break;
      }
      case 'avatars:sync': {
        // Shows and newsletters without a picture: the channel picture, or the newsletter site's logo.
        const pictures = await syncSourcePictures(ctx, { limit: 500, force: true });
        console.log(`Shows and newsletters: ${pictures.found} of ${pictures.checked} found.`);
        let updated = 0;
        // Traders with an X handle in the seed file: the picture of that X account. One the list
        // already tracks costs nothing; any other is looked up on X in one request (one user read each).
        const seeded: unknown = JSON.parse(readFileSync(path.join(ROOT, 'apps/worker/seeds/hyperdash-wallets.json'), 'utf8'));
        const handles = new Map<string, string>();
        for (const w of Array.isArray(seeded) ? seeded : []) {
          if (typeof w?.address === 'string' && typeof w?.x === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(w.x)) handles.set(w.address.toLowerCase(), w.x);
        }
        const missing = new Set<string>();
        for (const [address, handle] of handles) {
          const linked = await db.query(
            `update sources t set handle = $2, url = 'https://x.com/' || $2, avatar_url = coalesce(x.avatar_url, t.avatar_url),
                    meta = t.meta || jsonb_build_object('xSourceId', x.id), updated_at = now()
               from sources x
              where t.kind = 'trader' and t.external_id = $1 and x.kind = 'x_account' and lower(x.handle) = lower($2) and x.avatar_url is not null
              returning t.id`,
            [address, handle],
          );
          if (linked.rows.length > 0) updated++;
          else missing.add(handle);
        }
        if (missing.size > 0 && process.env.X_BEARER_TOKEN) {
          const denied = await charge(db, 'x', 'user_lookup', missing.size * 0.01, {}, { handles: [...missing] });
          if (denied) console.log(`Skipped ${missing.size} X lookups: X spend limit reached.`);
          else {
            const url = new URL('https://api.x.com/2/users/by');
            url.searchParams.set('usernames', [...missing].join(','));
            url.searchParams.set('user.fields', 'profile_image_url');
            const res = await fetch(url, { headers: { authorization: `Bearer ${process.env.X_BEARER_TOKEN}` } });
            const body = (await res.json()) as { data?: { username: string; profile_image_url?: string }[] };
            for (const user of body.data ?? []) {
              const address = [...handles].find(([, h]) => h.toLowerCase() === user.username.toLowerCase())?.[0];
              if (!address || !user.profile_image_url) continue;
              await db.query(
                `update sources set handle = $2, url = 'https://x.com/' || $2, avatar_url = $3, updated_at = now() where kind = 'trader' and external_id = $1`,
                [address, user.username, user.profile_image_url],
              );
              updated++;
            }
          }
        }
        // Traders without a handle: their public Hyperdash profile, one request for all (90 credits).
        const traders = await db.query<{ id: string; external_id: string }>(`select id, external_id from sources where kind = 'trader' and avatar_url is null`);
        if (traders.rows.length > 0 && process.env.HYPERDASH_API_KEY) {
          const denied = await charge(db, 'hyperdash', 'profiles', 90);
          if (!denied) {
            const res = await fetch(`https://data.hyperdash.com/v1/accounts/profiles?addresses=${traders.rows.map((t) => t.external_id).join(',')}`, {
              headers: { authorization: `Bearer ${process.env.HYPERDASH_API_KEY}` },
            });
            const body = (await res.json()) as { data?: { address: string; avatar: string | null; twitter: string | null }[] };
            for (const profile of body.data ?? []) {
              const trader = traders.rows.find((t) => t.external_id === profile.address.toLowerCase());
              if (!trader) continue;
              await db.query(
                `update sources set avatar_url = coalesce($2, avatar_url), url = coalesce($3, url), updated_at = now() where id = $1`,
                [trader.id, profile.avatar, profile.twitter],
              );
              if (profile.avatar) updated++;
            }
          }
        }
        console.log(`Updated ${updated} profile pictures.`);
        break;
      }
      case 'brief': {
        const day = values.date;
        if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('--date takes YYYY-MM-DD');
        const asOf = day ? new Date(`${day}T13:00:00Z`) : undefined;
        if (asOf && asOf.getTime() > Date.now()) throw new Error('That day has not reached 13:00 UTC yet.');
        log('brief', { date: day ?? 'today', ...(await generateBrief(ctx, 24, asOf)) });
        break;
      }
      case 'alerts': {
        log('alerts', { ...(await evaluateAlerts(ctx)) });
        break;
      }
      case 'signals': {
        const { rows } = await db.query(
          `select to_char(s.called_at, 'MM-DD HH24:MI') as at, coalesce('@' || src.handle, src.name) as source, s.type,
                  s.direction as dir, coalesce(a.symbol, s.asset_text) as asset, s.entry_price::float8 as entry,
                  round(s.return_pct, 2)::float8 as ret, s.outcome, left(coalesce(s.headline, s.thesis), 90) as thesis
             from signals s join sources src on src.id = s.source_id left join assets a on a.id = s.asset_id
            order by s.called_at desc, s.created_at desc limit $1`,
          [parseNumber(values.limit, 'limit') ?? 30],
        );
        console.table(rows);
        break;
      }
      case 'refresh': {
        const state = await refresh(ctx, { due: values.due === true });
        log('refresh', { status: state.status, ...state.totals, notes: state.notes, error: state.error });
        break;
      }
      case 'serve': {
        // The hosted worker: scheduled passes, plus refreshes asked for in the app.
        const controller = new AbortController();
        for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => controller.abort());
        log('worker serving');
        await serveLoop(ctx, { signal: controller.signal });
        log('worker stopped');
        break;
      }
      case 'run': {
        const controller = new AbortController();
        for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => controller.abort());
        log('worker started');
        await runLoop(ctx, { signal: controller.signal });
        log('worker stopped');
        break;
      }
      case 'budget': {
        const status = await getBudgetStatus(db);
        console.table(
          status.map((b) => ({
            provider: b.provider,
            unit: b.unit,
            enabled: b.enabled,
            today: `${b.spentToday.toFixed(4)} / ${b.dailyLimit}`,
            cycle: `${b.spentThisCycle.toFixed(4)} / ${b.monthlyLimit}`,
            cycle_resets: b.cycleResetsAt.toISOString().slice(0, 10),
          })),
        );
        break;
      }
      case 'budget:set': {
        const [provider] = args as [Provider | undefined];
        if (!provider) throw new Error('Usage: budget:set <x|anthropic|coingecko> [--daily] [--monthly] [--cycle-day] [--enabled]');
        await setBudget(db, provider, {
          dailyLimit: parseNumber(values.daily, 'daily'),
          monthlyLimit: parseNumber(values.monthly, 'monthly'),
          cycleStartDay: parseNumber(values['cycle-day'], 'cycle-day'),
          enabled: parseBool(values.enabled),
        });
        console.log('Updated.');
        break;
      }
      case 'runs': {
        const { rows } = await db.query(
          `select r.started_at, f.name as feed, r.status, r.fetched_count as fetched, r.new_count as new,
                  r.cost::float8 as cost, r.error
             from ingest_runs r join feeds f on f.id = r.feed_id
            order by r.started_at desc limit $1`,
          [parseNumber(values.limit, 'limit') ?? 20],
        );
        console.table(rows);
        break;
      }
      default:
        console.log(USAGE);
        process.exitCode = 1;
    }
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
