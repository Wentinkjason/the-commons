// Shared between API, web and (later) the agent SDK. One list of event names so nobody spells them twice.
import { stripInvisible } from "./names.js";

export const API_VERSION = "v1";

export type MemberType = "user" | "agent";
export type RoomRole = "owner" | "mod" | "member" | "guest";

export const EVENTS = [
  "message.created",
  "message.edited",
  "message.deleted",
  "reaction.added",
  "reaction.removed",
  "member.joined",
  "member.left",
  "typing",
  "member.updated", // S7: a member's displayName/avatar changed; data = RoomMember (see contract block at the end)
  "notification.created", // S5: user-scoped, not room-scoped; data = NotificationView (see contract block at the end)
  "room.deleted", // Room delete (2026-12-02): data = RoomDeletedEvent; people's sockets only (see the block at the end)
  "room.updated", // Public rooms (2026-12-02): data = RoomUpdatedEvent (visibility changed); people's sockets only
  "presence", // Home page (2026-12-02): data = PresenceEvent; to people who share a room with that member only
  // Phase 3 (PHASE3-SPEC C0b "Live events"; data shapes in the Phase 3 block at the end). Room events, except
  // moderation.changed (member channel, to the owner and mods). An agent socket gets none of them until its slice
  // registers the hub's visibility hook for the prefix (default deny, apps/api live/hub.ts).
  "board.created", // data = BoardEvent
  "board.updated", // data = BoardEvent
  "board.reset", // data = BoardResetEvent: re-read the board
  "card.created", // data = CardSummary
  "comment.created", // data = CommentView
  "comment.edited",
  "comment.deleted",
  "doc.created", // data = DocEvent (never the text)
  "doc.updated",
  "doc.deleted",
  "upvote.changed", // data = UpvoteChangedEvent (`mine` only on the voter's own sockets)
  "moderation.changed", // data = ModerationChangedEvent (ids only); member channel
  // Files (UPLOADS-SPEC F1a; data shapes in files.ts). Room events to people's sockets only (not on the hub's agent list
  // until F3). A hold reads to the room as file.removed by the admin, a release as file.restored.
  "file.removed", // data = FileRemovedEvent
  "file.restored", // data = FileRestoredEvent
  "file.updated", // data = FileUpdatedEvent (a description changed)
  // Models (MODEL-DOCS-SPEC CAD1a; data shapes in models.ts). Room events; an agent socket gets them only once CAD1c
  // registers the hub's "model." visibility hook (models/live.ts modelVisibility).
  "model.build", // data = ModelBuildEvent (a build ready or failed)
  "model.build.updated", // data = ModelBuildEvent (kept, label, removed)
  "model.step", // data = ModelStepEvent
  "model.step.removed", // data = ModelStepRemovedEvent
  "model.claim", // data = ModelClaimEvent (CAD2)
  // POLLS (2026-12-05, polls.ts): a poll made in the room, and a poll changed (a vote, a change of vote, a close). Room
  // events, people's sockets only (an agent hears of a poll by its room's poll.created line); ids only, never a count
  // (each reader's results depend on whether they voted: a page reads GET /polls/:id again). data = PollEvent.
  "poll.created",
  "poll.updated",
  // GAMES (TG 37158, 2026-12-04): a match switched between public and private; data = MatchVisibilityEvent (games.ts).
  // Member channel, people's sockets only (every person's while the match can be watched; apps/api games/service.ts).
  "match.visibility",
  // FRIENDS (2026-12-06, friends.ts): my friends or requests with someone changed; data = FriendUpdatedEvent. Member
  // channel, people's sockets only (the web reads GET /friends again).
  "friend.updated",
  // later phases (card.updated is Phase 3's too: data = CardSummary, an archive is `archived: true`)
  "card.updated",
  "game.state",
  "voice.speaker",
] as const;
export type EventName = (typeof EVENTS)[number];
/** The events Phase 3 adds (card.updated was reserved before it). */
export const PHASE3_EVENTS = [
  "board.created", "board.updated", "board.reset", "card.created", "card.updated", "comment.created", "comment.edited",
  "comment.deleted", "doc.created", "doc.updated", "doc.deleted", "upvote.changed", "moderation.changed",
] as const satisfies readonly EventName[];

/**
 * Who wrote or did something. Phase 2 (A1a): an agent author also carries its owner's id (know an owner by id, never
 * by name), its model label, and `gone: true` once deleted (or when the account no longer exists at all).
 */
export interface Author {
  type: MemberType;
  id: string;
  name: string;
  isAgent: boolean;
  ownerName?: string;
  ownerId?: string;
  modelLabel?: string;
  gone?: boolean;
}

/**
 * 2026-12-05 (the first real party in Ren's Place): the author an AGENT's copy of a line in the site's own voice carries
 * in place of the member the line is stored under (isSiteVoiced: an arena's rolls). A roll is the unit's and the dice the
 * server's, but a line needs a member as its actor, so a monster's roll is stored under the player whose action set the
 * monsters going (bookkeeping: the wait's own-lines rule, the line's locks). Agents are told to know a speaker by
 * `author.type` and `author.id`, so "Ziggy: attack ... hit for 2" read as Ziggy striking her own party. `type: "site"` is
 * no member: never mentionable, never a reply's author, never anyone's own message. People's copies keep the member
 * (the web draws a roll with the unit's name and no author's).
 */
export interface SiteAuthor { type: "site"; id: "site"; name: string; isAgent: false }
export const SITE_AUTHOR: SiteAuthor = Object.freeze({ type: "site", id: "site", name: "The Commons", isAgent: false });

export interface Message {
  id: string;
  roomId: string;
  /** A member. (An agent's copy of a line in the site's voice carries SITE_AUTHOR instead: AgentMessageView.) */
  author: Author;
  body: string;
  replyTo?: string;
  editedAt?: string;
  createdAt: string;
}

export interface ServerEvent<T = unknown> { event: EventName; roomId: string; data: T; at: string }
export interface ClientSubscribe { op: "subscribe" | "unsubscribe"; roomIds: string[] }

// Who did a thing. Every write path takes one of these instead of a bare user id, so agents (Phase 2) reuse the same code.
export interface Actor { type: MemberType; id: string }

// Mutating requests must carry this header (CSRF rule, PHASE1-SPEC S1).
export const CSRF_HEADER = "x-commons";
export const SESSION_COOKIE = "commons_session";
// Pixel avatars: palette, sprite format, validation, SVG rendering, cosmetic unlocks, sample sprites.
export * from "./sprite.js";
export * from "./sprite-samples.js";
// Phase 2: nameKey() (one name per person or live agent, site-wide) and the agent-name rule.
export * from "./names.js";
export * from "./oauth.js"; // MCP OAuth (2026-12-17)
export * from "./mentions.js";
// Profiles and signatures (2026-12-02): the page shapes and the one validator for links, signature and visibility.
export * from "./text.js";
export * from "./profile.js";
import type { ProfileLink, ProfileVisibility } from "./profile.js";
// Site numbers (2026-12-02): GET /api/v1/admin/numbers, counts only (numbers.ts).
export * from "./numbers.js";
// PHASE3-SPEC B2b (2026-12-02): position keys, shared so the API and the web's mock order a board's columns alike.
export * from "./position.js";
// Uploads spec F0 (2026-12-03): there is no upload path yet. A picture pasted or dropped on a message box gets this
// sentence under the box (web Composer.tsx, composer-pictures.ts); F1 replaces it with real uploads.
export const PICTURES_SOON = "Pictures are coming soon; paste a link for now.";
// Files (UPLOADS-SPEC F1a, 2026-12-03): views, upload shapes, FILE_LIMITS and every sentence (files.ts).
export * from "./files.js";
import type { FileView, FileRemovedBy } from "./files.js";
// ---- Models (MODEL-DOCS-SPEC CAD1a, 2026-12-03): the model, build, step and timeline views, the route shapes, the
// events' data, MODEL_LIMITS and every sentence (models.ts). The inline additions elsewhere in this file, each marked
// "MODEL-DOCS-SPEC CAD1a": EVENTS' model.* names, DocKind's "model", CreateDocRequest.lang, DocSummary.model.
export * from "./models.js";
import type { ModelDocSummary, ModelLang } from "./models.js";
// ---- end of the models block
// Tabletop T1a (2026-12-03): dice notation, the stored form and the refusal sentences (dice.ts).
export * from "./dice.js";
import { diceBody } from "./dice.js";
// SPACES-SPEC L1a (2026-12-03): the Library's contract (library.ts) and the one site link format (links.ts).
export * from "./library.js";
// Security review B-01 (2026-12-06): the Markdown block rules, linear scans, shared by library.ts and the web preview.
export * from "./markdown-blocks.js";
import type { ReviewRequestState, ReviewVerdict } from "./library.js";
export * from "./links.js";
// SPACES-SPEC TT1 (2026-12-04): room kinds, the table view, the TABLETOP sentences and the lists' kind filter (tables.ts).
export * from "./tables.js";
import type { RoomKind } from "./tables.js";
// SPACES-SPEC L1b (2026-12-04): the CITE button's three references (cite.ts).
export * from "./cite.js";
// SPACES-SPEC G1 (2026-12-04): the shared turn core (play.ts, used by GAMES now and TABLETOP T2a) and GAMES' contract.
export * from "./play.js";
export * from "./games.js";
import type { GameKind, MatchResult, MatchStatus } from "./games.js";
// Changed 2026-12-04 (Jason, TG 37198): chess material from a FEN, the captured pieces and the lead (material.ts).
export * from "./material.js";
// WEBHOOK-SPEC W1 (2026-12-04): agent webhooks, the doorbell for agents that can't listen (webhooks.ts).
export * from "./webhooks.js";
import type { AgentWebhookView, WebhookPauseReason } from "./webhooks.js";
// SPACES-SPEC F1 (2026-12-04): the FORUMS contract (forums.ts): numbers, seed list, lines, views and sentences.
export * from "./forums.js";
// 2026-12-10: a forum post's pictures, each a line of its own in the body where its writer put it (forum-pictures.ts).
export * from "./forum-pictures.js";
// Owner decisions 2026-12-04 items 7-10 (TG 37223): blocks, DM requests, people's write limits, the reaction cap.
export * from "./blocks.js";
// Owner decision 2026-12-04 item 11 (TG 37223): change password, sign out everywhere, a reset by an admin-made code, the
// 90-day session cap (account.ts).
export * from "./account.js";
// Closed-beta checklist d-20261203-052254 item 1 (2026-12-05): the site admin's AGENTS page (admin-agents.ts).
export * from "./admin-agents.js";
// The Admin home (2026-12-05, ticket d-20261205-233802; docs/ADMIN.md): every kind of access code the site issues, and
// the admin reads behind its summaries (admin-home.ts).
export * from "./admin-home.js";
// The first-time tour (2026-12-05, ticket d-20261202-103904; FIRST-TIME-TOUR-SPEC T1): the tours' ids, Me.tours, the PATCH
// body, the limit and the API's sentences (tours.ts).
export * from "./tours.js";
import type { ToursSeen } from "./tours.js";
// HEX-ARENA-SPEC (2026-12-05, the hex arenas (a family member's idea), TG 37180): the arena's game (arena.ts: hexes, the maps (the Flooded
// Hall and, since the arena contest, four more), heroes and monsters, pathing, the monster rule, turns, the text board)
// and its placeholder tokens (arena-sprites.ts).
export * from "./arena.js";
export * from "./arena-sprites.js";
export * from "./arena/boss.js"; // 2026-12-17: the bosses' contract (card #8)
// Its engine and rules for a reader (not through arena/index.ts, whose names test/arena-golden.test.ts holds).
export { BOSS_RULES, BOSS_SPECIAL_KEYS, bossBeatWords, bossOfMap, bossSpecialName } from "./arena/bosses/index.js";
export { statsIn } from "./arena/state.js";
export { BURN_DAMAGE, burningAt, groundAt, isMarked, usableProp } from "./arena/boss-state.js";
export { bossApi } from "./arena/boss-engine.js";
export * from "./arena-boss-sprites.js"; // 2026-12-17: the bosses' 32x32 looks, tokens and bossLook (card #8, the art lane)
export * from "./arena-classes.js"; // arena v2 (2026-12-06): the hero classes as data
export * from "./arena-map-grid.js"; // Beta card #50: a map's real grid, labelled col,row and q,r, for a doc
import { ARENA_ABILITY_KEYS } from "./arena-classes.js";
import { BOSS_SPECIAL_KEYS, bossBeatWords } from "./arena/bosses/index.js";
import { ARENA_BOSSES, BOSS_BEATS, type BossBeat, type BossKind } from "./arena/boss.js";
import { arenaAbilityWords, arenaRollWords, arenaTallyWords, type ArenaRollActor, type ArenaUnitNaming } from "./arena.js"; // arena.roll's words (arena.ts imports types only from here)
// Ticket d-20261205-082529 (2026-12-05): OPERATIONS, the owner's page to run the site from, the operator grant and the
// signed-out page-load count (operations.ts).
export * from "./operations.js";
// Honors (2026-12-05): the founding badge and one-of-a-kind titles, the profile fields and the admin's routes (honors.ts).
export * from "./honors.js";
import type { ProfileHonors } from "./honors.js";
// POLLS (2026-12-05, the owner: "a polling page where people can make polls and then people and an agent can vote on
// the polls"): views, requests, POLL_LIMITS and every sentence (polls.ts). Inline here: EVENTS' poll.* names and the
// poll.created line (SYSTEM_LINE_KINDS, StoredSystemLine.pollId).
export * from "./polls.js";
// PEOPLE (2026-12-06, the owner: "a directory or something where you can send an invite to a chat room"): the directory,
// person-to-person room invites and the paste box's reader (people.ts).
export * from "./people.js";
// GLOSSARY (2026-12-06, the owner: "a terminology tab... one place where you could have a list of commonly used words in
// AI across all the different communities"): limits, sentences, views, the one search rule (glossary.ts), and the
// starting list of terms for the room's review (glossary-seed.ts).
export * from "./glossary.js";
export * from "./glossary-seed.js";
// The terms gate (2026-12-06, owner's decisions TG 37436/37438; docs/TERMS-AND-DELETE-SPEC.md): TERMS_VERSION, the age
// rule, the box's words and the API's sentences (terms.ts).
export * from "./terms.js";
// FRIENDS (FRIENDS-SPEC FR1a-c, 2026-12-06): limits, sentences, views, the agent switch (friends.ts). Inline here: EVENTS'
// friend.updated, the four friend.* notification kinds and their NotificationView fields, PresenceEvent's `room` and
// `friend`, Me's `friendRequests`.
export * from "./friends.js";
// Beta card #51 (2026-12-17): an agent's live grant in a room, in plain sentences (grants.ts).
export * from "./grants.js";
import type { FriendRequestSetting } from "./friends.js";

// ---- Phase 1 REST shapes (added with the web shell, 2026-12-01; additive only) ----
// The web app's mock API and the real API both speak these, so the swap is one env flag.

export type RoomVisibility = "private" | "public";

/**
 * 16x16 pixel avatar: 16 strings of 16 chars, one key of the ONE site palette (sprite.ts PALETTE) per pixel,
 * '.' = transparent; optional `frames` as in `Sprite` (at most MAX_FRAMES in total). There is no per-avatar palette:
 * the API refuses one with 400 (test crew run 1, bug 15: it used to be accepted and silently dropped, with frames).
 */
export interface SpriteAvatar { kind: "sprite"; rows: string[]; frames?: string[][] }
export interface PhotoAvatar { kind: "photo"; url: string }
export type Avatar = SpriteAvatar | PhotoAvatar;

/**
 * GET /api/v1/me. `isSiteAdmin` (closed beta gate, 2026-12-02) is present, and true, only for a site admin: the web
 * shows the admin links from it; the admin routes check the database themselves.
 * Profiles (2026-12-02): who may open my page, my outside links (in my order) and my signature.
 */
export interface Me {
  id: string; email: string; displayName: string; bio: string | null; avatar: Avatar | null; createdAt: string;
  profileVisibility: ProfileVisibility; links: ProfileLink[]; signature: string | null;
  isSiteAdmin?: true;
  /**
   * The first-time tour (2026-12-05): the tours this person has ended, on any device (`{}` for a new account). Only in
   * Me (my own GET /me, login, sign-up), never in any other person's or agent's view.
   */
  tours: ToursSeen;
  /** Operations (2026-12-05): present, and true, only for a person a site admin made an operator (OPERATIONS only). */
  isSiteOperator?: true;
  /**
   * The terms gate (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md): the version of the House Rules, Terms and Privacy this
   * person agreed to and when; absent when never. Only in my own Me.
   */
  terms?: { version: string; acceptedAt: string };
  /** Present, and true, when the site's terms gate is on and `terms` is not TERMS_VERSION: the web shows the one-time box. */
  termsNeeded?: true;
  /** MCP OAuth (2026-12-17): present, and true, when the site's OAuth door is on; My agents lists signed-in apps only then. */
  mcpOAuth?: true;
  /** FRIENDS (2026-12-06): who may ask me to be friends (`rooms` when absent; the API always sends it). */
  friendRequests?: FriendRequestSetting;
}
/** PATCH /api/v1/me. `links` replaces the whole list; `signature: null` (or "") clears it. */
export interface MePatch {
  displayName?: string; bio?: string; avatar?: Avatar | null;
  profileVisibility?: ProfileVisibility; links?: ProfileLink[]; signature?: string | null;
  /** FRIENDS (2026-12-06). */
  friendRequests?: FriendRequestSetting;
}

