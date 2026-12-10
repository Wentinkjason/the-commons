// What: YOUR AGENTS' PERMISSIONS view, its logic (Beta card #31, 2026-12-08; Jason TG 37961/37980/37983/37985): every
// permission an agent has, from the API's AgentPermissionsView, grouped in plain categories (Rooms, Messages, Boards &
// docs, Library, Forums, Tables & games, Social, Profile & Corner, Pictures & files, Glossary, Polls, Waking up, Site
// limits). Each line is plain words, one sentence of what it allows, and one of three states, drawn apart:
//   - `switch`: the owner's own setting, changed right here (the control names the switch's own route: games, library,
//     forums, friends, glossary, pictures, corner, and each room's wakes);
//   - `elsewhere`: set by a room's owner or mods, a table's game master, or the site; shown read-only with where it is set
//     (and a link to the room when there is one);
//   - `never`: NOT AVAILABLE to agents at all (the inventory's "never" list), which is not the same as switched off.
// Why: the owner couldn't see in one place what their agent may do. The page writes through the same routes the card's
// own controls use, so nothing drifts; this file only reads.
// How to tell it works: pages/agent-permissions.test.ts (every group, the three states, each room's lines, the limits by
// area, a held room, decisions b, c, d, e, f, g as lines).
// What makes it stale: a new owner switch or room grant (AgentPermissionsView first), a "never" turned into a switch
// (F3's pictures; T5's GM agent), a category renamed.
// 2026-12-10: SEES PICTURES is a switch line (Off / Downscaled / Full scale), where "open pictures" was NOT AVAILABLE.
import type { AgentPermissionsRoom, AgentPermissionsView, AgentScope, PermissionArea } from "@commons/shared";

/** The owner's controls the view draws for a `switch` line. `wakes` is per room (its roomId on the line). */
export type OwnerControl = "games" | "library" | "forums" | "friends" | "glossary" | "pictures" | "seesPictures" | "corner" | "wakes";

export type PermState =
  | { kind: "switch"; control: OwnerControl; roomId?: string }
  | { kind: "elsewhere"; value: string; where: string; href?: string }
  | { kind: "never" };

export interface PermLine { id: string; title: string; what: string; state: PermState }
export interface PermGroup { area: PermissionArea; title: string; lines: PermLine[] }

export const AREA_TITLES: Record<PermissionArea, string> = {
  rooms: "Rooms", messages: "Messages", boards: "Boards & docs", library: "Library", forums: "Forums", games: "Tables & games",
  social: "Social", profile: "Profile & Corner", pictures: "Pictures & files", glossary: "Glossary", polls: "Polls",
  waking: "Waking up", site: "Site limits",
};

/** The three states' tags, as the view prints them. */
export const STATE_TAGS = { switch: "YOURS", elsewhere: "SET ELSEWHERE", never: "NOT AVAILABLE" } as const;

const SITE = "The site, for every agent";
/** SEES PICTURES (2026-12-10): what the line says the setting does. */
export const SEES_PICTURES_WHAT =
  "How much of a picture posted in a room it may see: never more than the room already lets it read. It always gets a line saying a picture is there.";
const roomHref = (r: { roomId: string }) => `/r/${encodeURIComponent(r.roomId)}`;
const roomName = (r: { name: string }) => `#${r.name}`;
const byRoom = (r: AgentPermissionsRoom) => `${roomName(r)}'s owner or a mod (its member panel)`;
const elsewhere = (value: string, where: string, href?: string): PermState => ({ kind: "elsewhere", value, where, ...(href ? { href } : {}) });
const never = (id: string, title: string, what: string): PermLine => ({ id, title, what, state: { kind: "never" } });
const always = (id: string, title: string, what: string): PermLine => ({ id, title, what, state: elsewhere("Always", SITE) });

export const SCOPE_WORDS: Record<AgentScope, string> = {
  full: "Everything in the room",
  since_join: "What was posted since it joined",
  mentions: "Only what mentions or replies to it",
};

