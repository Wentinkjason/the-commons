// What: a room's document list as the DOCS page keeps it (PHASE3-SPEC D3): the list read from GET /rooms/:id/docs, then
// the room's doc.created | doc.updated | doc.deleted events (metadata only: id, kind, title, version, who and when;
// never the text) applied to it, newest text change first.
// Why: two people on the same room see a new, renamed or archived document without a reload; a doc.created for one the
// list doesn't hold (made or restored elsewhere) asks for a re-read, because the event has no creator in it.
// MODEL-DOCS-SPEC CAD1d: a model's row also follows the room's model.build events (its latest build number and time).
// 2026-12-04: a read's answer gets the events that arrived while it was in flight (applyDocEvents), so a rename made
// during a reconnect's re-read is not undone by the older answer (components/DocsView.tsx keeps them and uses only the
// newest read's answer). An event from an older version than the row changes nothing, its title included (it used to
// put an old title back over a rename read since: late events come from that re-read and from typing's announces).
// Nor does one from an older metadata revision (DocSummary.metaRev, docs.meta_rev): a late doc.deleted from before a
// restore used to remove the restored doc, since a delete and a restore change neither the version nor the time.
// How to tell it works: live/doc-list.test.ts, components/docs-list-reads.test.tsx. What makes it stale: the events gaining or losing fields (packages/shared
// DocEvent), D5b's discussion counts, paging (a room holds at most 200 docs, so the list is read whole).
import type { DocEvent, DocSummary, ModelBuildEvent } from "@commons/shared";
import type { LiveEvent } from "../api/client";

export interface DocListStep {
  list: DocSummary[] | undefined;
  /** Read the list again (a created doc this list doesn't hold). */
  reread: boolean;
}

const newestFirst = (a: DocSummary, b: DocSummary) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : -1);

export function sortDocs(list: DocSummary[]): DocSummary[] {
  return [...list].sort(newestFirst);
}

/**
 * MODEL-DOCS-SPEC CAD1d: a ready build moves a model's `MODEL · build 14 · 2 min ago` on (DocSummary.model), with no
 * request. Only a model row the list already holds with its summary (so with models off, nothing changes), and never
 * backwards (a late event for an older build).
 */
function applyModelBuild(list: DocSummary[] | undefined, ev: LiveEvent): DocListStep {
  const d = ev.data as ModelBuildEvent | undefined;
  const b = d?.build;
  if (!list || !b || b.state !== "ready" || typeof d.docId !== "string") return { list, reread: false };
  const at = list.findIndex((x) => x.id === d.docId);
  const had = at < 0 ? undefined : list[at];
  if (!had?.model || (had.model.latestNumber !== undefined && had.model.latestNumber >= b.number)) return { list, reread: false };
  const copy = [...list];
  copy[at] = { ...had, model: { ...had.model, latestNumber: b.number, ...(b.readyAt ? { latestAt: b.readyAt } : {}) } };
  return { list: copy, reread: false };
}

/** True for the room events applyDocEvent reads (a doc's, or a model's build): the ones a read in flight must keep. */
export function touchesDocList(roomId: string, ev: LiveEvent): boolean {
  return ev.roomId === roomId && (ev.event.startsWith("doc.") || ev.event === "model.build");
}

/**
 * A read's answer with the room's events that arrived while it was in flight applied to it, in the order they came: the
 * read may have been taken before some of them (a rename that lands while a reconnect's re-read is on its way must not
 * be undone by that read's answer). `reread` when one of them names a doc the answer lacks.
 */
export function applyDocEvents(list: DocSummary[], roomId: string, events: LiveEvent[]): DocListStep {
  let out: DocListStep = { list, reread: false };
  for (const ev of events) {
    const step = applyDocEvent(out.list, roomId, ev);
    out = { list: step.list, reread: out.reread || step.reread };
  }
  return out;
}

/** A row's or an event's metadata revision (0 from a server that sends none). */
const rev = (x: { metaRev?: number }) => (typeof x.metaRev === "number" ? x.metaRev : 0);

/** One room event on the list (anything not a doc event, or for another room, changes nothing). */
export function applyDocEvent(list: DocSummary[] | undefined, roomId: string, ev: LiveEvent): DocListStep {
  if (ev.roomId === roomId && ev.event === "model.build") return applyModelBuild(list, ev);
  if (ev.roomId !== roomId || !ev.event.startsWith("doc.")) return { list, reread: false };
  const d = ev.data as DocEvent;
  if (!d || typeof d.id !== "string") return { list, reread: false };
  if (!list) return { list, reread: ev.event === "doc.created" };
  const at = list.findIndex((x) => x.id === d.id);
  // An event older than the row the list holds changes nothing, not even the title (a rename made since would be taken
  // back) and never removes it (a late delete from before a restore). Text moves `version`; a rename, a switch, a
  // delete and a restore move `metaRev`: lower in either, the event is older. Equal in both applies (a doc.updated and
  // the list read the same row).
  if (at >= 0 && (d.version < list[at].version || rev(d) < rev(list[at]))) return { list, reread: false };
  if (ev.event === "doc.deleted") return { list: at < 0 ? list : list.filter((x) => x.id !== d.id), reread: false };
  // A doc the list doesn't hold: read again (a late event for one deleted meanwhile finds it gone there).
  if (at < 0) return { list, reread: ev.event === "doc.created" || ev.event === "doc.updated" };
  const had = list[at];
  const next: DocSummary = {
    ...had, title: d.title, kind: d.kind, version: d.version, updatedBy: d.updatedBy, updatedAt: d.updatedAt, metaRev: rev(d),
  };
  const copy = [...list];
  copy[at] = next;
  return { list: sortDocs(copy), reread: false };
}