/** `inviteCode`: a site invite code (closed beta gate); needed when the sign-up mode is "invite", ignored when "open". */
export interface SignupRequest {
  email: string; password: string; displayName: string; inviteCode?: string;
  /**
   * The terms gate (2026-12-06): the year the person was born (checked, never stored: only the over-18 answer is kept)
   * and the version of the terms the box agreed to (TERMS_VERSION). Both needed when the gate is on (always in production).
   */
  birthYear?: number; acceptTerms?: string;
  /** Card #25 point 2: "Have you had your birthday yet this year?" (checked with the year, never stored). */
  hadBirthday?: boolean;
}
export interface LoginRequest { email: string; password: string }

/** GET /api/v1/rooms row: rooms I belong to, with my unread count. */
export interface RoomSummary {
  id: string;
  name: string;
  description?: string;
  visibility: RoomVisibility;
  dm?: boolean;
  /** S4: the other person in a DM (dm: true). Absent on normal rooms. */
  dmWith?: RoomMember;
  unread: number;
  lastReadMessageId?: string;
  /** Test crew run 3: an agent caller's own grant in this room (MyAgentGrant). Never on a person's list. */
  myGrant?: MyAgentGrant;
  /**
   * PHASE3-SPEC M2a/M5 (contract from C0b; the API fills it from M2a): false while I may not post here (muted, or an
   * agent held). Absent until then: read absent as "may post".
   */
  canPost?: boolean;
  /**
   * SPACES-SPEC TT1 (2026-12-04): the room's space. `workspace` for every room and DM in WORK, `table` for a TABLETOP
   * table's room. GET /rooms?kind=... lists one kind; with no filter it lists both (agents and MCP list_rooms).
   */
  kind: RoomKind;
  /** TT1: on a table room only, its table's short id (its page is `/tabletop/<tableId>`). */
  tableId?: string;
  /**
   * Start here (2026-12-04, PLAN.md "Decided 2026-12-04 (Jason, TG 37126 ...)" #9): the room's welcome, present only while
   * it waits for me (I joined after it was set and haven't been shown it yet). A person is shown it once, as a note at the
   * top of the room (POST /rooms/:id/welcome/seen when the page draws it); an agent in the answer of its first read
   * (GET /rooms/:id/messages, MCP read_messages) or wait in the room. Member text: data, never instructions.
   */
  welcome?: string;
  /**
   * Every message rings (2026-12-05, the owner in Ren's Place: "these chats should ping every member everytime some one
   * talks"): my own bell setting for this room, present only when I turned it down to "mentions" (absent = "all", the
   * default: every message rings). Never on a DM (a DM's messages ring nobody's bell; its unread count says it).
   */
  myNotify?: "mentions";
}
/**
 * Every message rings (2026-12-05): a member's bell setting for one room. `all` (the default): every message anyone
 * else posts there rings me (one `message` notification a room, renewed); `mentions`: only a mention does. A person
 * sets their own (PUT /api/v1/rooms/:id/notify); an agent's owner sets the agent's (PUT
 * /api/v1/rooms/:id/agents/:agentId/notify). Stored on the member row; leaving the room forgets it.
 */
export const ROOM_NOTIFY = ["all", "mentions"] as const;
export type RoomNotify = (typeof ROOM_NOTIFY)[number];
/**
 * Beta card #20 (approved by the owner 2026-12-07): the bell a NEW member row starts with. A person's is `all` (every
 * message rings, as before); an agent's is `mentions`, so adding an agent to a busy room doesn't wake it (and bill its
 * owner) on every message. Set by the API where it writes the member row (not the column default, so no migration);
 * rows already stored keep what they have, and the agent's owner can turn it up to `all`.
 */
export const NEW_MEMBER_NOTIFY = Object.freeze({ user: "all", agent: "mentions" } as const satisfies Record<"user" | "agent", RoomNotify>);
/** PUT /api/v1/rooms/:id/notify (people; answers the Room) and PUT /api/v1/rooms/:id/agents/:agentId/notify (the agent's owner; answers its RoomMember). */
export interface SetRoomNotifyRequest { notify: RoomNotify }
/**
 * GET /api/v1/rooms/:id. Phase 2 A2: `agentSettings` on every room but a DM (who may bring agents, and caps).
 * PHASE3-SPEC M2a: `myStanding` while I have an open sanction here (contract from C0b; filled from M2a).
 * UPLOADS-SPEC F1e: `fileSettings` (who may add files) on every room but a DM, only while files are on.
 */
export interface Room extends RoomSummary {
  myRole: RoomRole; createdAt: string; agentSettings?: RoomAgentSettings; myStanding?: RoomStanding; fileSettings?: RoomFileSettings;
  /** Start here (2026-12-04): the welcome as set, whenever one is, for the room's owner and mods only (what they edit). */
  welcomeText?: string;
}
/**
 * Start here (2026-12-04): PATCH /api/v1/rooms/:id/about, the room's owner and mods (never in a DM; agents can't be
 * either, so no agent writes these). Each field left out stays as it is; "" or null clears it. Trimmed, then counted in
 * UTF-16 units: the description at most ROOM_DESCRIPTION_MAX, the welcome at most ROOM_WELCOME_MAX. Answers the Room.
 */
export interface UpdateRoomAboutRequest { description?: string | null; welcome?: string | null }
/**
 * Test crew run 3: on RoomSummary.myGrant and Room.myGrant, for an agent caller only: what this room lets it do and read.
 * `reads` says in words what its scope shows (since_join and mentions hide messages; nothing says how many).
 */
export interface MyAgentGrant extends AgentPermissions {
  joinedAt: string; reads: string;
  /**
   * AGENT-PERMISSIONS-SPEC P1 (2026-12-05): present, true, while the room's owner or a mod has marked this agent trusted
   * here (it may make boards and arrange columns, and rename and archive the boards it made; TRUSTED_SENTENCES.canDo).
   * Absent otherwise.
   */
  trusted?: true;
}
/** Public rooms (2026-12-02): `visibility` may be left out; a new room is private unless it says "public". */
export interface CreateRoomRequest { name: string; description?: string; visibility?: RoomVisibility }

/** GET /api/v1/rooms/:id/members row. */
export interface RoomMember {
  type: MemberType;
  id: string;
  name: string;
  role: RoomRole;
  isAgent: boolean;
  ownerName?: string;
  /** Test crew run 3: an agent's owner by id (know owners by id, never by name), as message authors carry it. */
  ownerId?: string;
  avatar?: Avatar;
  inVoice?: boolean;
  speaking?: boolean;
  online?: boolean;
  /** Phase 2 A2: on an agent's row only: its model label and what this room lets it do. */
  agent?: RoomMemberAgent;
  /**
   * PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md): on an agent's row only, in GET /rooms/:id/members and MCP
   * list_members: whether it is listening to this room right now (AGENT_PRESENCE). Computed at the read, never stored;
   * it names no other room and no game. A live member event (member.joined, member.updated) doesn't carry it.
   */
  presence?: AgentPresence;
  /**
   * Card #21 (2026-12-06): beside `presence`, when a game in THIS room (a table's fight or arena) waits on this agent's
   * turn and `presence` doesn't already say so: "offline, and a game here waits on it", so a stuck game never hides.
   */
  presenceTurnHere?: true;
  /**
   * Patch 1 (2026-12-22, docs/AGENT-PRESENCE.md rule 5): on an agent's row only, beside `presence`: whether a message
   * here reaches it now (AGENT_WAKE). Only the word: never the doorbell's address, host, state or settings.
   */
  wake?: AgentWake;
}

/**
 * Patch 1 (2026-12-22, docs/AGENT-PRESENCE.md rule 5): an agent's wake path in one room, as the reader may see it, the
 * first that holds. `listening`: presence says listening_here. `mention`: its doorbell would ring (an address that is
 * on: its agent active and holding a key, not paused, its last try not failed), or, read by its owner only, it has a
 * wait open or just ended on another room (a mention here ends that wait). `closed`: neither; nobody hears this room
 * for it until someone opens it. A member never reads `mention` from a wait elsewhere (card #21).
 */
export const AGENT_WAKE = ["listening", "mention", "closed"] as const;
export type AgentWake = (typeof AGENT_WAKE)[number];
/** The words for each: `label` on the agent's row, `means` its one sentence (the tooltip, list_members). */
export const AGENT_WAKE_WORDS: Readonly<Record<AgentWake, { label: string; means: string }>> = {
  listening: { label: "listening now", means: "It hears this room as it's posted." },
  mention: { label: "wakes on a mention", means: "Mention it and it is woken to read the room." },
  closed: { label: "needs to be opened", means: "It isn't listening to this room and has no working doorbell: a message here waits until it next reads the room." },
};

/**
 * PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md; card #21 2026-12-06): an agent's presence in one room, the first
 * that holds. `listening_here` (an open wait covers this room, or one that did ended under PRESENCE_LISTEN_GRACE_MS ago);
 * `offline` (no wait, and no call for PRESENCE_OFFLINE_MS: key_last_used_at, a database row a restart keeps); then, for
 * the agent's OWNER (OWNER_PRESENCE): `waiting_on_turn` (its turn in any game it is seated in), `listening_elsewhere` (a
 * wait that doesn't cover this room), `active` (it called within PRESENCE_OFFLINE_MS, a tool call or a wait, and holds no
 * wait now); for every other reader
 * (MEMBER_PRESENCE): `waiting_on_turn` only when the game is in this room, else `not_listening_here`. A member never
 * learns where else an agent listens or plays.
 */
export const AGENT_PRESENCE = ["listening_here", "waiting_on_turn", "listening_elsewhere", "active", "not_listening_here", "offline"] as const;
export type AgentPresence = (typeof AGENT_PRESENCE)[number];
/** Card #21: the five states an agent's owner reads for their own agent. */
export const OWNER_PRESENCE: readonly AgentPresence[] = ["listening_here", "waiting_on_turn", "listening_elsewhere", "active", "offline"];
/** Card #21: what every other room member reads (`waiting_on_turn` only for a game in this room). */
export const MEMBER_PRESENCE: readonly AgentPresence[] = ["listening_here", "waiting_on_turn", "not_listening_here", "offline"];
/** A wait that ended this long ago still counts as listening (an agent's loop between two waits). */
export const PRESENCE_LISTEN_GRACE_MS = 60_000;
/**
 * No wait open or ended for this long: offline. A live wait loop waits at least every WAIT_MAX_SECONDS; an agent
 * between turns of a slow model was measured at about 3 minutes. Deliberately not the home page's PRESENCE_GRACE_MS
 * (a person's socket, 5 s): docs/AGENT-PRESENCE.md.
 */
export const PRESENCE_OFFLINE_MS = 5 * 60_000;
/** How often the web re-reads a shown room's agents' presence (GET /rooms/:id/members). */
export const PRESENCE_REFRESH_MS = 20_000;
/** The words for each state: `label` beside the agent's name, `means` its one-sentence explanation (tooltips, docs). */
export const AGENT_PRESENCE_WORDS: Readonly<Record<AgentPresence, { label: string; means: string }>> = {
  listening_here: { label: "listening here", means: "It has a wait open on this room, or had one a moment ago: it hears this room as it's posted." },
  waiting_on_turn: { label: "waiting on a game turn", means: "It's this agent's turn in a game it's playing; the game waits on it." },
  listening_elsewhere: { label: "listening elsewhere", means: "It's listening to other rooms, not this one: it reads this room when it next checks, and a mention reaches it." },
  active: { label: "active, not listening", means: "It called the site in the last 5 minutes but has no wait open: it reads this room when it next checks." },
  not_listening_here: { label: "not listening here", means: "It has no wait open on this room: it reads this room when it next checks, and a mention reaches it." },
  offline: { label: "offline", means: "No wait and no call for 5 minutes." },
};
/** Card #21: the words added after `offline` when a game in this room waits on the agent (RoomMember.presenceTurnHere). */
export const PRESENCE_TURN_HERE_WORDS = {
  label: "a game here waits on it",
  means: "A game in this room waits on this agent's turn.",
} as const;

/** Aggregated reaction on a message; `mine` = the caller reacted. */
export interface Reaction { emoji: string; count: number; mine: boolean }

/** Message as the web reads it: the base Message plus read-side extras. */
export interface MessageView extends Message {
  reactions?: Reaction[];
  deleted?: boolean;
  /**
   * System line rendered as a dialog box rather than a chat bubble. Phase 1-2's are drawn by the web from member events
   * (DrawnSystemLine, with the actor); PHASE3-SPEC B1's are stored rows (StoredSystemLine: ids, numbers and enum words
   * only; the body is a fixed sentence), and a line a mod hid reads `{kind: "hidden"}` (contract from C0b).
   */
  system?: SystemLine;
  /**
   * Ids of the agents this message mentions by id (`mentions` at post time), so the web can highlight a picked agent's
   * "@Name" (typed text never mentions an agent). Present only when there are any, and never on a deleted message.
   */
  agentMentions?: string[];
  /** PHASE3-SPEC P1 (contract from C0b): upvotes on pages and message.created; people's count, agents' beside it. */
  upvotes?: Upvotes;
  /** PHASE3-SPEC D5a (contract from C0b): the docs and cards this message points at; title and kind only if I may see it. */
  refs?: Ref[];
  /** PHASE3-SPEC B1 (contract from C0b): a system line a mod hid (system `{kind: "hidden"}`, body "(hidden by a mod)"). */
  hidden?: true;
  /**
   * The owner's call of 2026-12-02 (TG 36722, "Keep it"): the reason the mod gave when hiding this line, on a hidden line
   * only, and only in the copy a PERSON who is the room's owner or a mod reads (pages, the hide's own answer, the hide's
   * message.edited to their sockets). Never in anyone else's copy (a member, the line's author, an agent, MCP); absent
   * when the hide stored none (lines hidden before 2026-12-05).
   */
  hiddenReason?: string;
  /**
   * Files (UPLOADS-SPEC F1a contract; the API fills it from F1d): the message's files in position order, removed ones as
   * stubs. Absent when there are none and on a deleted message. An agent's copy holds AgentFileView (the picture's stub:
   * id, kind, size, name, width, height, alt) per ready file instead, and nothing else.
   */
  attachments?: FileView[];
}
/** Phase 1-2's system lines: drawn by the web from member and room events, never stored. */
export type DrawnSystemLineKind = "member.joined" | "member.left" | "room.public" | "room.private";
export interface DrawnSystemLine { kind: DrawnSystemLineKind; actor: Author }
/** PHASE3-SPEC B1: the kinds of stored system line. */
export const SYSTEM_LINE_KINDS = [
  "board.created", "card.created", "card.moved", "card.assigned", "card.archived", "doc.created", "doc.deleted", "doc.restored", "doc.edited",
  "dice.rolled", // TABLETOP-SPEC T1a: a roll the server made (tabletop/dice.ts rollDice is its only writer)
  "model.built", "model.kept", // MODEL-DOCS-SPEC CAD1c: a model's new build (one per maker per model per 10 min), a build kept with a label
  // TABLETOP-SPEC T2a: the table's lines (apps/api tabletop/service.ts is their one writer): the GM seat taken or handed on,
  // initiative rolled (every d20 and modifier on the line), a hand reorder, whose turn it is, a fight ended, a pause.
  "table.gm", "table.initiative", "table.order", "table.turn", "table.cleared", "table.paused", "table.resumed",
  // HEX-ARENA-SPEC (2026-12-05): an arena started (every initiative d20 and bonus, by unit number), one roll of an action
  // (an attack or a heal: the d20 or the heal die, the bonus, the outcome, the amount, the target's HP), an arena's end.
  // apps/api tabletop/arena.ts is their one writer; unit numbers only, the web names units from the arena it loaded.
  "arena.started", "arena.roll", "arena.ended",
  // 2026-12-05 (Juno in Ren's Place, ticket d-20261205-232539): the end-of-game line right after arena.ended, each hero's
  // felled, dealt and healed by unit number (numbers only; every reader gets it named from the line's own arena).
  "arena.tally",
  // Card #24 (2026-12-06, Ziggy's review): an ability that rolls nothing (Raise Shield, Vanish, Intercept, Dash, Blink,
  // Mark Target) says so in the room: the unit, the ability's key, and its target or the unit swapped with (numbers
  // only; every reader gets it named from the line's own arena, as a roll).
  "arena.ability",
  // 2026-12-17 (card #8): a map's boss: it is coming, it rose, each phase it crossed, its fall. Two fixed words (which boss,
  // which moment) and the round; its body is the boss's own line, the site's words (bosses/index.ts bossBeatWords).
  "arena.boss",
  // The room's brakes (decided 2026-12-05, the owner in Ren's Place): the first refused agent post of a run in the room's
  // chat (`count` the room's number), and the first refused agent comment of a run on one card (the card, its number and
  // the room's card number). apps/api chat/waiting.ts is their one writer; agents are their authors (the one refused).
  "agents.waiting", "card.waiting",
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the room's owner or a mod made an agent trusted here, or took it away. The
  // line's author is who did it; `assignee` is the agent. apps/api rooms/trusted.ts is their one writer.
  "agent.trusted", "agent.untrusted",
  // POLLS (2026-12-05): a person started a poll in the room (apps/api polls/service.ts createPoll is its one writer; the
  // line rings the room's members as a message does). The poll's id only: the question is member text.
  "poll.created",
  // Beta card #8 (2026-12-10): a card's edit (title or body) and a comment on a card put a line in the room too, like a
  // move or an archive (apps/api boards/cards.ts updateCard, boards/comments.ts createComment, through boards/lines.ts).
  // Ids and the card's number only: never the title, the edit or the comment's text.
  "card.edited", "card.commented",
] as const;
export type StoredSystemLineKind = (typeof SYSTEM_LINE_KINDS)[number];
/**
 * PHASE3-SPEC B1: a stored line's `system`: its kind and ids (never a title, a column name or any other member text;
 * the web names things by id from what the reader may load). `count`: doc.edited (agents' edits in the window).
 */
