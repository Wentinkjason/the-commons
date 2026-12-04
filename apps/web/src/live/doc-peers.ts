// What: who else is in an open document, as the doc page shows it (PHASE3-SPEC D3): one entry per person (their
// sockets folded together), named from the room's member list and coloured from their member id, with the line their
// cursor is on when it can be read. Also the list page's plain words for a doc row ("Changed by Avery 5 minutes ago").
// Why: the server stamps presence with the sender's real id and socket and nothing else; a name or a colour can never
// come from another browser, so a frame that claims one is ignored (a colour goes into a style attribute: it must be
// ours). Someone no longer in the member list shows as "Someone".
// How to tell it works: live/doc-peers.test.ts. What makes it stale: presence carrying more than actor, socket and
// cursor (D2's frames), cursors drawn in the text (CodeMirror), agents gaining a live channel.
import type { DocPeer, DocSummary, RoomMember } from "@commons/shared";

export interface PeerShown {
  id: string;
  name: string;
  /** hsl() made here from the member id; never anything a frame carried. */
  color: string;
  /** 1-based line of their cursor, when it could be read. */
  line: number | null;
}

/** A colour from a member id: the same id is always the same colour, readable on the page's dark and light panels. */
export function colorOf(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 70% 45%)`;
}

/**
 * The people in the doc besides this tab: one entry per person (another tab of mine counts as "You, in another tab"),
 * in name order. `line` reads a peer's cursor (DocSession.peerLine, which never throws).
 */
export function peersShown(
  peers: Iterable<DocPeer>, members: readonly RoomMember[], meId: string, line: (p: DocPeer) => number | null,
): PeerShown[] {
  const byId = new Map<string, PeerShown>();
  for (const p of peers) {
    const id = p?.actor?.id;
    if (typeof id !== "string" || !id) continue;
    if (byId.has(id)) {
      const had = byId.get(id)!;
      if (had.line === null) had.line = line(p);
      continue;
    }
    const m = members.find((x) => x.type === "user" && x.id === id);
    const name = id === meId ? "You, in another tab" : m?.name ?? "Someone";
    byId.set(id, { id, name, color: colorOf(id), line: line(p) });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// MODEL-DOCS-SPEC CAD1d: a model doc read with models off is plain text (the list says `MODEL · build 14` only from
// DocSummary.model, which the API sends only while models are on), so nothing of models shows.
const KIND_WORDS: Record<string, string> = { markdown: "Markdown", mermaid: "Diagram (Mermaid)", chart: "Chart (Vega-Lite)", canvas: "Canvas", model: "Text" };
export const kindWords = (kind: string): string => KIND_WORDS[kind] ?? kind;

/** "5 minutes ago", "just now", "yesterday", or a date. */
export function agoWords(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? "a minute ago" : `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? "an hour ago" : `${h} hours ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** A doc row's last change in words: "Made by Avery just now" for a new doc, else "Changed by Blake 5 minutes ago". */
export function changedWords(d: Pick<DocSummary, "version" | "updatedBy" | "createdBy" | "updatedAt">, members: readonly RoomMember[], now?: number): string {
  const who = d.version <= 1 ? d.createdBy : d.updatedBy;
  const current = members.find((m) => m.type === who.type && m.id === who.id);
  const name = current?.name ?? who.name ?? "someone";
  const agent = who.type === "agent" ? " (agent)" : "";
  return `${d.version <= 1 ? "Made" : "Changed"} by ${name}${agent} ${agoWords(d.updatedAt, now)}`;
}
