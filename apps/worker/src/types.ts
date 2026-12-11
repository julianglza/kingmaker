import type { BudgetDenied, Db } from '@app/core';
import type { LlmExtract } from './extract/llm';

export type FeedKind = 'x_list' | 'rss' | 'youtube' | 'hyperdash' | 'podcast' | 'email';

export interface Feed {
  id: string;
  kind: FeedKind;
  name: string;
  external_ref: string;
  config: Record<string, unknown>;
  cursor: Record<string, unknown>;
  poll_interval_seconds: number;
  consecutive_failures: number;
}

export interface TranscriptSegment {
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export interface VideoTranscript {
  /** The caption lines, or null when the video has none (yet). */
  lines: TranscriptSegment[] | null;
  /** For a stream: 'upcoming' before it starts, 'live' while it airs, 'ended' after. Absent for an upload. */
  stream?: 'upcoming' | 'live' | 'ended';
  /** When a stream actually went live. The feed's date for a stream is not reliably its start. */
  startedAt?: Date | null;
  /** When a stream went off air. */
  endedAt?: Date | null;
}

export type TranscriptProvider = (videoId: string) => Promise<VideoTranscript>;

/** One message from the newsletter inbox, as the mail server holds it. */
export interface MailMessage {
  uid: number;
  raw: Uint8Array | string;
  receivedAt: Date | null;
}

/**
 * Reads the newsletter inbox: the messages after `lastUid`, or the newest `backfill` messages when
 * there is no cursor yet or the mailbox was rebuilt (its UIDVALIDITY changed).
 */
export type MailboxReader = (
  feed: Feed,
  after: { uidValidity: string | null; lastUid: number | null; backfill: number },
) => Promise<{ uidValidity: string; messages: MailMessage[] }>;

export interface Ctx {
  db: Db;
  fetch: typeof fetch;
  env: Record<string, string | undefined>;
  now: () => Date;
  log: (message: string, data?: Record<string, unknown>) => void;
  transcribe: TranscriptProvider;
  /** The newsletter inbox. Unset, an IMAP reader is made from the IMAP_* environment variables. */
  mailbox?: MailboxReader;
  llm: LlmExtract;
}

export interface IngestResult {
  status: 'ok' | 'not_modified' | 'budget_blocked';
  fetched: number;
  added: number;
  requests: number;
  cost: number;
  cursor: Record<string, unknown>;
  denied?: BudgetDenied;
  meta?: Record<string, unknown>;
}
