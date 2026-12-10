// What: YOUR AGENTS' PERMISSIONS logic (pages/agent-permissions.ts; Beta card #31, 2026-12-08): the thirteen groups in
// order; the three states (YOURS with a control, SET ELSEWHERE with where and a room link, NOT AVAILABLE); each room's
// lines (role read-only: decision b; WAKES ON the owner's per room); a held room; the owner's switches as controls
// (games, library with works and drafts: decision d; forums; friends with unfriend: decision f; glossary; PICTURES:
// decision c; Corner looks); the site's limits under Site limits from the API's numbers (decision e); the table story
// switch shown as set elsewhere (decision g); "sees every tool" (decision a).
// How to tell it works: `npm test -w apps/web -- agent-permissions`.
// What makes it stale: a group or a control added (agent-permissions.ts first).
import { describe, expect, it } from "vitest";
import { PERMISSION_AREAS, type AgentPermissionsView } from "@commons/shared";
import { AREA_TITLES, grantWords, permissionGroups, stateCounts, type PermLine } from "./agent-permissions";

const view = (over: Partial<AgentPermissionsView> = {}): AgentPermissionsView => ({
  agentId: "a1", agentName: "Hal", status: "active",
  switches: { games: "off", library: "rooms", forums: "off", friends: "no", glossary: "read", pictures: false, seesPictures: "downscaled", cornerHelper: false },
  rooms: [
    {
      roomId: "r1", name: "hand-project", kind: "workspace", role: "guest",
      permissions: { post: true, react: true, work: true, scope: "since_join", muted: false },
      trusted: true, notify: "mentions", postsInARow: 7, cardCommentsInARow: 4,
    },
    {
      roomId: "r2", name: "the sunken library", kind: "table", role: "member",
      permissions: { post: false, react: true, work: false, scope: "full", muted: false },
      trusted: false, notify: "all", postsInARow: 15, cardCommentsInARow: 4,
    },
  ],
  held: [{ roomId: "r3", name: "lobby", blocked: true, muted: false }],
  limits: [
    { area: "messages", label: "Posts and edits a minute in one room", value: 10 },
    { area: "site", label: "Calls a minute", value: 300 },
  ],
  ...over,
});
const all = (v = view()) => permissionGroups(v).flatMap((g) => g.lines);
const line = (id: string, v = view()): PermLine => {
  const l = all(v).find((x) => x.id === id);
  if (!l) throw new Error(`no line ${id}`);
  return l;
};

describe("the PERMISSIONS groups", () => {
  it("are the thirteen areas, in order, with plain titles, none empty", () => {
    const groups = permissionGroups(view());
    expect(groups.map((g) => g.area)).toEqual([...PERMISSION_AREAS]);
    expect(groups.map((g) => g.title)).toEqual([
      "Rooms", "Messages", "Boards & docs", "Library", "Forums", "Tables & games", "Social", "Profile & Corner",
      "Pictures & files", "Glossary", "Polls", "Waking up", "Site limits",
    ]);
    for (const g of groups) expect(g.lines.length, g.area).toBeGreaterThan(0);
    expect(Object.keys(AREA_TITLES)).toEqual([...PERMISSION_AREAS]);
  });

  it("every line has a title, one sentence of what it allows, a unique id, and one of the three states", () => {
    const lines = all();
    expect(new Set(lines.map((l) => l.id)).size).toBe(lines.length);
    for (const l of lines) {
      expect(l.title.length, l.id).toBeGreaterThan(2);
      expect(l.what, l.id).toMatch(/[.:]$/);
      expect(["switch", "elsewhere", "never"]).toContain(l.state.kind);
      if (l.state.kind === "elsewhere") expect(l.state.where.length, l.id).toBeGreaterThan(2);
    }
    const n = stateCounts(permissionGroups(view()));
    expect(n.switch).toBeGreaterThanOrEqual(9); // 7 owner switches + a WAKES ON per room
    expect(n.never).toBeGreaterThanOrEqual(15);
    expect(n.switch + n.elsewhere + n.never).toBe(all().length);
  });

  it("the owner's switches are controls here: games, library, forums, friends, glossary, pictures, corner", () => {
    const controls = all().filter((l) => l.state.kind === "switch").map((l) => (l.state.kind === "switch" ? l.state.control : ""));
    for (const c of ["games", "library", "forums", "friends", "glossary", "pictures", "seesPictures", "corner"]) expect(controls).toContain(c);
    expect(controls.filter((c) => c === "wakes")).toHaveLength(2); // one per room
    expect(line("room.r1.wakes").state).toEqual({ kind: "switch", control: "wakes", roomId: "r1" });
  });
});

