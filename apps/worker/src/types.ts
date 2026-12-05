import type { BudgetDenied, Db } from '@app/core';
import type { LlmExtract } from './extract/llm';

export type FeedKind = 'x_list' | 'rss' | 'youtube' | 'hyperdash';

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

/** Returns null when the video has no captions (yet). */
export type TranscriptProvider = (videoId: string) => Promise<TranscriptSegment[] | null>;

export interface Ctx {
  db: Db;
  fetch: typeof fetch;
  env: Record<string, string | undefined>;
  now: () => Date;
  log: (message: string, data?: Record<string, unknown>) => void;
  transcribe: TranscriptProvider;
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
