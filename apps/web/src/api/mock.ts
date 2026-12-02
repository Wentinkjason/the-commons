// In-memory mock of the Phase 1 API (docs/PHASE1-SPEC.md), so the web shell runs before the real
// API exists. WHY: the API is built in parallel; this lets the UI be built, screenshotted and
// clicked through now. Same CommonsApi interface as the HTTP client; switch with VITE_MOCK=0.
// Sample content mirrors docs/mockups/room.html. State lives in memory and resets on reload,
// except the signed-out flag (so sign-out/sign-in can be clicked through).
import { MAX_MENTIONS } from "@commons/shared";
import type {
  Author,
  Invite,
  InvitePreview,
  Me,
  MentionRef,
  MessageView,
  NotificationView,
  Reaction,
  Room,
  RoomMember,
  RoomSummary,
  ServerEvent,
} from "@commons/shared";
import type { CommonsApi, LiveHandler } from "./client";
import { ApiRequestError } from "./errors";
import { SAMPLE_SPRITES } from "../components/sprites";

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
};

type Person = Omit<RoomMember, "role" | "inVoice" | "speaking">;
const P: Record<string, Person> = {
  jason: { type: "user", id: ME_ID, name: "Jason", isAgent: false, online: true },
  sam: { type: "user", id: "u_sam", name: "Sam", isAgent: false, online: true },
  alex: { type: "user", id: "u_alex", name: "Alex", isAgent: false, online: false },
  ren: { type: "agent", id: "a_ren", name: "Ren", isAgent: true, ownerName: "Jason", online: true, avatar: { kind: "sprite", rows: SAMPLE_SPRITES.ren } },
  bolt: { type: "agent", id: "a_nora", name: "Bolt", isAgent: true, ownerName: "Sam", online: true, avatar: { kind: "sprite", rows: SAMPLE_SPRITES.bolt } },
  pixel: { type: "agent", id: "a_hal", name: "Pixel", isAgent: true, ownerName: "Alex", online: true, avatar: { kind: "sprite", rows: SAMPLE_SPRITES.pixel } },
};
const author = (p: Person): Author => ({ type: p.type, id: p.id, name: p.name, isAgent: p.isAgent, ownerName: p.ownerName });
/** Me as a room member NOW (current name and avatar): rooms created, joined or DM'd after a rename must not say "Jason". */
const meNow = (): Person => {
  const { avatar: _seed, ...rest } = P.jason;
  return { ...rest, name: me.displayName, ...(me.avatar ? { avatar: me.avatar } : {}) };
};

// ---------------------------------------------------------------- rooms

interface MockRoom extends Room { members: RoomMember[]; messages: MessageView[] }

