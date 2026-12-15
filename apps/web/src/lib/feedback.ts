import "server-only";
import { getDb, query } from "./db";
import { FEEDBACK_KINDS, MAX_BODY, MAX_TARGET, SOURCE_TYPES, type FeedbackKind, type SourceType } from "./feedback-kinds";

/** The table stops growing past this, whatever happens. */
const MAX_ROWS = 20_000;

export interface FeedbackInput {
  kind: FeedbackKind;
  sourceType: SourceType | null;
  target: string | null;
  body: string;
}

/**
 * What the form sent, checked: a source needs where it lives and its handle or link; anything else
 * needs a note. Returns the reason to show when it does not pass.
 */
export function readFeedback(raw: unknown): { ok: true; value: FeedbackInput } | { ok: false; error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const kind = FEEDBACK_KINDS.find((k) => k === b.kind);
  if (!kind) return { ok: false, error: "Choose what you are sending." };
  const body = typeof b.body === "string" ? b.body.trim().slice(0, MAX_BODY) : "";
  if (kind === "source") {
    const sourceType = SOURCE_TYPES.find((t) => t === b.sourceType) ?? null;
    const target = typeof b.target === "string" ? b.target.trim().slice(0, MAX_TARGET) : "";
    if (!sourceType) return { ok: false, error: "Choose where the source posts." };
    if (!target) return { ok: false, error: "Add a handle, address or link." };
    return { ok: true, value: { kind, sourceType, target, body } };
  }
  if (body.length < 3) return { ok: false, error: "Write a few words first." };
  return { ok: true, value: { kind, sourceType: null, target: null, body } };
}

export async function saveFeedback(input: FeedbackInput, userId: string | null): Promise<void> {
  await (await getDb()).query(
    `insert into feedback (kind, source_type, target, body, user_id)
     select $1, $2, $3, $4, $5 where (select count(*) from feedback) < $6`,
    [input.kind, input.sourceType, input.target, input.body, userId, MAX_ROWS],
  );
}

export interface FeedbackRow {
  id: string;
  kind: FeedbackKind;
  source_type: SourceType | null;
  target: string | null;
  body: string;
  created_at: string;
  done_at: string | null;
  display_name: string | null;
  handle: string | null;
  email: string | null;
}

/** Everything sent, open first, newest first. For the admin. */
export async function feedbackEntries(): Promise<FeedbackRow[]> {
  return query<FeedbackRow>(
    `select f.id::text as id, f.kind, f.source_type, f.target, f.body, f.created_at, f.done_at,
            p.display_name, p.handle, u.email
       from feedback f
       left join profiles p on p.user_id = f.user_id
       left join auth.users u on u.id = f.user_id
      order by f.done_at is not null, f.created_at desc limit 500`,
  );
}

export async function setFeedbackDone(id: string, done: boolean): Promise<void> {
  if (!/^\d+$/.test(id)) return;
  await (await getDb()).query(`update feedback set done_at = case when $2 then coalesce(done_at, now()) end where id = $1`, [id, done]);
}