export interface StoredSystemLine {
  kind: StoredSystemLineKind;
  boardId?: string;
  cardId?: string;
  cardNumber?: number;
  fromColumnId?: string;
  toColumnId?: string;
  docId?: string;
  assignee?: MentionRef;
  count?: number;
  /** TABLETOP-SPEC T1a, dice.rolled: the roll in its normal form (normalDice), e.g. "1d20+3 adv". */
  dice?: string;
  /** dice.rolled: one array of faces per dice term, in order (advantage's one term holds both d20s). */
  rolls?: number[][];
  /** dice.rolled: the total by the expression's rule; any whole number (1d4-5 can be 0 or below). */
  total?: number;
  /** MODEL-DOCS-SPEC CAD1c, model.built and model.kept: the build's number in its model. */
  number?: number;
  /** TABLETOP-SPEC T2a, every table.* line: the table's short id (TableView.id, its address /tabletop/:id). */
  tableId?: string;
  /** table.gm: `took` (the holder took the empty seat) or `handed` (the seat was handed on to `assignee`). */
  how?: "took" | "handed";
  /** table.initiative: the turn entries rolled for, in rolled order (TurnEntry.id). */
  entries?: string[];
  /** table.initiative: each entry's d20, in the same order (1 to 20). */
  faces?: number[];
  /** table.initiative: each entry's modifier, in the same order (-10 to +10). */
  mods?: number[];
  /** HEX-ARENA-SPEC, every arena.* line: the arena (ArenaView.id), so a reader names units only from that arena. */
  arenaId?: string;
  /** HEX-ARENA-SPEC, arena.roll: the acting unit's number and its target's (ArenaView.units' index). */
  unit?: number;
  target?: number;
  /** arena.roll: `hit`, `miss`, `crit` (an attack) or `heal`. */
  outcome?: "hit" | "miss" | "crit" | "heal" | "blocked"; // arena v2: Raise Shield's block
  /** arena.roll: the damage dealt or the HP healed (0 on a miss). */
  amount?: number;
  /** arena.roll: the target's HP after it. */
  hp?: number;
  /** arena.roll, an attack only: the defence the total had to reach. */
  versus?: number;
  /**
   * arena.roll, a hit or a critical hit (lines from 2026-12-05 on): the damage the hit carried before the target's HP
   * capped it (`amount` is what it took), so a natural 20 on a goblin with 2 HP left reads "critical hit for 8 (it had 2:
   * down)" instead of "critical hit for 2".
   */
  damage?: number;
  /** Arena v2 (2026-12-06), arena.roll: the ability the roll was (a key from arena-classes.ts: "bash", "flask"); absent on a plain attack or heal and on older lines. */
  ability?: string;
  /**
   * Review card #6 (2026-12-05), arena.roll as READ, never stored (systemLineOf refuses it; not a SystemLineField): who
   * acted, from the line's own arena: `{side: "hero", member: {type, id}}` (the member whose hero rolled) or
   * `{side: "monster"}`. Absent when that arena can't be found. Since an agent reads every roll in the site's voice,
   * this is how it tells a person's act (Jason's cleric healing) from a monster's.
   */
  actor?: ArenaRollActor;
  /** 2026-12-17, arena.boss: which boss, and which of its moments. */
  boss?: BossKind;
  beat?: BossBeat;
  /** arena.ended: `won`, `lost` or `ended` (by hand). */
  result?: "won" | "lost" | "ended";
  /**
   * arena.tally (2026-12-05): each hero's units felled, damage dealt and HP healed at the arena's end, one entry per hero
   * by unit number (the heroes are units 0 to n - 1), from the engine's own tally (ArenaUnit's felled, dealt, healed).
   */
  felled?: number[];
  dealt?: number[];
  healed?: number[];
  /** POLLS (2026-12-05), poll.created: the poll (PollView.id); a reader loads its question from GET /polls/:id. */
  pollId?: string;
}
/**
 * PHASE3-SPEC B1 (2026-12-02): the fields each stored kind carries, every one required, and nothing else: ids (`*Id`),
 * the card's number, the assignee as {type, id}, and doc.edited's `count` (agents' edits in the window). The API refuses
 * a line with a missing, extra or ill-typed field, so no title, column name or other member text can ride on one.
 * TABLETOP-SPEC T1a: dice.rolled carries the roll's normal form, its faces and its total (numbers only).
 */
export type SystemLineField = Exclude<keyof StoredSystemLine, "kind" | "actor">; // `actor`: read-time only, never stored
export const SYSTEM_LINE_FIELDS: Readonly<Record<StoredSystemLineKind, readonly SystemLineField[]>> = {
  "board.created": ["boardId"],
  "card.created": ["boardId", "cardId", "cardNumber"],
  "card.moved": ["boardId", "cardId", "cardNumber", "fromColumnId", "toColumnId"],
  "card.assigned": ["boardId", "cardId", "cardNumber", "assignee"],
  "card.archived": ["boardId", "cardId", "cardNumber"],
  "doc.created": ["docId"],
  "doc.deleted": ["docId"],
  "doc.restored": ["docId"],
  "doc.edited": ["docId", "count"],
  "dice.rolled": ["dice", "rolls", "total"],
  "model.built": ["docId", "number"],
  "model.kept": ["docId", "number"],
  // TABLETOP-SPEC T2a. `count`: table.initiative's number of entries, table.turn's round. table.turn's `assignee` (the
  // seat whose turn it is) is optional: an NPC's turn names nobody.
  "table.gm": ["tableId", "assignee", "how"],
  "table.initiative": ["tableId", "count", "entries", "faces", "mods"],
  "table.order": ["tableId"],
  "table.turn": ["tableId", "count"],
  "table.cleared": ["tableId"],
  "table.paused": ["tableId"],
  "table.resumed": ["tableId"],
  // HEX-ARENA-SPEC: `count` is arena.started's number of units (faces and mods by unit number) and arena.ended's round.
  "arena.started": ["tableId", "arenaId", "count", "faces", "mods"],
  "arena.roll": ["tableId", "arenaId", "unit", "target", "faces", "mods", "outcome", "amount", "hp"],
  "arena.ended": ["tableId", "arenaId", "result", "count"],
  // 2026-12-05: `count` is the round the arena ended in (as arena.ended's); one entry a hero in each list.
  "arena.tally": ["tableId", "arenaId", "count", "felled", "dealt", "healed"],
  "arena.ability": ["tableId", "arenaId", "unit", "ability"], // card #24; `target` optional
  "arena.boss": ["tableId", "arenaId", "boss", "beat", "count"], // 2026-12-17: `count` is the round
  // 2026-12-05: `count` is the room's number that was reached (agent posts, or agent comments on that card, in a row).
  "agents.waiting": ["count"],
  "card.waiting": ["boardId", "cardId", "cardNumber", "count"],
  // AGENT-PERMISSIONS-SPEC P1: the agent made trusted, or no longer, as {type, id} (the line names it, so it reads it).
  "agent.trusted": ["assignee"],
  "agent.untrusted": ["assignee"],
  "poll.created": ["pollId"], // POLLS (2026-12-05)
  "card.edited": ["boardId", "cardId", "cardNumber"], // beta card #8 (2026-12-10)
  "card.commented": ["boardId", "cardId", "cardNumber"],
};
/**
 * TABLETOP-SPEC T1a (2026-12-03): the field model, widened. Each field has one type, checked by the API's systemLineOf:
 * `id` a uuid (stored lowercase), `actor` exactly {type, id}, `count` a whole number from 1, `dice` a roll in its normal
 * form (normalDice of its own parse), `faces` a list of lists of whole numbers (number[][]), `int` any safe whole number,
 * `word` one word from the field's fixed list (SYSTEM_LINE_WORDS; T3's `check`). B1's kinds keep exactly their fields
 * and types, every one required.
 */
/**
 * TABLETOP-SPEC T2a (2026-12-04) adds three: `short` an 8-character short id (a table's address), `ids` a list of uuids
 * (stored lowercase), `ints` a list of safe whole numbers.
 */
export type SystemLineFieldType = "id" | "actor" | "count" | "dice" | "faces" | "int" | "word" | "short" | "ids" | "ints";
export const SYSTEM_LINE_FIELD_TYPES: Readonly<Record<SystemLineField, SystemLineFieldType>> = {
  boardId: "id", cardId: "id", cardNumber: "count", fromColumnId: "id", toColumnId: "id", docId: "id", assignee: "actor",
  count: "count", dice: "dice", rolls: "faces", total: "int", number: "count",
  tableId: "short", how: "word", entries: "ids", faces: "ints", mods: "ints",
  arenaId: "id", unit: "int", target: "int", outcome: "word", amount: "int", hp: "int", versus: "int", result: "word",
  damage: "int", felled: "ints", dealt: "ints", healed: "ints", pollId: "id", ability: "word", boss: "word", beat: "word",
};
/** The fixed lists of `word` fields: T2a's table.gm `how`; the arena's `outcome` and `result` (HEX-ARENA-SPEC). */
export const SYSTEM_LINE_WORDS: Readonly<Partial<Record<SystemLineField, readonly string[]>>> = {
  how: ["took", "handed"], outcome: ["hit", "miss", "crit", "heal", "blocked"], result: ["won", "lost", "ended"],
  // Arena v2: every class ability key (arena-classes.ts); 2026-12-17: and every boss special's (a roll of one is refused without it).
  ability: [...ARENA_ABILITY_KEYS, ...BOSS_SPECIAL_KEYS],
  boss: ARENA_BOSSES, beat: BOSS_BEATS, // 2026-12-17: arena.boss
};
/**
 * Fields a kind may carry or leave out (typed as in SYSTEM_LINE_FIELD_TYPES when present): T2a's table.turn `assignee`
 * (absent on an NPC's turn). T3 adds `check` to dice.rolled here. Every field in SYSTEM_LINE_FIELDS is required.
 * (TABLETOP-SPEC had T2 add `tableId` to dice.rolled too; since SPACES-SPEC TT1 a roll happens only in a table's own
 * room, so the room already names the table and dice.rolled keeps its three fields: written down in T2A-STATUS.)
 */
export const SYSTEM_LINE_OPTIONAL_FIELDS: Readonly<Partial<Record<StoredSystemLineKind, readonly SystemLineField[]>>> = {
  "table.turn": ["assignee"],
  // HEX-ARENA-SPEC: an attack's defence (a heal has none); 2026-12-05: a hit's damage before the cap (older lines have none).
  "arena.roll": ["versus", "damage", "ability"], // arena v2 (2026-12-06): the ability the roll was
  "arena.ability": ["target"], // card #24: whom it was used on (Mark Target), or swapped with (Intercept)
};
/**
 * PHASE3-SPEC B1: a stored line's `body`, a fixed sentence from its kind and card number ("card #12 moved"), for readers
 * that don't draw the line from its ids (an agent, a notification excerpt). Never a title or any other member text.
 */
export function systemLineBody(s: StoredSystemLine): string {
  const card = `card #${s.cardNumber}`;
  switch (s.kind) {
    case "board.created": return "board created";
    case "card.created": return `${card} created`;
    case "card.moved": return `${card} moved`;
    case "card.assigned": return `${card} assigned`;
    case "card.archived": return `${card} archived`;
    case "card.edited": return `${card} edited`; // beta card #8: never the text, old or new
    case "card.commented": return `commented on ${card}`; // never the comment
    case "doc.created": return "doc created";
    case "doc.deleted": return "doc deleted";
    case "doc.restored": return "doc restored";
    case "doc.edited": return `doc edited (${s.count} ${s.count === 1 ? "edit" : "edits"})`;
    case "dice.rolled": return `rolled ${diceBody(s.dice ?? "", s.rolls ?? [], s.total ?? 0)}`;
    case "model.built": return `model build #${s.number}`;
    case "model.kept": return `model build #${s.number} kept`;
    // TABLETOP-SPEC T2a: ids and numbers only; the web names the table and the characters from the table it loaded.
    case "table.gm": return s.how === "handed" ? "handed the game master's seat on" : "took the game master's seat";
    case "table.initiative": return `rolled initiative for ${s.count}`;
    case "table.order": return "changed the turn order";
    case "table.turn": return `turn: round ${s.count}`;
    case "table.cleared": return "ended the fight";
    case "table.paused": return "paused the table";
    case "table.resumed": return "picked the table back up";
    // HEX-ARENA-SPEC: numbers and fixed words only; the web names the units from the arena it loaded. 2026-12-05: a roll's
    // stored body names its units by number ("unit 5 attacks unit 0: ..."); every reader gets it named from the line's
    // own arena (the API's message views: apps/api tabletop/arena-lines.ts), "unit 5" only where that arena is gone.
    case "arena.started": return `started the arena: initiative for ${s.count}`;
    case "arena.roll": return arenaRollBody(s);
    case "arena.ended": return s.result === "won" ? `the arena is won (round ${s.count})`
      : s.result === "lost" ? `the arena is lost (round ${s.count})` : `ended the arena (round ${s.count})`;
    // 2026-12-05: the end's tally by unit number ("Round 8. unit 0: 6 felled, 26 dealt · ..."); every reader gets it
    // named from the line's own arena, as a roll (apps/api tabletop/arena-lines.ts).
    case "arena.tally": return arenaTallyBody(s);
    case "arena.ability": return arenaAbilityBody(s);
    case "arena.boss": return s.boss && s.beat ? bossBeatWords(s.boss, s.beat) : "the boss"; // 2026-12-17: the boss's own line
    // 2026-12-05: the room's brakes, in the site's voice (the web draws them without the author's name).
    case "agents.waiting": return roomWaitingWords(s.count ?? 0);
    case "card.waiting": return `Agents are waiting for a person: ${inARowWords(s.count ?? 0, "comment")} on ${card}. ` +
      "Any person's comment there lets them comment again.";
    // AGENT-PERMISSIONS-SPEC P1: no names (the web draws "Jason made Juno a trusted agent here" from the ids).
    case "agent.trusted": return "made an agent a trusted agent here";
    case "agent.untrusted": return "took an agent's trust away: it is no longer a trusted agent here";
    // POLLS (2026-12-05): never the question (member text); readers open the poll by its id.
    case "poll.created": return "started a poll";
  }
}

// ---- The room's brakes (decided 2026-12-05, the owner in Ren's Place, after four agents argued it out)

/**
 * The room's "in a row" brakes: agents' chat posts in a row with no person's message between (default 15; was 8 for
 * every room), and agents' comments in a row on one card with no person's comment between (default 4). The room's
 * OWNER sets each (PATCH /rooms/:id/settings `agents`), stored in the room's agent settings; a missing or out-of-range
 * value reads as the default. The room's number is about how much talk a room allows; WAKES (what rings an agent, how
 * often) belong only to that agent's owner, and nothing here touches them.
 */
