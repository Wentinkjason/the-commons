// What: the ABOUT & WELCOME dialog's save rule (room-about.ts aboutPatch) and the mock API's start-here behaviour
// (updateRoomAbout, markWelcomeSeen, Room.welcome / welcomeText), which the browser check's mock step and mock mode use.
// How to tell it works: `npm test -w apps/web -- room-about`.
import { describe, expect, it } from "vitest";
import { ROOM_WELCOME_MAX } from "@commons/shared";
import { aboutPatch } from "./room-about";
import { api } from "../api/client";

describe("aboutPatch", () => {
  it("sends only what changed, trimmed; an emptied box clears; whitespace-only edits are no change", () => {
    const now = { description: "Spring build", welcome: "Hi" };
    expect(aboutPatch(now, { description: "Spring build", welcome: "Hi" })).toEqual({});
    expect(aboutPatch(now, { description: "  Spring build  ", welcome: "Hi\n" })).toEqual({});
    expect(aboutPatch(now, { description: "Fall build", welcome: "Hi" })).toEqual({ description: "Fall build" });
    expect(aboutPatch(now, { description: "Spring build", welcome: "   " })).toEqual({ welcome: "" });
    expect(aboutPatch({ description: "", welcome: "" }, { description: " a ", welcome: " b " })).toEqual({ description: "a", welcome: "b" });
  });
});

describe("the mock API's start-here (mock mode)", () => {
  it("the owner sets both; it isn't waiting for the owner; markWelcomeSeen; a member is refused; caps", async () => {
    expect(api.isMock).toBe(true);
    const rooms = await api.listRooms();
    const mine = (await Promise.all(rooms.filter((r) => !r.dm).map((r) => api.getRoom(r.id)))).find((r) => r.myRole === "owner")!;
    const room = await api.updateRoomAbout(mine.id, { description: "What it is for", welcome: "Welcome in" });
    expect(room).toMatchObject({ description: "What it is for", welcomeText: "Welcome in" });
    expect(room).not.toHaveProperty("welcome"); // I was here when it was set
    await api.markWelcomeSeen(mine.id);
    const member = (await Promise.all(rooms.filter((r) => !r.dm).map((r) => api.getRoom(r.id)))).find((r) => r.myRole === "member" || r.myRole === "guest");
    if (member) await expect(api.updateRoomAbout(member.id, { welcome: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(api.updateRoomAbout(mine.id, { welcome: "x".repeat(ROOM_WELCOME_MAX + 1) })).rejects.toMatchObject({ status: 400 });
    const cleared = await api.updateRoomAbout(mine.id, { description: "", welcome: null });
    expect(cleared.description).toBeUndefined();
    expect(cleared).not.toHaveProperty("welcomeText");
  });
});
