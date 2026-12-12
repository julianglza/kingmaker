import type { SignalRow } from "./queries";

/**
 * What stands beside a row's bold name: the handle, "Hyperliquid", "Newsletter". On a show the bold
 * name is the show, and this says who spoke: a host by name, a guest marked as one, and the hosts
 * together when the captions do not tell which voice it was.
 */
export function context(row: SignalRow): string {
  if (row.source_kind === "show") {
    if (row.speaker_name) return row.speaker_role === "host" ? row.speaker_name : `${row.speaker_name}, guest`;
    return row.show_solo ? "Host" : "Hosts";
  }
  if (row.source_kind === "x_account") return row.handle ? `@${row.handle}` : "X";
  if (row.source_kind === "trader") return row.handle ? `@${row.handle} · Hyperliquid` : "Hyperliquid";
  return "Newsletter";
}

