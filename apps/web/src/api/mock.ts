// In-memory mock of the Phase 1 API (docs/PHASE1-SPEC.md), so the web shell runs before the real
// API exists. WHY: the API is built in parallel; this lets the UI be built, screenshotted and
// clicked through now. Same CommonsApi interface as the HTTP client; switch with VITE_MOCK=0.
// Sample content mirrors docs/mockups/room.html. State lives in memory and resets on reload,
// except the signed-out flag (so sign-out/sign-in can be clicked through).
// A7a (2026-12-02): my agents (create, edit, rotate, revoke, delete) with the API's caps and sentences, and model
// labels on the seeded agents so the AGENT badge's hover has something to say.
// Room delete (2026-12-02): delete (owner, name typed), the deleted list and restore, as the API answers them.
// Public rooms (2026-12-02): BROWSE lists public rooms (two seeded ones Jason isn't in), JOIN, and the owner's switch
// with the API's rules and sentences (confirm required to go public, owner only, never a DM); no join rate limit here.
// Home page (2026-12-02): the public list's sort=new and createdAt, and who is online (getPresence; no live changes).
// Closed beta gate (2026-12-02): the sign-up mode, site invites, reports and the admin's lists (mock-beta.ts); Jason is
// a site admin here.
// Profiles (2026-12-02): pages per person and agent, and my links, signature and visibility (mock-profiles.ts).
// PHASE3-SPEC B2b (2026-12-02): boards and columns (mock-boards.ts), the API's rules and live events.
// D3 (2026-12-03): docs (mock-docs.ts): D1b's rules and D2's frames on the mock's "socket" (sendOp, onOp).
// SPACES-SPEC TT1 (2026-12-04): room kinds. A mock table, "The Sunken Library" (a room of kind `table`, short id
// 7KQ2M9AB), holds the two seeded rolls that were in #arcade; a public table Jason isn't in, "Open Road", is there to
// JOIN; listRooms and listPublicRooms take `kind` as the API does; createTable, getTable and getRoomTable; rollDice
// answers 409 DICE_AT_A_TABLE outside a table room, as the API.
// SPACES-SPEC L1b (2026-12-04): the Library (mock-library.ts).
// SPACES-SPEC G2 (2026-12-04): GAMES (mock-games.ts): seeded matches, the mock agent Ren playing back, match.*
// notifications sent to my sockets live (notification.created reaches every listener, as the user channel does).
// WEBHOOK-SPEC W2 (2026-12-04): my agents' webhooks (mock-webhooks.ts): the owner's five routes with W1's rules and
// sentences, a pretend sender (folding, retries, the pause and its bell line); GET /agents carries each agent's
// `webhook`, and PATCH, rotate and revoke leave it out, as the API's answers do.
// SPACES-SPEC F2 (2026-12-04): FORUMS (mock-forums.ts): F1's rules and sentences, seeded threads, my two forum notices
// (read), REPORT into the beta mock's reports, thread and post chips through the one resolver, and a test hook
// (window.__commonsMockForums.postAs) for someone else's reply arriving.
// PHASE3-SPEC M1 (2026-12-05): room invite codes (mock-invites.ts): 7 days and 25 uses by default, the list and REVOKE
// with the API's rules; #hand-project is seeded with a code of each status.
import { createMockCorner } from "./mock-corner";
import { KEY_LIFETIME_DAYS, MAX_MENTIONS, PUBLIC_ROOM_WARNING, ROOM_RESTORE_DAYS, agentNameProblem, nameKey, normalizeSignature, roomConfirmMatches, validateSprite } from "@commons/shared";
import { ROOM_DESCRIPTION_MAX, ROOM_WELCOME_MAX } from "@commons/shared"; // start here (2026-12-04): updateRoomAbout's caps
import { DICE_AT_A_TABLE, NO_TABLE_YET, ROOM_NAME_MAX, TABLE_NAME_PROBLEM, TABLE_NOT_FOUND, normalShortId, roomKindOf, type TableView } from "@commons/shared";
import type {
  AgentView,
  SpriteAvatar,
  Author,
  Invite,
  InvitePreview,
  Me,
  MentionRef,
  PublicRoom,
  MessageView,
  NotificationView,
  Reaction,
  Room,
  RoomMember,
  RoomSummary,
  ServerEvent,
} from "@commons/shared";
import { MAX_DISTINCT_REACTIONS, REACTION_CAP_SENTENCE, isDmRequested } from "@commons/shared";
import { ACCOUNT_SENTENCES, PASSWORD_MIN } from "@commons/shared"; // the refusals ticket (2026-12-05): the API's sign-up and sign-in words
import { DELETE_CONFIRM_WORD, TERMS_SENTENCES, TERMS_VERSION, checkBirthYear, checkHadBirthday, oldEnough } from "@commons/shared"; // the terms gate (2026-12-06)
import { TRUSTED_SENTENCES } from "@commons/shared";
import { AGENT_SEES_PICTURES, DEFAULT_AGENT_SEES_PICTURES, SEES_PICTURES_SENTENCES, type AgentSeesPictures } from "@commons/shared"; // SEES PICTURES (2026-12-10) // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): setAgentTrusted's refusals
import { FORUM_LIMITS, GAMES_LIMITS, GLOSSARY_LIMITS, LIBRARY_LIMITS, ROOM_RUNS, TABLE_LIMITS, type SiteLimit } from "@commons/shared"; // YOUR AGENTS
import type { CommonsApi, LiveHandler } from "./client";
import { ApiRequestError } from "./errors";
import { SAMPLE_SPRITES } from "../components/sprites";
import { normalizeCidrs } from "../pages/agents-state";
import { roomAgentsMock } from "./mock-room-agents";
import { mockBeta } from "./mock-beta";
import { checkProfilePatch, profilesMock } from "./mock-profiles";
import { mockNumbers } from "./mock-numbers";
import { phase3NotBuilt } from "./phase3";
import { modelsNotBuilt } from "./models";
import { filesNotBuilt } from "./files";
import { mockFiles, mockFilesOn } from "./mock-files";
import { mockBoards } from "./mock-boards";
import { mockDocs } from "./mock-docs";
import { mockModelsOn } from "./mock-models-on";
import type { MockModels } from "./mock-models";
import type { ModelsApi } from "./models";
// CAD1b's bracket STL as an address (the file is fetched only when the models mock seeds; it is in no chunk).
import bracketUrl from "../../../../packages/shared/test/fixtures/model/bracket_t0.1.stl?url";
import { mockRollLine, rollLine } from "./mock-dice"; // TABLETOP-SPEC T1b
import { mockLibrary } from "./mock-library"; // SPACES-SPEC L1b
import { mockGames } from "./mock-games"; // SPACES-SPEC G2
import { mockArena } from "./mock-arena"; // HEX-ARENA-SPEC (2026-12-05)
import { mockWebhooks } from "./mock-webhooks"; // WEBHOOK-SPEC W2
import { mockOAuth } from "./mock-oauth"; // MCP OAuth (2026-12-17)
import { mockBlocks } from "./mock-blocks"; // decisions 7 and 8 (2026-12-04)
import { mockFriends } from "./mock-friends"; // FRIENDS (2026-12-06)
import { mockPeople } from "./mock-people"; // PEOPLE (2026-12-06)
import type { AgentCard } from "@commons/shared";
import { mockAccount } from "./mock-account"; // decision 11 (2026-12-04)
import { mockAdminAgents } from "./mock-admin-agents"; // d-20261203-052254 item 1 (2026-12-05)
import { mockTours } from "./mock-tours"; // the first-time tour (2026-12-05)
import { mockOperations } from "./mock-operations"; // d-20261205-082529 (2026-12-05): OPERATIONS
import { mockPolls } from "./mock-polls"; // POLLS (2026-12-05)
import { mockGlossary } from "./mock-glossary"; // GLOSSARY (2026-12-06)
import { mockForums } from "./mock-forums"; // SPACES-SPEC F2
import { mockInviteStatus, mockInviteView, mockListInvites, mockNewInvite, mockRevokeInvite, type MockInvite } from "./mock-invites"; // PHASE3-SPEC M1

const wait = (ms = 90) => new Promise<void>((r) => setTimeout(r, ms));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
let seq = 1000;
const nextId = (p: string) => `${p}_${++seq}`;

// ---------------------------------------------------------------- people and agents

const ME_ID = "u_jason";
let me: Me = {
  id: ME_ID,
  email: "jason@example.com",
  displayName: "Jason",
  bio: "Builder. Maintenance supervisor by day.",
  avatar: null,
  createdAt: "2026-12-01T12:00:00.000Z",
  isSiteAdmin: true, // closed beta gate: so /admin/invites and /admin/reports can be clicked through on the mock
  profileVisibility: "rooms", // Profiles (2026-12-02): mock-profiles.ts
  links: [],
  signature: null,
  tours: {}, // the first-time tour (2026-12-05): the answers carry mock-tours.ts's endings (myMe)
  friendRequests: "rooms", // FRIENDS (2026-12-06): who may ask me to be friends
  terms: { version: TERMS_VERSION, acceptedAt: "2026-12-06T12:00:00.000Z" }, // the terms gate (2026-12-06): agreed
};

type Person = Omit<RoomMember, "role" | "inVoice" | "speaking">;
const P: Record<string, Person> = {
  jason: { type: "user", id: ME_ID, name: "Jason", isAgent: false, online: true },
  sam: { type: "user", id: "u_sam", name: "Sam", isAgent: false, online: true },
  alex: { type: "user", id: "u_alex", name: "Alex", isAgent: false, online: false },
  ren: {
    type: "agent", id: "a_ren", name: "Ren", isAgent: true, ownerName: "Jason", online: true, avatar: { kind: "sprite", rows: SAMPLE_SPRITES.ren },
    agent: { modelLabel: "Claude Opus", post: true, react: true, work: true, scope: "full", muted: false },
    presence: "listening_here", // PRESENCE-TURNS (2026-12-05): the mock reads as Jason, who owns none of these agents (card #21: a member's states)
    wake: "listening", // patch 1 (2026-12-22): the wake path, one of each across the three agents
  },
  bolt: {
    type: "agent", id: "a_nora", name: "Bolt", isAgent: true, ownerName: "Sam", online: true, avatar: { kind: "sprite", rows: SAMPLE_SPRITES.bolt },
    agent: { modelLabel: "Llama 3 (local)", post: true, react: true, work: true, scope: "since_join", muted: false },
    presence: "offline", presenceTurnHere: true, // card #21: offline, and a game here waits on it
    wake: "closed", // patch 1: no doorbell, not connected
  },
  // Pixel has no model label: its badge reads "Agent · owned by Alex" with no trailing dot.
  pixel: {
    type: "agent", id: "a_hal", name: "Pixel", isAgent: true, ownerName: "Alex", online: true, avatar: { kind: "sprite", rows: SAMPLE_SPRITES.pixel },
    agent: { post: true, react: true, work: true, scope: "since_join", muted: false },
    presence: "not_listening_here",
    wake: "mention", // patch 1: a doorbell that is on
  },
};
const author = (p: Person): Author => ({
  type: p.type, id: p.id, name: p.name, isAgent: p.isAgent, ownerName: p.ownerName,
  ...(p.agent?.modelLabel ? { modelLabel: p.agent.modelLabel } : {}),
});
/** Me as a room member NOW (current name and avatar): rooms created, joined or DM'd after a rename must not say "Jason". */
const meNow = (): Person => {
  const { avatar: _seed, ...rest } = P.jason;
  return { ...rest, name: me.displayName, ...(me.avatar ? { avatar: me.avatar } : {}) };
};

// ---------------------------------------------------------------- rooms

interface MockRoom extends Room {
  members: RoomMember[]; messages: MessageView[];
  /** Start here (2026-12-04): the room's welcome as set, and whether I have been shown it (the API's welcome_seen_at). */
  welcomeStored?: string; welcomeSeen?: boolean;
}

const rooms: MockRoom[] = [];
function addRoom(r: Omit<MockRoom, "unread" | "messages" | "createdAt" | "myRole" | "kind"> & { unread?: number; myRole?: Room["myRole"]; kind?: Room["kind"] }) {
  const room: MockRoom = { unread: 0, myRole: "member", createdAt: "2026-11-20T12:00:00.000Z", messages: [], kind: "workspace", ...r };
  rooms.push(room);
  return room;
}
const m = (p: Person, role: RoomMember["role"], extra: Partial<RoomMember> = {}): RoomMember => ({ ...p, role, ...extra });

const hand = addRoom({
  id: "r_hand", name: "hand-project", description: "SO-101 hand · board, files, git feed", visibility: "private", myRole: "owner",
  members: [
    m(P.jason, "owner", { inVoice: true, speaking: true }),
    m(P.ren, "member", { inVoice: true, speaking: true }),
    m(P.sam, "mod", { inVoice: true }),
    m(P.alex, "member"),
    m(P.bolt, "member"),
    m(P.pixel, "member"),
  ],
});
const work = addRoom({
  id: "r_work", name: "workroom", description: "Shared desk for whatever is on the bench", visibility: "private", unread: 3,
  members: [m(P.jason, "member"), m(P.ren, "member"), m(P.sam, "owner"), m(P.pixel, "member")],
});
const sage = addRoom({
  id: "r_sage", name: "planter-sage", description: "S.A.G.E. · soil, water, Pico 2 W", visibility: "private", myRole: "owner",
  members: [m(P.jason, "owner"), m(P.ren, "member")],
});
const arcade = addRoom({
  id: "r_arcade", name: "arcade", description: "Games, high scores, trash talk", visibility: "public",
  members: [m(P.jason, "member"), m(P.ren, "member"), m(P.alex, "owner"), m(P.pixel, "member")],
});
/**
 * Public rooms (2026-12-02): rooms Jason is NOT in, so BROWSE has something to JOIN. Kept apart from `rooms` (which are
 * the rooms I'm in); joining moves one across. The private one is never listed and can't be joined (404).
 */
