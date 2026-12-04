// What: a room's document list as the DOCS page keeps it (PHASE3-SPEC D3): the list read from GET /rooms/:id/docs, then
// the room's doc.created | doc.updated | doc.deleted events (metadata only: id, kind, title, version, who and when;
// never the text) applied to it, newest text change first.
// Why: two people on the same room see a new, renamed or archived document without a reload; a doc.created for one the
// list doesn't hold (made or restored elsewhere) asks for a re-read, because the event has no creator in it.
// MODEL-DOCS-SPEC CAD1d: a model's row also follows the room's model.build events (its latest build number and time).
// How to tell it works: live/doc-list.test.ts. What makes it stale: the events gaining or losing fields (packages/shared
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

/** One room event on the list (anything not a doc event, or for another room, changes nothing). */
export function applyDocEvent(list: DocSummary[] | undefined, roomId: string, ev: LiveEvent): DocListStep {
  if (ev.roomId === roomId && ev.event === "model.build") return applyModelBuild(list, ev);
  if (ev.roomId !== roomId || !ev.event.startsWith("doc.")) return { list, reread: false };
  const d = ev.data as DocEvent;
  if (!d || typeof d.id !== "string") return { list, reread: false };
  if (!list) return { list, reread: ev.event === "doc.created" };
  const at = list.findIndex((x) => x.id === d.id);
  if (ev.event === "doc.deleted") return { list: at < 0 ? list : list.filter((x) => x.id !== d.id), reread: false };
  if (at < 0) return { list, reread: ev.event === "doc.created" || ev.event === "doc.updated" };
  const had = list[at];
  // An older text change never takes back a newer one; a rename keeps the version and always applies.
  const next: DocSummary = d.version < had.version
    ? { ...had, title: d.title }
    : { ...had, title: d.title, kind: d.kind, version: d.version, updatedBy: d.updatedBy, updatedAt: d.updatedAt };
  const copy = [...list];
  copy[at] = next;
  return { list: sortDocs(copy), reread: false };
}