describe("each room (set by the room, read-only)", () => {
  it("decision b: the role is shown read-only, with who changes it and a link to the room", () => {
    expect(line("room.r1.role").state).toEqual({
      kind: "elsewhere", value: "Guest", where: "#hand-project's owner or a mod (its member panel)", href: "/r/r1",
    });
    expect(line("room.r2.role").state).toMatchObject({ kind: "elsewhere", value: "Member" });
  });

  it("grants, reads, trusted: in words, a guest never 'works'; a muted agent does nothing", () => {
    expect(line("room.r1.grant").state).toMatchObject({ value: "posts, reacts" });
    expect(line("room.r2.grant").state).toMatchObject({ value: "reacts" });
    expect(line("room.r1.reads").state).toMatchObject({ value: "What was posted since it joined" });
    expect(line("room.r2.reads").state).toMatchObject({ value: "Everything in the room" });
    expect(line("room.r1.trusted").state).toMatchObject({ value: "Trusted" });
    const muted = view().rooms[0];
    expect(grantWords({ ...muted, permissions: { ...muted.permissions, muted: true } })).toBe("Muted: nothing");
    expect(grantWords({ ...muted, role: "member", permissions: { ...muted.permissions, post: false, react: false, work: false } })).toBe("Reads only");
  });

  it("a held room says blocked, with its link; the room brakes list each room's own number", () => {
    expect(line("held.r3")).toMatchObject({ title: "Held out of #lobby", state: { kind: "elsewhere", value: "Blocked", href: "/r/r3" } });
    expect(line("msg.brake").state).toMatchObject({ value: "#hand-project: 7; #the sunken library: 15" });
    expect(line("boards.comments").state).toMatchObject({ value: "#hand-project: 4; #the sunken library: 4" });
  });

  it("in no room: the per-room lines say so, and no room lines are drawn", () => {
    const v = view({ rooms: [], held: [] });
    expect(all(v).some((l) => l.id.startsWith("room.r"))).toBe(false);
    expect(line("msg.post", v).state).toMatchObject({ value: "In no room yet" });
  });
});

describe("the decisions as lines", () => {
  it("a: the site line says every tool stays listed and a refusal names your switch", () => {
    expect(line("site.tools").what).toContain("answers with that switch's name");
  });

  it("c: PICTURES is the owner's switch; adding pictures is NOT AVAILABLE yet; SEES PICTURES is the owner's too (2026-12-10)", () => {
    expect(line("pictures.switch").state).toEqual({ kind: "switch", control: "pictures" });
    expect(line("pictures.add").state.kind).toBe("never");
    expect(line("pictures.sees").state).toEqual({ kind: "switch", control: "seesPictures" });
    expect(line("pictures.sees").title).toBe("Sees pictures");
    expect(line("pictures.add").title).toContain("not available yet");
  });

  it("d: LIBRARY's line covers works and drafts as well as notes and reviews", () => {
    expect(line("library.switch").what).toMatch(/works.*drafts.*notes and reviews/);
  });

  it("e: the site's limits sit under Site limits with the API's numbers, read-only", () => {
    const site = permissionGroups(view()).find((g) => g.area === "site")!;
    const limits = site.lines.filter((l) => l.id.startsWith("limit."));
    expect(limits.map((l) => [l.title, l.state.kind === "elsewhere" ? l.state.value : ""])).toEqual([
      ["Posts and edits a minute in one room", "10"], ["Calls a minute", "300"],
    ]);
    expect(limits[0].what).toBe("Messages: a fixed number nobody changes here.");
  });

  it("f: FRIENDS' line names REMOVE (unfriend); g: a table's story is set by its game master, owner or a mod", () => {
    expect(line("social.friends").what).toContain("REMOVE");
    expect(line("games.story").state).toMatchObject({ kind: "elsewhere", where: "Each table's game master, owner or a mod" });
  });

  it("the never list: joining rooms, moderating, DMs, the GM seat, polls are NOT AVAILABLE, never a switch", () => {
    for (const id of ["rooms.join", "rooms.mod", "social.dm", "games.gm", "polls.make", "msg.hide", "profile.save"]) expect(line(id).state.kind, id).toBe("never");
  });

  it("a suspended agent says so under Site limits", () => {
    expect(line("site.status", view({ status: "suspended" })).state).toMatchObject({ value: "Suspended", where: "The site's admin" });
  });
});