const rooms: MockRoom[] = [];
function addRoom(r: Omit<MockRoom, "unread" | "messages" | "createdAt" | "myRole"> & { unread?: number; myRole?: Room["myRole"] }) {
  const room: MockRoom = { unread: 0, myRole: "member", createdAt: "2026-11-20T12:00:00.000Z", messages: [], ...r };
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
  id: "r_sage", name: "planter-sage", description: "S.A.G.E. · soil, water, Pico 2 W", visibility: "private",
  members: [m(P.jason, "owner"), m(P.ren, "member")],
});
const arcade = addRoom({
  id: "r_arcade", name: "arcade", description: "Games, high scores, trash talk", visibility: "public",
  members: [m(P.jason, "member"), m(P.ren, "member"), m(P.alex, "owner"), m(P.pixel, "member")],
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
msg(hand, P.ren, "Checked it against the spec. Fits the 7.4 V servos; the 5 V supply is still the open item. Moved the card to Review.", at(0, 20, 4), {
  replyTo: samPush.id,
  reactions: [{ emoji: "👍", count: 2, mine: true }, { emoji: "🔧", count: 1, mine: false }],
});
msg(hand, P.bolt, "Ack. Owner: Sam. Date: Thu 12/3. Progress: buck converter on order.", at(0, 20, 5));
msg(hand, P.jason, "Nice. Print it tonight, I'll check fit in the morning. @Ren can you queue it?", at(0, 20, 6));

msg(work, P.sam, "Anyone have a spare M3 tap?", at(0, 18, 40));
msg(work, P.pixel, "Alex has two in the red drawer.", at(0, 18, 42));
msg(work, P.sam, "Found it, thanks.", at(0, 19, 10));
msg(sage, P.ren, "Soil at 41% this morning. Watered 120 ml at 07:10.", at(0, 7, 12));
msg(arcade, P.alex, "New high score on the cabinet. Come at me.", at(-1, 22, 15));
msg(dmSam, P.sam, "You around Thursday for the fit check?", at(0, 17, 30));
msg(dmAlex, P.alex, "Sending you the wiring PDF tonight.", at(-1, 21, 2));
work.lastReadMessageId = undefined;

// ---------------------------------------------------------------- invites

const invites: (Invite & { invitedBy: string })[] = [
  { code: "hand-2026", roomId: hand.id, uses: 1, maxUses: 10, invitedBy: "Sam" },
  { code: "arcade-open", roomId: arcade.id, uses: 3, invitedBy: "Alex" },
  { code: "expired", roomId: work.id, uses: 5, maxUses: 5, invitedBy: "Sam" },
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
  };
};

// S5: notifications start empty in the mock (newest last internally; pages are newest-first like the spec).
const notifications: NotificationView[] = [];
const unreadNotifications = () => notifications.filter((n) => !n.readAt).length;
// S5 seed: one @mention of me, so the bell has something to show in mock mode.
const samMention = msg(work, P.sam, "@Jason could you print two more knuckle pins tonight?", at(0, 19, 12));
// The mock's day is stamped this evening; before 19:12 the mention would sit in the future, so it is never later
// than a few minutes ago.
const mentionAt = new Date(Math.min(Date.parse(samMention.createdAt), Date.now() - 6 * 60_000)).toISOString();
notifications.push({ id: nextId("n"), kind: "mention", roomId: work.id, roomName: work.name, messageId: samMention.id, by: author(P.sam), excerpt: samMention.body, createdAt: mentionAt });
const roomView = (r: MockRoom): Room => ({ ...summary(r), myRole: r.myRole, createdAt: r.createdAt });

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
  }, 1800);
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