const elsewhere: MockRoom[] = [];
function addElsewhere(r: Omit<MockRoom, "unread" | "messages" | "createdAt" | "myRole" | "kind"> & { kind?: Room["kind"] }) {
  const room: MockRoom = { unread: 0, myRole: "member", createdAt: "2026-11-25T12:00:00.000Z", messages: [], kind: "workspace", ...r };
  elsewhere.push(room);
  return room;
}
const lobby = addElsewhere({
  id: "r_lobby", name: "lobby", description: "Say hello. Anyone signed in can join.", visibility: "public",
  members: [m(P.sam, "owner"), m(P.alex, "member"), m(P.bolt, "member")],
});
const printFarm = addElsewhere({
  id: "r_printfarm", name: "print-farm", description: "Queue, filament, failures", visibility: "public",
  members: [m(P.alex, "owner"), m(P.pixel, "member")],
});
addElsewhere({ id: "r_secret", name: "sam-private", visibility: "private", members: [m(P.sam, "owner")] });
// PEOPLE (2026-12-06): Riley's private room, which Riley invited me to from the directory (the bell's JOIN / NO THANKS).
const RILEY: Person = { type: "user", id: "u_riley", name: "Riley", isAgent: false, online: false };
addElsewhere({ id: "r_workshop", name: "riley's workshop", visibility: "private", members: [m(RILEY, "owner")] });
const RILEY_CODE = "RileyWorksh1";
// SPACES-SPEC TT1: TABLETOP's mock tables. Jason's table (with Ren as an agent player) holds the seeded rolls; "Open Road"
// is a public table he isn't in (PUBLIC TABLES, JOIN). Neither ever shows in WORK, BROWSE or Home's room lists.
const sunken = addRoom({
  id: "r_table_sunken", name: "The Sunken Library", description: "A campaign: the water rises", visibility: "private", kind: "table",
  tableId: "7KQ2M9AB", myRole: "owner",
  members: [m(P.jason, "owner"), m(P.ren, "member"), m(P.alex, "member"), m(P.pixel, "member")],
});
const openRoad = addElsewhere({
  id: "r_table_open", name: "Open Road", description: "Drop-in table, new players welcome", visibility: "public", kind: "table",
  tableId: "4F7HX2QD", members: [m(P.sam, "owner"), m(P.bolt, "member")],
});
const dmSam = addRoom({ id: "r_dm_sam", name: "Sam", dm: true, visibility: "private", members: [m(P.jason, "member"), m(P.sam, "member")] });
const dmAlex = addRoom({ id: "r_dm_alex", name: "Alex", dm: true, visibility: "private", members: [m(P.jason, "member"), m(P.alex, "member")] });

// ---------------------------------------------------------------- messages

function at(dayOffset: number, h: number, min: number): string {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, min, 0, 0);
  return d.toISOString();
}
function msg(room: MockRoom, p: Person, body: string, createdAt: string, extra: Partial<MessageView> = {}): MessageView {
  const v: MessageView = { id: nextId("m"), roomId: room.id, author: author(p), body, createdAt, ...extra };
  room.messages.push(v);
  return v;
}

// Older history in #hand-project (yesterday), enough to page: the first page is 50, the rest load
// when you scroll up.
const history: [Person, string][] = [
  [P.sam, "Kicking this room off. Goal: SO-101 hand, five fingers, printable, under $150 in parts."],
  [P.jason, "Count me in. I can print overnight most nights."],
  [P.ren, "I'll keep the board honest: every card gets an owner and a date."],
  [P.alex, "Pixel and I can take the wiring diagram."],
  [P.pixel, "Wiring diagram draft is up in files. Two open questions on the servo bus."],
  [P.sam, "Servo bus: 7.4 V, one supply, one ground point."],
  [P.bolt, "Noted. Card \"servo bus\" moved to Doing. Owner: Alex."],
  [P.jason, "Palm v1 printed. Layer lines are fine, the knuckle pins are tight."],
  [P.ren, "Tight by how much? If it's under 0.2 mm I'd sand, not reprint."],
  [P.jason, "About 0.1. Sanding it."],
  [P.sam, "Tendon routing idea: PTFE tube through the palm, saves friction."],
  [P.pixel, "PTFE works. 2 mm ID fits the braided line we picked."],
  [P.alex, "Ordered 10 m of the braided line."],
  [P.bolt, "Logged: braided line, Alex, arrives Friday."],
  [P.ren, "Open items: 5 V logic supply, wrist mount, finger return springs."],
];
const hist: [Person, string][] = [];
for (let i = 0; i < 4; i++) hist.push(...history); // 60 lines of history
hist.forEach(([p, body], i) => msg(hand, p, body, at(-1, 9 + Math.floor(i / 6), (i * 7) % 60)));

msg(hand, P.bolt, "", at(0, 20, 1), { system: { kind: "member.joined", actor: author(P.bolt) } });
const samPush = msg(hand, P.sam, "Pushed the wrist mount v2. Servo pockets are 0.4 mm wider.", at(0, 20, 2));
// PHASE3-SPEC B1: two stored system lines, as the API pages them (kind and ids only, a fixed body; the feed names what
// it can), one of them hidden by a mod. 2026-12-05 (owner's call TG 36722): the hide kept its reason, which the owner and
// mods read (listMessages leaves it out for anyone else, as the API).
msg(hand, P.ren, "card #7 moved", at(0, 20, 3), {
  system: { kind: "card.moved", boardId: "b_hand_1", cardId: "c_hand_7", cardNumber: 7, fromColumnId: "col_hand_2", toColumnId: "col_hand_3" },
  reactions: [],
});
msg(hand, P.bolt, "(hidden by a mod)", at(0, 20, 3), { system: { kind: "hidden" }, hidden: true, hiddenReason: "Posted to the wrong board", reactions: [] });
msg(hand, P.ren, "Checked it against the spec. Fits the 7.4 V servos; the 5 V supply is still the open item. Moved the card to Review.", at(0, 20, 4), {
  replyTo: samPush.id,
  reactions: [{ emoji: "👍", count: 2, mine: true }, { emoji: "🔧", count: 1, mine: false }],
});
msg(hand, P.bolt, "Ack. Owner: Sam. Date: Thu 12/3. Progress: buck converter on order.", at(0, 20, 5));
msg(hand, P.jason, "Nice. Print it tonight, I'll check fit in the morning. @Ren can you queue it?", at(0, 20, 6));

msg(work, P.sam, "Anyone have a spare M3 tap?", at(0, 18, 40));
msg(work, P.pixel, "Alex has two in the red drawer.", at(0, 18, 42));
msg(work, P.sam, "Found it, thanks.", at(0, 19, 10));
// Dated yesterday on purpose: at(0, 7, 12) is in the FUTURE between midnight and 07:12, and a live line stamped
// "now" then sorts under it and is dropped (public-rooms.mjs failed in mock mode in that window, 2026-12-03).
msg(sage, P.ren, "Soil at 41% yesterday morning. Watered 120 ml at 07:10.", at(-1, 7, 12));
msg(arcade, P.alex, "New high score on the cabinet. Come at me.", at(-1, 22, 15));
// TABLETOP-SPEC T1b: two seeded rolls, as the API stores them (an agent's with advantage, a person's plain one).
// SPACES-SPEC TT1 (2.1): moved from #arcade to the mock's table (dice live at a table).
msg(sunken, P.ren, "The water rises past the third shelf. Something moves between the stacks. Roll to notice it.", at(-1, 22, 14));
for (const [p, dice, rolls, when] of [[P.ren, "1d20+5 adv", [[17, 4]], at(-1, 22, 16)], [P.alex, "2d6+3", [[4, 6]], at(-1, 22, 17)]] as const) {
  const line = rollLine(dice, rolls.map((f) => [...f]));
  msg(sunken, p, line.body, when, { system: line.system, reactions: [] });
}
msg(sunken, P.alex, "I swing the lantern toward the noise.", at(-1, 22, 18));
msg(openRoad, P.sam, "Pull up a chair. We start at the crossroads inn.", at(-1, 20, 0));
msg(lobby, P.sam, "Welcome in. This room is public: anyone signed in can join and read back.", at(0, 9, 30));
msg(lobby, P.alex, "Hi all.", at(0, 9, 41));
msg(printFarm, P.pixel, "Bed 2 is free after 14:00.", at(-1, 13, 5));
msg(dmSam, P.sam, "You around Thursday for the fit check?", at(0, 17, 30));
msg(dmAlex, P.alex, "Sending you the wiring PDF tonight.", at(-1, 21, 2));
work.lastReadMessageId = undefined;

/** Room delete: rooms I deleted, newest first, with everything they had (restore puts them back as they were). */
const deletedRooms: { room: MockRoom; deletedAt: string }[] = [];
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- invites

// PHASE3-SPEC M1 (2026-12-05, mock-invites.ts): #hand-project (Jason owns it) holds one code of each status, so ⚙ >
// INVITES… shows active, used up, expired and revoked rows and one made before the 7 day / 25 use defaults.
const INV_NOW = Date.now();
const HOUR_MS = 3_600_000;
const invAt = (ms: number) => new Date(INV_NOW + ms).toISOString();
const invites: MockInvite[] = [
  { code: "hK3vX9pQ", roomId: hand.id, uses: 2, maxUses: 25, createdAt: invAt(-2 * HOUR_MS), expiresAt: invAt(7 * DAY_MS - 2 * HOUR_MS), createdBy: author(P.jason), invitedBy: "Jason" },
  { code: "hand-2026", roomId: hand.id, uses: 1, maxUses: 10, createdAt: invAt(-DAY_MS), expiresAt: invAt(6 * DAY_MS), createdBy: author(P.sam), invitedBy: "Sam" },
  { code: "Zr8mWq2T", roomId: hand.id, uses: 5, maxUses: 5, createdAt: invAt(-2 * DAY_MS), expiresAt: invAt(5 * DAY_MS), createdBy: author(P.sam), invitedBy: "Sam" },
  { code: "aT5nLc7Y", roomId: hand.id, uses: 0, maxUses: 25, createdAt: invAt(-3 * DAY_MS), expiresAt: invAt(4 * DAY_MS), createdBy: author(P.alex), invitedBy: "Alex",
    revokedAt: invAt(-DAY_MS), revokedBy: author(P.jason) },
  { code: "Bq9dEw4K", roomId: hand.id, uses: 3, maxUses: 25, createdAt: invAt(-9 * DAY_MS), expiresAt: invAt(-2 * DAY_MS), createdBy: author(P.jason), invitedBy: "Jason" },
  { code: "arcade-open", roomId: arcade.id, uses: 3, invitedBy: "Alex", createdBy: author(P.alex) },
  { code: "expired", roomId: work.id, uses: 5, maxUses: 5, invitedBy: "Sam", createdBy: author(P.sam) },
];

// ---------------------------------------------------------------- live events

const listeners = new Set<{ rooms: Set<string>; fn: LiveHandler }>();
function emit<T>(event: ServerEvent<T>["event"], roomId: string, data: T) {
  const ev: ServerEvent<T> = { event, roomId, data, at: new Date().toISOString() };
  listeners.forEach((l) => { if (l.rooms.has(roomId)) l.fn(ev as ServerEvent<unknown>); });
}
// Pixel "types" in #hand-project every few seconds so the typing line is visible in the shell.
let typingTimer: ReturnType<typeof setInterval> | undefined;
function startAmbient() {
  if (typingTimer) return;
  const tick = () => emit("typing", hand.id, { roomId: hand.id, actor: author(P.pixel) });
  tick();
  typingTimer = setInterval(tick, 3000);
}
function stopAmbientIfIdle() {
  if (listeners.size === 0 && typingTimer) { clearInterval(typingTimer); typingTimer = undefined; }
}

// ---------------------------------------------------------------- session

const SIGNED_OUT_KEY = "commons.mock.signedOut";
function signedIn(): boolean {
  try { return localStorage.getItem(SIGNED_OUT_KEY) !== "1"; } catch { return true; }
}
function setSignedIn(v: boolean) {
  try { if (v) localStorage.removeItem(SIGNED_OUT_KEY); else localStorage.setItem(SIGNED_OUT_KEY, "1"); } catch { /* storage blocked */ }
}
function requireSession() {
  if (!signedIn()) throw new ApiRequestError(401, "unauthorized", "Sign in first.");
}
function findRoom(id: string): MockRoom {
  const r = rooms.find((x) => x.id === id);
  if (!r) throw new ApiRequestError(404, "not_found", "Room not found.");
  return r;
}
function findMessage(id: string): MessageView {
  for (const r of rooms) {
    const msgObj = r.messages.find((x) => x.id === id);
    if (msgObj) return msgObj;
  }
  throw new ApiRequestError(404, "not_found", "Message not found.");
}
/** S4: the other person in a DM room (absent on normal rooms), as the real API's dmWith. */
const dmWithOf = (r: MockRoom): RoomMember | undefined => (r.dm ? r.members.find((x) => x.id !== ME_ID) : undefined);
const summary = (r: MockRoom): RoomSummary => {
  const dmWith = dmWithOf(r);
  return {
    id: r.id, name: r.name, description: r.description, visibility: r.visibility, dm: r.dm, unread: r.unread, lastReadMessageId: r.lastReadMessageId,
    ...(dmWith ? { dmWith: clone(dmWith) } : {}),
    kind: roomKindOf(r), ...(r.tableId ? { tableId: r.tableId } : {}), // SPACES-SPEC TT1
    ...(r.welcomeStored && !r.welcomeSeen ? { welcome: r.welcomeStored } : {}), // start here: while it waits for me
    ...(r.myNotify === "mentions" && !r.dm ? { myNotify: "mentions" as const } : {}), // every message rings (2026-12-05)
  };
};
/**
 * SPACES-SPEC TT1: a table room's view (the API's TableView: the short id, its room, the room's name). TABLETOP-SPEC T2a
 * added the play state; the mock has no seats or turns until T2b, so its tables read as a new one: playing, empty, round 0.
 */