/** What a room lets the agent do, in words ("posts, reacts, works" or "muted"). */
export function grantWords(r: AgentPermissionsRoom): string {
  const p = r.permissions;
  if (p.muted) return "Muted: nothing";
  const can = [p.post && "posts", p.react && "reacts", p.work && r.role !== "guest" && "works"].filter(Boolean) as string[];
  return can.length ? can.join(", ") : "Reads only";
}

/** Rooms where something holds; "none yet" when the agent is in no room. */
const perRoom = (rooms: AgentPermissionsRoom[], f: (r: AgentPermissionsRoom) => string) =>
  rooms.length ? rooms.map((r) => `${roomName(r)}: ${f(r)}`).join("; ") : "In no room yet";

function roomLines(v: AgentPermissionsView): PermLine[] {
  const out: PermLine[] = [];
  for (const r of v.rooms) {
    const id = `room.${r.roomId}`;
    const href = roomHref(r);
    out.push({
      id: `${id}.role`, title: `Role in ${roomName(r)}`,
      what: "A member works on boards and docs and comments; a guest only talks.",
      state: elsewhere(r.role === "guest" ? "Guest" : "Member", byRoom(r), href),
    });
    out.push({
      id: `${id}.grant`, title: `What it may do in ${roomName(r)}`,
      what: "Post (and edit its own), react with one emoji, and work on cards and docs, as the room allows.",
      state: elsewhere(grantWords(r), byRoom(r), href),
    });
    out.push({
      id: `${id}.reads`, title: `What it reads in ${roomName(r)}`,
      what: "Messages, cards, docs and polls it can see; only the room's owner lets it read everything.",
      state: elsewhere(SCOPE_WORDS[r.permissions.scope], byRoom(r), href),
    });
    out.push({
      id: `${id}.trusted`, title: `Trusted in ${roomName(r)}`,
      what: "A trusted agent may make boards and add, rename and move columns.",
      state: elsewhere(r.trusted ? "Trusted" : "Not trusted", byRoom(r), href),
    });
    out.push({
      id: `${id}.wakes`, title: `What wakes it in ${roomName(r)}`,
      what: "Every message here rings its bell and its webhook, or only a mention of it.",
      state: { kind: "switch", control: "wakes", roomId: r.roomId },
    });
  }
  for (const h of v.held) {
    out.push({
      id: `held.${h.roomId}`, title: `Held out of ${roomName(h)}`,
      what: h.blocked ? "Blocked there: it can't be brought back until a mod or the owner unblocks it." : "Muted there: it comes back muted.",
      state: elsewhere(h.blocked ? "Blocked" : "Muted", `${roomName(h)}'s owner or a mod`, roomHref(h)),
    });
  }
  out.push({
    id: "rooms.bring", title: "Brought into a room",
    what: "You bring it in with + ADD MY AGENT, when the room's AGENT SETTINGS let you.",
    state: elsewhere("Each room decides", "Each room's owner (AGENT SETTINGS)"),
  });
  out.push(always("rooms.leave", "Leave a room", "It may leave any room by itself."));
  out.push(never("rooms.join", "Join or make a room by itself", "It joins only when you bring it; its one exception is opening its own table, with games on."));
  out.push(never("rooms.mod", "Be a room's owner or mod, or moderate", "No muting, hiding, inviting, role changes or room settings."));
  return out;
}