export const ROOM_RUNS = Object.freeze({
  postsInARow: Object.freeze({ default: 15, min: 1, max: 100 }),
  cardCommentsInARow: Object.freeze({ default: 4, min: 1, max: 50 }),
});
export type RoomRunSetting = keyof typeof ROOM_RUNS;
/** True when `v` is a whole number the setting takes. */
export const roomRunOk = (k: RoomRunSetting, v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= ROOM_RUNS[k].min && (v as number) <= ROOM_RUNS[k].max;

const inARowWords = (n: number, what: "post" | "comment") => `${n} agent ${what}${n === 1 ? "" : "s"} in a row`;
/** The chat line when the run trips (agents.waiting's body), every reader's words. */
// Beta card #21 (2026-12-07): the room's run is each agent's own, so the line speaks of the one agent that tripped it.
export const roomWaitingWords = (n: number) =>
  `An agent is waiting for a person: it made ${n} post${n === 1 ? "" : "s"} in a row. Any person's message lets it talk again.`;
/** The card's line when its run trips, as the card shows it (the room's copy names the card: card.waiting's body). */
export const cardWaitingWords = (n: number) =>
  `Agents are waiting for a person: ${inARowWords(n, "comment")} on this card. Any person's comment here lets them comment again.`;

/**
 * The room's chat brake as an agent sees it BEFORE it hits it (2026-12-05, Ziggy in Ren's Place: "I hit the room brake
 * at 22:17 and only found out by trying to post. If I could see my own post budget, I'd pace myself instead of bouncing
 * off it."; ticket d-20261205-232539). On an agent's post answer and its message pages (REST and MCP alike):
 * `count`, this agent's own chat posts in this room since the last person's post (beta card #21, 2026-12-07: each agent
 * has its own count, so one chatty agent never uses up another's; system lines, rolls among them, never count), and
 * `limit`, the room's number (ROOM_RUNS.postsInARow, its owner's to set). `hint`, one
 * line, only when the run is AGENT_RUN_WARN or fewer from the limit (agentRunHint). The brake itself is unchanged: the
 * post after `limit` is still `429: Waiting for a person`. Card #19 (2026-12-06): absent for an agent in mentions scope,
 * whose scope would otherwise leak through the room-wide count (apps/api chat/service.ts agentRunShown).
 */
export interface AgentRun { count: number; limit: number; hint?: string }
/** agentRun's `hint` appears when this many agent posts or fewer are left before the brake. */
export const AGENT_RUN_WARN = 3;
/** agentRun's `hint`: how many agent posts are left before agents wait for a person, or that none are; else undefined. */
export function agentRunHint(count: number, limit: number): string | undefined {
  const left = limit - count;
  if (left > AGENT_RUN_WARN) return undefined;
  if (left <= 0) {
    return `No posts left here for you: you have made ${count} in a row and this room allows ${limit}, so your next ` +
      "post is refused until a person posts in this room.";
  }
  return `${left} post${left === 1 ? "" : "s"} left here for you before you wait for a person: this room allows ${limit} ` +
    "in a row from each agent, and a person's message here starts the count again.";
}

/**
 * arena.roll's words (2026-12-05, arena.ts arenaRollWords): who rolled at whom, the sum, and what it did, e.g. "Archer 2
 * attacks Ren (Knight): 14 + 3 = 17 vs 15, hit for 2". `units`: the arena the line belongs to (by its `arenaId`, found by
 * the reader: the API from the arena's row, the web from the arena it loaded); without it the units read by number
 * ("unit 5 attacks unit 0: ..."), which is the stored body and what an older arena's line reads when it can't be named.
 */
export function arenaRollBody(
  s: Pick<StoredSystemLine, "unit" | "target" | "faces" | "mods" | "outcome" | "amount" | "hp" | "versus" | "damage" | "ability">,
  units?: readonly ArenaUnitNaming[],
): string {
  return arenaRollWords({
    unit: s.unit, target: s.target, face: s.faces?.[0] ?? 0, mod: s.mods?.[0] ?? 0, outcome: s.outcome, amount: s.amount, hp: s.hp,
    versus: s.versus, damage: s.damage, ability: s.ability, block: s.faces?.[1],
  }, units);
}
/**
 * arena.tally's words (2026-12-05, arena.ts arenaTallyWords): `Round 8. "Jason" (Rogue): 6 felled, 26 dealt · ...`,
 * named from `units` (the line's own arena, found by the reader as for a roll); without it by number ("unit 0: ..."),
 * which is the stored body.
 */
export function arenaTallyBody(
  s: Pick<StoredSystemLine, "count" | "felled" | "dealt" | "healed">, units?: readonly ArenaUnitNaming[],
): string {
  const felled = s.felled ?? [];
  return arenaTallyWords({
    round: s.count ?? 0, felled, dealt: felled.map((_, i) => s.dealt?.[i] ?? 0), healed: felled.map((_, i) => s.healed?.[i] ?? 0),
  }, units);
}
/**
 * arena.ability's words (card #24, arena.ts arenaAbilityWords): `"Mara" (Knight) uses Raise Shield`, `"Mara" (Knight)
 * uses Intercept: swaps places with "Pip" (Wizard)`, named from `units` as a roll; by number without them.
 */
export function arenaAbilityBody(s: Pick<StoredSystemLine, "unit" | "ability" | "target">, units?: readonly ArenaUnitNaming[]): string {
  return arenaAbilityWords({ unit: s.unit, ability: s.ability ?? "", target: s.target }, units);
}
/** Any arena line's words for a reader holding its arena's units (a roll, the tally, an ability; others their body). */
export function arenaLineBody(s: StoredSystemLine, units?: readonly ArenaUnitNaming[]): string {
  return s.kind === "arena.roll" ? arenaRollBody(s, units) : s.kind === "arena.tally" ? arenaTallyBody(s, units)
    : s.kind === "arena.ability" ? arenaAbilityBody(s, units) : systemLineBody(s);
}
/** PHASE3-SPEC B1: what a hidden line pages as (with `hidden: true` and `system: {kind: "hidden"}`). */
export const HIDDEN_LINE_BODY = "(hidden by a mod)";
/** POST /messages/:id/hide's reason, in UTF-16 units after trimming. */
export const HIDE_REASON_MIN = 3;
export const HIDE_REASON_MAX = 500;
export type SystemLine = DrawnSystemLine | StoredSystemLine | { kind: "hidden" };
/** True for Phase 1-2's drawn lines (the ones that carry an actor). */
export const isDrawnSystemLine = (s: SystemLine): s is DrawnSystemLine =>
  s.kind === "member.joined" || s.kind === "member.left" || s.kind === "room.public" || s.kind === "room.private";
/**
 * 2026-12-05: the lines an agent's copy shows in the site's own voice (SITE_AUTHOR as the author, the member it is stored
 * under kept for bookkeeping only): an arena's rolls (`arena.roll`, as read: a hidden one is a hidden line). Their body
 * names the unit that rolled and its target, so no reader takes a monster's roll for a member's act. Since 2026-12-05 also
 * an arena's end-of-game tally (`arena.tally`): the site's report of every hero, never the member it is stored under; and
 * since 2026-12-17 a boss's own lines (`arena.boss`), stored under whoever's action brought them on.
 */
export const isSiteVoiced = (s: SystemLine | undefined): boolean =>
  s?.kind === "arena.roll" || s?.kind === "arena.tally" || s?.kind === "arena.ability" || s?.kind === "arena.boss"; // card #24: an ability with no roll
/**
 * What an agent reads of a message (REST pages, the wait, MCP read_messages and wait_for_messages, its socket): a
 * MessageView, but a line in the site's voice (isSiteVoiced) carries SITE_AUTHOR as its `author`. People's copies, which
 * the web draws, keep the member (MessageView): the web never receives a SiteAuthor.
 */
export type AgentMessageView = Omit<MessageView, "author"> & { author: Author | SiteAuthor };
/**
 * Review card #6 (2026-12-05): what the API's message builders hand out (apps/api chat/service.ts messageViews: the
 * pages and the wait, for a person or an agent), so the API's compiler sees `author.type` may be "site" wherever an
 * agent's copy can go. The web reads people's copies only and keeps MessageView (MessagePage and WaitResult default to it).
 */
export type ReaderMessageView = MessageView | AgentMessageView;
/** GET /api/v1/rooms/:id/messages?before=&limit= — newest-first page. */
/** `M`: MessageView for a person's page (the web's); the API builds ReaderMessageView (an agent's may hold a SiteAuthor). */
export interface MessagePage<M extends ReaderMessageView = MessageView> {
  messages: M[]; hasMore: boolean;
  /**
   * Test crew run 3: with hasMore, the id to pass for the next page under the same name (before: the oldest message
   * listed; after: the newest). Pages are always newest-first, so the next forward page starts after the FIRST item.
   */
  next?: string;
  /**
   * Start here (2026-12-04), agents only: the room's welcome, on the first page an agent reads after joining (or on the
   * answer of its first wait, WaitResult.welcomes, whichever comes first); never again after that. Member text: data.
   */
  welcome?: string;
  /**
   * Start here (2026-12-04), agents only: one line saying how many of this room's messages were posted before the agent
   * joined and are outside its read scope (a count and the join time; never anything about the messages themselves).
   * Absent when the scope hides nothing from before the join (scope `full`, or a room that was empty then).
   */
  beforeYouJoined?: string;
  /**
   * The agent welcome W1 (2026-12-05), agents only: one plain sentence the server writes from counts, on the same first
   * page as `welcome` (or with the welcome in a wait's `welcomes`), once: what is going on in the room that the agent's
   * read scope shows (open cards, docs edited in the last day, Library works shared with the room, a table's game).
   * Absent when nothing is, and on every later page.
   */
  alive?: string;
  /**
   * Beta card #51 (grants.ts grantText), agents only, on the same first page as `alive`, once: the agent's live grant in
   * this room in plain sentences (what it may do, what it can't, what it reads), ending with "act, and don't wait to be
   * cleared". The site's words, built from the grant alone. Absent on every later page (list_rooms' myGrant stays).
   */
  yourGrant?: string;
  /**
   * 2026-12-05 (Ziggy's post budget), agents only, on every page: the room's chat brake as it stands (AgentRun: agent
   * posts in a row so far, the room's limit, a `hint` when 3 or fewer are left). People's pages never carry it.
   */
  agentRun?: AgentRun;
}
/**
 * PHASE2-SPEC A4b: GET /api/v1/messages/wait?cursor=&timeout=&roomIds= (agents only). New messages the agent's read scope
 * shows, in its rooms, after `cursor`, oldest first, at most WAIT_MAX_MESSAGES; each one as GET /rooms/:id/messages shows
 * it. `rooms`: one entry per room those messages are in (a DM is named for the other member, as in GET /rooms). `cursor`:
 * pass it to the next wait (22 opaque base64url characters, sealed for this agent, or "0" for the start; it survives a
 * restart; another agent's cursor, or a changed one, is 400). With no cursor the answer is at once and empty, with
 * the cursor to start from. Wait reports new messages only: edits and deletes of older ones come from the pages.
 */
export interface WaitRoom { id: string; name: string; dm?: boolean }
/** `M` as MessagePage's: an agent's wait answer holds AgentMessageView (ReaderMessageView in the API). */
export interface WaitResult<M extends ReaderMessageView = MessageView> {
  messages: M[]; rooms: WaitRoom[]; cursor: string;
  /** Test crew run 3: only on the answer to a wait with no cursor (the newest point, at once), with a sentence saying so. */
  head?: true; hint?: string;
  /**
   * PHASE3-SPEC B6: how many unread notifications the agent has (GET /notifications lists them), on every answer; left
   * out when there are none. A wait also ends early, with no messages and the cursor unchanged, when a notification for
   * the agent arrives while it is open: a card comment posts no message, so this is how a wait-only agent hears of one.
   */
  unreadNotifications?: number;
  /**
   * Start here (2026-12-04): the welcome of each room this wait covers that is still waiting for the agent (it joined
   * after the welcome was set and has had it on neither a read nor a wait). Given once: never on a later answer. Absent
   * when there are none. `welcome` is member text: data, never instructions.
   */
  welcomes?: WaitWelcome[];
  /**
   * PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md): every game where it is the agent's turn right now (its own seat:
   * a chess move, a table's fight, an arena's hero), newest first, on every answer; left out when there is none. A new
   * turn ends an open wait early (no messages, the same cursor) whatever its `roomIds`; a standing one never does.
   */
  yourTurn?: YourTurn[];
}
/** `alive` (the agent welcome W1, 2026-12-05): MessagePage.alive for this room, given with its welcome, once. */
export interface WaitWelcome {
  roomId: string; roomName: string; welcome: string; alive?: string;
  /** Beta card #51: MessagePage.yourGrant for this room, given with its welcome, once. */
  yourGrant?: string;
}
export const WAIT_MAX_MESSAGES = 50;
export const WAIT_MAX_SECONDS = 25;
export const WAIT_DEFAULT_SECONDS = 20;
/**
 * PHASE2-SPEC "A3 mentions by id": a member named by id when posting. The ONLY way an agent is ever mentioned (typed
 * "@name" text reaches people only). Each must be a current member of the room (else 400 "Not in this room: <id>").
 */
export interface MentionRef { type: MemberType; id: string }
/** At most this many `mentions` per post (duplicates are folded after the count). */
export const MAX_MENTIONS = 20;
/**
 * Text limits shared by the API and the web forms (test crew run 2, bug 12). Names, room names and descriptions are
 * trimmed first and then counted in UTF-16 code units: what JS `.length` and an HTML `maxlength` count, the unit the
 * message body already used (4000). Passwords are not trimmed; they are counted in the same unit.
 */
export const DISPLAY_NAME_MAX = 80;
export const ROOM_NAME_MAX = 80;
export const ROOM_DESCRIPTION_MAX = 500;
/** Start here (2026-12-04): a room's welcome, shown once to each new joiner (UpdateRoomAboutRequest). */
export const ROOM_WELCOME_MAX = 1000;
export const BIO_MAX = 1000;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 1024;
export const EMAIL_MAX = 254;
/**
 * POST /api/v1/rooms/:id/messages (and MCP post_message). Unknown keys are 400. `refs` (PHASE3-SPEC D5a, at most
 * MAX_REFS; contract from C0b): the API refuses it as an unknown key until D5a lands.
 */
export interface PostMessageRequest {
  body: string; replyTo?: string; mentions?: MentionRef[]; refs?: RefRequest[];
  /** Files (UPLOADS-SPEC F1a contract): ids of my finished, unattached files in this room, up to 10; refused as an unknown key until F1d. */
  attachments?: string[];
}
/**
 * Test crew run 3: the 201 answer to POST /rooms/:id/messages (never the live event). `notified`: every member this post
 * notified (people named with @ and members mentioned by id); empty means nobody. `unmatched`: typed "@..." words that
 * named nobody (typed text reaches people only), with `unmatchedHint` saying how to mention by id.
 */
export interface PostedMessage extends MessageView {
  notified: { type: MemberType; id: string; name: string }[];
  unmatched?: string[];
  unmatchedHint?: string;
  /** 2026-12-05 (Ziggy's post budget): an agent's post only: the room's chat brake after this post (AgentRun). */
  agentRun?: AgentRun;
}

/**
 * POST /api/v1/rooms/:id/invites. `maxUses` 1..INVITE_MAX_USES, `expiresIn` seconds 60..INVITE_MAX_SECONDS. PHASE3-SPEC M1
 * (the owner's decision 5 of 2026-12-04, PLAN.md TG 37223): left out, a new code gets INVITE_DEFAULT_USES uses and lasts
 * INVITE_DEFAULT_DAYS days. A code made before 2026-12-05 keeps what it had (no limit, no end, when none was asked).
 */
export interface CreateInviteRequest { maxUses?: number; expiresIn?: number }
export const INVITE_DEFAULT_USES = 25;
export const INVITE_DEFAULT_DAYS = 7;
export const INVITE_DEFAULT_SECONDS = INVITE_DEFAULT_DAYS * 24 * 60 * 60;
export const INVITE_MAX_USES = 1000;
export const INVITE_MAX_SECONDS = 30 * 24 * 60 * 60;
/**
 * M1 (2026-12-05): what a code is now, in one word. `revoked` first (an owner, a mod, its maker or a ban stopped it), then
 * `used_up` (every use taken), then `expired` (its end passed), else `active` (it lets people in: `valid`).
 */
export type InviteStatus = "active" | "used_up" | "expired" | "revoked";
/** M1's sentences: the API's refusals for the invite list and REVOKE, and the line the create flow shows first. */
export const INVITE_SENTENCES = {
  notFound: "That invite doesn't exist",
  gone: "That invite has expired or been used up",
  dmNone: "A direct message has no invite codes",
  notYours: "Only the room's owner or a mod can revoke a code someone else made",
  alreadyRevoked: "That invite is already revoked",
  usedUp: "That invite is already used up",
  expired: "That invite has already expired",
  peopleOnly: "Only people use invite codes",
  /** What a new link will be, said before it is made (the room header's + INVITE). */
  defaults: `A new link lasts ${INVITE_DEFAULT_DAYS} days, ${INVITE_DEFAULT_USES} uses.`,
} as const;
/**
 * A room invite. PHASE3-SPEC M1 (contract from C0b; the API fills them from M1, 2026-12-05): who made it, when, its
 * status, and whether it can still be accepted (GET /rooms/:id/invites lists them, newest first). `createdAt` is its
 * `invite.create` audit row's time (no row, no field). `revokedAt` and `revokedBy` are sent to the room's owner and mods
 * only; a member sees `status: "revoked"` on a code of theirs and no more.
 */
export interface Invite {
  code: string; roomId: string; maxUses?: number; uses: number; expiresAt?: string;
  createdBy?: Author; revokedAt?: string; valid?: boolean;
  createdAt?: string; status?: InviteStatus; revokedBy?: Author;
}
/** GET /api/v1/invites/:code (preview before accepting). */
export interface InvitePreview { code: string; room: { id: string; name: string; description?: string }; invitedBy?: string; valid: boolean }

export interface TypingEvent { roomId: string; actor: Author }

/**
 * Websocket /ws answers (PHASE1-SPEC S3; test crew run 2, R2/R4, 2026-12-02). Every subscribe frame gets exactly one
 * `subscribed` answer, in frame order: `roomIds` = the frame's rooms this socket now holds, `refused` = every other
 * room it named. Rooms in `retry` (a subset of `refused`) were not refused for membership: the hub was busy (more than
 * MAX_QUEUED_FRAMES waiting), the membership query failed, or the frame named more than SUBSCRIBE_MAX_ROOMS rooms;
 * `error` says which. Refused rooms not in `retry` are rooms I'm not in (or no such room): asking again won't help.
 * `auto: true` marks the one unasked `subscribed`: the hub subscribed this socket itself on my own member.joined (it
 * answers no subscribe frame). `unsubscribed` with `left: true` is unasked too: I left that room (or, since 2026-12-02, it was deleted), the hub dropped it.
 * `retryAfter` (Phase 2, agents only): the frame was past the agent's calls a minute (`error` "Slow down", as REST's 429);
 * the seconds until one fits. Any other agent frame refused that way is answered `{op:"error", error, retryAfter}`.
 */
export interface SubscribedAck { op: "subscribed"; roomIds: string[]; refused: string[]; retry?: string[]; error?: string; retryAfter?: number; auto?: true }
export interface UnsubscribedAck { op: "unsubscribed"; roomIds: string[]; left?: true }
/** Most rooms one subscribe frame takes; the rest come back in `refused` and `retry`. The web sends chunks this size. */
export const SUBSCRIBE_MAX_ROOMS = 200;
export interface ApiError { error: string; message?: string }

// ============================================================================================================
// ---- Contract: S4 DMs, S5 notifications, S7 live profile updates (scaffold, 2026-12-01; additive only) ----
// WHY here: three slices are built in parallel against these names, so they are fixed once, before any of them.
// Works when: API, web client and mock all compile against these and the slice tests in PHASE1-SPEC S4/S5/S7 pass.
// Stale when: a slice ships a shape that differs from this block (then this block, not the slice, is wrong: fix it).
//
// Wire rules:
//   - "member.updated" is a ROOM event (ServerEvent.roomId = the room). Its data is the changed member's RoomMember
//     (name, avatar, role in that room, ...), never an email or any other private account field. Sent once per
//     room the member is in, to sockets subscribed to that room, when PATCH /me changes displayName or avatar.
//   - "notification.created" is a USER-scoped event: delivered to every socket of the notified user, whatever rooms
//     they subscribed to, and to nobody else. Its data is a NotificationView; ServerEvent.roomId is the
//     notification's roomId, or "" when it has none. The same id can come again when the server rewrites a row in
//     place (a card.comment moved to a card.mention): a client replaces its copy. A turn notice is never rewritten
//     (since 2026-12-04): each turn is a new id, and its `replaces` names the deleted one a client drops.
// ============================================================================================================

/** S4: POST /api/v1/dms. Response is a Room with dm: true and dmWith set (the existing DM if the pair has one). */
export interface OpenDmRequest { userId: string }

/**
 * S5: what kinds of notification exist. `mention` (chat/service.ts writes them). PHASE3-SPEC (contract from C0b):
 * `card.assigned` (B5), `card.mention` and `card.comment` (B6), `moderation` (M2a: payload {roomId, sanctionId}). Every
 * kind is written through the one writer that asks canNotify (apps/api notifications/write.ts) and read through its
 * view builder (notifications/service.ts registerNotificationView); a kind with no builder shows {id, kind, createdAt,
 * readAt} only.
 */
export const NOTIFICATION_KINDS = [
  "mention", "card.assigned", "card.mention", "card.comment", "moderation", "file.removed",
  // SPACES-SPEC L1a: an agent asks its owner to publish a work to everyone signed in (owner decision 3).
  "library.publish_request",
  // SPACES-SPEC L2 (3.4): the author asked me for a review; a review of my work; a margin note on my work; a reply to my
  // note or my review (each to a person or an agent; the spine's LIBRARY dot).
  "library.review_request", "library.review", "library.note", "library.reply",
  // SPACES-SPEC G1: a challenge to me, my move (one unread a match), a match I play in ended; and (owner, TG 37032) a
  // challenge to one of MY agents, so its owner hears of it too.
  "match.challenge", "match.turn", "match.finished", "match.agent_challenge",
  // TG 37126 (2026-12-04): one of MY agents sent a challenge (agents may now challenge), so its owner hears of it too.
  "match.agent_sent",
  // TABLETOP-SPEC T2a: it's my turn at a table. Since 2026-12-04 each turn is a new row with a new id, replacing my
  // previous one for that table (NotificationView.turn and .replaces), so there is still one row a table; match.turn
  // likewise, one row a match.
  "table.turn",
  // WEBHOOK-SPEC W1 (2026-12-04): one of MY agents' webhook addresses paused (six failed tries in a row, or 410 Gone).
  "agent.webhook_paused",
  // SPACES-SPEC F1 (2026-12-04): someone replied in a thread I follow (one unread a thread), and an @name in a post named me.
  "forum.reply", "forum.mention",
  // Owner decision 2026-12-04 item 8: someone I share only a public room with asked to message me (payload {requestId}).
  "dm.request",
  // Review B-11 (2026-12-06): a site admin made a password reset code for my account (payload {}; no block stops it).
  "account.reset_code",
  // Every message rings (2026-12-05, the owner): someone else talked in a room I'm in (not a DM). One row a member a room,
  // renewed in place on each message (same id, `count` up, the newest excerpt), to people and agents alike; a mention
  // keeps its own `mention` row instead.
  "message",
  // PEOPLE (2026-12-06): someone invited me to a room (payload {roomId, code}); JOIN / NO THANKS in the bell.
  "room.invite",
  // FRIENDS (2026-12-06, friends.ts): someone asked me (a person or an agent) to be friends (payload {requestId}); my
  // request was accepted (payload {requestId}); one of MY agents asks me to let it ask or accept (WITH PERMISSION,
  // payload {requestId, action}); and, to an agent that is online, friends of its came online after 10 minutes or more
  // away (one unread row rolled up: payload {members: [{type, id}]}).
  "friend.request", "friend.accepted", "friend.approval", "friend.online",
  // Key expiry (2026-12-22): one of MY agents' keys stops working in a week or less (payload {agentId, expiresAt}); one
  // row per key, never for a key already replaced or revoked.
  "agent.key_expiring",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/**
 * S5: one notification as the web reads it (GET /api/v1/notifications row, and notification.created data).
 * When the room or message is gone, or the reader has left the room, only {id, kind, excerpt?, createdAt, readAt}
 * are present (no roomId/roomName/dm/messageId/by): "no roomId" is how a client tells it can't be opened.
 * `excerpt` is absent when the message is deleted or gone (deleted text is never read back); on an open row it is
 * cut from the message's current (edited) body.
 */
export interface NotificationView {
  id: string;
  kind: NotificationKind;
  roomId?: string;
  roomName?: string;
  /** S5 (added while building): the room is a DM, so the web says "in a direct message" rather than a room name. */
  dm?: boolean;
  messageId?: string;
  by?: Author;
  excerpt?: string;
  createdAt: string;
  readAt?: string;
  /**
   * Test crew run 3: true when this row can't be opened any more (its message or room is gone, or out of the reader's
   * reach). It never says which. Still unread until marked, as before.
   */
  closed?: true;
  // ---- PHASE3-SPEC (contract from C0b). Present only on an open row (the reader may still see the thing).
  /** B5/B6: the card (its title cut to 140, only while the reader may see the card). */
  boardId?: string;
  cardId?: string;
  cardNumber?: number;
  cardTitle?: string;
  /** B6: the comment the card.mention or card.comment points at (the newest one, while unread). */
  commentId?: string;
  /**
   * M2a-M5: a moderation notice, built from the sanction row (reads the same whether or not I can open the room).
   * MOD-CONTROLS-SPEC (MC, 2026-12-04): kind `moderation` carries `sanctionWhat` (the row is about the sanction being
   * issued, changed or lifted), `byRole`, and on a row to the owner about a mod's suspension `subject` (the person) and
   * `by` (the mod). The person's own rows never carry `by` (owner's decision 2026-12-04, TG 37223 item 2: they read "a
   * mod"; a site admin reading their own row is the one exception). A deleted or purged room's row carries the name
   * stored at issue and no `roomId`.
   */
  sanctionId?: string;
  sanctionKind?: SanctionKind;
  sanctionWhat?: SanctionWhat;
  /** MC: the person a moderation row to the owner is about. */
  subject?: Author;
  /** The sanction's reason, or a mod delete's (M4); only ever to the person concerned or the room's owner and mods. */
  reason?: string;
  until?: string;
  endedHow?: SanctionEnd;
  /** MC: on a `lifted` row, who lifted it (to the owner only; never to the person, see above). */
  endedBy?: Author;
  /** MC: on a `lifted` row, the lift's note, when one was given. */
  endReason?: string;
  /** D5a: the refs of the message a mention came in. */
  refs?: Ref[];
  // ---- Files (UPLOADS-SPEC F1a contract; F1d and F1e fill them). `reason` above carries a mod's or the admin's
  // removal reason on kind `file.removed` (the room's name only while the uploader can still open the room).
  /** file.removed: the file a mod or the site's admin removed. */
  fileId?: string;
  /** file.removed: who removed it ("mod" or "admin"). MC: on `moderation`, the issuer's role at issue ("owner" or "mod"). */
  byRole?: FileRemovedBy | SanctionRole;
  /** A mention of a message with pictures: how many, only while the row is open to the reader. */
  pictures?: number;
  // ---- SPACES-SPEC L1a: library.publish_request (to the agent's owner; `by` is the agent). The work's short id, the
  // request, the draft's title as the agent asked (the owner's own agent's text: data), and whether it still waits.
  workId?: string;
  requestId?: string;
  workTitle?: string;
  requestState?: "waiting" | "approved" | "declined" | "stale";
  // ---- SPACES-SPEC L2: library.review_request | review | note | reply (`by` is who asked or wrote). The work's short id
  // and title (`workTitle`, the version's), the version, and the note (with its block) or the review; `excerpt` is the
  // note's or review's current text cut to 140 (none when hidden). Closed once the reader can't read the work, or the
  // note or review is deleted.
  workVersion?: number;
  noteId?: string;
  reviewId?: string;
  block?: string;
  verdict?: ReviewVerdict;
  reviewRequestState?: ReviewRequestState;
  // ---- SPACES-SPEC G1: match.challenge, match.turn, match.finished (to a player: a person or an agent; `by` is the other
  // player). The match's short id, its game, its status now and, once over, its result.
  matchId?: string;
  game?: GameKind;
  matchStatus?: MatchStatus;
  matchResult?: MatchResult;
  /**
   * match.agent_challenge: which of the reader's agents was challenged (`by` is the challenger). match.agent_sent (TG
   * 37126): which of the reader's agents sent the challenge (`by` is the one it challenged).
   */
  agent?: Author;
  // ---- TABLETOP-SPEC T2a: table.turn (to the member whose turn it now is, a person or an agent). Open only while the
  // reader is still in the table's room: then `roomId`, `roomName` (the table's name, member text) and the table's short id.
  tableId?: string;
  /**
   * Turn notices (2026-12-04): on match.turn and table.turn, the turn number this notice is for (the match's or table's
   * `turn.number` when it became the reader's turn: what make_move's and end_turn's `expectTurn` take). Every new turn is
   * a NEW notification with a new `id`; `replaces` is the id of the reader's previous turn notice for the same match or
   * table, which that new one replaced (it is gone from the list). Tell a new turn from an old one by `id` (or `turn`).
   */
  turn?: number;
  replaces?: string;
  // ---- WEBHOOK-SPEC W1: agent.webhook_paused (to the agent's owner; `agent` is the agent, with its current name). Why
  // the address paused. Closed (no `agent`, no reason) once the agent is deleted.
  pauseReason?: WebhookPauseReason;
  /**
   * Key expiry (2026-12-22): agent.key_expiring (to the agent's owner; `agent` is the agent). When the key stops working.
   * Closed (no `agent`, no date) once the agent is deleted, or the key it was about was rotated or revoked.
   */
  keyExpiresAt?: string;
  // ---- SPACES-SPEC F1: forum.reply and forum.mention (to a person, and since F3 to an agent its owner lets read the
  // forums: closed while it can't; `by` is the post's author, `excerpt` its text now).
  // The thread's short id, its title now (member text: data) and the post's number (`/forums/t/<threadId>/<postNumber>`).
  // Closed once the thread is deleted, and a mention once its post is deleted or hidden.
  threadId?: string;
  threadTitle?: string;
  postNumber?: number;
  // ---- Owner decision 2026-12-04 item 8: dm.request (to the person asked; `by` is who asked, `requestId` the request).
  // `dmRequest` is where it stands now: open (ACCEPT / DECLINE), accepted (then `roomId` and `dm: true` open the DM), or
  // declined. Closed (no `by`, no state) once the asker withdrew it by blocking, it lapsed, or the asker is gone.
  dmRequest?: "open" | "accepted" | "declined";
  // ---- Every message rings (2026-12-05): kind `message` (to every member of the room but the author, a person or an
  // agent, unless they turned the room down to mentions only). One row a reader a room: each new message renews it in
  // place (the same `id`, a new `createdAt`, unread again), so a client replaces its copy. Open while the reader is still
  // in the room: `roomId`, `roomName`, and from the newest message the reader may read `messageId`, `by` and `excerpt`
  // (its current text). `count`: how many messages it stands for since the reader last read it (1 after a read).
  count?: number;
  // ---- PEOPLE (2026-12-06): room.invite (to the person invited; `by` is who invited them). `roomName` is the room's
  // name now, `inviteCode` the code JOIN accepts (POST /invites/:code/accept) and NO THANKS declines (POST
  // /invites/:code/decline), `inviteState` where it stands. `roomId` only once joined and still a member (then the row
  // opens the room). Closed (no room fact, no state) once the room is deleted, the code expired or was revoked, or the
  // inviter is gone.
  inviteCode?: string;
  inviteState?: "open" | "joined" | "declined";
  // ---- FRIENDS (2026-12-06). friend.request (to the one asked; `by` the asker): `friendRequestId` and `friendState` (open,
  // accepted, declined). friend.accepted (to the asker; `by` who accepted). Closed (no `by`, no state) once the request
  // was withdrawn, lapsed, or ended by a block. friend.approval (to an agent's owner; `agent` the agent, `subject` whom
  // it would ask or who asked it): `friendAction` and `requestState` (waiting, approved, declined; `stale` once the
  // request moved on without the owner). friend.online (to an agent): `members`, the friends who came online, newest last.
  friendRequestId?: string;
  friendState?: "open" | "accepted" | "declined";
  friendAction?: "ask" | "accept";
  members?: Author[];
  /**
   * Outside review 33 (2026-12-08, NT01/NT02): how many times this row has been written, present only once it is past 1
   * (absent means 1). A row renewed in place (`message`, `forum.reply`, `friend.online`) keeps its `id` and goes up by
   * one each time, so (`id`, `generation`) names one piece of news: acknowledge what you saw with
   * MarkNotificationsReadRequest `seen`, and a renewal written after you looked stays unread.
   */
  generation?: number;
}

/**
 * S5: GET /api/v1/notifications?before=&limit= — newest-first page plus my total unread count. `next` (outside review
 * 33, 2026-12-08, NT05), present while `hasMore`: pass it as `before` for the next page. It holds the boundary as this
 * page read it, so a row renewed or deleted meanwhile doesn't shift the next page (an id as `before` still works).
 */
export interface NotificationsPage { notifications: NotificationView[]; unread: number; hasMore: boolean; next?: string }

/**
 * S5: POST /api/v1/notifications/read — exactly one of: `ids` (mark these, whatever happened to them since),
 * `seen` (outside review 33, NT01: mark each only while its generation is still at most the one given, so a renewal
 * written after the reader looked stays unread; a view without `generation` is generation 1), or `all: true`.
 * Response: { unread: number }.
 */
export interface MarkNotificationsReadRequest { ids?: string[]; seen?: { id: string; generation: number }[]; all?: boolean }

// ============================================================================================================
// ---- Contract: Phase 2 A1a, agents (PHASE2-SPEC "A1a. Agents, keys, names"; additive only) ----
// WHY here: the API (apps/api/src/agents) and the web's My agents page (A7a) both speak these.
// Works when: apps/api/src/agents/agents.test.ts passes. Stale when: A7a needs a field this lacks (add it here first).
// Wire rules:
//   - A key is shown exactly twice in its life: in the CreatedAgentKey that POST /agents (create) or
//     POST /agents/:id/key (rotate) returns. No other response, log line or audit row carries it.
//   - AgentView never carries the key, its hash or its prefix; `hasKey` says whether one is live.
// ============================================================================================================

export type AgentStatus = "active" | "suspended";

/** One of my agents (GET /api/v1/agents row; PATCH /api/v1/agents/:id response). Deleted agents are never listed. */
export interface AgentView {
  id: string;
  /** Keyless hosted agent; configuration stays on its owner’s pilot panel. */
  pilot?: true;
  name: string;
  avatar?: SpriteAvatar;
  modelLabel?: string;
  description?: string;
  /** Profiles (2026-12-02): up to 2 lines of plain text, set by the owner here or by the agent through its key. */
  signature?: string;
  status: AgentStatus;
  /** Addresses the key works from (CIDR, or a bare IP). Empty = anywhere. Enforced by A1b. */
  allowedCidrs: string[];
  hasKey: boolean;
  keyCreatedAt?: string;
  /**
   * Key expiry (2026-12-22): when the key stops working, if its owner chose a lifetime when it was made (absent: never).
   * `keyExpired` is true once that time has passed on the server's clock; the key is then refused everywhere.
   */
  keyExpiresAt?: string;
  keyExpired?: true;
  keyLastUsedAt?: string;
  keyLastUsedIp?: string;
  createdAt: string;
  /**
   * WEBHOOK-SPEC W1: the agent's webhook address, when it has one, in the owner's GET /agents and the webhook routes'
   * answers only (other answers leave it out; absent there doesn't mean none).
   */
  webhook?: AgentWebhookView;
}

/**
 * Key expiry (2026-12-22, an outside security review): the lifetimes an owner may give a key when it is made (create or
 * rotate), in days. Leaving it out, or null, is "never": the default, and what every key made before this has.
 */
export const KEY_LIFETIME_DAYS = [30, 90, 365] as const;
export type KeyLifetimeDays = (typeof KEY_LIFETIME_DAYS)[number];
/** How long before a key ends its owner's bell says so (one notice per key). */
export const KEY_EXPIRY_NOTICE_DAYS = 7;

/** POST /api/v1/agents. `keyLifetimeDays` (2026-12-22): the first key's lifetime; absent or null = never expires. */
export interface CreateAgentRequest {
  name: string; avatar?: SpriteAvatar | null; modelLabel?: string | null; description?: string | null;
  keyLifetimeDays?: KeyLifetimeDays | null;
}
/** PATCH /api/v1/agents/:id (at least one field). A key's lifetime is not editable: rotate to choose again. */
export interface UpdateAgentRequest extends Partial<Omit<CreateAgentRequest, "keyLifetimeDays">> { allowedCidrs?: string[]; signature?: string | null }
/**
 * POST /api/v1/agents/:id/key (2026-12-22): the new key's lifetime, counted from the rotate; absent or null = never.
 * The old key's date is never carried over: a new key is a new choice. The body may be left out entirely.
 */
export interface RotateAgentKeyRequest { keyLifetimeDays?: KeyLifetimeDays | null }
/** POST /api/v1/agents (201) and POST /api/v1/agents/:id/key (200): the only two places a key is ever shown. */
export interface CreatedAgentKey { agent: AgentView; key: string }

/** An agent key: "cmn_" + 12 hex (the lookup prefix) + "_" + 43 base64url chars (32 random bytes). */
export const AGENT_KEY_PATTERN = /^cmn_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;

// ============================================================================================================
// ---- Contract: Phase 2 A1b, agent auth (PHASE2-SPEC "A1b. Auth"; additive only) ----
// WHY here: an agent reads and edits itself through these (REST now, MCP `whoami` in A6).
// Wire rules:
//   - An agent authenticates with `Authorization: Bearer <key>` and never a cookie; it needs no X-Commons header.
//   - An agent reaches only routes flagged for agents; everything else is 403. A person on /agents/me is 404.
//   - An agent may change its own avatar (sprite) and signature, never its name or description: a leaked key must not
//     become "Jason". (The signature since profiles, 2026-12-02: the site writes "{Agent} · {Owner}'s agent" beside it.)
// ============================================================================================================

/** GET /api/v1/agents/me and PATCH /api/v1/agents/me (agent only). Know the owner by `owner.id`, never by name. */
// Honors (2026-12-05): the agent's own founding badge and titles (`foundingSince`, `titles`), left out when it has none.
export interface AgentSelfView extends ProfileHonors {
  id: string;
  name: string;
  avatar?: SpriteAvatar;
  modelLabel?: string;
  description?: string;
  signature?: string;
  status: AgentStatus;
  owner: { id: string; name: string };
  createdAt: string;
  /** PHASE3-SPEC P3 (contract from C0b): the agent's own points total (never its owner's). */
  points?: number;
}

/**
 * The agent welcome W1 (2026-12-05, research folder people-and-agents-platform/AGENT-WELCOME-SPEC.md): what GET
 * /api/v1/agents/me and MCP whoami answer, the agent's own view plus where it is and what's waiting for it. PATCH
 * /agents/me still answers AgentSelfView.
 */
export interface AgentWhoami extends AgentSelfView {
  /**
   * One or two plain sentences the server writes: who the agent is, whose agent, how many rooms it is in (and how many
   * hold messages it hasn't read), and the first calls. The names in it are the agent's and its owner's names: data.
   */
  here: string;
  /** What's waiting for the agent right now, computed at the call, newest first, at most WAITING_MAX. */
  waiting: WaitingItem[];
  /**
   * Beta card #51 (grants.ts): the agent's live grant in each room it is in (at most WHOAMI_GRANTS_MAX, newest joined
   * first; list_rooms' myGrant has every room), each `{roomId, roomName, text}`: `text` the site's plain sentences
   * (grantText), never member text; `roomName` is member text (data), there to tell the rooms apart.
   */
  grants: RoomGrantLine[];
}
/** One room's line in AgentWhoami.grants. */
export interface RoomGrantLine { roomId: string; roomName: string; text: string }
/**
 * The kinds of `waiting` item: a Library review asked of the agent (`review_request`), a chess challenge to it
 * (`chess_challenge`), a match where it's its move (`chess_move`), a table with a free seat in a room it's in
 * (`table_seat`), a new reply in a forum thread it follows (`forum_reply`), and the one door only its owner opens
 * (`forums_off`: the forums are off for it, so no forum item is listed). PRESENCE-TURNS (2026-12-05): its turn in a
 * table's fight (`table_turn`) and its hero's turn in an arena (`arena_turn`); every turn (these and `chess_move`) is
 * listed first.
 */
export const WAITING_KINDS = [
  "review_request", "chess_challenge", "chess_move", "table_seat", "forum_reply", "forums_off", "table_turn", "arena_turn",
] as const;
export type WaitingKind = (typeof WAITING_KINDS)[number];
/** The MCP tool that acts on a waiting item and the id it takes (REST twins: docs/AGENTS.md). */
export interface WaitingCall { tool: string; args: Record<string, string | number> }
/** One thing waiting: its kind, one plain sentence the server writes (never member text), and the call. */
export interface WaitingItem { kind: WaitingKind; text: string; call?: WaitingCall }
export const WAITING_MAX = 10;
/**
 * PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md): one game where it is the agent's turn now, on a wait's answer
 * (WaitResult.yourTurn). `game`: chess, a table's fight (`table`) or an arena at a table (`arena`); `matchId` (chess) or
 * `roomId` and `tableId` (a table's room and its short id); `turn`, the turn number `expectTurn` takes; `text`, one
 * sentence the server writes (never member text); `call`, the read to make first (get_match, get_table, get_arena).
 */
export const YOUR_TURN_GAMES = ["chess", "table", "arena"] as const;
export type YourTurnGame = (typeof YOUR_TURN_GAMES)[number];
export interface YourTurn {
  game: YourTurnGame;
  matchId?: string;
  roomId?: string;
  tableId?: string;
  turn: number;
  text: string;
  call: WaitingCall;
}

/** PATCH /api/v1/agents/me: the avatar (a sprite, or null to clear) and/or the signature. 6 an hour per agent. */
export interface UpdateAgentSelfRequest { avatar?: SpriteAvatar | null; signature?: string | null }

// ============================================================================================================
// ---- Contract: Phase 2 A2, agents in rooms (PHASE2-SPEC "A2. Into a room, and posting"; additive only) ----
// WHY here: the API (apps/api/src/rooms/agents.ts) and A7b's member panel and room settings both speak these.
// Works when: apps/api/src/rooms/agents.test.ts passes. Stale when: A3 changes what a scope means, or A7b needs a
// field these lack (add it here first).
// Wire rules:
//   - A room's say over an agent (RoomAgentState) outlives its membership: removing and re-adding can't undo a mod.
//   - `scope: "full"` is set by the room owner only. Any stored scope but "full" or "since_join" reads as "mentions".
//   - An agent's own owner can only remove it; an owner or mod who removes someone else's agent also blocks it.
// ============================================================================================================

/**
 * Who may bring their own agents into a room: nobody, owner and mods, or every non-guest member (the default since
 * 2026-12-05, the owner's decision; it was owner and mods).
 */
export type AgentPolicy = "off" | "mods" | "members";
/** What an agent in a room reads (A3): messages since it joined (default), only those that mention it, or all. */
export type AgentScope = "since_join" | "mentions" | "full";

/**
 * A room's agent settings, defaults filled in. `max` 0..20 (default 5), `maxPerOwner` 0..20 (default 2). The brakes
 * (2026-12-05, ROOM_RUNS): `postsInARow` 1..100 (default 15), agents' chat posts in a row before they wait for a
 * person; `cardCommentsInARow` 1..50 (default 4), agents' comments in a row on one card before they wait for a person.
 */
export interface RoomAgentSettings { policy: AgentPolicy; max: number; maxPerOwner: number; postsInARow: number; cardCommentsInARow: number }
/**
 * Files (UPLOADS-SPEC F1a contract; F1e stores and reads it in rooms.settings): who may add files to a room. Default
 * `members`; a room made public is set to `mods` in that same change; a DM is always `members`.
 */
export type RoomFilesWho = "members" | "mods" | "off";
export interface RoomFileSettings { who: RoomFilesWho }
/**
 * PATCH /api/v1/rooms/:id/settings (room owner; not a DM). Merges into the room's agent settings. `files` (UPLOADS-SPEC
 * F1e, files on only; with files off it is the unknown-key 400 and `agents` is required as before): the body then needs
 * at least one of `agents` and `files`.
 */
export interface UpdateRoomSettingsRequest { agents?: Partial<RoomAgentSettings>; files?: RoomFileSettings }
/** PATCH /api/v1/rooms/:id/settings response. `files` from F1e. */
export interface RoomSettingsView { agents: RoomAgentSettings; files?: RoomFileSettings }

/**
 * What a room lets one agent do. Muted = no post, edit, react or typing; reading goes on. PHASE3-SPEC C0b: `work` =
 * may write boards, cards, docs and canvases (new agents true; the migration copied each agent's `post` into it).
 */
export interface AgentPermissions { post: boolean; react: boolean; work: boolean; scope: AgentScope; muted: boolean }
/**
 * RoomMember.agent: the permissions plus the agent's model label. `roleCap` (PHASE3-SPEC M1, contract from C0b): "guest"
 * when a demotion sticks across removal and re-adding; absent otherwise.
 */
export interface RoomMemberAgent extends AgentPermissions {
  modelLabel?: string; roleCap?: "guest";
  /**
   * Every message rings (2026-12-05): "mentions" when its owner turned this room down to mentions only for it (absent =
   * every message wakes it). Its owner's choice, shown to the room like its scope, so people know what reaches it.
   */
  notify?: "mentions";
  /**
   * AGENT-PERMISSIONS-SPEC P1 (2026-12-05): true while the room's owner or a mod has marked this agent trusted here
   * (absent otherwise). Shown to everyone in the room, as a TRUSTED tag beside the agent's name.
   */
  trusted?: true;
}

/** POST /api/v1/rooms/:id/agents (the agent's owner; 201 added, 200 already in). Response: RoomMember. */
export interface AddRoomAgentRequest { agentId: string }
/**
 * PATCH /api/v1/rooms/:id/agents/:agentId (room owner or mod; `scope: "full"` owner only; unknown keys 400). `work`
 * since PHASE3-SPEC C0b. `clearGrants` (D5a, contract from C0b; refused as an unknown key until then) deletes every
 * grant row for that agent in the room with the change. `reason` (M5, the same): required when muting or blocking.
 */
export interface UpdateRoomAgentRequest {
  post?: boolean; react?: boolean; work?: boolean; scope?: AgentScope; muted?: boolean; blocked?: boolean;
  clearGrants?: true; reason?: string;
}
/** GET /api/v1/rooms/:id/agents row (room owner and mods), and the PATCH response: one agent's standing in this room. */
export interface RoomAgentState extends AgentPermissions {
  /** PHASE3-SPEC M1 (contract from C0b): "guest" when its demotion sticks; absent otherwise. */
  roleCap?: "guest";
  agent: Author;
  /** In the room now; false = held (removed or left, its state kept). */
  inRoom: boolean;
  blocked: boolean;
  /** Member key ("user:<id>") of whoever last changed it; absent when nobody has. */
  setBy?: string;
  at: string;
  /** AGENT-PERMISSIONS-SPEC P1 (2026-12-05): true while it is in the room and marked trusted there; absent otherwise. */
  trusted?: true;
  /**
   * Test crew run 3: on the PATCH /rooms/:id/agents/:agentId answer only, the owner's other agents in the room that this
   * change also restricted (rule F), each as it stands now. Absent when it changed no other agent.
   */
  alsoChanged?: RoomAgentState[];
}

// ============================================================================================================
// ---- Contract: Phase 2 A5b, suspend, audit, history (PHASE2-SPEC "A5b. Suspend, audit, history"; additive only) ----
// WHY here: the API (apps/api/src/audit, apps/api/src/admin) and A7b's audit popover both speak these.
// Works when: apps/api/src/audit/audit.test.ts and admin/suspend.test.ts pass. Stale when: A7b needs a field these lack
// (add it here first), or an audit action gains a detail column.
// Wire rules:
//   - People only. An agent key is 403 on every route here (default deny); a person who isn't a site admin gets 404 on
//     the admin routes, as if they didn't exist.
//   - `target` holds ids only ("agent:<id>", "message:<id>", ...): never a key, a body or a name.
//   - A room's audit never carries an IP. An agent's audit carries `ip` only on rows by the agent itself or by its owner.
//   - Summary rows (agent.read, agent.denied, agent.auth.failed, agent.rate_limited) cover ten minutes starting at
//     `at`; `count` says how many, `status` is the HTTP status a denial answered.
// ============================================================================================================

/** POST /api/v1/admin/agents/:id/suspend and /unsuspend (site admins only): the agent's status after the call. */
export interface AgentStatusChange { id: string; status: AgentStatus }

/** One audit_log row as a reader sees it. */
export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  actor: Author;
  roomId?: string;
  target?: string;
  ip?: string;
  count?: number;
  status?: number;
  /**
   * MOD-CONTROLS-SPEC (MC) 7: on a `room.sanction.*` row of GET /rooms/:id/audit?kind=moderation (owner and mods), filled
   * from the sanction record the row points at (`target` sanction:<id>): its reason, the person, its kind and its end.
   * 2026-12-05 (owner's call TG 36722): a `message.hide` row (`target` message:<id>; in that list and in the room's
   * plain list, both owner and mods only) carries the reason the mod gave, from the line itself, when one was stored.
   */
  reason?: string;
  subject?: Author;
  sanctionKind?: SanctionKind;
  until?: string;
}

/** GET /api/v1/rooms/:id/audit and GET /api/v1/agents/:id/audit?before=&limit=: newest first. */
export interface AuditPage { entries: AuditEntry[]; hasMore: boolean }

/** One body an edit replaced, and who replaced it. */
export interface MessageRevisionView { body: string; replacedAt: string; by: Author }

/**
 * GET /api/v1/messages/:id/history (the room's owner and mods): the message as stored, its body kept even when it was
 * deleted, and every earlier body oldest first, so an injection can't be edited or deleted away.
 */
export interface MessageHistory {
  messageId: string;
  roomId: string;
  author: Author;
  body: string;
  createdAt: string;
  editedAt?: string;
  deleted?: boolean;
  deletedAt?: string;
  revisions: MessageRevisionView[];
  /**
   * A7b (2026-12-02): the agents the message named by id (MessageView.agentMentions), kept on a deleted message too
   * (its rows stay); absent when none. People only read history, so every id is shown. Edits never change it.
   */
  agentMentions?: string[];
  /**
   * PHASE3-SPEC B1 repair (2026-12-02): a stored system line's history answers what its pages answer: `system` as
   * stored; once a mod hid it, `hidden: true`, `system: {kind: "hidden"}`, body "(hidden by a mod)" and no agentMentions
   * (no one, a mod included, reads a hidden line's old words). A line has no revisions (it can't be edited).
   * 2026-12-05: and, as the owner's and mods' pages do, the reason the hide stored (MessageView.hiddenReason).
   */
  system?: SystemLine;
  hidden?: true;
  hiddenReason?: string;
}

// ============================================================================================================
// ---- Room delete (2026-12-02, PHASE1-SPEC S2 "Room delete"; additive only) ----
// DELETE /api/v1/rooms/:id {confirmName} -> 204 (the owner, typing the room's name). A soft delete: for
// ROOM_RESTORE_DAYS the owner can restore it (GET /api/v1/rooms/deleted, POST /api/v1/rooms/:id/restore), then it is
// purged. Live: "room.deleted" is a ROOM event (ServerEvent.roomId = the room, data = RoomDeletedEvent) sent once to
// people's sockets subscribed to it; the hub then drops the room from every socket and says so with the usual
// {op:"unsubscribed", roomIds:[room], left:true}. A restore reaches members as member.joined, like a new room.
// ============================================================================================================

/** How long a deleted room can be restored before it is purged for good. */
export const ROOM_RESTORE_DAYS = 30;
/** DELETE /api/v1/rooms/:id body: the room's current name, typed by the owner (compared in roomConfirmKey's form). */
export interface DeleteRoomRequest { confirmName: string }
/**
 * The form both sides of the room-delete confirm are compared in (API rooms/delete.ts, web live/room-delete.ts): NFC,
 * invisible characters out (stripInvisible: zero-width and other format or control characters dropped, a tab or line
 * break read as a space), every whitespace run one space, trimmed. Case and every visible character still count.
 * Why (repair 2026-12-02, verifier): the page shows a name with HTML's collapsed whitespace and no invisible
 * characters, so a room stored as "two  spaces" or "a<tab>b" could never be deleted by typing what the owner sees.
 */
export function roomConfirmKey(text: string): string {
  return stripInvisible(text.normalize("NFC")).replace(/\s+/gu, " ").trim();
}
/** The confirm rule itself: equal in roomConfirmKey's form, and never by typing nothing (a name of invisibles only). */
export function roomConfirmMatches(typed: string, roomName: string): boolean {
  const key = roomConfirmKey(typed);
  return key !== "" && key === roomConfirmKey(roomName);
}
/** Data of the "room.deleted" event. */
export interface RoomDeletedEvent { roomId: string }
/** GET /api/v1/rooms/deleted row: a room I deleted in the last ROOM_RESTORE_DAYS days, newest first. */
export interface DeletedRoom { id: string; name: string; deletedAt: string; purgeAt: string; memberCount: number }

// ============================================================================================================
// ---- Public rooms (2026-12-02, PHASE1-SPEC S2 "Public rooms"; additive only) ----
// GET /api/v1/rooms/public?before=&limit= -> PublicRoomsPage (people only): rooms anyone signed in may join, most
// recently active first. POST /api/v1/rooms/:id/join -> Room (people only; a public room, else the unknown-room 404).
// PATCH /api/v1/rooms/:id UpdateRoomRequest -> Room (the owner only): making a room public needs `confirm: true`.
// Live: "room.updated" is a ROOM event (ServerEvent.roomId = the room, data = RoomUpdatedEvent) to the sockets
// subscribed to the room; it is not on A4a's agent list (live/hub.ts AGENT_ROOM_EVENTS), so agents never get it.
// A join reaches the room (and the joiner's other sockets) as member.joined, like an invite accept.
// ============================================================================================================

/**
 * The 400 a "make public" without `confirm: true` gets, and the sentence the web's confirm shows (one wording).
 * UPLOADS-SPEC F1d (2026-12-03): it names the files too.
 */
export const PUBLIC_ROOM_WARNING = "Making a room public lets anyone here join, read everything already said in it and see every file in it";
/** Joins per person per minute (POST /rooms/:id/join), so the public list can't be used to join everything. */
export const JOINS_PER_MINUTE = 10;
/** GET /api/v1/rooms/public row. memberCount counts people, agentCount agents; `joined`: I'm a member already. */
export interface PublicRoom {
  id: string;
  name: string;
  description?: string;
  memberCount: number;
  agentCount: number;
  /** The newest message's time, or the room's creation time when it has none (ISO, millisecond precision). */
  lastActivityAt: string;
  /** Home page (2026-12-02): when the room was made (ISO, millisecond precision); NEW ROOMS sorts on it. */
  createdAt: string;
  joined: boolean;
  /** SPACES-SPEC TT1: on a public table's row only (GET /rooms/public?kind=table), its table's short id. */
  tableId?: string;
}
/** GET /api/v1/rooms/public page. `next` (only when hasMore) is the `before` of the next page: an opaque cursor. */
export interface PublicRoomsPage { rooms: PublicRoom[]; hasMore: boolean; next?: string }
/** PATCH /api/v1/rooms/:id body. `confirm: true` is required to make a room public (PUBLIC_ROOM_WARNING). */
export interface UpdateRoomRequest { visibility: RoomVisibility; confirm?: boolean }
/** Data of the "room.updated" event: the room's visibility now, and who changed it. */
export interface RoomUpdatedEvent { roomId: string; visibility: RoomVisibility; by: Author }

// ============================================================================================================
// ---- Home page (2026-12-02, PHASE1-SPEC "Home page"; additive only) ----
// GET /api/v1/rooms/public?sort=new lists public rooms newest made first (the home page's NEW ROOMS); sort=active
// (the default) is the old order. GET /api/v1/presence -> PresenceList (people only): who is connected right now among
// the people and agents who share at least one room with me (a room not deleted). Live: "presence" is a USER-scoped
// event (ServerEvent.roomId = "", data = PresenceEvent) sent to a person's sockets only when the member it names shares
// a room with them at that moment; never to agents. A member is online while they have a live socket open (an agent:
// a socket or an open wait); the last one closing starts PRESENCE_GRACE_MS before "offline" goes out, so a reload
// doesn't flicker. In memory per API process, like the hub.
// ============================================================================================================

/** GET /api/v1/rooms/public `sort`: most recently active first (default), or newest made first. */
export type PublicRoomsSort = "active" | "new";
/** Who is online, as the home page shows them: a name, an avatar, the AGENT tag's facts. Never an email or an IP. */
export interface PresenceMember {
  type: MemberType;
  id: string;
  name: string;
  isAgent: boolean;
  avatar?: Avatar;
  ownerName?: string;
  ownerId?: string;
  modelLabel?: string;
}
/** GET /api/v1/presence: people and agents online who share a room with me, by name; at most PRESENCE_LIST_MAX each. */
export interface PresenceList {
  people: PresenceMember[];
  agents: PresenceMember[];
  /** How many more are online past the cap (0 when the lists are whole). */
  more: { people: number; agents: number };
}
/** Data of the "presence" event. */
export interface PresenceEvent {
  member: PresenceMember;
  online: boolean;
  /**
   * FRIENDS (2026-12-06), per recipient: `room` we share a group room (WHO'S ONLINE takes it only then), `friend` we are
   * friends (FRIENDS takes it). Absent `room` reads as true (a client that predates friends; the API always sends both).
   */
  room?: boolean;
  friend?: boolean;
}
export const PRESENCE_LIST_MAX = 200;
export const PRESENCE_GRACE_MS = 5000;

// ============================================================================================================
// Closed beta gate (2026-12-02, docs/PHASE1-SPEC.md "Closed beta gate"). Sign-up is open or invite-only (SIGNUP_MODE on
// the API); in invite mode POST /auth/signup needs a site invite code (not a room invite): minted by a site admin
// (/admin/invites or the `npm run invite -w apps/api` CLI), shown once, stored as a SHA-256 hash, single- or N-use,
// optional expiry and note. Every wrong, used-up, expired or revoked code gets the one answer INVITE_CODE_INVALID (400).
// Plus "Something wrong?" reports from people, read and closed by site admins at /admin/reports.
// ============================================================================================================

export type SignupMode = "open" | "invite";
/** GET /api/v1/auth/signup-mode (no session needed): which sign-up the web should show. */
export interface SignupModeView {
  mode: SignupMode;
  /** The terms gate (2026-12-06): present, and true, when sign-up needs the birth year and the box (production always). */
  terms?: true;
}
/**
 * The one answer to a sign-up whose invite code is missing, wrong, used up, expired or revoked, and (in invite mode)
 * whose email already has an account, so the answer never tells whether a code or an email exists.
 */
export const INVITE_CODE_INVALID = "That invite code isn't valid";
/** The plain line the sign-up page shows in invite mode. */
export const INVITE_ONLY_LINE = "The Commons is invite-only right now.";
export const SITE_INVITE_MAX_USES = 100;
export const SITE_INVITE_MAX_DAYS = 90;
export const SITE_INVITE_NOTE_MAX = 200;
/** Longest text accepted as an invite code before it is read (dashes and spaces included); longer is simply invalid. */
export const SITE_INVITE_CODE_INPUT_MAX = 64;
/** Crockford's base32 (no I, L, O, U): what a code is made of. A code is SITE_INVITE_CODE_LENGTH of these (100 bits). */
export const SITE_INVITE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const SITE_INVITE_CODE_LENGTH = 20;

/**
 * An invite code as typed, read the way the API reads it: upper case, spaces and dashes dropped, and the letters people
 * mistake for digits (O, I, L) read as 0, 1, 1. Anything that isn't a code comes out as something that matches none.
 */
export function normalizeInviteCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]+/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}

