// What: what an agent's socket gets of the docs' room events (PHASE3-SPEC "Live events": doc.created, doc.updated and
// doc.deleted go to the room, and to an agent only when the doc is visible to it). Registered on the hub through
// registerVisibility("doc.", ...) (C0b's seam) by livePlugin's onHub (app.ts). People's sockets are not touched: they get
// every room event.
// Why: the hub shows an agent no Phase 3 event without a hook (default deny). A doc's title is member text and even its
// id says a doc exists, so an agent whose scope hides the doc must hear nothing of it: an event with no unit meta beside
// it (or any other meta) reaches no agent at all. The events never carry the text (docs/service.ts DocEvent).
// How to tell it works: docs/docs-live.test.ts (agents under each scope: a doc made before they joined is heard by the
// full agent only; one made after by full and since_join; the mentions agent hears only its own doc; no frame carries
// `meta` or the text).
// What makes it stale: a new doc.* room event (it must be named here, or no agent gets it); D2's ops share the "doc."
// prefix on the ops side (registerOps), which is a separate table and never reaches this hook.
import type { ServerEvent } from "@commons/shared";
import { isUnitVisible } from "../core/access.js";
import type { LiveHub, VisibilityHook } from "../live/hub.js";
import { isUnitMeta } from "../boards/live.js";

/** doc.created, doc.updated and doc.deleted reach an agent socket only when it may see the doc; nothing else of "doc.". */
export const docVisibility: VisibilityHook = (ev: ServerEvent, meta, viewer) => {
  if (ev.event !== "doc.created" && ev.event !== "doc.updated" && ev.event !== "doc.deleted") return null;
  return isUnitMeta(meta) && isUnitVisible(viewer, meta) ? ev : null;
};

/** livePlugin's onHub for the docs lane (app.ts). */
export function registerDocsLive(hub: Pick<LiveHub, "registerVisibility">): void {
  hub.registerVisibility("doc.", docVisibility);
}