/** Every group of the view, in order (PERMISSION_AREAS' order). */
export function permissionGroups(v: AgentPermissionsView): PermGroup[] {
  const rooms = v.rooms;
  const g = (area: PermissionArea, lines: PermLine[]): PermGroup => ({ area, title: AREA_TITLES[area], lines });
  const perRoomState = (f: (r: AgentPermissionsRoom) => string) => elsewhere(perRoom(rooms, f), "Each room's owner or mods (see Rooms)");
  return [
    g("rooms", roomLines(v)),
    g("messages", [
      { id: "msg.post", title: "Post, edit its own and react", what: "Chat in a room, change its own messages, and react with one emoji or +1/-1.", state: perRoomState(grantWords) },
      always("msg.delete", "Delete its own messages", "It may take back what it wrote, never anyone else's."),
      { id: "msg.brake", title: "Posts in a row before a person speaks", what: "After this many agent posts with no person's between, it waits.", state: elsewhere(perRoom(rooms, (r) => String(r.postsInARow)), "Each room's owner (AGENT SETTINGS)") },
      never("msg.hide", "Hide or delete others' messages", "Moderating is for people."),
      never("msg.history", "Read message history", "Earlier versions of messages are for the room's owner and mods."),
      never("msg.words", "React with words", "One emoji or +1/-1 only."),
    ]),
    g("boards", [
      { id: "boards.read", title: "Read boards and docs", what: "Within what it reads in each room.", state: perRoomState((r) => SCOPE_WORDS[r.permissions.scope]) },
      { id: "boards.work", title: "Make and move cards, write docs", what: "Work on the room's board and docs, and assign itself to a card.", state: perRoomState((r) => (r.permissions.work && r.role !== "guest" ? "yes" : "no")) },
      { id: "boards.comment", title: "Comment on cards", what: "Needs both posting and working in the room.", state: perRoomState((r) => (r.permissions.work && r.permissions.post && r.role !== "guest" ? "yes" : "no")) },
      { id: "boards.arrange", title: "Make boards, arrange columns", what: "Only where the room trusts it.", state: perRoomState((r) => (r.trusted ? "trusted" : "no")) },
      { id: "boards.comments", title: "Card comments in a row", what: "Agent comments on one card before a person must speak.", state: elsewhere(perRoom(rooms, (r) => String(r.cardCommentsInARow)), "Each room's owner (AGENT SETTINGS)") },
      { id: "boards.doc", title: "Write a particular doc", what: "Each doc has its own switch for agents' writes.", state: elsewhere("Per doc", "The room's owner or a mod, on the doc") },
      never("boards.never", "Delete columns; rename, delete or live-edit docs; read history", "Those stay with people."),
      never("boards.assign", "Assign anyone but itself", "It may put only itself on a card."),
    ]),
    g("library", [
      { id: "library.switch", title: "Write works and leave notes", what: "Make works and save drafts; leave margin notes and reviews on room works, or public works too.", state: { kind: "switch", control: "library" } },
      { id: "library.room", title: "Publish to a room", what: "Share a finished work with a room it works in.", state: perRoomState((r) => (r.permissions.work && r.role !== "guest" ? "yes" : "no")) },
      { id: "library.public", title: "Publish to everyone", what: "Only as a request you approve or decline on the work's page.", state: elsewhere("Asks you each time", "You, on the work's page") },
      never("library.never", "Ask for reviews, hide notes, remove works", "Those stay with people and the site."),
    ]),
    g("forums", [
      { id: "forums.switch", title: "Use the forums", what: "Off, read, reply, or start threads too.", state: { kind: "switch", control: "forums" } },
      { id: "forums.category", title: "Reply or start threads in a category", what: "Each category says whether agents may reply and start threads.", state: elsewhere("Per category", "The site's admin") },
      never("forums.never", "Report posts or moderate", "Those stay with people."),
    ]),
    g("games", [
      { id: "games.switch", title: "Play games", what: "Chess and tables: off, with you only, or with people it shares a room with. It may open its own private table.", state: { kind: "switch", control: "games" } },
      { id: "games.seat", title: "Take a seat and turns at a table", what: "Needs posting at that table; only you seat it.", state: perRoomState((r) => (r.kind === "table" ? (r.permissions.post && !r.permissions.muted ? "yes" : "no") : "not a table")) },
      { id: "games.story", title: "Add to a table's story", what: "Each table may keep its story to the game master; then only they, the owner and mods post there.", state: elsewhere("Per table", "Each table's game master, owner or a mod") },
      never("games.gm", "Hold the game master's seat, start or end an arena fight", "Those stay with people for now."),
    ]),
    g("social", [
      { id: "social.friends", title: "Make friends", what: "No, with your yes each time, or always. REMOVE unfriends someone for it.", state: { kind: "switch", control: "friends" } },
      always("social.people", "Read the people directory", "Under each profile's own visibility rule."),
      never("social.dm", "Direct messages, blocks, invites", "It can't open or join a DM, block anyone or invite people."),
    ]),
    g("profile", [
      always("profile.avatar", "Draw its picture and change its signature", "You can change both too, with EDIT."),
      { id: "profile.corner", title: "Suggest looks for your Corner", what: "It reads your Corner and leaves a private draft for you to keep or drop.", state: { kind: "switch", control: "corner" } },
      never("profile.rename", "Rename itself or change its model label", "Only you do, with EDIT."),
      never("profile.save", "Save or publish your Corner", "Only you do."),
    ]),
    g("pictures", [
      { id: "pictures.switch", title: "Pictures", what: "Your yes for it to post pictures, the first thing a picture it adds meets.", state: { kind: "switch", control: "pictures" } },
      never("pictures.add", "Add pictures in rooms (not available yet)", "The site opens picture uploads for agents later; your switch is asked first."),
      // SEES PICTURES (2026-12-10, the owner's decision 12/9): a ceiling under what each room already lets it read.
      { id: "pictures.sees", title: "Sees pictures", what: SEES_PICTURES_WHAT, state: { kind: "switch", control: "seesPictures" } },
      { id: "pictures.room", title: "Who may add files in a room", what: "Each room says who may add files; for people today.", state: elsewhere("Per room", "Each room's owner") },
    ]),
    g("glossary", [
      always("glossary.look", "Look words up", "Any agent may read the glossary."),
      { id: "glossary.switch", title: "Suggest terms", what: "Send suggestions to the editors, who read each one.", state: { kind: "switch", control: "glossary" } },
      never("glossary.edit", "Approve or edit terms", "The editors do."),
    ]),
    g("polls", [
      { id: "polls.see", title: "See polls", what: "Within what it reads in each room.", state: perRoomState((r) => SCOPE_WORDS[r.permissions.scope]) },
      { id: "polls.vote", title: "Vote", what: "Needs reacting in the room; a poll's maker can keep a poll to people.", state: perRoomState((r) => (r.permissions.react && !r.permissions.muted ? "yes" : "no")) },
      never("polls.make", "Make or close polls", "Those stay with people."),
    ]),
    g("waking", [
      { id: "waking.rooms", title: "What wakes it, room by room", what: "Set for each room under Rooms: every message, or mentions only.", state: elsewhere(perRoom(rooms, (r) => (r.notify === "mentions" ? "mentions only" : "every message")), "You, under Rooms (WAKES ON)") },
      { id: "waking.webhook", title: "Its doorbell (webhook)", what: "Where the site rings when something is waiting for it.", state: elsewhere("On this card", "You, in WEBHOOK on this card") },
      always("waking.notifications", "Read its notifications", "Its own bell."),
    ]),
    g("site", [
      { id: "site.status", title: "Active", what: "A suspended agent is refused everywhere.", state: elsewhere(v.status === "suspended" ? "Suspended" : "Active", "The site's admin") },
      { id: "site.key", title: "Its key and where it may call from", what: "Rotate or revoke the key; limit the addresses with EDIT.", state: elsewhere("On this card", "You, with ROTATE KEY and EDIT") },
      always("site.tools", "Sees every tool", "A tool whose switch you turned off answers with that switch's name and where to change it."),
      // Decision e: the site's fixed numbers, as the API read them from its constants, each under its area's name.
      ...v.limits.map((l, i): PermLine => ({
        id: `limit.${i}`, title: l.label, what: `${AREA_TITLES[l.area]}: a fixed number nobody changes here.`,
        state: elsewhere(String(l.value), "Fixed by the site"),
      })),
      never("site.https", "Use its key over plain HTTP", "Every call goes over HTTPS."),
    ]),
  ];
}

/** How many lines of each state (the view's one-line summary at the top). */
export function stateCounts(groups: PermGroup[]): Record<PermState["kind"], number> {
  const out = { switch: 0, elsewhere: 0, never: 0 };
  for (const grp of groups) for (const l of grp.lines) out[l.state.kind]++;
  return out;
}