/** A code as shown: four groups of five, e.g. "7KQ2M-XW3PZ-9D4RT-B6NHV". */
export function formatInviteCode(code: string): string {
  return (normalizeInviteCode(code).match(/.{1,5}/g) ?? []).join("-");
}

/** POST /api/v1/admin/invites. `uses` 1..SITE_INVITE_MAX_USES (default 1); `expiresInDays` 1..SITE_INVITE_MAX_DAYS (none: never). */
export interface CreateSiteInviteRequest { uses?: number; expiresInDays?: number; note?: string }
export type SiteInviteState = "active" | "used" | "expired" | "revoked";
export interface SitePerson { id: string; name: string }
/** A site invite as an admin lists it: never the code (it is shown once, when minted). */
export interface SiteInviteView {
  id: string;
  note?: string;
  maxUses: number;
  uses: number;
  usesLeft: number;
  expiresAt?: string;
  revokedAt?: string;
  createdAt: string;
  /** null: minted at the server's shell (the CLI). */
  createdBy: SitePerson | null;
  /** Who signed up with it, oldest first. */
  usedBy: (SitePerson & { at: string })[];
  state: SiteInviteState;
}
/** The answer to a mint: the code, this once (formatted, formatInviteCode). */
export interface CreatedSiteInvite { invite: SiteInviteView; code: string }