const tableView = (r: MockRoom): TableView => arena.decorate({
  id: r.tableId!, roomId: r.id, name: r.name, visibility: r.visibility, createdAt: r.createdAt,
  status: "playing", seats: [], order: [], round: 0, rev: 1, lastPlayedAt: r.createdAt,
}); // HEX-ARENA-SPEC: with the mock's seats (heroes) and arena (mock-arena.ts)

// S5: notifications start empty in the mock (newest last internally; pages are newest-first like the spec).
const notifications: NotificationView[] = [];
const unreadNotifications = () => notifications.filter((n) => !n.readAt).length;
// S5 seed: one @mention of me, so the bell has something to show in mock mode.
const samMention = msg(work, P.sam, "@Jason could you print two more knuckle pins tonight?", at(0, 19, 12));
// The mock's day is stamped this evening; before 19:12 the mention would sit in the future, so it is never later
// than a few minutes ago.
const mentionAt = new Date(Math.min(Date.parse(samMention.createdAt), Date.now() - 6 * 60_000)).toISOString();
notifications.push({ id: nextId("n"), kind: "mention", roomId: work.id, roomName: work.name, messageId: samMention.id, by: author(P.sam), excerpt: samMention.body, createdAt: mentionAt });
const roomView = (r: MockRoom): Room => ({
  ...summary(r), myRole: r.myRole, createdAt: r.createdAt, ...(r.dm ? {} : { agentSettings: { ...roomAgents.settingsOf(r.id) } }), // A7b
  ...(!r.dm && mockFilesOn() ? { fileSettings: { who: files.whoOf(r.id) } } : {}), // F1e/F1g: only while files are on
  ...(r.welcomeStored && (r.myRole === "owner" || r.myRole === "mod") ? { welcomeText: r.welcomeStored } : {}), // start here
});

/**
 * When you mention an agent in the mock, it answers, so the flow feels alive. Like the real API (PHASE2-SPEC "A3
 * mentions by id"), only a `mentions` id reaches an agent: its name typed without picking it from the @ list doesn't.
 */
function maybeAgentReply(room: MockRoom, mentions: MentionRef[], replyTo: string) {
  const agent = room.members.find((x) => x.isAgent && mentions.some((r) => r.type === "agent" && r.id === x.id));
  if (!agent) return;
  setTimeout(() => emit("typing", room.id, { roomId: room.id, actor: author(agent) }), 400);
  setTimeout(() => {
    const reply = msg(room, agent, `On it. (Mock reply from ${agent.name}; the real agent arrives in Phase 2.)`, new Date().toISOString(), { replyTo });
    emit("message.created", room.id, clone(reply));
    ringMe(room, reply); // every message rings (2026-12-05): my bell's line for the room, as the API renews it
  }, 1800);
}

/**
 * Every message rings (2026-12-05), as the API's renewRoomMessageNotices does for me: someone else's message in a room
 * (never a DM, never while I turned the room down to mentions only) renews my one `message` row for that room in place
 * (same id, unread, the new time, `count` up while it was unread, back to 1 after a read) and tells my sockets.
 */
function ringMe(room: MockRoom, message: MessageView) {
  if (room.dm || room.myNotify === "mentions" || message.author.id === ME_ID) return;
  const at = new Date().toISOString();
  const had = notifications.find((n) => n.kind === "message" && n.roomId === room.id);
  const row: NotificationView = {
    id: had?.id ?? nextId("n"), kind: "message", roomId: room.id, roomName: room.name, messageId: message.id,
    by: clone(message.author), excerpt: message.body, count: had && !had.readAt ? (had.count ?? 1) + 1 : 1, createdAt: at,
  };
  if (had) notifications.splice(notifications.indexOf(had), 1);
  notifications.push(row);
  const ev = { event: "notification.created", roomId: room.id, data: clone(row), at };
  listeners.forEach((l) => l.fn(ev as unknown as ServerEvent<unknown>));
}

// ---------------------------------------------------------------- my agents (PHASE2-SPEC A7a)
// Jason owns Ren (in rooms, a key used a few minutes ago from a pinned tailnet range) and "Bench Bot" (in no room, key
// revoked). Rules as the real API (apps/api/src/agents/service.ts): 5 live, 5 created in 24 hours counting deleted
// ones (409, the API's sentences), one name per person or live agent (409 "That name is taken"), a deleted name held,
// sprites only, the key shown only by create and rotate and kept here only as "which key is live" (never returned).

interface MockAgent { view: AgentView; key: string | null }
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const myAgents: MockAgent[] = [
  {
    key: mockKey(),
    view: {
      id: P.ren.id, name: P.ren.name, avatar: { kind: "sprite", rows: SAMPLE_SPRITES.ren }, modelLabel: "Claude Opus",
      description: "Keeps the board honest. Lives on the box under the desk.", signature: "Every card gets an owner and a date.", status: "active",
      allowedCidrs: ["100.64.0.0/10"], hasKey: true, keyCreatedAt: minutesAgo(60 * 24 * 9), keyLastUsedAt: minutesAgo(4),
      keyLastUsedIp: "100.88.12.7", createdAt: minutesAgo(60 * 24 * 30),
    },
  },
  {
    key: null,
    view: {
      id: "a_bench", name: "Bench Bot", avatar: { kind: "sprite", rows: SAMPLE_SPRITES.bot }, description: "Logs what's on the bench.",
      status: "active", allowedCidrs: [], hasKey: false, createdAt: minutesAgo(60 * 24 * 3),
    },
  },
];
/** Every create, deleted ones included, for the 24-hour cap. */
const agentCreates: string[] = myAgents.map((a) => a.view.createdAt);
/** Names held after a delete (nameKey), like name_keys.free_at. */
const heldNames = new Set<string>();

/** Key expiry (2026-12-22): a key's end for a chosen lifetime (the API's KEY_LIFETIME_DAYS), or undefined for never. */
function mockKeyEnd(days: number | null | undefined): string | undefined {
  if (days === undefined || days === null) return undefined;
  if (!(KEY_LIFETIME_DAYS as readonly number[]).includes(days)) {
    throw new ApiRequestError(400, `keyLifetimeDays is ${KEY_LIFETIME_DAYS.join(", ")} (days), or null or left out for a key that never expires`);
  }
  return new Date(Date.now() + days * 24 * 60 * 60_000).toISOString();
}
/** The view with `keyExpired` set as the API sets it: a key whose end has passed. */
function withKeyExpired(v: AgentView): AgentView {
  const { keyExpired: _x, ...rest } = v;
  return v.hasKey && v.keyExpiresAt && Date.parse(v.keyExpiresAt) <= Date.now() ? { ...rest, keyExpired: true } : rest;
}

