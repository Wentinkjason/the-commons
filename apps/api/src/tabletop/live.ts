// What: what an agent's socket gets of TABLETOP's room event `game.state` (TABLETOP-SPEC T2a "Live", as SPACES-SPEC 2.2
// changed rule 6 for table rooms): the table view reaches every agent member of the room whatever its scope, as the
// member list does (it is current state, not history), but only when the table's unit meta rides beside it
// (tabletop/view.ts publishTable): a `game.state` published without it (by hand, or by any future path that forgets)
// reaches no agent. Registered on the hub through registerVisibility("game.", ...) by livePlugin's onHub (app.ts).
// People's sockets are not touched: they get every room event. The hub only delivers a room's events to sockets
// subscribed to that room, and an agent socket subscribes only to rooms it is a member of (and is dropped when it
// leaves), so "every agent member" needs no more than the meta check here.
// Why: the hub shows an agent no event without a hook for its prefix (default deny); `game.state` was reserved in
// EVENTS for T2 and live/agents-live.test.ts checked that a hand-published one never reached an agent: with this hook
// that is still true (no meta), and tabletop/table-live.test.ts holds it.
// How to tell it works: tabletop/table-live.test.ts.
// What makes it stale: T3's sheets (their events are views of a seat's sheet: a sheet the agent's scope hides must not
// ride on a `game.` event), a second `game.` event, SPACES-SPEC 4b's `match.state` (its own prefix, G4).
import type { ServerEvent } from "@commons/shared";
import type { LiveHub, VisibilityHook } from "../live/hub.js";
import { isUnitMeta } from "../boards/live.js";

/** `game.state` reaches an agent socket in the room only with the table's meta beside it; nothing else of "game.". */
export const tableVisibility: VisibilityHook = (ev: ServerEvent, meta) => (ev.event === "game.state" && isUnitMeta(meta) ? ev : null);

/** livePlugin's onHub for the tabletop lane (app.ts). */
export function registerTabletopLive(hub: Pick<LiveHub, "registerVisibility">): void {
  hub.registerVisibility("game.", tableVisibility);
}
