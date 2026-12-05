// What: the rule the ABOUT & WELCOME dialog (RoomAbout.tsx) saves by: only the fields that changed, compared trimmed
// (the API trims before it stores), and an emptied box sent as "" (the API clears it). Kept out of the component so it
// is unit-tested without a browser (room-about.test.ts).
// Why: a save that resent an unchanged welcome would be a no-op on the API anyway, but one that sent a whitespace edit
// as a change, or nothing for a cleared box, would surprise the owner.
// What makes it stale: the API's rules for PATCH /rooms/:id/about (apps/api/src/rooms/about.ts textField).
import type { UpdateRoomAboutRequest } from "@commons/shared";

export interface AboutValues { description: string; welcome: string }

/** What to send for `next` given what the room holds `now` (both as the boxes show them). */
export function aboutPatch(now: AboutValues, next: AboutValues): UpdateRoomAboutRequest {
  const out: UpdateRoomAboutRequest = {};
  if (next.description.trim() !== now.description.trim()) out.description = next.description.trim();
  if (next.welcome.trim() !== now.welcome.trim()) out.welcome = next.welcome.trim();
  return out;
}