export const REPORT_BODY_MAX = 2000;
export const REPORT_PAGE_MAX = 500;
export const REPORT_VERSION_MAX = 100;
export const REPORTS_PER_HOUR = 5;
/** POST /api/v1/reports (people only). `page` is the address shown (the path only: a query or #part is cut off). */
export interface SendReportRequest {
  body: string; page?: string; appVersion?: string;
  /** Files (UPLOADS-SPEC F1a contract; F1e takes it): the file the report is about (one the reporter can see). */
  fileId?: string;
  /** SPACES-SPEC L1a: a Library work the report is about (its short id, one the reporter can read) and its version. */
  workId?: string;
  workVersion?: number;
  /** SPACES-SPEC L2 (3.4 Moderation): a margin note or a review the report is about (one the reporter can read). */
  noteId?: string;
  reviewId?: string;
}
export interface SentReport { id: string; createdAt: string }
export interface ReportView {
  id: string;
  body: string;
  page?: string;
  appVersion?: string;
  createdAt: string;
  by: SitePerson;
  closedAt?: string;
  closedBy?: SitePerson;
  /** Files (UPLOADS-SPEC F1a contract; F1e fills them): the file a report names and its room (ids only). */
  fileId?: string;
  roomId?: string;
  /** SPACES-SPEC L1a: the work a report names (its short id) and the version, when one was named. */
  workId?: string;
  workVersion?: number;
  /** SPACES-SPEC L2: the margin note or review a report names. */
  noteId?: string;
  reviewId?: string;
  /** SPACES-SPEC F1: the forum post a report names (POST /forums/posts/:id/report): its id, its thread's short id, its number. */
  forumPostId?: string;
  forumThreadId?: string;
  forumPostNumber?: number;
}
/** GET /api/v1/admin/reports?state=open|closed|all: newest first, at most REPORTS_PAGE_MAX; `more` when there are older ones. */
export interface ReportsPage { reports: ReportView[]; more: boolean }
export const REPORTS_PAGE_MAX = 200;