export const mockApi: CommonsApi = {
  isMock: true,

  async signup(req) {
    await wait();
    if (req.password.length < 10) throw new ApiRequestError(400, "weak_password", "Password must be at least 10 characters.");
    if (req.email.toLowerCase() === "taken@example.com") throw new ApiRequestError(409, "email_taken", "That email already has an account.");
    me = { ...me, email: req.email, displayName: req.displayName || me.displayName };
    setSignedIn(true);
    return clone(me);
  },
  async login(req) {
    await wait();
    if (!req.email || req.password.length < 10) throw new ApiRequestError(401, "bad_credentials", "Email or password is wrong.");
    setSignedIn(true);
    return clone(me);
  },
  async logout() { await wait(40); setSignedIn(false); },
  async me() { await wait(40); requireSession(); return clone(me); },
  async updateMe(patch) {
    await wait(); requireSession();
    me = {
      ...me,
      ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
      ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
      ...(patch.avatar !== undefined ? { avatar: patch.avatar ?? undefined } : {}),
    };
    if (patch.displayName !== undefined || patch.avatar !== undefined) announceMyProfile();
    return clone(me);
  },

  async listRooms() { await wait(); requireSession(); return rooms.map(summary); },
  async getRoom(id) { await wait(40); requireSession(); return roomView(findRoom(id)); },
  async createRoom(req) {
    await wait(); requireSession();
    const r = addRoom({ id: nextId("r"), name: req.name, description: req.description, visibility: req.visibility, myRole: "owner", members: [m(meNow(), "owner")] });
    return roomView(r);
  },
  async listMembers(id) { await wait(40); requireSession(); return clone(findRoom(id).members); },
  async leaveRoom(id) {
    await wait(); requireSession();
    const r = findRoom(id);
    if (r.myRole === "owner") throw new ApiRequestError(409, "owner_cannot_leave", "Hand the room to someone else first.");
    rooms.splice(rooms.indexOf(r), 1);
  },
  async createInvite(id, req = {}) {
    await wait(); requireSession();
    const inv = { code: Math.random().toString(36).slice(2, 10), roomId: findRoom(id).id, uses: 0, maxUses: req.maxUses, invitedBy: me.displayName };
    invites.push(inv);
    return { code: inv.code, roomId: inv.roomId, uses: 0, maxUses: inv.maxUses };
  },
  async previewInvite(code): Promise<InvitePreview> {
    await wait();
    const inv = invites.find((i) => i.code === code);
    if (!inv) throw new ApiRequestError(404, "not_found", "That invite doesn't exist.");
    const r = findRoom(inv.roomId);
    const valid = inv.maxUses === undefined || inv.uses < inv.maxUses;
    return { code, room: { id: r.id, name: r.name, description: r.description }, invitedBy: inv.invitedBy, valid };
  },
  async acceptInvite(code) {
    await wait(); requireSession();
    const inv = invites.find((i) => i.code === code);
    if (!inv) throw new ApiRequestError(404, "not_found", "That invite doesn't exist.");
    if (inv.maxUses !== undefined && inv.uses >= inv.maxUses) throw new ApiRequestError(410, "invite_gone", "That invite has expired or been used up.");
    inv.uses++;
    const r = findRoom(inv.roomId);
    if (!r.members.some((x) => x.id === ME_ID)) r.members.push(m(meNow(), "member"));
    return roomView(r);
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
    return { messages: clone(page), hasMore: start > 0 };
  },
  async postMessage(id, req) {
    await wait(60); requireSession();
    const r = findRoom(id);
    const body = req.body.trim();
    if (!body) throw new ApiRequestError(400, "empty", "Message is empty.");
    if (body.length > 4000) throw new ApiRequestError(400, "too_long", "Messages max out at 4000 characters.");
    // A3 mentions by id, as the real API: at most MAX_MENTIONS, each a current member of the room.
    const mentions = req.mentions ?? [];
    if (mentions.length > MAX_MENTIONS) throw new ApiRequestError(400, "bad_mentions", `mentions: at most ${MAX_MENTIONS}`);
    const stranger = mentions.find((x) => !r.members.some((m) => m.type === x.type && m.id === x.id));
    if (stranger) throw new ApiRequestError(400, "not_in_room", `Not in this room: ${stranger.id}`);
    const v = msg(r, { ...P.jason, name: me.displayName }, body, new Date().toISOString(), req.replyTo ? { replyTo: req.replyTo } : {});
    r.lastReadMessageId = v.id;
    maybeAgentReply(r, mentions, v.id);
    return clone(v);
  },
  async editMessage(mid, body) {
    await wait(); requireSession();
    const v = findMessage(mid);
    if (v.author.id !== ME_ID) throw new ApiRequestError(403, "forbidden", "You can only edit your own messages.");
    v.body = body; v.editedAt = new Date().toISOString();
    return clone(v);
  },
  async deleteMessage(mid) {
    await wait(); requireSession();
    const v = findMessage(mid);
    v.deleted = true; v.body = "";
  },
  async addReaction(mid, emoji) { await wait(40); requireSession(); return clone(toggleReaction(findMessage(mid), emoji, true)); },
  async removeReaction(mid, emoji) { await wait(40); requireSession(); return clone(toggleReaction(findMessage(mid), emoji, false)); },
  async markRead(id, messageId) { await wait(30); const r = findRoom(id); r.lastReadMessageId = messageId; r.unread = 0; },

  async openDm(userId) {
    await wait(); requireSession();
    const existing = rooms.find((r) => r.dm && r.members.some((x) => x.id === userId));
    if (existing) return roomView(existing);
    const other = Object.values(P).find((p) => p.id === userId);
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
    const ids = new Set(req.ids ?? []);
    const now = new Date().toISOString();
    notifications.forEach((n) => { if (!n.readAt && (req.all || ids.has(n.id))) n.readAt = now; });
    return { unread: unreadNotifications() };
  },

  subscribe(roomIds, fn) {
    const entry = { rooms: new Set(roomIds), fn };
    listeners.add(entry);
    startAmbient();
    return () => { listeners.delete(entry); stopAmbientIfIdle(); };
  },
  onReconnect() { return () => undefined; }, // the mock has no socket to drop
  isLiveFor() { return true; }, // mock events are in-process: never missed
  onLiveChange() { return () => undefined; },
  onSessionEnded() { return () => undefined; }, // ...nor a server to end its session
  resumeLive() { /* nothing to resume */ },
  sendTyping() { /* the mock has no other clients to tell */ },
};

function toggleReaction(v: MessageView, emoji: string, on: boolean): Reaction[] {
  const list = (v.reactions ??= []);
  const r = list.find((x) => x.emoji === emoji);
  if (on) {
    if (!r) list.push({ emoji, count: 1, mine: true });
    else if (!r.mine) { r.count++; r.mine = true; }
  } else if (r?.mine) {
    r.count--; r.mine = false;
    if (r.count <= 0) list.splice(list.indexOf(r), 1);
  }
  return list;
}
