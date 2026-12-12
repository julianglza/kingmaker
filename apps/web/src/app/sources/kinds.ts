/** What each kind of source is called on screen. Shared by server and client components. */
export const KIND: Record<string, string> = { show: "Show", person: "Guest", trader: "Trader", x_account: "X", publication: "Newsletter" };

/** A source's kind on screen. Someone heard on a show is a host when a show's cast lists them as one. */
export function kindLabel(s: { kind: string; host?: boolean }): string {
  if (s.kind === "person") return s.host ? "Host" : "Guest";
  return KIND[s.kind] ?? s.kind;
}
