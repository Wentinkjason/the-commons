// What: what an agent's socket gets of the models' room events (MODEL-DOCS-SPEC "Live events"): model.build,
// model.build.updated, model.step and model.step.removed (and CAD2's model.claim) reach an agent only when the model's doc
// is visible to it, through registerVisibility("model.", modelVisibility), registered by livePlugin's onHub (app.ts).
// People's sockets are not touched: they get every room event. publishModel() is how the model services send one, after
// commit, with the doc's meta (docs/service.ts docMeta) beside it.
// Why: the hub shows an agent no Phase 3 event without a hook (default deny), and D1b's docVisibility returns null for
// every event but doc.created, doc.updated and doc.deleted, so it can't be reused. A model's events carry ids, numbers
// and member-written notes; an agent whose scope hides the doc must hear nothing of it. No frame carries bytes or the
// source text (the source is read with GET /model-builds/:id/source).
// How to tell it works: models/live.test.ts (an agent socket hears a visible model's events and never a hidden one's;
// doc.* still goes through D1b's hook; nothing for an `uploading` build; no frame carries `meta`).
// What makes it stale: a new model.* event (name it in MODEL_EVENTS here, or no agent gets it), CAD2's claim.
import type { ModelBuildEvent, ModelStepEvent, ModelStepRemovedEvent, ServerEvent } from "@commons/shared";
import { isUnitVisible } from "../core/access.js";
import { publish, type Ctx } from "../core/common.js";
import type { LiveHub, VisibilityHook } from "../live/hub.js";
import { isUnitMeta } from "../boards/live.js";
import { eventAt } from "../chat/service.js";
import { docMeta } from "../docs/service.js";

const MODEL_EVENTS = new Set(["model.build", "model.build.updated", "model.step", "model.step.removed", "model.claim"]);

/** The four model events (and CAD2's claim) reach an agent socket only when it may see the model's doc. */
export const modelVisibility: VisibilityHook = (ev: ServerEvent, meta, viewer) => {
  if (!MODEL_EVENTS.has(ev.event)) return null;
  return isUnitMeta(meta) && isUnitVisible(viewer, meta) ? ev : null;
};

/** livePlugin's onHub for the models lane (app.ts). */
export function registerModelsLive(hub: Pick<LiveHub, "registerVisibility">): void {
  hub.registerVisibility("model.", modelVisibility);
}

type Doc = { id: string; roomId: string; createdAt: Date; createdByType: "user" | "agent"; createdById: string };
export type ModelEvent =
  | { event: "model.build" | "model.build.updated"; data: ModelBuildEvent }
  | { event: "model.step"; data: ModelStepEvent }
  | { event: "model.step.removed"; data: ModelStepRemovedEvent };

/** One model event to the room, after commit, best-effort (a failure never fails the write that committed). */
export async function publishModel(ctx: Ctx, doc: Doc, e: ModelEvent): Promise<void> {
  try {
    await publish(ctx, { event: e.event, roomId: doc.roomId, data: e.data, at: eventAt(ctx) } as Parameters<typeof publish>[1], await docMeta(ctx.db, doc));
  } catch {
    /* live delivery is best-effort; an open page reads again on reconnect */
  }
}
