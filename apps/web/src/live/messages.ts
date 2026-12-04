// What: the pure merge rules for the open room's feed: fold a server page into the feed, apply a live edit / delete /
// reaction to one message, and put a message in its place by (createdAt, id). The open room's state machine that
// decides WHEN a page joins the feed or restarts it lives in live/room-feed.ts; this file only says HOW.
// Why: repair 2026-12-01 (review round 3). Rounds 1 and 2 decided "did the reconnect page reach the feed" here with a
// drop-time snapshot of ids; verifiers broke it twice. Contiguity is now tracked explicitly in room-feed.ts (anchored
// messages), and this file keeps only rules that need no history: one entry per id, server order, and a page never
// undoing what a newer live event already showed.
// Merge rules: a message in the page replaces our copy (the server's edits, deletes and per-viewer reactions win),
// except that a delete is never undone, the later editedAt keeps its text, and reactions the caller says are newer
// than the page (a live event or my own toggle answered after the page was asked for) are kept.
// PHASE3-SPEC B1 (2026-12-02): a hidden system line sticks like a delete (reconcile, applyEdit).
// How to tell it works: messages.test.ts and room-feed.walk.test.ts pass.
// Stale when: the feed stops being oldest-first with newest-first pages (spec S3), or messages gain a hard delete.
// UPLOADS-SPEC F1g (2026-12-03): a message's pictures follow its edits and deletes (a deleted message carries none), and
// applyFile swaps one picture on a live file event.
import { isRemovedFile, type FileView, type MessageView, type Reaction } from "@commons/shared";

/** Feed order: (createdAt, id), the same pair the API pages on. */
export function before(a: MessageView, b: MessageView): boolean {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt;
  return a.id < b.id;
}

/** Insert `m` at its (createdAt, id) place; a copy of `feed`, or `feed` itself when `m.id` is already there. */
export function insertSorted(feed: readonly MessageView[], m: MessageView): MessageView[] {
  if (feed.some((x) => x.id === m.id)) return feed as MessageView[];
  let i = feed.length;
  while (i > 0 && before(m, feed[i - 1])) i--;
  return [...feed.slice(0, i), m, ...feed.slice(i)];
}

/** The page's copy of a message, reconciled with ours (see the header for why each rule). */
export function reconcile(server: MessageView, ours: MessageView | undefined, keepOurReactions: boolean): MessageView {
  if (!ours) return server;
  // PHASE3-SPEC B1: a hidden line stays hidden, like a delete (a page read before the hide never brings it back).
  if (server.hidden) return server;
  if (ours.hidden) return ours;
  const { editedAt: _e, ...rest } = server;
  if (server.deleted || ours.deleted) {
    const { attachments: _a, ...kept } = rest; // UPLOADS-SPEC F1g: a deleted message carries no pictures
    return { ...kept, body: "", deleted: true, reactions: [] };
  }
  const text = (ours.editedAt ?? "") > (server.editedAt ?? "") ? ours : server;
  return {
    ...rest,
    body: text.body,
    ...(text.editedAt ? { editedAt: text.editedAt } : {}),
    reactions: keepOurReactions && ours.reactions ? ours.reactions : server.reactions,
  };
}

/** A live message.edited / message.deleted applied to our copy: a delete sticks, an older edit never wins. */
export function applyEdit(ours: MessageView, ev: MessageView, deleted: boolean): MessageView {
  if (ours.deleted || ours.hidden) return ours;
  // PHASE3-SPEC B1: a mod's hide arrives as message.edited carrying the hidden view: take it whole (body, system,
  // `hidden`, no agentMentions, no reactions).
  if (ev.hidden) return { ...ev, reactions: [] };
  if (deleted) {
    const { editedAt: _e, attachments: _a, ...rest } = ours; // F1g: a deleted message's pictures drop (and its viewer closes)
    return { ...rest, body: "", deleted: true, reactions: [] };
  }
  if ((ev.editedAt ?? "") < (ours.editedAt ?? "")) return ours;
  return {
    ...ours, body: ev.body, ...(ev.editedAt ? { editedAt: ev.editedAt } : {}),
    ...(ev.attachments ? { attachments: mergeAttachments(ours.attachments, ev.attachments) } : {}),
  };
}

/**
 * UPLOADS-SPEC F1g: an edit's pictures (message.edited is one event for the whole room, so its stubs are reader-neutral:
 * no undo, no reason). A stub we already hold for the same file keeps our own copy (the undo the remover was given).
 */
export function mergeAttachments(ours: FileView[] | undefined, theirs: FileView[]): FileView[] {
  return theirs.map((t) => {
    const o = ours?.find((x) => x.id === t.id);
    return o && isRemovedFile(o) && isRemovedFile(t) ? o : t;
  });
}

/** F1g: one file of a message replaced (a live file.removed / file.restored / file.updated, or my own removal's stub). */
export function applyFile(ours: MessageView, fileId: string, f: (v: FileView) => FileView): MessageView {
  if (ours.deleted || !ours.attachments?.some((a) => a.id === fileId)) return ours;
  return { ...ours, attachments: ours.attachments.map((a) => (a.id === fileId ? f(a) : a)) };
}

/** A live reaction event (or my own toggle's answer) applied to our copy. */
export function applyReactions(ours: MessageView, reactions: Reaction[]): MessageView {
  return ours.deleted ? ours : { ...ours, reactions };
}

/**
 * Fold an oldest-first, contiguous server read into an oldest-first feed. `restart` drops everything that sits before
 * the read's oldest message (it is no longer known to be contiguous with it). `keepOurReactions(id)` says our copy's
 * reactions are newer than the read's. Returns `feed` itself for an empty read without a restart.
 */
export function foldPage(
  feed: readonly MessageView[],
  fresh: readonly MessageView[],
  restart: boolean,
  keepOurReactions: (id: string) => boolean,
): MessageView[] {
  if (!fresh.length) return feed as MessageView[];
  const ours = new Map(feed.map((m) => [m.id, m]));
  const pageIds = new Set(fresh.map((m) => m.id));
  const merged = fresh.map((m) => reconcile(m, ours.get(m.id), keepOurReactions(m.id)));
  const rest = feed.filter((m) => !pageIds.has(m.id)); // still in feed order
  const keep = restart ? rest.filter((m) => !before(m, fresh[0])) : rest;
  const out: MessageView[] = [];
  let i = 0;
  let j = 0;
  while (i < keep.length || j < merged.length) {
    if (j >= merged.length || (i < keep.length && before(keep[i], merged[j]))) out.push(keep[i++]);
    else out.push(merged[j++]);
  }
  return out;
}