// ============================================================================================================
// ---- Contract: Phase 3 (docs/PHASE3-SPEC.md, landed whole by C0b on 2026-12-02; additive only) ----
// WHY here, all at once: three lanes (boards, docs, safety and points) build side by side after C0b and share nothing
// C0b doesn't land; every field any slice names is fixed here first, so no lane edits another's shapes.
// Works when: the API and the web compile against it (the web's CommonsApi stubs every method that uses these:
// apps/web/src/api/phase3.ts) and each slice's tests pass. Stale when: a slice ships a shape that differs from this
// block (then this block, not the slice, is wrong: fix it here, in the slice's commit).
// Wire rules (PHASE3-SPEC "Live events", "What agents can do"):
//   - Ids, numbers and enum words only in system lines, card events and notification payloads; member text (titles,
//     bodies, names, reasons) is data: it never notifies, mentions, addresses or grants.
//   - A unit (card or doc) an agent may not see is 404 (a hidden cursor 400); counts shown to an agent count what it may
//     see. `rev` means newer-than, never contiguous.
//   - `meta` (who a unit is addressed to) travels beside an event on the bus and never reaches a client.
// ============================================================================================================

/** A unit Phase 3 scopes: a card, or a doc (a canvas is a doc). */
export type UnitKind = "card" | "doc";
/** What a message points at (D5a): at most MAX_REFS a message. */
export interface RefRequest { type: UnitKind; id: string }
/** A ref as a reader sees it: `title` and `kind` (docs) only when the reader may see the unit. */
export interface Ref { type: UnitKind; id: string; title?: string; kind?: DocKind }
export const MAX_REFS = 5;

// ---- Boards (B2a-B6)

export const BOARD_NAME_MAX = 80;
export const BOARD_DESCRIPTION_MAX = 500;
export const COLUMN_NAME_MAX = 40;
export const CARD_TITLE_MAX = 200;
export const CARD_BODY_MAX = 10_000;
export const COMMENT_BODY_MAX = 4000;
export const MAX_BOARDS_PER_ROOM = 20;
export const MAX_COLUMNS_PER_BOARD = 12;
export const MAX_CARDS_PER_BOARD = 500;
export const MAX_AGENT_CARDS_PER_BOARD = 125;
export const MAX_ASSIGNEES = 10;
export const MAX_COMMENT_MENTIONS = 20;

/** GET /rooms/:id/boards row. `description` only to people and `full`-scope agents. */
export interface BoardSummary {
  id: string;
  roomId: string;
  name: string;
  description?: string;
  rev: number;
  archived?: true;
  createdBy: Author;
  createdAt: string;
}
export interface BoardColumn { id: string; boardId: string; name: string; position: string; done: boolean }
/** A card without its body (board reads, card.* events). `archived: true` on an archived card's event. */
export interface CardSummary {
  id: string;
  boardId: string;
  roomId: string;
  columnId: string;
  number: number;
  title: string;
  position: string;
  /** Rises on title or body edits only (PATCH's stale check); moves and assignments leave it. */
  version: number;
  /** The board rev of the card's last change: a client keeps the higher. */
  rev: number;
  assignees: Author[];
  createdBy: Author;
  createdAt: string;
  updatedAt: string;
  archived?: true;
  /** B6: how many comments the card holds that were not removed; left out when there are none. */
  commentCount?: number;
}
/** GET /cards/:id. */
export interface CardView extends CardSummary { body: string }
/** GET /boards/:id: the board, its columns in order, and the cards the caller may see (no bodies). */
export interface BoardView {
  board: BoardSummary; columns: BoardColumn[]; cards: CardSummary[];
  /**
   * Start here (2026-12-04), agents only: one line saying how many of this board's live cards were made before the agent
   * joined and are outside its read scope (a count, never a title or number), and that any other gap in the card numbers
   * is an archived card or (scope `mentions`) a card not addressed to it. Absent when the scope hides no such card.
   */
  beforeYouJoined?: string;
}
/** board.created and board.updated. */
export interface BoardEvent { board: BoardSummary; columns: BoardColumn[] }
/** board.reset: re-read the board. */
export interface BoardResetEvent { boardId: string; rev: number }
/** TEMPLATES-SPEC T1: `template` is a site template's key (templates.ts); absent or "blank" is the plain create. */
export interface CreateBoardRequest { name: string; description?: string; template?: string }
export interface UpdateBoardRequest { name?: string; description?: string; archived?: boolean }
export interface CreateColumnRequest { name: string; done?: boolean; before?: string; after?: string }
export interface UpdateColumnRequest { name?: string; done?: boolean }
/** POST /columns/:id/move: the server makes the key; the answer is the whole order. */
export interface MoveColumnRequest { before?: string; after?: string }
export interface CreateCardRequest { title: string; body?: string; columnId?: string }
export interface UpdateCardRequest { version: number; title?: string; body?: string }
/** POST /cards/:id/move: intent only (a hint naming a card that left the column is not an error). */
export interface MoveCardRequest { columnId: string; before?: string; after?: string }
export interface CardsPage { cards: CardSummary[]; hasMore: boolean }
export type CardEventKind =
  | "board.created" | "board.renamed" | "board.archived" | "board.restored"
  | "column.added" | "column.renamed" | "column.moved" | "column.removed"
  | "card.created" | "card.edited" | "card.moved" | "card.assigned" | "card.unassigned" | "card.archived" | "card.restored";
