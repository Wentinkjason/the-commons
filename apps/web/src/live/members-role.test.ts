// What: a role change reaches the open room live (live/members.ts applyMyRole, repair 2026-12-02): a member.updated
// about me in the open room sets the room's myRole; about someone else, another room, or an agent, nothing changes.
// Why: a new mod's open tab gained its controls only on a reload (verifier); the API now sends member.updated on a role
// change (apps/api rooms/service.ts changeRole) and HomePage folds it in with this rule.
// How to tell it works: `npm test -w apps/web`. Stale when: RoomMember stops carrying `role`.
import { describe, expect, it } from "vitest";
import type { Room, RoomMember } from "@commons/shared";
import { applyMyRole } from "./members";

const room = { id: "r1", myRole: "member" } as Pick<Room, "id" | "myRole">;
const member = (id: string, role: RoomMember["role"], type: RoomMember["type"] = "user") =>
  ({ type, id, name: id, isAgent: type === "agent", role } as RoomMember);

describe("applyMyRole", () => {
  it("my new role in the open room becomes the room's myRole", () => {
    expect(applyMyRole(room, "r1", member("me", "mod"), "me")).toEqual({ id: "r1", myRole: "mod" });
    expect(applyMyRole({ ...room, myRole: "owner" }, "r1", member("me", "mod"), "me")?.myRole).toBe("mod"); // a hand-off
  });

  it("someone else, another room, an agent with my id, or the same role: the same room back", () => {
    expect(applyMyRole(room, "r1", member("you", "mod"), "me")).toBe(room);
    expect(applyMyRole(room, "r2", member("me", "mod"), "me")).toBe(room);
    expect(applyMyRole(room, "r1", member("me", "guest", "agent"), "me")).toBe(room);
    expect(applyMyRole(room, "r1", member("me", "member"), "me")).toBe(room);
    expect(applyMyRole(undefined, "r1", member("me", "mod"), "me")).toBeUndefined();
  });
});