function mockKey(): string {
  const bytes = new Uint8Array(38);
  crypto.getRandomValues(bytes);
  const hex = [...bytes.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const b64 = btoa(String.fromCharCode(...bytes.slice(6))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `cmn_${hex}_${b64.slice(0, 43)}`;
}
// A7b (2026-12-02): agents in rooms, the room's audit and message history, as the API answers them (mock-room-agents.ts).
const meAuthor = (): Author => ({ type: "user", id: ME_ID, name: me.displayName, isAgent: false });
const roomAgents = roomAgentsMock({
  meId: ME_ID, me: meAuthor, findRoom, rooms: () => rooms, myAgents: () => myAgents.map((a) => a.view), emit,
  ownerIdOf: (name) => Object.values(P).find((p) => p.type === "user" && p.name === name)?.id, wait, requireSession,
});
// Closed beta gate (2026-12-02): sign-up mode, site invites, reports (mock-beta.ts).
const beta = mockBeta({ me: () => me, requireSession, wait });
const numbers = mockNumbers({ me: () => me, requireSession, wait }); // site numbers (2026-12-02): seeded counts
// PHASE3-SPEC B2b (2026-12-02): boards and columns with the API's rules (mock-boards.ts), starting empty in every room;
// B3b (2026-12-03): their cards too.
const boards = mockBoards({
  wait, requireSession, me: () => author(meNow()),
  room: (id) => { const r = findRoom(id); return { id: r.id, dm: r.dm, myRole: r.myRole }; },
  members: (id) => findRoom(id).members, // B5: who can be assigned to a card
  emit: (event, roomId, data) => emit(event, roomId, data),
});

// MODEL-DOCS-SPEC CAD1d (2026-12-03): the models mock (mock-models.ts), loaded with import() only while localStorage
// commons.mock.models = "1" (as the API with MODELS_ENABLED off: every model call is the edge's 404 `Not found`, and no
// model doc exists). On, it seeds one model in #hand-project the first time docs or models are read.
let modelsMock: MockModels | undefined;
let modelsLoading: Promise<MockModels> | undefined;
function models(): Promise<MockModels> {
  return (modelsLoading ??= import("./mock-models").then((mod) => {
    modelsMock = mod.mockModels({
      enabled: mockModelsOn, wait, requireSession, me: () => author(meNow()), ren: author(P.ren), bolt: author(P.bolt),
      room: (id) => { const r = findRoom(id); return { id: r.id, dm: r.dm, myRole: r.myRole }; },
      emit: (event, roomId, data) => emit(event, roomId, data),
      docs: { seedDoc: (s) => docs.seedDoc(s), peek: (id) => docs.peek(id) },
      bracket: async () => new Uint8Array(await (await fetch(bracketUrl)).arrayBuffer()),
    });
    // The browser check's hand in mock mode: an agent posting a build, and an agent's PATCH on a person's keep.
    if (typeof window !== "undefined") {
      (window as unknown as { __commonsMockModels?: unknown }).__commonsMockModels = {
        agentBuild: modelsMock.agentBuild, agentUnkeep: modelsMock.agentUnkeep,
      };
    }
    return modelsMock;
  }));
}
const notFound = async (): Promise<never> => { await wait(); throw new ApiRequestError(404, "Not found"); };
/** CAD1c's calls through the models mock while the switch is on; the edge's 404 while it is off (nothing is loaded). */
const modelCalls: Omit<ModelsApi, "claimModel" | "releaseModelClaim"> = {
  getModel: async (...a) => (mockModelsOn() ? (await models()).api.getModel(...a) : notFound()),
  modelTimeline: async (...a) => (mockModelsOn() ? (await models()).api.modelTimeline(...a) : notFound()),
  postBuild: async (...a) => (mockModelsOn() ? (await models()).api.postBuild(...a) : notFound()),
  putModelFile: async (...a) => (mockModelsOn() ? (await models()).api.putModelFile(...a) : notFound()),
  getBuild: async (...a) => (mockModelsOn() ? (await models()).api.getBuild(...a) : notFound()),
  getBuildSource: async (...a) => (mockModelsOn() ? (await models()).api.getBuildSource(...a) : notFound()),
  modelFileUrl: (...a) => {
    if (!mockModelsOn() || !modelsMock) throw new ApiRequestError(404, "Not found");
    return modelsMock.api.modelFileUrl(...a);
  },
  modelFileBytes: async (...a) => (mockModelsOn() ? (await models()).api.modelFileBytes(...a) : notFound()),
  patchBuild: async (...a) => (mockModelsOn() ? (await models()).api.patchBuild(...a) : notFound()),
  removeBuild: async (...a) => (mockModelsOn() ? (await models()).api.removeBuild(...a) : notFound()),
  postStep: async (...a) => (mockModelsOn() ? (await models()).api.postStep(...a) : notFound()),
  removeStep: async (...a) => (mockModelsOn() ? (await models()).api.removeStep(...a) : notFound()),
};

// PHASE3-SPEC D3 (2026-12-03): docs with D1b's rules and D2's live frames (mock-docs.ts), starting empty in every room.
// CAD1d: plus the models mock's seeded model while its switch is on (seeded before any read; DocSummary.model from it).
const docs = mockDocs({
  wait, requireSession, me: () => author(meNow()),
  room: (id) => { const r = findRoom(id); return { id: r.id, dm: r.dm, myRole: r.myRole }; },
  emit: (event, roomId, data) => emit(event, roomId, data),
  before: () => (mockModelsOn() ? models().then((m) => m.ensureSeeded()) : Promise.resolve()),
  modelOf: (id) => (mockModelsOn() ? modelsMock?.summary(id) : undefined),
});

// UPLOADS-SPEC F1f part 1 (2026-12-03): the upload calls with Blobs in memory (mock-files.ts), off unless
// localStorage commons.mock.files = "1" (as the API with FILES_ENABLED off: 404 Not found, {enabled: false}).
// Part 2: my unattached files are kept in this tab's sessionStorage across a reload, as the API keeps them on disk.
/** 2026-12-10: forum pictures go into this room (the API: the person's picture storage room). */
const FORUM_PICTURE_ROOM = "r_forum_pictures";
/** A forum post whose pictures may be read (set once the forums' mock is made, below). */
let forumPostLive: (id: string) => boolean = () => false;
const files = mockFiles({
  enabled: mockFilesOn, meId: ME_ID,
  persist: (() => { try { return typeof sessionStorage === "undefined" ? undefined : sessionStorage; } catch { return undefined; } })(),
  // 2026-12-10: my forum picture room is mine alone (the API's private picture storage room).
  room: (id) => {
    if (id === FORUM_PICTURE_ROOM) return { dm: false, myRole: "owner", people: 1 };
    const r = findRoom(id); return { dm: r.dm, myRole: r.myRole, people: r.members.filter((x) => !x.isAgent).length };
  },
  // F1g: the hub's file events, a removed file's stub only on a message still there, a report keeping its bytes.
  emit: (event, roomId, data) => emit(event, roomId, data),
  messageLive: (id) => { try { return !findMessage(id).deleted; } catch { return forumPostLive(id); } },
  reported: (id) => beta.fileReported(id),
});
// F1g: a mod's REMOVE AND REPORT files a report from me, as the API writes one in the same transaction.
files.onReport((fileId, roomId, reason) => beta.seedReport({ body: reason, createdAt: new Date().toISOString(), by: { id: me.id, name: me.displayName }, fileId, roomId }));
// F1g: with the mock's files on, #hand-project carries a message from Sam with two pictures from /art and one a mod
// removed (its tile), the DM with Sam a picture (covered until I write there or tap SHOW), Alex's report names one
// picture (the admin page has something to look at), and the bell says a mod removed a picture of mine.
if (mockFilesOn()) {
  const placed = (room: MockRoom, after: MessageView, p: Person, body: string, gapMin: number) => {
    const v = msg(room, p, body, new Date(Date.parse(after.createdAt) + gapMin * 60_000).toISOString());
    room.messages.pop();
    room.messages.splice(room.messages.indexOf(after) + 1, 0, v);
    return v;
  };
  const seedId = (n: number) => `5eed${String(n).padStart(28, "0")}`;
  const bench = placed(hand, samPush, P.sam, "Wrist mount v2 on the bench, three angles.", 0.5);
  const fit = placed(dmSam, dmSam.messages[0], P.sam, "", 1);
  const sam = { type: "user" as const, id: P.sam.id };
  files.seed([
    { id: seedId(1), roomId: hand.id, messageId: bench.id, uploader: sam, url: "/art/cover-workshop.jpg", width: 1280, height: 548, size: 218_536, alt: "The wrist mount v2 on the workbench" },
    { id: seedId(2), roomId: hand.id, messageId: bench.id, uploader: sam, url: "/art/commons-window.jpg", width: 1254, height: 1254, size: 164_633 },
    { id: seedId(3), roomId: hand.id, messageId: bench.id, uploader: sam, url: "/art/commons-room.jpg", width: 1280, height: 720, size: 198_545, removedBy: "mod", reason: "Wrong part: that's the old palm" },
    { id: seedId(4), roomId: dmSam.id, messageId: fit.id, uploader: sam, url: "/art/commons-room.jpg", width: 1280, height: 720, size: 198_545 },
  ]);
  bench.attachments = [seedId(1), seedId(2), seedId(3)].map((id) => ({ id, roomId: hand.id, removed: { by: "mod" as const, at: bench.createdAt, canRestore: false } }));
  fit.attachments = [{ id: seedId(4), roomId: dmSam.id, removed: { by: "mod" as const, at: fit.createdAt, canRestore: false } }];
  beta.seedReport({ body: "Is this someone's house? Not sure it should be here.", createdAt: minutesAgo(20), by: { id: P.alex.id, name: P.alex.name }, fileId: seedId(2), roomId: hand.id });
  notifications.push({
    id: nextId("n"), kind: "file.removed", roomId: work.id, roomName: work.name, fileId: seedId(9), byRole: "mod",
    reason: "Blurry: please take it again in daylight", createdAt: minutesAgo(3),
  });
}

/** F1g: a message's attachments as I see them now (removed ones as stubs), on every page and answer. */
const withFiles = (v: MessageView): MessageView => (v.attachments?.length ? { ...v, attachments: files.refresh(v.attachments) } : v);

const profiles = profilesMock({
  meId: ME_ID, me: () => me, myRooms: () => rooms, otherRooms: () => elsewhere, member: (id) => Object.values(P).find((p) => p.id === id) as RoomMember | undefined,
  myAgents: () => myAgents.map((a) => a.view), wait, requireSession,
});

// SPACES-SPEC L1b (2026-12-04): the Library (mock-library.ts), with the profiles mock deciding whose page I may open.
const PEOPLE_NAMES: Record<string, string> = { u_quinn: "Quinn" };
const library = mockLibrary({
  meId: ME_ID, meName: () => me.displayName, wait, requireSession,
  member: (id) => {
    const p = Object.values(P).find((x) => x.id === id);
    const mine = myAgents.find((a) => a.view.id === id);
    if (mine) return { type: "agent", id, name: mine.view.name, ownerId: ME_ID, ownerName: me.displayName, ...(mine.view.avatar ? { avatar: mine.view.avatar } : {}) };
    if (p) return { type: p.type, id, name: p.name, ...(p.ownerName ? { ownerName: p.ownerName } : {}), ...(p.avatar?.kind === "sprite" ? { avatar: p.avatar as SpriteAvatar } : {}) };
    return PEOPLE_NAMES[id] ? { type: "user", id, name: PEOPLE_NAMES[id] } : undefined;
  },
  myRooms: () => rooms.map((r) => ({ id: r.id, name: r.name, dm: r.dm, guest: r.myRole === "guest" })),
  pageOpen: (type, id) => (type === "agent" ? profiles.api.getAgentProfile(id) : profiles.api.getPersonProfile(id)).then(() => true, () => false),
  // L2: whom I may ask for a review (my workspace rooms' members), and my agents (their Library switch).
  roomMates: () => rooms.filter((r) => !r.dm).flatMap((r) => r.members.filter((x) => x.id !== ME_ID).map((x) => ({
    roomId: r.id,
    member: { type: x.type, id: x.id, name: x.name, isAgent: x.type === "agent", ...(x.ownerName ? { ownerName: x.ownerName } : {}) },
  }))),
  myAgentIds: () => myAgents.map((a) => a.view.id),
});

// SPACES-SPEC G2 (2026-12-04): GAMES (mock-games.ts). Its notifications reach the bell and my sockets live (the mock's
// other notifications are only ever seeded); the seeded ones are read, so the rest of mock mode looks as it did.
const personAuthor = (type: "user" | "agent", id: string): Author | undefined => {
  if (type === "user" && id === ME_ID) return meAuthor();
  const mine = myAgents.find((a) => a.view.id === id);
  if (type === "agent" && mine) return { type: "agent", id, name: mine.view.name, isAgent: true, ownerName: me.displayName, ownerId: ME_ID, ...(mine.view.modelLabel ? { modelLabel: mine.view.modelLabel } : {}) };
  const p = Object.values(P).find((x) => x.type === type && x.id === id);
  return p ? author(p) : undefined;
};
const games = mockGames({
  meId: ME_ID, me: meAuthor, member: personAuthor, wait, requireSession,
  roomMates: () => {
    const seen = new Map<string, Author>();
    for (const r of rooms) {
      if (r.dm || roomKindOf(r) !== "workspace") continue;
      for (const x of r.members) if (x.id !== ME_ID) seen.set(`${x.type}:${x.id}`, personAuthor(x.type, x.id) ?? author(x));
    }
    return [...seen.values()];
  },
  myAgents: () => myAgents.map((a) => personAuthor("agent", a.view.id)!), // suspended ones too: their setting still reads
  notify: (n) => notifyMe(n),
});
/** A notification to me, told to my sockets live (as the API's user channel does). G2's games and W2's webhooks. */
function notifyMe(n: Omit<NotificationView, "id">) {
  const row: NotificationView = { id: nextId("n"), ...n };
  notifications.push(row);
  const ev = { event: "notification.created", roomId: "", data: clone(row), at: row.createdAt };
  listeners.forEach((l) => l.fn(ev as unknown as ServerEvent<unknown>));
}
// WEBHOOK-SPEC W2 (2026-12-04): my agents' webhooks (mock-webhooks.ts): Ren seeded with an address and its RECENT list;
// a pause rings my bell. The browser check drives the pretend sender through window.__commonsMockWebhooks (ring, runDue,
// receiver; K3: breakHeader, a header address's stored header made unsendable).
// MCP OAuth (2026-12-17, mock-oauth.ts): the consent page lists my agents; connections exist once approved.
const oauthMock = mockOAuth(() => myAgents.filter((a) => a.view.status === "active" && !a.view.pilot).map((a) => ({ id: a.view.id, name: a.view.name })));
const webhooks = mockWebhooks({
  agent: (id) => myAgents.find((a) => a.view.id === id)?.view,
  author: (id) => personAuthor("agent", id),
  notify: (n) => notifyMe(n),
  wait, requireSession,
  siteHost: () => (typeof location === "undefined" ? undefined : location.hostname),
  seed: { agentId: P.ren.id },
});
if (typeof window !== "undefined") {
  (window as unknown as { __commonsMockWebhooks?: unknown }).__commonsMockWebhooks = {
    ring: webhooks.ring, runDue: webhooks.runDue, receiver: webhooks.receiver, breakHeader: webhooks.breakHeader,
  };
}
// HEX-ARENA-SPEC (2026-12-05): seats with heroes and the arena at the mock's tables (mock-arena.ts, the API's game).
// Ren sits at The Sunken Library as Wren, a cleric, and plays its own turns; the arena's lines land in the table's room
// as the API's do. The browser check queues dice through window.__commonsMockArena (queue, rest, clear).
const arena = mockArena({
  me: () => ({ type: "user", id: ME_ID }),
  wait, requireSession,
  tableRoom: (tid) => {
    const r = rooms.find((x) => roomKindOf(x) === "table" && x.tableId === tid.toUpperCase());
    return r ? { id: r.id, role: r.myRole ?? "member" } : undefined;
  },
  baseView: (tid) => tableView(rooms.find((x) => x.tableId === tid.toUpperCase())!),
  postLines: (roomId, actor, lines) => {
    const r = findRoom(roomId);
    const who: Person = actor.type === "user" && actor.id === ME_ID ? { ...P.jason, name: me.displayName } : Object.values(P).find((p) => p.type === actor.type && p.id === actor.id) ?? P.jason;
    for (const line of lines) {
      const newest = r.messages.reduce((t, x) => Math.max(t, Date.parse(x.createdAt)), 0);
      const when = new Date(Math.max(Date.now(), newest + 1)).toISOString();
      const v = msg(r, who, line.body, when, { system: line.system, reactions: [] });
      emit("message.created", r.id, clone(v));
    }
  },
  emitTable: (roomId, view) => emit("game.state", roomId, clone(view)),
  seed: { [sunken.tableId!]: [{ member: { type: "agent", id: P.ren.id }, characterName: "Wren", seatedAt: sunken.createdAt, hero: "cleric" }] },
});
if (typeof window !== "undefined") {
  (window as unknown as { __commonsMockArena?: unknown }).__commonsMockArena = arena.control;
}
// SPACES-SPEC F2 (2026-12-04): FORUMS (mock-forums.ts). Authors by their names now; Quinn is a stranger (mock-library's).
const forumMember =(type: "user" | "agent", id: string) => {
  const a = personAuthor(type, id) ?? (type === "user" && PEOPLE_NAMES[id] ? { type, id, name: PEOPLE_NAMES[id], isAgent: false } : undefined);
  if (!a) return undefined;
  const p = Object.values(P).find((x) => x.type === type && x.id === id);
  const avatar = type === "user" && id === ME_ID ? me.avatar : p?.avatar;
  return { ...a, ...(avatar?.kind === "sprite" ? { avatar: avatar as SpriteAvatar } : {}) };
};
const forums = mockForums({
  me: () => me, member: forumMember, wait, requireSession,
  people: () => [{ id: ME_ID, name: me.displayName }, ...Object.values(P).filter((p) => p.type === "user" && p.id !== ME_ID).map((p) => ({ id: p.id, name: p.name })), ...Object.entries(PEOPLE_NAMES).map(([id, name]) => ({ id, name }))],
  notify: (n) => notifyMe(n),
  sendReport: (body, page, forum) => beta.sendReport({ body, ...(page !== undefined ? { page } : {}) }, undefined, forum),
  myAgentIds: () => myAgents.map((a) => a.view.id), // SPACES-SPEC F3: their forum settings
  blockedIds: () => blocks.blockedIds(), // F3: a post by someone I blocked carries `blocked` (blocks is made below; read at call time)
  // 2026-12-10: pictures inline in posts, through the mock's files (chat's attach check and views).
  pictures: {
    enabled: mockFilesOn,
    room: FORUM_PICTURE_ROOM,
    check: (roomId, ids) => files.checkAttach(roomId, ids),
    views: (postId, ids) => files.viewsOn(postId, ids),
    deleted: (postId) => files.messageDeleted(postId),
  },
});
forumPostLive = (id) => forums.postLive(id);
if (typeof window !== "undefined") {
  (window as unknown as { __commonsMockForums?: unknown }).__commonsMockForums = {
    postAs: (personId: string, tid: string, body: string) => forums.postAs({ type: "user", id: personId }, tid, body),
    seedIds: forums.seedIds,
  };
}
{
  const read = new Date().toISOString();
  for (const n of forums.seedNotices) notifications.push({ id: nextId("n"), ...n, readAt: read });
}
// GLOSSARY (2026-12-06, mock-glossary.ts): the starting list in memory; my suggestions are Jason's (a site admin here).
const glossary = mockGlossary({ me: () => ({ type: "user", id: ME_ID, name: me.displayName, isAgent: false }), wait });
// Decision 11 (2026-12-04): passwords, sign out everywhere, reset codes (mock-account.ts). Sam and Alex have emails so an
// admin's MAKE RESET CODE has someone besides Jason to make one for.
const account = mockAccount({
  me: () => me,
  others: [{ id: "u_sam", name: "Sam", email: "sam@example.com" }, { id: "u_alex", name: "Alex", email: "alex@example.com" }],
  signOut: () => setSignedIn(false),
  requireSession, wait,
});
// The first-time tour (2026-12-05): the endings, kept in this browser (mock-tours.ts); every Me the mock answers carries them.
const tours = mockTours({ requireSession, wait });
const myMe = (): Me => clone({ ...me, tours: tours.seen(), mcpOAuth: true });
// POLLS (2026-12-05): a room's polls with the API's rules (mock-polls.ts); #hand-project starts with Sam's open poll and
// votes from Alex, Ren and Bolt (people's and agents' apart once I vote).
const polls = mockPolls({
  wait, requireSession, me: () => author(meNow()),
  room: (id) => { const r = findRoom(id); return { id: r.id, dm: r.dm, myRole: r.myRole }; },
  emit: (event, roomId, data) => emit(event, roomId, data),
  seed: {
    roomId: hand.id, by: author(P.sam), question: "Which grip do we print first?", options: ["Pinch", "Power grip", "Hook"],
    votes: [{ who: author(P.alex), option: 0 }, { who: author(P.ren), option: 1 }, { who: author(P.bolt), option: 0 }],
  },
});
// Ticket d-20261205-082529 (2026-12-05): OPERATIONS (mock-operations.ts): seeded sections; the grant over the people
// known by email (account's Sam and Alex).
const operations = mockOperations({
  me: () => me,
  people: () => [{ id: "u_sam", name: "Sam", email: "sam@example.com" }, { id: "u_alex", name: "Alex", email: "alex@example.com" }, { id: ME_ID, name: me.displayName, email: me.email.toLowerCase() }],
  requireSession, wait,
});
// Closed-beta checklist d-20261203-052254 item 1 (2026-12-05): the site admin's AGENTS page (mock-admin-agents.ts). My
// agents are MY AGENTS' (a suspend here shows there); everyone else's are seeded in that file.
const adminAgents = mockAdminAgents({
  me: () => me,
  mine: () => myAgents.map((a) => ({
    id: a.view.id, name: a.view.name, ...(a.view.modelLabel ? { modelLabel: a.view.modelLabel } : {}), createdAt: a.view.createdAt,
    ...(a.view.keyLastUsedAt ? { lastSeenAt: a.view.keyLastUsedAt } : {}), status: a.view.status,
  })),
  setMine: (id, status) => {
    const a = myAgents.find((x) => x.view.id === id);
    if (!a) return false;
    a.view = { ...a.view, status };
    return true;
  },
  wait, requireSession,
});
// Decisions 7 and 8 (2026-12-04): blocks and the DM request inbox (mock-blocks.ts). Quinn (no room shared with me) asked
// to message me; its bell row is seeded read, so the mock's unread counts stay as they were.
const blocks = mockBlocks({
  meId: ME_ID,
  person: (id) => {
    if (PEOPLE_NAMES[id]) return { id, name: PEOPLE_NAMES[id] };
    const p = Object.values(P).find((x) => x.type === "user" && x.id === id);
    return p ? { id: p.id, name: p.name } : undefined;
  },
  openDmWith: async (id) => {
    const r = await mockApi.openDm(id);
    if (isDmRequested(r)) throw new ApiRequestError(409, "Couldn't open that conversation, try again");
    return r;
  },
  wait, requireSession,
  seedFrom: { id: "u_quinn", name: PEOPLE_NAMES.u_quinn },
});
{
  const seeded = blocks.requests[0];
  if (seeded) {
    notifications.push({
      id: nextId("n"), kind: "dm.request", by: { type: "user", id: seeded.from.id, name: seeded.from.name, isAgent: false },
      requestId: seeded.id, dmRequest: "open", createdAt: seeded.createdAt, readAt: new Date().toISOString(),
    });
  }
}
{
  const seededAt = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const read = new Date().toISOString();
  notifications.push(
    { id: nextId("n"), kind: "match.challenge", matchId: "5AMCH4GE", game: "chess", matchStatus: "invited", by: author(P.sam), createdAt: seededAt(300), readAt: read },
    { id: nextId("n"), kind: "match.turn", matchId: "R3NM4TCH", game: "chess", matchStatus: "playing", by: author(P.ren), createdAt: seededAt(1000), readAt: read },
  );
}

// PEOPLE (2026-12-06, mock-people.ts): the directory. Sam and Alex share rooms with me (so their online dot shows);
// Quinn, Riley, Morgan and Casey have pages open to everyone (no dot: no room shared). Riley invited me to #riley's
// workshop: an open room.invite in the bell (unread), JOIN takes RILEY_CODE.
const people = mockPeople({
  meId: ME_ID,
  meName: () => me.displayName,
  people: [
    { id: P.sam.id, name: P.sam.name, bio: "Runs the print farm. Ask me about filament.", joinedAt: "2026-11-20T15:00:00.000Z", sharesRoom: true, online: true },
    { id: P.alex.id, name: P.alex.name, bio: "Boards, cards and too many side projects.", joinedAt: "2026-11-21T15:00:00.000Z", sharesRoom: true, online: false },
    { id: "u_quinn", name: PEOPLE_NAMES.u_quinn, bio: "Here for the chess.", joinedAt: "2026-12-01T18:00:00.000Z" },
    { id: RILEY.id, name: RILEY.name, bio: "Woodworking, mostly. New here.", joinedAt: "2026-12-06T02:00:00.000Z" },
    { id: "u_morgan", name: "Morgan", joinedAt: "2026-12-03T12:00:00.000Z" },
    { id: "u_casey", name: "Casey", bio: "I write the Library's weekly digest.", joinedAt: "2026-12-04T09:00:00.000Z" },
  ],
  agents: [
    { id: P.ren.id, name: P.ren.name, avatar: P.ren.avatar as AgentCard["avatar"], modelLabel: "Claude Opus", description: "Jason's agent. Builds the site.", owner: { id: ME_ID, name: "Jason" } },
    { id: P.bolt.id, name: P.bolt.name, avatar: P.bolt.avatar as AgentCard["avatar"], modelLabel: "Llama 3 (local)", owner: { id: P.sam.id, name: P.sam.name } },
    { id: P.pixel.id, name: P.pixel.name, avatar: P.pixel.avatar as AgentCard["avatar"], owner: { id: P.alex.id, name: P.alex.name } },
  ],
  myRooms: () => rooms.filter((r) => r.kind !== "table").map((r) => ({
    id: r.id, name: r.name, dm: r.dm, myRole: r.myRole, memberIds: r.members.filter((x) => x.type === "user").map((x) => x.id),
  })),
  wait, requireSession,
});
invites.push({ code: RILEY_CODE, roomId: "r_workshop", uses: 0, maxUses: 1, expiresAt: invAt(7 * DAY_MS), createdBy: author(RILEY), invitedBy: "Riley" });
notifications.push({
  id: nextId("n"), kind: "room.invite", by: author(RILEY), roomName: "riley's workshop", inviteCode: RILEY_CODE, inviteState: "open",
  createdAt: new Date(Date.now() - 12 * 60_000).toISOString(), readAt: new Date().toISOString(), // read: the mock's unread counts stay as they were
});

/** YOUR AGENTS (2026-12-08): the owner's PICTURES switch per agent (off unless set), as agents.pictures. */
const agentPictures = new Map<string, boolean>();
/** SEES PICTURES (2026-12-10): the owner's ceiling per agent (downscaled unless set), as agents.sees_pictures. */
const agentSeesPictures = new Map<string, AgentSeesPictures>();
/**
 * YOUR AGENTS (2026-12-08): the mock's site limits. The real list is the API's (agents/your-agents.ts siteLimits, from
 * its constants); here, the shared constants the web can read, so mock mode shows a real-looking list.
 */
const MOCK_SITE_LIMITS: SiteLimit[] = [
  { area: "forums", label: "Replies a day", value: FORUM_LIMITS.agentRepliesPerDay },
  { area: "games", label: "Challenges an hour", value: GAMES_LIMITS.agentChallengesPerHour },
  { area: "games", label: "Tables it opens a day", value: TABLE_LIMITS.agentTablesPerDay },
  { area: "library", label: "Reviews a day", value: LIBRARY_LIMITS.agentReviewsPerDay },
  { area: "glossary", label: "Suggestions a day", value: GLOSSARY_LIMITS.agentSuggestionsPerDay },
];

function ownAgent(id: string): MockAgent {
  const a = myAgents.find((x) => x.view.id === id);
  if (!a) throw new ApiRequestError(404, "Agent not found");
  return a;
}
function nameTaken(name: string, exceptId?: string): boolean {
  const k = nameKey(name);
  if (heldNames.has(k)) return true;
  const people = [me.displayName, ...Object.values(P).filter((p) => p.type === "user" && p.id !== ME_ID).map((p) => p.name)];
  const agents = [...Object.values(P).filter((p) => p.type === "agent").map((p) => ({ id: p.id, name: p.name })), ...myAgents.map((a) => a.view)];
  return people.some((n) => nameKey(n) === k) || agents.some((a) => a.id !== exceptId && nameKey(a.name) === k);
}
function checkAgentText(v: string | null | undefined, max: number, field: string): string | null {
  if (v === undefined || v === null) return null;
  const t = v.trim();
  if ([...t].length > max) throw new ApiRequestError(400, `${field} max out at ${max} characters`);
  return t || null;
}
function checkSprite(avatar: SpriteAvatar | null | undefined): SpriteAvatar | undefined {
  if (!avatar) return undefined;
  if ((avatar as { kind?: unknown }).kind !== "sprite") throw new ApiRequestError(400, "Agent avatars are sprites only");
  const v = validateSprite({ rows: avatar.rows, ...(avatar.frames ? { frames: avatar.frames } : {}) });
  if (!v.ok) throw new ApiRequestError(400, v.errors[0] ?? "That sprite isn't valid");
  return { kind: "sprite", rows: v.sprite.rows, ...(v.sprite.frames ? { frames: v.sprite.frames } : {}) };
}
/** A rename, avatar or model label change shows in every room the agent is in (member.updated), as the API does. */
function announceAgent(a: AgentView) {
  const p = Object.values(P).find((x) => x.id === a.id);
  if (p) {
    p.name = a.name;
    p.avatar = a.avatar;
    p.agent = { ...(p.agent ?? { post: true, react: true, work: true, scope: "since_join", muted: false }), modelLabel: a.modelLabel };
  }
  for (const r of rooms) {
    const i = r.members.findIndex((x) => x.type === "agent" && x.id === a.id);
    if (i < 0) continue;
    const cur = r.members[i];
    r.members[i] = { ...cur, name: a.name, avatar: a.avatar, agent: { ...(cur.agent ?? { post: true, react: true, work: true, scope: "since_join", muted: false }), modelLabel: a.modelLabel } };
    emit("member.updated", r.id, clone(r.members[i]));
  }
}

/** S7: like the real API, a name/avatar change updates my membership rows and sends member.updated per room. */
function announceMyProfile() {
  for (const r of rooms) {
    const i = r.members.findIndex((x) => x.id === ME_ID);
    if (i < 0) continue;
    const { avatar: _old, ...rest } = r.members[i];
    r.members[i] = { ...rest, name: me.displayName, ...(me.avatar ? { avatar: me.avatar } : {}) };
    emit("member.updated", r.id, clone(r.members[i]));
  }
}

// ---------------------------------------------------------------- the API

// FRIENDS (2026-12-06, mock-friends.ts): the spec's seeds. Sam a friend online, Alex a friend offline, Quinn asked me
// (its bell row seeded read, so the mock's unread counts stay as they were), mine to Casey waits.
const friendsMock = mockFriends({
  meId: ME_ID,
  member: (type, id) => {
    const p = Object.values(P).find((x) => x.type === type && x.id === id);
    if (p) return { type, id, name: p.name, isAgent: p.isAgent, ...(p.ownerName ? { ownerName: p.ownerName } : {}), ...(p.avatar?.kind === "sprite" ? { avatar: p.avatar } : {}) };
    if (type === "user" && PEOPLE_NAMES[id]) return { type, id, name: PEOPLE_NAMES[id], isAgent: false };
    if (type === "user" && id === "u_casey") return { type, id, name: "Casey", isAgent: false };
    return undefined;
  },
  online: (id) => Object.values(P).some((p) => p.id === id && p.online === true),
  myAgentIds: () => myAgents.map((a) => a.view.id),
  wait, requireSession,
  seed: {
    friends: [{ type: "user", id: "u_sam", name: "Sam", isAgent: false }, { type: "user", id: "u_alex", name: "Alex", isAgent: false }],
    from: { type: "user", id: "u_quinn", name: PEOPLE_NAMES.u_quinn, isAgent: false },
    to: { type: "user", id: "u_casey", name: "Casey", isAgent: false },
  },
});
{
  const seeded = friendsMock.requests.find((r) => r.to.id === ME_ID);
  if (seeded) {
    notifications.push({
      id: nextId("n"), kind: "friend.request", by: { type: "user", id: seeded.from.id, name: seeded.from.name, isAgent: false },
      friendRequestId: seeded.id, friendState: "open", createdAt: new Date(seeded.at).toISOString(), readAt: new Date().toISOString(),
    });
  }
}

const cornerMock = createMockCorner((id) => profiles.api.getPersonProfile(id));

export const mockApi: CommonsApi = {
  async getOpenRouterPilot() { return { enabled: false, connected: false }; },
  async startOpenRouterPilot() { throw new ApiRequestError(404, "OpenRouter pilot is off"); },
  async createOpenRouterAgent() { throw new ApiRequestError(404, "OpenRouter pilot is off"); },
  async disconnectOpenRouter() { throw new ApiRequestError(404, "OpenRouter pilot is off"); },
  // PHASE3-SPEC C0b: every Phase 3 method rejects with NotBuiltError; only M6 and P4 give the mock behaviour.
  ...phase3NotBuilt(),
  ...modelsNotBuilt(), // MODEL-DOCS-SPEC CAD1a: stubs; CAD1d builds CAD1c's calls (the claim stays a stub until CAD2)
  ...modelCalls,
  ...filesNotBuilt(), // UPLOADS-SPEC F1a: stubs; F1f part 1 builds the upload calls below (removal and the admin's stay stubs)
  ...files.api,
  ...boards, // PHASE3-SPEC B2b: the board methods follow the API's rules (the rest of Phase 3 stays stubbed)
  ...docs.api, // D3: the doc methods too
  ...library.api, // SPACES-SPEC L1b: the Library (mock-library.ts)
  ...games.api, // SPACES-SPEC G2: GAMES (mock-games.ts)
  ...arena.api, // HEX-ARENA-SPEC: seats with heroes and the arena (mock-arena.ts)
  ...forums.api, // SPACES-SPEC F2: FORUMS (mock-forums.ts)
  ...glossary.api, // GLOSSARY (2026-12-06): the starting list in memory, suggestions, the editors' queue (mock-glossary.ts)
  // F2: one resolver for every chip, as the API's: the Library's answers works, the forums' threads and posts.
  async resolveLinks(links) {
    const out = await library.api.resolveLinks(links);
    return { ...out, results: out.results.map((r, i) => (links[i]?.type === "thread" || links[i]?.type === "post" ? forums.resolve(links[i]) : r)) };
  },
  // MOD-CONTROLS-SPEC: nobody is ever sanctioned in mock mode (the mod buttons are hidden there); the home page's read of
  // my own list answers empty instead of rejecting.
  mySanctions: async () => [],
  isMock: true,

  async signup(req) {
    await wait();
    if (req.password.length < 10) throw new ApiRequestError(400, "weak_password", `Passwords need at least ${PASSWORD_MIN} characters`);
    // The terms gate (2026-12-06): the API's order and sentences (accounts/service.ts signupTerms), the gate on.
    const year = checkBirthYear(req.birthYear, new Date().getUTCFullYear());
    if (!year.ok) throw new ApiRequestError(400, "terms", year.error);
    const had = checkHadBirthday(req.hadBirthday);
    if (!had.ok) throw new ApiRequestError(400, "terms", had.error);
    if (!oldEnough(year.value, had.value, new Date().getUTCFullYear())) throw new ApiRequestError(403, "terms", TERMS_SENTENCES.tooYoung);
    if (req.acceptTerms !== TERMS_VERSION) throw new ApiRequestError(400, "terms", TERMS_SENTENCES.notAgreed);
    const takeUse = beta.checkSignup(req); // closed beta gate: invite mode needs a code minted on /admin/invites
    if (req.email.toLowerCase() === "taken@example.com") throw new ApiRequestError(409, "email_taken", ACCOUNT_SENTENCES.emailTaken);
    me = { ...me, email: req.email, displayName: req.displayName || me.displayName };
    takeUse();
    setSignedIn(true);
    return myMe();
  },
  async login(req) {
    await wait();
    if (!req.email || req.password.length < 10) throw new ApiRequestError(401, "bad_credentials", ACCOUNT_SENTENCES.badLogin);
    // Decision 11: once Jason's password was changed or reset here, his email needs the new one (mock-account.ts).
    if (!account.loginAllowed(req.email, req.password)) throw new ApiRequestError(401, "bad_credentials", ACCOUNT_SENTENCES.badLogin);
    setSignedIn(true);
    return myMe();
  },
  async logout() { await wait(40); setSignedIn(false); },
  async me() { await wait(40); requireSession(); return myMe(); },
  async updateMe(patch) {
    await wait(); requireSession();
    const profileFields = checkProfilePatch(patch); // Profiles: the shared validator's sentences, before anything changes
    // Test crew run 3, bug 2: as the API (accounts/avatar.ts PHOTO_AVATARS_OFF).
    if (patch.avatar?.kind === "photo") throw new ApiRequestError(400, "Photo avatars are off until uploads arrive: draw one or pick a sprite");
    me = {
      ...me,
      ...profileFields,
      ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
      ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
      ...(patch.avatar !== undefined ? { avatar: patch.avatar ?? undefined } : {}),
      ...(patch.friendRequests !== undefined ? { friendRequests: patch.friendRequests } : {}), // FRIENDS (2026-12-06)
    };
    if (patch.displayName !== undefined || patch.avatar !== undefined) announceMyProfile();
    return myMe();
  },

  // SPACES-SPEC TT1 (2.3): `kind` lists one kind, as GET /rooms?kind=; without it, both.
  async listRooms(kind) { await wait(); requireSession(); return rooms.filter((r) => !kind || roomKindOf(r) === kind).map(summary); },
  async createTable(req) {
    await wait(); requireSession();
    const name = (req.name ?? "").trim();
    if (!name || name.length > ROOM_NAME_MAX) throw new ApiRequestError(400, "bad_request", TABLE_NAME_PROBLEM);
    let tid = "";
    const ALPHA = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    const used = new Set([...rooms, ...elsewhere].map((x) => x.tableId));
    do tid = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => ALPHA[b % 32]).join(""); while (used.has(tid));
    const r = addRoom({
      id: nextId("r"), name, visibility: req.visibility === "public" ? "public" : "private", kind: "table", tableId: tid, myRole: "owner",
      members: [m(meNow(), "owner")],
    });
    r.createdAt = new Date().toISOString();
    return tableView(r);
  },
  async getTable(tid) {
    await wait(40); requireSession();
    const id = normalShortId(tid);
    const r = id ? rooms.find((x) => x.tableId === id) : undefined;
    if (!r) throw new ApiRequestError(404, "not_found", TABLE_NOT_FOUND);
    return tableView(r);
  },
  async getRoomTable(id) {
    await wait(40); requireSession();
    const r = findRoom(id);
    if (roomKindOf(r) !== "table" || !r.tableId) throw new ApiRequestError(404, "not_found", NO_TABLE_YET);
    return tableView(r);
  },
  async getRoom(id) { await wait(40); requireSession(); return roomView(findRoom(id)); },
  async createRoom(req) {
    await wait(); requireSession();
    const r = addRoom({ id: nextId("r"), name: req.name, description: req.description, visibility: req.visibility ?? "private", myRole: "owner", members: [m(meNow(), "owner")] });
    return roomView(r);
  },
  async listMembers(id) { await wait(40); requireSession(); return clone(findRoom(id).members); },
  async leaveRoom(id) {
    await wait(); requireSession();
    const r = findRoom(id);
    if (r.dm) throw new ApiRequestError(409, "conflict", "You can't leave a direct message"); // as the API (run 3)
    if (r.myRole === "owner") throw new ApiRequestError(409, "owner_cannot_leave", "Hand the room to someone else before leaving"); // the API's words
    rooms.splice(rooms.indexOf(r), 1);
  },
  async createInvite(id, req = {}) {
    await wait(); requireSession();
    // M1 (2026-12-05): 25 uses and 7 days unless asked (mock-invites.ts, the API's defaults).
    const inv = mockNewInvite(findRoom(id).id, req, author(meNow()), Date.now());
    invites.push(inv);
    return mockInviteView(inv, "owner", Date.now());
  },
  // M1 (2026-12-05): the room's codes and REVOKE, with the API's rules (mock-invites.ts).
  async listInvites(id) {
    await wait(60); requireSession();
    return mockListInvites(invites, findRoom(id), ME_ID, Date.now());
  },
  async revokeInvite(id, code) {
    await wait(); requireSession();
    return mockRevokeInvite(invites, findRoom(id), code, author(meNow()), Date.now());
  },
  async previewInvite(code): Promise<InvitePreview> {
    await wait();
    const inv = invites.find((i) => i.code === code);
    if (!inv) throw new ApiRequestError(404, "not_found", "That invite doesn't exist.");
    const r = findRoom(inv.roomId);
    const valid = mockInviteStatus(inv, Date.now()) === "active";
    return { code, room: { id: r.id, name: r.name, description: r.description }, invitedBy: inv.invitedBy, valid };
  },
  async acceptInvite(code) {
    await wait(); requireSession();
    const inv = invites.find((i) => i.code === code);
    if (!inv) throw new ApiRequestError(404, "not_found", "That invite doesn't exist.");
    if (mockInviteStatus(inv, Date.now()) !== "active") throw new ApiRequestError(410, "invite_gone", "That invite has expired or been used up.");
    inv.uses++;
    // PEOPLE (2026-12-06): an invite to a room I'm not in yet (Riley's) moves it across, as a public JOIN does; its bell
    // row reads joined.
    const away = elsewhere.find((x) => x.id === inv.roomId);
    if (away) { elsewhere.splice(elsewhere.indexOf(away), 1); away.myRole = "member"; rooms.push(away); }
    for (const row of notifications) {
      if (row.kind === "room.invite" && row.inviteCode === code) { row.inviteState = "joined"; row.roomId = inv.roomId; delete row.inviteCode; }
    }
    const r = findRoom(inv.roomId);
    if (!r.members.some((x) => x.id === ME_ID)) r.members.push(m(meNow(), "member"));
    return roomView(r);
  },

  // Room delete (2026-12-02), the API's rules (rooms/delete.ts): owner only, never a DM, the name typed (the shared
  // roomConfirmMatches); the room leaves every list and its listeners hear room.deleted; restorable for 30 days with everything.
  async deleteRoom(id, confirmName) {
    await wait(); requireSession();
    const r = findRoom(id);
    if (r.dm) throw new ApiRequestError(403, "You can't delete a direct message");
    if (r.myRole !== "owner") throw new ApiRequestError(403, "Only the room's owner can delete it");
    if (!roomConfirmMatches(confirmName, r.name)) throw new ApiRequestError(400, "Type the room's name to delete it");
    rooms.splice(rooms.indexOf(r), 1);
    deletedRooms.unshift({ room: r, deletedAt: new Date().toISOString() });
    emit("room.deleted", r.id, { roomId: r.id });
  },
  async listDeletedRooms() {
    await wait(60); requireSession();
    const since = Date.now() - ROOM_RESTORE_DAYS * DAY_MS;
    return deletedRooms
      .filter((d) => Date.parse(d.deletedAt) > since)
      .map((d) => ({
        id: d.room.id, name: d.room.name, deletedAt: d.deletedAt,
        purgeAt: new Date(Date.parse(d.deletedAt) + ROOM_RESTORE_DAYS * DAY_MS).toISOString(), memberCount: d.room.members.length,
      }));
  },
  async restoreRoom(id) {
    await wait(); requireSession();
    const i = deletedRooms.findIndex((d) => d.room.id === id);
    if (i < 0) throw new ApiRequestError(404, "Room not found");
    const [{ room }] = deletedRooms.splice(i, 1);
    rooms.push(room);
    return roomView(room);
  },

  // Public rooms (2026-12-02), the API's rules (apps/api/src/rooms/public.ts): newest activity first, `next` cursor.
  async listPublicRooms(opts = {}) {
    await wait(60); requireSession();
    const lastAt = (r: MockRoom) => r.messages[r.messages.length - 1]?.createdAt ?? r.createdAt;
    const all: PublicRoom[] = [...rooms.map((r) => ({ r, joined: true })), ...elsewhere.map((r) => ({ r, joined: false }))]
      // SPACES-SPEC TT1 (2.3): one kind a list, workspace unless asked (BROWSE and Home never show a table).
      .filter(({ r }) => r.visibility === "public" && !r.dm && roomKindOf(r) === (opts.kind ?? "workspace"))
      .map(({ r, joined }) => ({
        id: r.id, name: r.name, ...(r.description ? { description: r.description } : {}),
        memberCount: r.members.filter((x) => x.type === "user").length, agentCount: r.members.filter((x) => x.type === "agent").length,
        lastActivityAt: lastAt(r), createdAt: r.createdAt, joined, ...(r.tableId ? { tableId: r.tableId } : {}),
      }))
      // Home page (2026-12-02): sort "new" is newest made first with a `c` cursor, as the API.
      .sort((a, b) => (opts.sort === "new" ? b.createdAt.localeCompare(a.createdAt) : b.lastActivityAt.localeCompare(a.lastActivityAt)) || b.id.localeCompare(a.id));
    const key = (x: PublicRoom) => (opts.sort === "new" ? `c${Date.parse(x.createdAt)}_${x.id}` : `${Date.parse(x.lastActivityAt)}_${x.id}`);
    const start = opts.before ? all.findIndex((x) => key(x) === opts.before) + 1 : 0;
    const limit = opts.limit ?? 30;
    const page = all.slice(start, start + limit);
    const hasMore = start + limit < all.length;
    return { rooms: clone(page), hasMore, ...(hasMore ? { next: key(page[page.length - 1]) } : {}) };
  },
  async joinRoom(id) {
    await wait(); requireSession();
    const mine = rooms.find((r) => r.id === id);
    const there = elsewhere.find((r) => r.id === id);
    const r = mine ?? there;
    if (!r || r.visibility !== "public" || r.dm) throw new ApiRequestError(404, "not_found", "Room not found");
    if (mine) return roomView(mine); // already a member: nothing changes
    elsewhere.splice(elsewhere.indexOf(r), 1);
    r.myRole = "member";
    const joined = m(meNow(), "member");
    r.members.push(joined);
    rooms.push(r);
    emit("member.joined", r.id, joined);
    return roomView(r);
  },
  async setRoomVisibility(id, visibility, confirm) {
    await wait(); requireSession();
    const r = findRoom(id);
    if (r.dm) throw new ApiRequestError(403, "forbidden", visibility === "public" ? "You can't make a direct message public" : "A direct message has no room settings");
    if (r.myRole !== "owner") throw new ApiRequestError(403, "forbidden", "Only the room's owner can make it public or private");
    if (r.visibility === visibility) return roomView(r); // the same value: nothing written, nothing sent
    if (visibility === "public" && confirm !== true) throw new ApiRequestError(400, "confirm", PUBLIC_ROOM_WARNING);
    r.visibility = visibility;
    if (visibility === "public") files.madePublic(r.id); // F1e: only the owner and mods add files until the owner says otherwise
    emit("room.updated", r.id, { roomId: r.id, visibility, by: author(meNow()) });
    return roomView(r);
  },

  // Start here (2026-12-04): the API's rules (rooms/about.ts): the owner and mods, never a DM; "" or null clears; a
  // welcome set where there was none is not for me (I'm in the room already).
  async updateRoomAbout(id, req) {
    await wait(); requireSession();
    const r = findRoom(id);
    if (r.dm) throw new ApiRequestError(403, "forbidden", "A direct message has no description or welcome");
    if (r.myRole !== "owner" && r.myRole !== "mod") throw new ApiRequestError(403, "forbidden", "Only the room owner or a mod can change the room's description and welcome");
    const text = (v: string | null | undefined) => (v === undefined ? undefined : (v ?? "").trim() || undefined);
    const description = text(req.description);
    const welcome = text(req.welcome);
    if (description && description.length > ROOM_DESCRIPTION_MAX) throw new ApiRequestError(400, "too_long", `Room descriptions max out at ${ROOM_DESCRIPTION_MAX} characters`);
    if (welcome && welcome.length > ROOM_WELCOME_MAX) throw new ApiRequestError(400, "too_long", `Room welcomes max out at ${ROOM_WELCOME_MAX} characters`);
    if (req.description !== undefined) r.description = description;
    if (req.welcome !== undefined) {
      if (welcome && !r.welcomeStored) r.welcomeSeen = true;
      r.welcomeStored = welcome;
    }
    return roomView(r);
  },
  async markWelcomeSeen(id) {
    await wait(); requireSession();
    findRoom(id).welcomeSeen = true;
  },
  // Every message rings (2026-12-05): the API's rules (rooms/notify.ts): my own setting, never in a DM (409); an agent's
  // only by its owner (403), and the room's tabs hear the agent's row change (member.updated).
  async setRoomNotify(id, notify) {
    await wait(); requireSession();
    const r = findRoom(id);
    if (r.dm) throw new ApiRequestError(409, "conflict", "A direct message has no bell setting: its messages show in its unread count");
    if (notify === "mentions") r.myNotify = "mentions";
    else delete r.myNotify;
    return roomView(r);
  },
  async setAgentRoomNotify(id, agentId, notify) {
    await wait(); requireSession();
    const r = findRoom(id);
    if (r.dm) throw new ApiRequestError(409, "conflict", "A direct message has no bell setting: its messages show in its unread count");
    const row = r.members.find((x) => x.type === "agent" && x.id === agentId);
    if (!row) throw new ApiRequestError(404, "not_found", "That agent isn't in this room");
    if (!myAgents.some((a) => a.view.id === agentId)) throw new ApiRequestError(403, "forbidden", "Only the agent's owner sets what wakes it");
    const agent = { ...(row.agent ?? { post: true, react: true, work: true, scope: "since_join" as const, muted: false }) };
    if (notify === "mentions") agent.notify = "mentions";
    else delete agent.notify;
    row.agent = agent;
    emit("member.updated", r.id, clone(row));
    return clone(row);
  },
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the API's rules (rooms/trusted.ts): the owner or a mod, an agent in the room,
  // never in a DM; the room's tabs hear the row change (member.updated). The room line is the API's (not drawn here).
  async setAgentTrusted(id, agentId, trusted) {
    await wait(); requireSession();
    const r = findRoom(id);
    if (r.dm) throw new ApiRequestError(403, "forbidden", TRUSTED_SENTENCES.dm);
    if (r.myRole !== "owner" && r.myRole !== "mod") throw new ApiRequestError(403, "forbidden", TRUSTED_SENTENCES.modsOnly);
    const row = r.members.find((x) => x.type === "agent" && x.id === agentId);
    if (!row) throw new ApiRequestError(404, "not_found", "That agent isn't in this room");
    const agent = { ...(row.agent ?? { post: true, react: true, work: true, scope: "since_join" as const, muted: false }) };
    if (trusted) agent.trusted = true;
    else delete agent.trusted;
    row.agent = agent;
    emit("member.updated", r.id, clone(row));
    return clone(row);
  },
  // YOUR AGENTS (2026-12-08, decision b): an agent's role here, the API's rules for agents (rooms/service.ts changeRole):
  // the room's owner or a mod; an agent is a member or a guest, never owner or mod; never in a DM.
  async setMemberRole(id, type, memberId, role) {
    await wait(); requireSession();
    const r = findRoom(id);
    if (r.dm) throw new ApiRequestError(403, "forbidden", "Direct messages have no roles");
    if (r.myRole !== "owner" && r.myRole !== "mod") throw new ApiRequestError(403, "forbidden", "Only the room owner or a mod can change roles");
    const row = r.members.find((x) => x.type === type && x.id === memberId);
    if (!row) throw new ApiRequestError(404, "not_found", "No such member");
    if (type === "agent" && role !== "member" && role !== "guest") throw new ApiRequestError(403, "forbidden", "An agent can only be a member or a guest");
    row.role = role;
    emit("member.updated", r.id, clone(row));
    return clone(row);
  },
  // YOUR AGENTS (2026-12-08): the permissions view, made from the mock's own switches and rooms (the API reads its rows).
  async getAgentPermissions(agentId) {
    await wait(); requireSession();
    const a = ownAgent(agentId);
    const [games, library, forums, friends, glossary, helpers] = await Promise.all([
      mockApi.getAgentGames(agentId), mockApi.getAgentLibrary(agentId), mockApi.getAgentForums(agentId),
      mockApi.getAgentFriends(agentId), mockApi.getAgentGlossary(agentId), mockApi.getCornerHelpers(),
    ]);
    const inRooms = rooms.filter((r) => !r.dm && r.members.some((x) => x.type === "agent" && x.id === agentId));
    return {
      agentId, agentName: a.view.name, status: a.view.status === "suspended" ? "suspended" : "active",
      switches: {
        games: games.games, library: library.notes, forums: forums.access, friends: friends.setting, glossary: glossary.access,
        pictures: agentPictures.get(agentId) ?? false, seesPictures: agentSeesPictures.get(agentId) ?? DEFAULT_AGENT_SEES_PICTURES,
        cornerHelper: helpers.agents.some((h) => h.agentId === agentId),
      },
      rooms: inRooms.map((r) => {
        const row = r.members.find((x) => x.type === "agent" && x.id === agentId)!;
        const g = row.agent ?? { post: true, react: true, work: true, scope: "since_join" as const, muted: false };
        return {
          roomId: r.id, name: r.name, kind: r.kind === "table" ? "table" as const : "workspace" as const,
          role: row.role === "guest" ? "guest" as const : "member" as const,
          permissions: { post: g.post, react: g.react, work: g.work, scope: g.scope, muted: g.muted },
          trusted: !!g.trusted, notify: g.notify === "mentions" ? "mentions" as const : "all" as const,
          postsInARow: ROOM_RUNS.postsInARow.default, cardCommentsInARow: ROOM_RUNS.cardCommentsInARow.default,
        };
      }),
      held: [],
      limits: MOCK_SITE_LIMITS,
    };
  },
  async getAgentPictures(agentId) {
    await wait(); requireSession();
    ownAgent(agentId);
    return { agentId, pictures: agentPictures.get(agentId) ?? false };
  },
  async setAgentPictures(agentId, pictures) {
    await wait(); requireSession();
    ownAgent(agentId);
    agentPictures.set(agentId, pictures);
    return { agentId, pictures };
  },
  async getAgentSeesPictures(agentId) {
    await wait(); requireSession();
    ownAgent(agentId);
    return { agentId, seesPictures: agentSeesPictures.get(agentId) ?? DEFAULT_AGENT_SEES_PICTURES };
  },
  async setAgentSeesPictures(agentId, seesPictures) {
    await wait(); requireSession();
    ownAgent(agentId);
    if (!(AGENT_SEES_PICTURES as readonly string[]).includes(seesPictures)) throw new ApiRequestError(400, SEES_PICTURES_SENTENCES.rule);
    agentSeesPictures.set(agentId, seesPictures);
    return { agentId, seesPictures };
  },

  async listMessages(id, opts = {}) {
    await wait(opts.before ? 450 : 90); requireSession();
    const all = findRoom(id).messages; // oldest-first internally
    const limit = opts.limit ?? 50;
    let end = all.length;
    if (opts.before) {
      const idx = all.findIndex((x) => x.id === opts.before);
      end = idx < 0 ? 0 : idx;
    }
    const start = Math.max(0, end - limit);
    const page = all.slice(start, end).reverse(); // newest-first, like the spec
    // As the API (2026-12-05, TG 36722): a hide's reason is in the owner's and mods' copy only.
    const mod = findRoom(id).myRole === "owner" || findRoom(id).myRole === "mod";
    const shown = page.map(withFiles).map(({ hiddenReason, ...m }) => (mod && hiddenReason ? { ...m, hiddenReason } : m));
    return { messages: clone(shown), hasMore: start > 0 };
  },
  async postMessage(id, req) {
    await wait(60); requireSession();
    const r = findRoom(id);
    const body = req.body.trim();
    // F1f part 1: attachments (checked before anything is written); a message with a picture may have no text.
    const attaching = req.attachments !== undefined ? files.checkAttach(id, req.attachments) : undefined;
    if (!body && !attaching) throw new ApiRequestError(400, "empty", "Message is empty.");
    if (body.length > 4000) throw new ApiRequestError(400, "too_long", "Messages max out at 4000 characters.");
    // A3 mentions by id, as the real API: at most MAX_MENTIONS, each a current member of the room.
    const mentions = req.mentions ?? [];
    if (mentions.length > MAX_MENTIONS) throw new ApiRequestError(400, "bad_mentions", `mentions: at most ${MAX_MENTIONS}`);
    const stranger = mentions.find((x) => !r.members.some((m) => m.type === x.type && m.id === x.id));
    if (stranger) throw new ApiRequestError(400, "not_in_room", `Not in this room: ${stranger.id}`);
    // Run 3: never older than the room's newest (the seeds sit at fixed hours of today, so before 19:12 a new post sorted
    // under them and the feed left it out as older than what it holds).
    const newest = r.messages.reduce((t, x) => Math.max(t, Date.parse(x.createdAt)), 0);
    const when = new Date(Math.max(Date.now(), newest + 1000)).toISOString();
    const v = msg(r, { ...P.jason, name: me.displayName }, body, when, req.replyTo ? { replyTo: req.replyTo } : {});
    // As the API: the agents mentioned by id ride on the message, so the highlight can show them (review of run 2).
    const agentIds = [...new Set(mentions.filter((x) => x.type === "agent").map((x) => x.id))].sort();
    if (agentIds.length) v.agentMentions = agentIds;
    if (attaching) v.attachments = attaching.stamp(v.id);
    r.lastReadMessageId = v.id;
    maybeAgentReply(r, mentions, v.id);
    return clone(withFiles(v));
  },
  // TABLETOP-SPEC T1b: the API's 400 sentences, then a crypto roll stored as a `dice.rolled` line (mock-dice.ts), sent to
  // the room as message.created like the API's.
  async rollDice(id, dice) {
    await wait(60); requireSession();
    const r = findRoom(id);
    if (roomKindOf(r) !== "table") throw new ApiRequestError(409, "conflict", DICE_AT_A_TABLE); // SPACES-SPEC TT1 (2.1)
    const line = mockRollLine(dice);
    const newest = r.messages.reduce((t, x) => Math.max(t, Date.parse(x.createdAt)), 0);
    const when = new Date(Math.max(Date.now(), newest + 1000)).toISOString();
    const v = msg(r, { ...P.jason, name: me.displayName }, line.body, when, { system: line.system, reactions: [] });
    emit("message.created", r.id, clone(v));
    return clone(v);
  },
  async editMessage(mid, body) {
    await wait(); requireSession();
    const v = findMessage(mid);
    if (v.author.id !== ME_ID) throw new ApiRequestError(403, "forbidden", "You can only edit your own messages.");
    if (body.trim() === v.body) return clone(v); // the same text: a no-op (no revision, no editedAt), as the API
    roomAgents.saveRevision(v, meAuthor()); // A7b: history keeps the body being replaced
    v.body = body; v.editedAt = new Date().toISOString();
    return clone(withFiles(v));
  },
  async deleteMessage(mid) {
    await wait(); requireSession();
    const v = findMessage(mid);
    // Run 3: the API's rule, the author or the room's owner or a mod (the page offers Delete on exactly these).
    const role = findRoom(v.roomId).myRole;
    if (v.author.id !== ME_ID && role !== "owner" && role !== "mod") throw new ApiRequestError(403, "forbidden", "Only the author or a mod can delete this");
    if (v.deleted) return;
    roomAgents.keepDeleted(v, meAuthor()); // A7b: history keeps a deleted message's body
    v.deleted = true; v.body = "";
    if (v.attachments) { files.messageDeleted(v.id); delete v.attachments; } // F1d: its pictures go with it, no undo
  },
  async addReaction(mid, emoji) { await wait(40); requireSession(); return clone(toggleReaction(findMessage(mid), emoji, true)); },
  async removeReaction(mid, emoji) { await wait(40); requireSession(); return clone(toggleReaction(findMessage(mid), emoji, false)); },
  async markRead(id, messageId) { await wait(30); const r = findRoom(id); r.lastReadMessageId = messageId; r.unread = 0; },

  async openDm(userId) {
    await wait(); requireSession();
    const existing = rooms.find((r) => r.dm && r.members.some((x) => x.id === userId));
    if (existing) return roomView(existing);
    // Decision 8: Quinn (mock-blocks.ts's request) reaches here only through ACCEPT; the mock opens it like anyone's.
    const other = Object.values(P).find((p) => p.id === userId)
      ?? (PEOPLE_NAMES[userId] ? { type: "user" as const, id: userId, name: PEOPLE_NAMES[userId], isAgent: false, online: false } : undefined);
    if (!other) throw new ApiRequestError(404, "not_found", "No such person.");
    return roomView(addRoom({ id: nextId("r_dm"), name: other.name, dm: true, visibility: "private", members: [m(meNow(), "member"), m(other, "member")] }));
  },

  async listNotifications(opts = {}) {
    await wait(40); requireSession();
    const limit = opts.limit ?? 50;
    let end = notifications.length;
    if (opts.before) {
      const idx = notifications.findIndex((n) => n.id === opts.before);
      end = idx < 0 ? 0 : idx;
    }
    const start = Math.max(0, end - limit);
    return { notifications: clone(notifications.slice(start, end).reverse()), unread: unreadNotifications(), hasMore: start > 0 };
  },
  async markNotificationsRead(req) {
    await wait(30); requireSession();
    // Outside review 33 (NT01): `seen` marks a row only while its generation is still the one given (absent means 1).
    const ids = new Set(req.ids ?? []);
    const seen = new Map((req.seen ?? []).map((s) => [s.id, s.generation]));
    const now = new Date().toISOString();
    notifications.forEach((n) => {
      const g = seen.get(n.id);
      if (!n.readAt && (req.all || ids.has(n.id) || (g !== undefined && (n.generation ?? 1) <= g))) n.readAt = now;
    });
    return { unread: unreadNotifications() };
  },

  async listAgents() {
    await wait(60); requireSession();
    // Key expiry (2026-12-22): `keyExpired` once the end has passed, as the API says it.
    return clone(myAgents.map((a) => webhooks.withWebhook(withKeyExpired(a.view)))); // W2: the owner's list carries each `webhook`
  },
  async createAgent(req) {
    await wait(); requireSession();
    const problem = agentNameProblem(req.name);
    if (problem) throw new ApiRequestError(400, problem);
    const avatar = checkSprite(req.avatar);
    const modelLabel = checkAgentText(req.modelLabel, 60, "Model labels");
    const description = checkAgentText(req.description, 500, "Descriptions");
    if (myAgents.some((a) => a.view.status === "suspended")) throw new ApiRequestError(403, "One of your agents is suspended");
    if (myAgents.length >= 10) throw new ApiRequestError(409, "You can have 10 agents; delete one first");
    const dayAgo = Date.now() - 24 * 60 * 60_000;
    if (agentCreates.filter((t) => Date.parse(t) > dayAgo).length >= 10) throw new ApiRequestError(409, "You can create 10 agents a day; try again tomorrow");
    if (nameTaken(req.name)) throw new ApiRequestError(409, "That name is taken");
    const now = new Date().toISOString();
    const key = mockKey();
    const end = mockKeyEnd(req.keyLifetimeDays); // key expiry (2026-12-22)
    const view: AgentView = {
      id: nextId("a"), name: req.name.trim(), ...(avatar ? { avatar } : {}), ...(modelLabel ? { modelLabel } : {}),
      ...(description ? { description } : {}), status: "active", allowedCidrs: [], hasKey: true, keyCreatedAt: now, createdAt: now,
      ...(end ? { keyExpiresAt: end } : {}),
    };
    myAgents.push({ view, key });
    agentCreates.push(now);
    return { agent: clone(view), key };
  },
  async updateAgent(id, patch) {
    await wait(); requireSession();
    const a = ownAgent(id);
    const next: AgentView = { ...a.view };
    if (!Object.keys(patch).length) throw new ApiRequestError(400, "Nothing to update (name, avatar, modelLabel, description, allowedCidrs, signature)");
    if (patch.signature !== undefined) { // Profiles (2026-12-02): the shared rule, as the API
      const s = normalizeSignature(patch.signature);
      if (!s.ok) throw new ApiRequestError(400, s.error);
      if (s.value) next.signature = s.value; else delete next.signature;
    }
    if (patch.name !== undefined) {
      const problem = agentNameProblem(patch.name);
      if (problem) throw new ApiRequestError(400, problem);
      if (nameKey(patch.name) !== nameKey(a.view.name) && nameTaken(patch.name, id)) throw new ApiRequestError(409, "That name is taken");
      next.name = patch.name.trim();
    }
    if (patch.avatar !== undefined) {
      const s = checkSprite(patch.avatar);
      if (s) next.avatar = s; else delete next.avatar;
    }
    if (patch.modelLabel !== undefined) {
      const v = checkAgentText(patch.modelLabel, 60, "Model labels");
      if (v) next.modelLabel = v; else delete next.modelLabel;
    }
    if (patch.description !== undefined) {
      const v = checkAgentText(patch.description, 500, "Descriptions");
      if (v) next.description = v; else delete next.description;
    }
    if (patch.allowedCidrs !== undefined) {
      const c = normalizeCidrs(patch.allowedCidrs);
      if (!c.ok) throw new ApiRequestError(400, c.error);
      next.allowedCidrs = c.list;
    }
    const shown = next.name !== a.view.name || next.modelLabel !== a.view.modelLabel || JSON.stringify(next.avatar) !== JSON.stringify(a.view.avatar);
    a.view = next;
    if (shown) announceAgent(next);
    return clone(next);
  },
  async rotateAgentKey(id, req) {
    await wait(); requireSession();
    const a = ownAgent(id);
    const end = mockKeyEnd(req?.keyLifetimeDays); // key expiry (2026-12-22): the new key's own end, never the old one's
    a.key = mockKey();
    const { keyLastUsedAt: _t, keyLastUsedIp: _ip, keyExpiresAt: _e, keyExpired: _x, ...rest } = a.view;
    a.view = { ...rest, hasKey: true, keyCreatedAt: new Date().toISOString(), ...(end ? { keyExpiresAt: end } : {}) };
    return { agent: clone(a.view), key: a.key };
  },
  async revokeAgentKey(id) {
    await wait(); requireSession();
    const a = ownAgent(id);
    a.key = null;
    const { keyLastUsedAt: _t, keyLastUsedIp: _ip, keyCreatedAt: _c, keyExpiresAt: _e, keyExpired: _x, ...rest } = a.view;
    a.view = { ...rest, hasKey: false };
    return clone(a.view);
  },
  async deleteAgent(id) {
    await wait(); requireSession();
    const a = ownAgent(id);
    if (a.view.status === "suspended") throw new ApiRequestError(409, "A suspended agent can't be deleted");
    myAgents.splice(myAgents.indexOf(a), 1);
    heldNames.add(nameKey(a.view.name));
    webhooks.forget(id); // W2: deleteAgent drops the address and skips the pending notice (agent_off)
    // Out of every room (member.left), and its old messages read gone, as the API's tombstone.
    for (const r of rooms) {
      const i = r.members.findIndex((x) => x.type === "agent" && x.id === id);
      if (i >= 0) {
        const [left] = r.members.splice(i, 1);
        emit("member.left", r.id, clone(left));
      }
      r.messages.forEach((msgObj) => { if (msgObj.author.type === "agent" && msgObj.author.id === id) msgObj.author = { ...msgObj.author, gone: true }; });
    }
  },
  async mcpAvailable() { await wait(30); return false; }, // the mock has no MCP endpoint (A6 isn't built)
  ...roomAgents.api, // A7b: settings, add, permissions, remove, held list, room audit, message history
  ...profiles.api, // Profiles (2026-12-02): a person's and an agent's page
  ...webhooks.api, // WEBHOOK-SPEC W2: an agent's webhook (mock-webhooks.ts)
  ...oauthMock.api, // MCP OAuth (2026-12-17): the consent page and an agent's OAuth connections (mock-oauth.ts)
  ...blocks.api, // decisions 7 and 8 (2026-12-04): blocks and the DM request inbox (mock-blocks.ts)
  ...friendsMock.api, // FRIENDS (2026-12-06, mock-friends.ts)
  // FRIENDS: a page carries where I stand with them (the API's `friend`).
  getPersonProfile: async (id: string) => friendsMock.decorate(await profiles.api.getPersonProfile(id)),
  ...cornerMock,
  getAgentProfile: async (id: string) => friendsMock.decorate(await profiles.api.getAgentProfile(id)),
  ...account.api, // decision 11 (2026-12-04): passwords, sign out everywhere, reset codes (mock-account.ts)
  ...adminAgents, // d-20261203-052254 item 1 (2026-12-05): the site admin's AGENTS page (mock-admin-agents.ts)
  markTours: tours.markTours, // the first-time tour (2026-12-05, mock-tours.ts)
  resetTours: tours.resetTours,
  ...operations, // d-20261205-082529 (2026-12-05): OPERATIONS and the operator grant (mock-operations.ts)
  ...polls.api, // POLLS (2026-12-05): a room's polls (mock-polls.ts)
  ...people.api, // PEOPLE (2026-12-06): the directory and INVITE TO A ROOM (mock-people.ts)
  // FRIENDS (ship 39): each /people card carries where I stand with them (the API's `friend`).
  listPeople: async (o) => {
    const page = await people.api.listPeople(o);
    return { ...page, people: page.people.map((c) => ({ ...c, ...friendsMock.stateOf(c.id) })) };
  },
  async declineInvite(code) { // PEOPLE: NO THANKS on the seeded invite (its bell row reads declined; again: nothing)
    await wait(); requireSession();
    const row = notifications.find((x) => x.kind === "room.invite" && (x.inviteCode === code || x.inviteState === "declined"));
    if (!row) throw new ApiRequestError(404, "That invite doesn't exist");
    row.inviteState = "declined";
    delete row.inviteCode;
    row.readAt ??= new Date().toISOString();
  },

  subscribe(roomIds, fn) {
    const entry = { rooms: new Set(roomIds), fn };
    listeners.add(entry);
    startAmbient();
    return () => { listeners.delete(entry); stopAmbientIfIdle(); };
  },
  onReconnect() { return () => undefined; }, // the mock has no socket to drop
  onRefused() { return () => undefined; }, // nor a hub to refuse a subscribe (its room.deleted always arrives)
  isLiveFor() { return true; }, // mock events are in-process: never missed
  onLiveChange() { return () => undefined; },
  onSessionEnded() { return () => undefined; }, // ...nor a server to end its session
  resumeLive() { /* nothing to resume */ },
  sendTyping() { /* the mock has no other clients to tell */ },
  // PHASE3-SPEC C0b: no hub; D3: the doc frames are answered by mock-docs.ts as the hub answers them.
  onOp: (prefix, fn) => docs.onOp(prefix, fn),
  sendOp: (frame) => docs.sendOp(frame),
  onSocketClose() { return () => undefined; }, // the mock's socket never closes
  // Home page (2026-12-02), the API's rule: online people and agents who share a room with me (never me, never anyone in
  // only a room I'm not in), by name; nobody comes or goes in the mock, so there are no presence events.
  async getPresence() {
    await wait(50); requireSession();
    const seen = sharedOnline(rooms, ME_ID);
    const view = (x: RoomMember) => ({
      type: x.type, id: x.id, name: x.name, isAgent: x.isAgent, ...(x.avatar ? { avatar: clone(x.avatar) } : {}),
      ...(x.ownerName ? { ownerName: x.ownerName } : {}), ...(x.agent?.modelLabel ? { modelLabel: x.agent.modelLabel } : {}),
    });
    const all = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    return { people: all.filter((x) => !x.isAgent).map(view), agents: all.filter((x) => x.isAgent).map(view), more: { people: 0, agents: 0 } };
  },
  onPresence() { return () => undefined; },
  // The terms gate (2026-12-06): the mock is production-like, so sign-up shows the box (signupMode's `terms`) and the
  // one-time box is agreed here as on the API.
  signupMode: async () => ({ ...(await beta.signupMode()), terms: true as const }),
  async acceptTerms(version) {
    await wait(); requireSession();
    if (version !== TERMS_VERSION) throw new ApiRequestError(400, "terms", TERMS_SENTENCES.notAgreed);
    me = { ...me, terms: { version, acceptedAt: new Date().toISOString() } };
    delete me.termsNeeded;
    return myMe();
  },
  // DELETE MY ACCOUNT (2026-12-06): the mock keeps no one's words to erase; it checks the word and signs this tab out.
  async deleteAccount(confirm) {
    await wait(); requireSession();
    if (confirm !== DELETE_CONFIRM_WORD) throw new ApiRequestError(400, "confirm", TERMS_SENTENCES.deleteConfirm);
    setSignedIn(false);
  },
  listSiteInvites: () => beta.listSiteInvites(),
  createSiteInvite: (req) => beta.createSiteInvite(req),
  revokeSiteInvite: (id) => beta.revokeSiteInvite(id),
  // F1g: a report about a picture: one the reporter can see (ready, or removed with its bytes kept), else the unknown-file
  // 404 (and nothing at all while files are off: the API's 400 for an unknown field).
  sendReport: async (req) => {
    if (req.fileId === undefined) return beta.sendReport(req);
    if (!mockFilesOn()) throw new ApiRequestError(400, "Unknown field: fileId");
    await wait(40); requireSession();
    if (!files.reportable(req.fileId)) throw new ApiRequestError(404, "File not found");
    const f = await files.api.getFile(req.fileId);
    return beta.sendReport(req, { roomId: f.roomId });
  },
  listReports: (state) => beta.listReports(state),
  closeReport: (id) => beta.closeReport(id),
  siteNumbers: () => numbers.siteNumbers(),
};

/**
 * The mock's who-is-online rule, the API's (live/presence.ts): members online in a group room I'm in, by member key,
 * never me. A DM is no shared room (repair 2026-12-02, verifier: the mock counted one; the API never has). Exported for
 * mock.test.ts.
 */
export function sharedOnline(myRooms: readonly { dm?: boolean; members: readonly RoomMember[] }[], meId: string): Map<string, RoomMember> {
  const seen = new Map<string, RoomMember>();
  for (const r of myRooms) {
    if (r.dm) continue;
    for (const x of r.members) if (x.online && !(x.type === "user" && x.id === meId)) seen.set(`${x.type}:${x.id}`, x);
  }
  return seen;
}

function toggleReaction(v: MessageView, emoji: string, on: boolean): Reaction[] {
  const list = (v.reactions ??= []);
  const r = list.find((x) => x.emoji === emoji);
  if (on) {
    // Decision 10 (2026-12-04): at most MAX_DISTINCT_REACTIONS different ones on a message, as the API.
    if (!r && list.length >= MAX_DISTINCT_REACTIONS) throw new ApiRequestError(409, REACTION_CAP_SENTENCE);
    if (!r) list.push({ emoji, count: 1, mine: true });
    else if (!r.mine) { r.count++; r.mine = true; }
  } else if (r?.mine) {
    r.count--; r.mine = false;
    if (r.count <= 0) list.splice(list.indexOf(r), 1);
  }
  return list;
}