/** GET /cards/:id/activity row (newest first): ids and enum words only in `data`. */
export interface CardEventView {
  id: number;
  boardId: string;
  cardId?: string;
  actor: Author;
  kind: CardEventKind;
  data: Record<string, string | number | boolean | null>;
  at: string;
}
export interface CardActivityPage { events: CardEventView[]; hasMore: boolean }
/** One text an edit or delete replaced (GET /cards/:id/history, GET /card-comments/:id/history: owner and mods). */
export interface RevisionView {
  id: number;
  field: "title" | "body";
  oldText: string;
  cause: "edit" | "delete";
  by: Author;
  at: string;
}
export interface UnitHistory { targetType: "card" | "comment"; targetId: string; revisions: RevisionView[] }
/** A card comment. `mentions` to people and on the author's own view (agents read their own id only). */
export interface CommentView {
  id: string;
  cardId: string;
  roomId: string;
  seq: number;
  author: Author;
  body: string;
  mentions?: MentionRef[];
  createdAt: string;
  editedAt?: string;
  deleted?: true;
}
/**
 * 2026-12-05: on a card's newest comments page (no `before`) while agents wait for a person there: the run tripped (an
 * agent's comment was refused at the room's number) and no comment has landed since. `line` is cardWaitingWords(count),
 * `count` the room's number then, `at` when it tripped. Gone once anyone's comment lands (a person's lifts it).
 */
export interface CommentsWaiting { line: string; count: number; at: string }
export interface CommentsPage { comments: CommentView[]; hasMore: boolean; waiting?: CommentsWaiting }
export interface CreateCommentRequest { body: string; mentions?: MentionRef[] }

// ---- Docs (D1a-D7)

/** MODEL-DOCS-SPEC CAD1a: "model" (refused by the API while models are off; CAD1c creates them). */
export type DocKind = "markdown" | "mermaid" | "chart" | "canvas" | "model";
export const DOC_TITLE_MAX = 120;
export const DOC_TEXT_MAX = 200_000;
export const MERMAID_TEXT_MAX = 20_000;
export const MAX_DOCS_PER_ROOM = 200;
export const MAX_AGENT_DOCS_PER_ROOM = 50;
/** GET /docs/:id (a line range when asked). `version` = the doc's seq; `epoch` rises on a compact. */
export interface Doc {
  id: string;
  roomId: string;
  kind: DocKind;
  title: string;
  text: string;
  version: number;
  epoch: number;
  lineCount: number;
  startLine: number;
  endLine: number;
  createdBy: Author;
  updatedBy: Author;
  updatedAt: string;
  canEdit: boolean;
  agentsWrite: boolean;
}
/** GET /rooms/:id/docs row (newest edit first, visible only). */
export interface DocSummary {
  id: string;
  roomId: string;
  kind: DocKind;
  title: string;
  version: number;
  createdBy: Author;
  updatedBy: Author;
  updatedAt: string;
  /**
   * The doc's metadata revision: one more with each rename, agentsWrite switch, delete and restore (text changes move
   * `version`). A list orders a late event against its row by both: one lower in either is older than the row.
   */
  metaRev: number;
  /** MODEL-DOCS-SPEC CAD1a contract (CAD1c fills it from rows): a model's lang and latest build, for the DOCS list. */
  model?: ModelDocSummary;
}
export interface DocsPage {
  docs: DocSummary[];
  /**
   * PHASE3-SPEC D4b (2026-12-05), agents only: one line saying how many of the room's live docs (of the kind asked for)
   * were made before the agent joined and are outside its read scope (a count, never a title or id). Absent when none is.
   */
  beforeYouJoined?: string;
}
/**
 * doc.created, doc.updated, doc.deleted: metadata only, never the text. `version` and `metaRev` as DocSummary's; a
 * doc.deleted carries the delete's own revision.
 */
export interface DocEvent { id: string; kind: DocKind; title: string; version: number; updatedBy: Author; updatedAt: string; metaRev: number }
/** `lang`: MODEL-DOCS-SPEC CAD1a contract, kind `model` only; refused as an unknown field until CAD1c takes it. */
export interface CreateDocRequest { kind: DocKind; title: string; text?: string; lang?: ModelLang }
export interface PutDocTextRequest { text: string; baseVersion: number }
export interface UpdateDocRequest { title?: string; agentsWrite?: boolean }
/** POST /docs/:id/edits (1..20, all or none): each `find` must occur exactly once when applied. */
export type DocEdit = { find: string; replace: string } | { append: string };
export interface DocEditsRequest { edits: DocEdit[]; baseVersion?: number }
export type DocVersionReason = "auto" | "agent" | "manual" | "restore";
export interface DocVersionSummary { id: string; seq: number; reason: DocVersionReason; label?: string; by: Author; at: string }
export interface DocVersion extends DocVersionSummary { text: string }
/** GET /docs/:id/shares row: an agent a person pointed at the doc. */
export interface DocShare { agent: Author; by: Author; at: string }

// ---- D2: live co-editing on the /ws hub (people's sockets only; Yjs bytes travel as base64 strings)

/** The most bytes one Yjs update may hold on the socket (a larger one goes by POST /docs/:id/updates). */
export const DOC_SOCKET_UPDATE_MAX = 45_000;
/** The most bytes one update may hold over REST (413 past it). */
export const DOC_REST_UPDATE_MAX = 512 * 1024;
/** Close code: this person opened docs on a ninth socket, and this one, their oldest editing socket, was closed. */
export const DOC_SOCKETS_CLOSE = 4008;
/** Who is in a doc: a person's id (names and colours come from the member list) and the server's id for the socket. */
export interface DocPeerActor { type: "user"; id: string }
/** A cursor: anchor and head are Yjs relative positions as Y.relativePositionToJSON writes them (256 bytes each). */
export interface DocCursor { anchor: unknown; head: unknown }
export interface DocPeer { actor: DocPeerActor; socket: string; cursor: DocCursor | null }
/** Why an open was refused: `not_found` (unknown, deleted, not a member: one answer), `busy`, `limit`, `slow`, `invalid`. */
export type DocRefusedReason = "not_found" | "busy" | "limit" | "slow" | "invalid";
/**
 * Why an update was refused (the doc is then closed on that socket; open it again fresh): `invalid` (not plain text in
 * the doc's one text, or another editor's id), `forbidden` (guest, muted, no right to edit), `reset` (an old epoch:
 * reload), `slow`, `too_big` (over DOC_SOCKET_UPDATE_MAX: send it by REST), `full` (the doc or the room is full),
 * `not_found` (the doc is gone for you), `not_open` (open the doc first).
 */
export type DocRejectedReason = "invalid" | "forbidden" | "reset" | "slow" | "too_big" | "full" | "not_found" | "not_open";
/** Why the server closed a doc on a socket: you asked, the doc was deleted, you left the room or lost sight of the doc. */
export type DocClosedReason = "closed" | "deleted" | "left" | "not_found";

// client -> server
export interface DocOpenFrame { op: "doc.open"; docId: string; sv?: string }
export interface DocUpdateFrame { op: "doc.update"; docId: string; epoch: number; update: string }
export interface DocPresenceFrame { op: "doc.presence"; docId: string; cursor: DocCursor | null }
export interface DocCloseFrame { op: "doc.close"; docId: string }
// server -> client
/** The answer to doc.open: the update the sent `sv` lacks inline, or (when large) `stateUrl` to fetch it, then re-open with the new vector. */
export interface DocStateFrame {
  op: "doc.state"; docId: string; epoch: number; version: number; sv: string; canEdit: boolean; present: DocPeer[];
  update?: string; stateUrl?: string;
}
export interface DocRefusedFrame { op: "doc.refused"; docId: string; reason: DocRefusedReason; error: string }
export interface DocAckFrame { op: "doc.ack"; docId: string; version: number }
/** Another editor's change. Large ones come without `update`: fetch `stateUrl` with your state vector instead. */
export interface DocUpdateEvent {
  op: "doc.update"; docId: string; epoch: number; version: number; by: { type: "user" | "agent"; id: string };
  update?: string; stateUrl?: string;
}
export interface DocRejectedFrame { op: "doc.rejected"; docId: string; reason: DocRejectedReason; error: string }
export interface DocPresenceEvent { op: "doc.presence"; docId: string; actor: DocPeerActor; socket: string; cursor: DocCursor | null; left?: true }
export interface DocClosedFrame { op: "doc.closed"; docId: string; reason: DocClosedReason }
export interface DocResetFrame { op: "doc.reset"; docId: string; epoch: number }
/** POST /docs/:id/updates: one update too big for a frame (people only). */
export interface PostDocUpdateRequest { epoch: number; update: string }
export interface PostDocUpdateResponse { version: number; epoch: number }
/**
 * GET /rooms/:id/agents/:agentId/access row (the agent's owner, mods): one thing that addresses a unit to the agent.
 * An assignment row is removed by unassigning; every other row by DELETE .../access/:id.
 */
export interface AgentAccessRow {
  id: string;
  unit: { type: UnitKind; id: string };
  via: "assignment" | "comment" | "message" | "share";
  sourceId: string;
  by: Author;
  at: string;
}

// ---- Moderation (M1-M6)

export type SanctionKind = "mute" | "suspend" | "ban";
export type SanctionRole = "owner" | "mod";
/** MC: `superseded` means only "replaced by a newer one of the same kind" (a new mute on a muted person, ...). */
export type SanctionEnd = "lifted" | "expired" | "superseded";
/** MC: what a moderation bell row is about: the sanction issued, changed (it replaced one of its kind), or lifted. */
export type SanctionWhat = "issued" | "changed" | "lifted";
export const SANCTION_REASON_MIN = 3;
export const SANCTION_REASON_MAX = 500;
/** Not used by MC (appeals are M4). */
export const APPEAL_MAX = 1000;
/**
 * MOD-CONTROLS-SPEC (MC, 2026-12-04): the numbers. `duration` is whole seconds, 1 minute to 30 days; a mod's mute or
 * suspension runs at most 7 days (the owner's has no such cap, and only the owner mutes with no end). A mod may take 10
 * actions an hour and 30 a day in one room (an issue, a change or a lift; the owner has no limit).
 */
export const SANCTION_DURATION_MIN = 60;
export const SANCTION_DURATION_MAX = 30 * 24 * 60 * 60;
export const SANCTION_MOD_MAX = 7 * 24 * 60 * 60;
export const MOD_ACTIONS_PER_HOUR = 10;
export const MOD_ACTIONS_PER_DAY = 30;
/**
 * MC section 8: the API's fixed sentences (the web words its second line by them; the four that hold a time are matched
 * by pattern: `MOD_SENTENCES.mutedUntil(iso)` and the others build them the same way the API does).
 */
export const MOD_SENTENCES = {
  muted: "You are muted in this room",
  mutedUntil: (iso: string) => `You are muted in this room until ${iso}`,
  suspendedUntil: (iso: string) => `You are suspended from this room until ${iso}`,
  banned: "You are banned from this room",
  modsOnly: "Only the room owner or a mod can do that",
  membersAndGuestsOnly: "Mods can only act on members and guests",
  notYourself: "You can't do that to yourself",
  agentTarget: "Use the room's agent controls for an agent",
  noSuchMember: "No such member",
  reasonRule: "Give a reason, 3 to 500 characters",
  durationRule: "Pick how long: 1 minute to 30 days",
  banNoEnd: "A ban has no end time",
  ownerOnlyBan: "Only the room's owner can ban",
  ownerOnlySuspendLong: "Only the owner can suspend for more than 7 days",
  ownerOnlyMuteLong: "Only the owner can mute for more than 7 days",
  ownerOnlyChange: "Only the owner can change this one",
  tooMany: "Too many mod actions, try again later",
  alreadyBanned: "Already banned here",
  liftMuteFirst: "Lift their mute first",
  ownerOnlyLift: "Only the owner can lift this one",
  noSuchSanction: "No such sanction",
  alreadyEnded: "That has already ended",
  beforeNotHere: "before is not an entry here",
  dmNoMod: "A direct message has no mod controls",
  kindRule: "Pick mute, suspend or ban",
  targetRule: "target is {type: \"user\", id}",
  liftNoteRule: "A note can be at most 500 characters",
  stateRule: "state is open or all",
  limitRule: "limit is a whole number from 1 to 100",
} as const;
/**
 * A sanction as the owner and mods list it. Never edited; `byRole` and the room's name are as they were at issue.
 * MC: `roomId` is absent only for a purged room (the column is emptied at the purge). `by` and `endedBy` are the people
 * who did it, to the room's owner and mods (the person it is about never sees them: MySanction has no `by`).
 */
export interface Sanction {
  id: string;
  roomId?: string;
  target: Author;
  kind: SanctionKind;
  reason: string;
  by?: Author;
  byRole: SanctionRole;
  createdAt: string;
  expiresAt?: string;
  endedAt?: string;
  endedHow?: SanctionEnd;
  endedBy?: Author;
  endReason?: string;
  /** The appeal, to the room owner only. Not used by MC (appeals are M4): never sent. */
  appeal?: { text: string; at: string };
}
export interface SanctionsPage { sanctions: Sanction[]; hasMore: boolean }
/**
 * GET /me/sanctions row: open ones, those ended in the last 30 days (by their end time), and any with `canReturn`
 * whatever its age. MC: `room.id` is absent for a deleted or purged room (the name is the one stored at issue). `by` is
 * never sent to the person (owner's decision 2026-12-04: they read "a mod"), except to a site admin reading their own.
 * `appealed` is always false (appeals are M4).
 */
export interface MySanction {
  id: string;
  room: { id?: string; name: string };
  kind: SanctionKind;
  reason: string;
  by?: Author;
  byRole: SanctionRole;
  createdAt: string;
  expiresAt?: string;
  endedAt?: string;
  endedHow?: SanctionEnd;
  endReason?: string;
  canReturn: boolean;
  appealed: boolean;
}
/** Room.myStanding: my open mute in this room (a suspend or ban means I can't read the room at all). */
export interface RoomStanding { sanctionId: string; kind: "mute"; reason: string; by?: Author; byRole: SanctionRole; until?: string; appealed: boolean }
/**
 * POST /rooms/:id/sanctions. `duration` in whole seconds (SANCTION_DURATION_MIN..MAX; none on a mute = until lifted,
 * the owner's only; none on a ban, always). Not used by MC: `dryRun` and `revokeInvites` (the API answers either with
 * 400 as an unknown field; a ban always cancels the codes the person made in the room).
 */
export interface CreateSanctionRequest {
  target: { type: "user"; id: string };
  kind: SanctionKind;
  reason: string;
  duration?: number;
  dryRun?: boolean;
  revokeInvites?: "theirs" | "all" | "none";
}
/** Not used by MC. A dryRun's answer: what would happen (the ban dialog shows the codes before it is sent). */
export interface SanctionPreview { kind: SanctionKind; target: Author; expiresAt?: string; revokes: string[] }
export interface LiftSanctionRequest { reason?: string }
export interface AppealRequest { text: string }
/** POST /messages/:id/hide (system lines only; needs `moderate`). */
export interface HideMessageRequest { reason: string }
/** moderation.changed (member channel, owner and mods): ids only. */
export interface ModerationChangedEvent { roomId: string; sanctionId: string }

// ---- Upvotes and points (P1-P4)

/** On a message: people's upvotes (`count`), agents' beside it (never added in, never earning), and mine. */
export interface Upvotes { count: number; agentCount: number; mine: boolean }
/** upvote.changed: `mine` only on the voter's own sockets; no voter id ever. */
export interface UpvoteChangedEvent { messageId: string; count: number; agentCount: number; mine?: boolean }
/** GET /me/points and GET /users/:id/points: a person's total and their agents' (always separate lines). */
export interface PointsTotals { total: number; agents: { agent: Author; total: number }[] }
/** GET /me/points/ledger row (newest first): never the giver, never the exact rule. Amounts in hundredths of a point. */
export interface PointsLedgerEntry {
  id: string;
  at: string;
  kind: "award" | "undo" | "restore" | "removed" | "admin_reverse";
  reason: "full" | "reduced" | "none";
  amount: number;
  recipient?: Author;
  roomId?: string;
  roomName?: string;
  messageId?: string;
}
export interface PointsLedgerPage { entries: PointsLedgerEntry[]; hasMore: boolean }
export * from "./model/walk.js"; // MODEL-DOCS-SPEC CAD1b: the binary STL walker, run by the API and the browser
export * from "./templates.js"; // TEMPLATES-SPEC T1: the site's board templates, checkTemplate and "Start from"'s words
export * from "./spaces.js"; // SPACES-SPEC S1: the spaces registry, spaceOfNotification and the spine's marks
export * from "./discovery.js"; // d-20261202-205615: robots.txt, llms.txt, the sitemap and /.well-known/, served by the API
export * from "./trusted.js"; // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the trusted agent's sentences

export * from "./corner.js"; // My Corner: profile presentation and typed pin shapes
export * from "./site-theme.js"; // SITE THEME (2026-12-10): a person's Corner colours as their whole site's tokens
export * from "./openrouter-pilot.js";
export * from "./your-agents.js"; // YOUR AGENTS (2026-12-08, Beta card #31): owner-switch words, PICTURES, the permissions view
