// What: the line everyone watching a room sees when an agent's permissions change (PHASE2-SPEC A7b item 4), e.g.
// "Ren now reads only when mentioned", drawn from the live member.updated event the way join lines are drawn from
// member.joined: client-side only, for whoever was watching (no stored system line), compared with the member list as
// it was before the event. useAgentLines holds the lines for the open room; mergeLines puts them into the feed by time.
// Why: when a room's owner or a mod cuts what an agent may read or do, the people in the room should see it happen.
// member.updated carries the agent's new RoomMember but not who changed it, so the line names nobody (no API field
// was added for it).
// How to tell it works: agent-lines.test.ts (event to line, merge order); e2e/agents-in-rooms.mjs (both people see the
// line after the owner's scope cut, inside the feed's visible area in a room a screenful deep).
// What makes it stale: member.updated gaining a "set by" (then name them), the feed (live/room-feed.ts) starting to keep
// its own system lines for member.updated, or the feed's order changing.
import type { MessageView, RoomMember } from "@commons/shared";
import { useEffect, useRef, useState } from "react";
import type { CommonsApi } from "../api/client";
import { applyMemberUpdate } from "./members";
import { permissionLine } from "../components/room-agents";

/** One drawn line: an id that can't collide with a message's, the event's time, and its words. */
export interface AgentLineItem { id: string; createdAt: string; line: string }

/** The line a live event draws, or null (another room, another event, nothing an agent may do changed). */
export function lineFromEvent(
  before: RoomMember[], ev: { event: string; roomId: string; data: unknown; at: string }, roomId: string,
): AgentLineItem | null {
  if (ev.event !== "member.updated" || ev.roomId !== roomId) return null;
  const next = ev.data as RoomMember;
  const old = before.find((m) => m.type === next.type && m.id === next.id);
  const line = permissionLine(old, next);
  return line ? { id: `line:${next.id}:${ev.at}`, createdAt: ev.at, line } : null;
}

/**
 * The feed with the lines in it, oldest first; a line after a message stamped the same instant. With `hasOlder` (older
 * pages not loaded yet), a line older than the oldest message shown is left out until its place is loaded.
 */
export function mergeLines(messages: MessageView[], lines: AgentLineItem[], hasOlder = false): (MessageView | AgentLineItem)[] {
  if (!lines.length) return messages;
  const floor = hasOlder && messages.length ? messages[0].createdAt : "";
  const out: (MessageView | AgentLineItem)[] = [];
  const pending = [...lines].filter((l) => !floor || l.createdAt >= floor).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let i = 0;
  for (const m of messages) {
    while (i < pending.length && pending[i].createdAt < m.createdAt) out.push(pending[i++]);
    out.push(m);
  }
  while (i < pending.length) out.push(pending[i++]);
  return out;
}

/** True for a drawn line (not a message). */
export const isAgentLine = (x: MessageView | AgentLineItem): x is AgentLineItem => "line" in x;

/**
 * The open room's lines. `members` is the list the page shows; the event is compared with it as it was before the event
 * (a ref, updated with each event at once, so two changes before a render each draw their own line).
 * `beforeLine` runs when a line is about to be added, before React renders it (A7b review, finding 1: the feed decides
 * there whether to follow the bottom, against the old layout, the way it does for a new message).
 */
export function useAgentLines(
  api: Pick<CommonsApi, "subscribe">, roomId: string, members: RoomMember[], beforeLine?: () => void,
): AgentLineItem[] {
  const [lines, setLines] = useState<AgentLineItem[]>([]);
  const known = useRef(members);
  const before = useRef(beforeLine);
  before.current = beforeLine;
  useEffect(() => { known.current = members; }, [members]);
  useEffect(() => {
    setLines([]);
    const seen = new Set<string>();
    return api.subscribe([roomId], (ev) => {
      const line = lineFromEvent(known.current, ev, roomId);
      if (ev.event === "member.updated" && ev.roomId === roomId) known.current = applyMemberUpdate(known.current, ev.data as RoomMember);
      if (!line || seen.has(line.id)) return;
      seen.add(line.id);
      before.current?.();
      setLines((prev) => (prev.some((l) => l.id === line.id) ? prev : [...prev, line]));
    });
  }, [api, roomId]);
  return lines;
}
