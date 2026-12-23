// The web app's one door to the API. Typed functions match docs/PHASE1-SPEC.md (S1-S5).
// WHY a single interface with two implementations: the real API is being built in parallel, so the
// UI could run against mock.ts before it landed. Since outside review 2026-12-02 (M23) the mock is opt-in: VITE_MOCK=1
// (npm run dev, vitest, `vite build --mode mock`) runs it; anything else is HTTP, and the build carries no mock code.
// Rules every real request follows: credentials "include" (session cookie), and every mutating
// request sends `X-Commons: 1` (the spec's CSRF guard).
// A7a (2026-12-02): the My agents calls (list, create, edit, rotate, revoke, delete) and the /mcp probe.
// A7b (2026-12-02): agents in rooms (settings, add, permissions, remove, the held list), the room's audit and a
// message's history, for the member panel, the room settings and the edited marker.
// Room delete (2026-12-02): deleteRoom, listDeletedRooms, restoreRoom; the hub's room.deleted reaches handlers like any
// room event, and its {op:"unsubscribed", left:true} after it makes the room not live (the R4 path).
// Public rooms (2026-12-02): listPublicRooms, joinRoom, setRoomVisibility; room.updated reaches handlers like any room event.
// Home page (2026-12-02): listPublicRooms' sort, getPresence, and onPresence (the socket's user-scoped "presence" events).
// Closed beta gate (2026-12-02): signupMode, the site admin's invites and reports, sendReport (client.beta.test.ts).
// Phase 3 C0b (2026-12-02): CommonsApi extends api/phase3.ts Phase3Api, every Phase 3 method a stub that rejects with
// NotBuiltError until its slice lands (api/phase3.test.ts); LiveSocket.onOp(prefix, fn) hands op frames other than
// the subscribe acks (D2's doc.*, K1a's canvas.*, {op:"error"}) to listeners by prefix (api/live-socket.ops.test.ts).
// Files (UPLOADS-SPEC F1a, 2026-12-03): CommonsApi extends api/files.ts FilesApi, every file method a stub that rejects
// with FilesNotBuiltError (fileUrl and adminFileUrl throw it) until F1f builds them (api/files.test.ts).
// Models (MODEL-DOCS-SPEC CAD1a, 2026-12-03): CommonsApi extends api/models.ts ModelsApi, every model method a stub that
// rejects with ModelsNotBuiltError (modelFileUrl throws it) until CAD1d builds them (api/models-stubs.test.ts).
// CAD1d (2026-12-03): the CAD1c calls are real (api/models-http.ts); CAD2's claim stays a stub.
// D3 (2026-12-03): the doc calls (D1b's routes and D2's large-change and state routes), sendOp for doc frames, and
// onSocketClose so the doc page can tell close 4008 (docs opened on a ninth connection) from a plain drop.
// SPACES-SPEC L1b (2026-12-04): CommonsApi extends api/library.ts LibraryApi (the L1a routes; mock: api/mock-library.ts).
// SPACES-SPEC G2 (2026-12-04): CommonsApi extends api/games.ts GamesApi (G1's routes; mock: api/mock-games.ts).
// WEBHOOK-SPEC W2 (2026-12-04): CommonsApi extends api/webhooks.ts WebhooksApi (W1's five owner routes; mock:
// api/mock-webhooks.ts).
// Start here (2026-12-04): updateRoomAbout (the owner's and mods' description and welcome) and markWelcomeSeen.
// SPACES-SPEC F2 (2026-12-04): CommonsApi extends api/forums.ts ForumsApi (F1's routes; mock: api/mock-forums.ts).
// Decisions 7 and 8 (2026-12-04, TG 37223): CommonsApi extends api/blocks.ts BlocksApi (mock: api/mock-blocks.ts); openDm
// may answer DmRequested; request() keeps a 429's retryAfter in the error's extra (the people's write limits, item 9).
// Decision 11 (2026-12-04): CommonsApi extends api/account.ts AccountApi (CHANGE PASSWORD, SIGN OUT EVERYWHERE, a site
// admin's reset code and the reset with it; mock: api/mock-account.ts).
// Closed-beta checklist d-20261203-052254 item 1 (2026-12-05): CommonsApi extends api/admin-agents.ts AdminAgentsApi (the
// site admin's list of agents, SUSPEND and UNSUSPEND; mock: api/mock-admin-agents.ts).
// The first-time tour (2026-12-05): CommonsApi extends api/tours.ts ToursApi (PATCH and DELETE /me/tours; mock:
// api/mock-tours.ts).
// Ticket d-20261205-082529 (2026-12-05): CommonsApi extends api/operations.ts OperationsApi (OPERATIONS, the operator
// grant, the signed-out page-load count; mock: api/mock-operations.ts).
// POLLS (2026-12-05): CommonsApi extends api/polls.ts PollsApi (a room's polls, a vote, a close; mock: api/mock-polls.ts).
import type {
  AgentView,
  AuditPage,
  MessageHistory,
  RoomAgentSettings,
  RoomAgentState,
  RoomSettingsView,
  UpdateRoomAgentRequest,
  CreateAgentRequest,
  CreatedAgentKey,
  RotateAgentKeyRequest,
  UpdateAgentRequest,
  CreateInviteRequest,
  CreateRoomRequest,
  DeletedRoom,
  Invite,
  PublicRoomsPage,
  InvitePreview,
  LoginRequest,
  MarkNotificationsReadRequest,
  Me,
  MePatch,
  MessagePage,
  MessageView,
  NotificationsPage,
  PostMessageRequest,
  Reaction,
  Room,
  RoomMember,
  RoomSummary,
  RoomVisibility,
  UpdateRoomAboutRequest,
  ServerEvent,
  SignupRequest,
  PresenceEvent,
  PresenceList,
  PublicRoomsSort,
  CreateSiteInviteRequest,
  CreatedSiteInvite,
  ReportView,
  ReportsPage,
  SendReportRequest,
  SentReport,
  SignupModeView,
  SiteInviteView,
  PersonProfile,
  AgentProfile,
  SiteNumbers,
  CreateTableRequest,
  RoomKind,
  TableView,
  DmRequested,
  RoomNotify,
} from "@commons/shared";
import { API_VERSION, SUBSCRIBE_MAX_ROOMS } from "@commons/shared";
import { ApiRequestError, SERVER_AWAY, TIMED_OUT, UNREADABLE } from "./errors";
import { mockApi } from "./mock";
import type { CreateOpenRouterAgent, OpenRouterAuthorization, OpenRouterPilotView, StartOpenRouterPilot } from "@commons/shared";
import type { CornerHelperSetting, CornerImageView, CornerLayout, CornerLookSummary, CornerView, UploadView } from "@commons/shared";
import type { AgentPermissionsView, AgentPicturesView, RoomRole } from "@commons/shared"; // YOUR AGENTS (2026-12-08)
import type { AgentSeesPictures, AgentSeesPicturesView } from "@commons/shared"; // SEES PICTURES (2026-12-10)
import { mcpAnswered } from "../pages/agents-state";
import { phase3NotBuilt, type Phase3Api } from "./phase3";
import { modelsNotBuilt, type ModelsApi } from "./models";
import { filesNotBuilt, type FilesApi } from "./files";
import { httpFiles } from "./files-http";
import { httpModels } from "./models-http";
import { httpLibrary, type LibraryApi } from "./library"; // SPACES-SPEC L1b
import { httpGames, type GamesApi } from "./games"; // SPACES-SPEC G2
import { httpWebhooks, type WebhooksApi } from "./webhooks"; // WEBHOOK-SPEC W2
import { httpOAuth, type OAuthApi } from "./oauth"; // MCP OAuth (2026-12-17)
import { httpForums, type ForumsApi } from "./forums"; // SPACES-SPEC F2
import { httpBlocks, type BlocksApi } from "./blocks"; // decisions 7 and 8 (2026-12-04)
import { httpFriends, type FriendsApi } from "./friends"; // FRIENDS (2026-12-06)
import { httpPeople, type PeopleApi } from "./people"; // PEOPLE (2026-12-06): the directory and INVITE TO A ROOM
import { fetchDownload, httpAccount, type AccountApi } from "./account"; // decision 11 (2026-12-04)
import { httpAdminAgents, type AdminAgentsApi } from "./admin-agents"; // d-20261203-052254 item 1 (2026-12-05)
import { httpTours, type ToursApi } from "./tours"; // the first-time tour (2026-12-05)
import { httpArena, type ArenaApi } from "./arena"; // HEX-ARENA-SPEC (2026-12-05)
import { httpOperations, type OperationsApi } from "./operations"; // d-20261205-082529 (2026-12-05): OPERATIONS
import { httpHonors, type HonorsApi } from "./honors"; // honors (2026-12-05): the founding badge and titles
import { httpPolls, type PollsApi } from "./polls"; // POLLS (2026-12-05)
import { httpGlossary, type GlossaryApi } from "./glossary"; // GLOSSARY (2026-12-06)

export const API_BASE = `/api/${API_VERSION}`;

/** Close code the API's hub uses for "your session ended" (logout or expiry); mirrors apps/api live/hub.ts. */
export const SESSION_ENDED_CLOSE = 4001;
/**
 * The hub's "not now" closes (apps/api/src/live/hub.ts: PERSON_LIMIT_CLOSE 4429 = this person has too many sockets or
 * sent too many frames; HUB_FULL_CLOSE 1013 = the whole process is at its socket cap). The session is fine; the client
 * waits longer before dialling again. Kept in step with hub.ts by hand: the web does not import the API.
 */
export const LIVE_REFUSED_CLOSES: readonly number[] = [4429, 1013];
export const REFUSED_RETRY_MS = 5_000;
export const REFUSED_RETRY_MAX_MS = 60_000;
/**
 * Outside review 2026-12-02, M25: every LiveSocket wait before dialling or asking again is its step plus up to this
 * share of it, at random (0 to 30% more), so the tabs an API restart dropped all at once don't all dial back in the
 * same millisecond. A step is never shortened, so "not before N ms" still holds.
 */
export const LIVE_JITTER_SHARE = 0.3;

export { ApiRequestError };
// M26's three sentences live in errors.ts since review card #9 (a words module reads them without the client).
export { SERVER_AWAY, TIMED_OUT, UNREADABLE };

/** Live events the UI cares about. `notification.created` is S5's user-channel event. */
export type LiveEvent = ServerEvent<unknown> | { event: "notification.created"; roomId: string; data: unknown; at: string };
export type LiveHandler = (ev: LiveEvent) => void;

/** An op frame from the hub (anything with a string `op` other than the subscribe acks). */
export type OpFrame = { op: string } & Record<string, unknown>;

export interface CommonsApi extends Phase3Api, FilesApi, ModelsApi, LibraryApi, GamesApi, WebhooksApi, OAuthApi, ForumsApi, BlocksApi, FriendsApi, AccountApi, AdminAgentsApi, ToursApi, ArenaApi, OperationsApi, HonorsApi, PollsApi, GlossaryApi, PeopleApi {
  readonly isMock: boolean;
  // S1 accounts
  signup(req: SignupRequest): Promise<Me>;
  login(req: LoginRequest): Promise<Me>;
  logout(): Promise<void>;
  me(): Promise<Me>;
  updateMe(patch: MePatch): Promise<Me>;
  // S2 rooms
  /** SPACES-SPEC TT1 (2.3): `kind` lists one kind (WORK asks `workspace`, TABLETOP `table`); without it, both. */
  listRooms(kind?: RoomKind): Promise<RoomSummary[]>;
  /** SPACES-SPEC TT1: POST /tables (a table room and its table, one transaction), GET /tables/:tid, GET /rooms/:id/table. */
  createTable(req: CreateTableRequest): Promise<TableView>;
  getTable(tid: string): Promise<TableView>;
  getRoomTable(roomId: string): Promise<TableView>;
  getRoom(roomId: string): Promise<Room>;
  createRoom(req: CreateRoomRequest): Promise<Room>;
  listMembers(roomId: string): Promise<RoomMember[]>;
  leaveRoom(roomId: string): Promise<void>;
  createInvite(roomId: string, req?: CreateInviteRequest): Promise<Invite>;
  previewInvite(code: string): Promise<InvitePreview>;
  acceptInvite(code: string): Promise<Room>;
  /**
   * Room delete (PHASE1-SPEC S2, 2026-12-02): the owner, typing the room's name (204). Restorable for ROOM_RESTORE_DAYS
   * from the profile's deleted list; restoreRoom answers the Room as it was.
   */
  deleteRoom(roomId: string, confirmName: string): Promise<void>;
  listDeletedRooms(): Promise<DeletedRoom[]>;
  restoreRoom(roomId: string): Promise<Room>;
  /**
   * Public rooms (PHASE1-SPEC S2, 2026-12-02): the rooms anyone signed in may join (`before` = the last page's `next`),
   * joining one without a code (200 Room, already a member too), and the owner's switch (`confirm` must be true to make
   * a room public; the API answers 400 with PUBLIC_ROOM_WARNING otherwise).
   */
  listPublicRooms(opts?: { before?: string; limit?: number; sort?: PublicRoomsSort; kind?: RoomKind }): Promise<PublicRoomsPage>;
  joinRoom(roomId: string): Promise<Room>;
  setRoomVisibility(roomId: string, visibility: RoomVisibility, confirm?: boolean): Promise<Room>;
  /**
   * Start here (2026-12-04): PATCH /rooms/:id/about, the owner and mods set the room's description and welcome ("" or
   * null clears; a field left out stays); answers the Room (its `welcomeText` is the welcome as set).
   */
  updateRoomAbout(roomId: string, req: UpdateRoomAboutRequest): Promise<Room>;
  /** Start here: POST /rooms/:id/welcome/seen, once the room page has drawn the welcome (204; never shown again). */
  markWelcomeSeen(roomId: string): Promise<void>;
  // S3 chat
  listMessages(roomId: string, opts?: { before?: string; limit?: number }): Promise<MessagePage>;
  /** PHASE2-SPEC "A3 mentions by id": `req.mentions` ids are the only way to mention an agent (the composer sends picks). */
  postMessage(roomId: string, req: PostMessageRequest): Promise<MessageView>;
  editMessage(messageId: string, body: string): Promise<MessageView>;
  deleteMessage(messageId: string): Promise<void>;
  /**
   * TABLETOP-SPEC T1b: POST /rooms/:id/rolls {dice}. The server rolls and answers the `dice.rolled` line (201); a bad roll
   * is 400 with the shared parser's sentence (packages/shared/src/dice.ts). Nothing here sends a number.
   */
  rollDice(roomId: string, dice: string): Promise<MessageView>;
  addReaction(messageId: string, emoji: string): Promise<Reaction[]>;
  removeReaction(messageId: string, emoji: string): Promise<Reaction[]>;
  markRead(roomId: string, messageId: string): Promise<void>;
  // S4 DMs (request body is OpenDmRequest; the Room comes back with dm: true and dmWith set). Decision 8 (2026-12-04):
  // someone I share only a public room with gets a request instead (202 DmRequested; isDmRequested tells them apart).
  openDm(userId: string): Promise<Room | DmRequested>;
  // S5 notifications
  listNotifications(opts?: { before?: string; limit?: number }): Promise<NotificationsPage>;
  markNotificationsRead(req: MarkNotificationsReadRequest): Promise<{ unread: number }>;
  // Phase 2 A7a: my agents (PHASE2-SPEC A1a routes). A key comes back ONLY from createAgent and rotateAgentKey; the
  // caller shows it once and keeps it nowhere else (pages/agents-state.ts ShownKey). 403/409 carry the API's sentence.
  listAgents(): Promise<AgentView[]>;
  createAgent(req: CreateAgentRequest): Promise<CreatedAgentKey>;
  updateAgent(agentId: string, patch: UpdateAgentRequest): Promise<AgentView>;
  /** Key expiry (2026-12-22): `req` carries the new key's lifetime; left out, the key never expires. */
  rotateAgentKey(agentId: string, req?: RotateAgentKeyRequest): Promise<CreatedAgentKey>;
  revokeAgentKey(agentId: string): Promise<AgentView>;
  deleteAgent(agentId: string): Promise<void>;
  /** Whether the MCP endpoint (A6) answers yet: GET /mcp is anything but 404 or the web app's own HTML. */
  mcpAvailable(): Promise<boolean>;
  // Phase 2 A7b: agents in rooms (PHASE2-SPEC A2 and A5b routes). Every refusal carries the API's sentence.
  /** PATCH /rooms/:id/settings {agents} (the room owner). Policy `off` removes every agent in the room. */
  updateRoomSettings(roomId: string, agents: Partial<RoomAgentSettings>): Promise<RoomSettingsView>;
  /** GET /rooms/:id/agents (owner and mods): every agent the room has a say over, in the room first, then held. */
  listRoomAgents(roomId: string): Promise<RoomAgentState[]>;
  /** POST /rooms/:id/agents (the agent's owner): 201 added, 200 already in; the RoomMember either way. */
  addRoomAgent(roomId: string, agentId: string): Promise<RoomMember>;
  /** PATCH /rooms/:id/agents/:agentId (owner or mod; `full` the owner only). */
  updateRoomAgent(roomId: string, agentId: string, patch: UpdateRoomAgentRequest): Promise<RoomAgentState>;
  /** DELETE /rooms/:id/agents/:agentId: its owner removes; an owner or mod removing someone else's agent blocks it. */
  removeRoomAgent(roomId: string, agentId: string): Promise<void>;
  /**
   * Every message rings (2026-12-05): PUT /rooms/:id/notify, what rings MY bell in this room ("all", the default, or
   * "mentions"); answers the Room (its `myNotify`). Never in a DM (409).
   */
  setRoomNotify(roomId: string, notify: RoomNotify): Promise<Room>;
  /** PUT /rooms/:id/agents/:agentId/notify, the agent's owner only: what wakes MY agent here; answers its RoomMember. */
  setAgentRoomNotify(roomId: string, agentId: string, notify: RoomNotify): Promise<RoomMember>;
  /**
   * AGENT-PERMISSIONS-SPEC P1 (2026-12-05): PUT (trusted: true) or DELETE (false) /rooms/:id/agents/:agentId/trusted, the
   * room's owner or a mod: mark an agent here trusted, or take it away. Answers its RoomMember (`agent.trusted`).
   */
  setAgentTrusted(roomId: string, agentId: string, trusted: boolean): Promise<RoomMember>;
  /**
   * YOUR AGENTS (2026-12-08, decision b): PATCH /rooms/:id/members/:type/:memberId {role}, the room's owner or a mod
   * (an agent: member or guest only). Answers the member's RoomMember.
   */
  setMemberRole(roomId: string, type: "user" | "agent", memberId: string, role: RoomRole): Promise<RoomMember>;
  /** YOUR AGENTS (2026-12-08): GET /agents/:id/permissions, its owner only: every switch, room standing and site limit. */
  getAgentPermissions(agentId: string): Promise<AgentPermissionsView>;
  /** YOUR AGENTS (2026-12-08, decision c): GET|PUT /agents/:id/pictures, the owner's PICTURES switch. */
  getAgentPictures(agentId: string): Promise<AgentPicturesView>;
  setAgentPictures(agentId: string, pictures: boolean): Promise<AgentPicturesView>;
  /** SEES PICTURES (2026-12-10): GET|PUT /agents/:id/sees-pictures, the owner's ceiling (off, downscaled, full). */
  getAgentSeesPictures(agentId: string): Promise<AgentSeesPicturesView>;
  setAgentSeesPictures(agentId: string, seesPictures: AgentSeesPictures): Promise<AgentSeesPicturesView>;
  /** GET /rooms/:id/audit?before=&limit= (owner and mods): newest first, never an IP. */
  roomAudit(roomId: string, opts?: { before?: string; limit?: number }): Promise<AuditPage>;
  /** GET /messages/:id/history (the room's owner and mods): earlier bodies, and a deleted message's kept body. */
  messageHistory(messageId: string): Promise<MessageHistory>;
  // live (websocket /ws)
  subscribe(roomIds: string[], onEvent: LiveHandler): () => void;
  /** Runs after the socket dropped and came back: events sent meanwhile are lost, so re-read what matters. */
  onReconnect(fn: () => void): () => void;
  /**
   * Runs with the rooms a subscribe ack refused for good (not under `retry`) that something still wants: rooms I'm no
   * longer in, or that were deleted while this tab didn't hear it (room delete repair, 2026-12-02). HomePage re-reads
   * its list on it.
   */
  onRefused(fn: (roomIds: string[]) => void): () => void;
  /**
   * True while the socket is open AND the server has acknowledged this room's subscription on it ({op:"subscribed"}):
   * from then on every event for the room reaches me, in order, until the socket closes. The open room's catch-up
   * keys on this, not on "the socket opened" (live/room-feed.ts).
   */
  isLiveFor(roomId: string): boolean;
  /** Runs whenever isLiveFor may have changed for some room (a subscription acknowledged, the socket closed). */
  onLiveChange(fn: () => void): () => void;
  /**
   * Runs when my session may have ended: once when the server closed the socket with 4001 (the socket then stays down
   * until resumeLive), and each time DIAL_CHECK_AFTER dials in a row failed before opening (a 401 on the upgrade looks
   * exactly like that from a browser; the socket keeps retrying meanwhile). The app re-checks GET /me (api/session.ts).
   */
  onSessionEnded(fn: () => void): () => void;
  /** After a session-ended close, when GET /me says I'm still signed in: reconnect (and re-sync, like a drop). */
  resumeLive(): void;
  sendTyping(roomId: string): void;
  /**
   * PHASE3-SPEC C0b: op frames from the hub whose `op` starts with `prefix` ("doc.", "canvas.", "error"), in arrival
   * order, from the current socket only. The subscribe acks keep their own path. Returns the unsubscribe function.
   */
  onOp(prefix: string, fn: (frame: OpFrame) => void): () => void;
  /**
   * PHASE3-SPEC D3: send one op frame (doc.open, doc.update, doc.presence, doc.close) on the app's socket. False when the
   * socket isn't open: the frame is dropped, never queued (the doc page opens again with its state vector when live).
   */
  sendOp(frame: OpFrame): boolean;
  /**
   * D3: runs with the close code each time the app's socket closes without the app asking (before onLiveChange hears
   * it), so the doc page can tell DOC_SOCKETS_CLOSE (4008: docs opened on a ninth connection) from a plain drop.
   */
  onSocketClose(fn: (code: number) => void): () => void;
  /** Home page (PHASE1-SPEC "Home page"): who is online among the people and agents who share a room with me. */
  getPresence(): Promise<PresenceList>;
  /** Home page: the socket's "presence" events (a member who shares a room with me came online or went offline). */
  onPresence(fn: (ev: PresenceEvent) => void): () => void;
  // Closed beta gate (PHASE1-SPEC "Closed beta gate", 2026-12-02). Refusals carry the API's sentence.
  /** GET /auth/signup-mode (no session): "open" or "invite"; the sign-up page shows the code field in invite mode. */
  signupMode(): Promise<SignupModeView>;
  /**
   * The terms gate (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md): POST /me/terms, an existing member's one-time box (the
   * version is TERMS_VERSION). Answers my Me, without termsNeeded.
   */
  acceptTerms(version: string): Promise<Me>;
  /**
   * DELETE MY ACCOUNT (2026-12-06): POST /me/delete {confirm: "DELETE"} (204). Everything of mine is erased and every
   * session of mine ends, this one too. No admin can undo it.
   */
  deleteAccount(confirm: string): Promise<void>;
  /** Site admins only (anyone else: 404). A minted code comes back ONCE; the page shows it and keeps it nowhere else. */
  listSiteInvites(): Promise<SiteInviteView[]>;
  createSiteInvite(req: CreateSiteInviteRequest): Promise<CreatedSiteInvite>;
  revokeSiteInvite(inviteId: string): Promise<SiteInviteView>;
  /** "Something wrong?": people only, REPORTS_PER_HOUR an hour. */
  sendReport(req: SendReportRequest): Promise<SentReport>;
  listReports(state?: "open" | "closed" | "all"): Promise<ReportsPage>;
  closeReport(reportId: string): Promise<ReportView>;
  /** Profiles (2026-12-02): a person's and an agent's page; 404 for an unknown id and a page I may not open alike. */
  getPersonProfile(userId: string): Promise<PersonProfile>;
  getOpenRouterPilot(): Promise<OpenRouterPilotView>;
  startOpenRouterPilot(input: StartOpenRouterPilot): Promise<OpenRouterAuthorization>;
  createOpenRouterAgent(input: CreateOpenRouterAgent): Promise<AgentView>;
  disconnectOpenRouter(): Promise<void>;
  getCorner(userId: string): Promise<CornerView>;
  getCornerImages(): Promise<{ images: CornerImageView[] }>;
  startCornerUpload(size: number): Promise<UploadView>;
  registerCornerImage(id: string): Promise<CornerImageView>;
  getCornerLooks(): Promise<{ looks: CornerLookSummary[] }>;
  openCornerLook(version: number): Promise<CornerView>;
  previewCorner(layout: CornerLayout): Promise<CornerView>;
  getCornerHelpers(): Promise<{ agents: CornerHelperSetting[] }>;
  setCornerHelper(agentId: string, enabled: boolean): Promise<{ agentId: string; enabled: boolean }>;
  dismissCornerProposal(agentId: string, proposalId: string): Promise<{ agentId: string; dismissed: boolean }>;
  saveCorner(baseVersion: number, layout: CornerLayout, proposalId?: string): Promise<CornerView>;
  getAgentProfile(agentId: string): Promise<AgentProfile>;
  /** Site numbers (2026-12-02): GET /admin/numbers, counts only; site admins (anyone else: 404). */
  siteNumbers(): Promise<SiteNumbers>;
}

// ---------------------------------------------------------------- HTTP implementation

/**
 * Outside review 2026-12-02, M26: how long one API request may take before the web gives up on it (the API cuts any
 * request at 30 s itself: apps/api core/edge.ts REQUEST_TIMEOUT_MS). Without it a dropped connection left the boot,
 * a session check or a form waiting for ever.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

/** M26: the error for a failed answer whose body isn't the API's JSON (a proxy's HTML page; over HTTP/2 no status text). */
function notJsonError(status: number): ApiRequestError {
  const words = status === 502 || status === 503 || status === 504 ? SERVER_AWAY : UNREADABLE;
  return new ApiRequestError(status, words, words);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET" && method !== "HEAD") headers["X-Commons"] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // M26: an AbortController on a plain timer (not AbortSignal.timeout), so the tests' fake timers drive it too.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetch(API_BASE + path, {
        method,
        headers,
        credentials: "include",
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      });
    } catch (e) {
      if (ctl.signal.aborted) throw new ApiRequestError(0, TIMED_OUT, TIMED_OUT);
      throw e; // a network error, as before (a TypeError: callers treat it as "no answer, try again")
    }
    const text = await res.text().catch((e: unknown) => {
      if (ctl.signal.aborted) throw new ApiRequestError(0, TIMED_OUT, TIMED_OUT);
      throw e;
    });
    if (!res.ok) {
      let j: { error?: unknown; message?: unknown } | null | undefined;
      try { j = text ? JSON.parse(text) : undefined; } catch { j = undefined; }
      // A body that isn't the API's { error }: a proxy's page. Its status text, when there is one, says nothing a person
      // can act on, and over HTTP/2 there is none (the literal "error" used to be shown).
      if (typeof j?.error !== "string") throw notJsonError(res.status);
      // Decision 9 (2026-12-04): a 429's retryAfter rides along, so "Slow down" can say how long (slowDownWords).
      const retryAfter = (j as { retryAfter?: unknown }).retryAfter;
      throw new ApiRequestError(res.status, j.error, typeof j.message === "string" ? j.message : undefined,
        typeof retryAfter === "number" ? { retryAfter } : {});
    }
    if (res.status === 204 || !text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw notJsonError(res.status); // M26: a 200 that isn't JSON (the web app's own page): a sentence, not a SyntaxError
    }
  } finally {
    clearTimeout(timer);
  }
}

const enc = encodeURIComponent;
/** "?a=1&b=x" from the keys that are set (MOD-CONTROLS-SPEC's list), or "" when none is. */
function query(q: Record<string, string | number | undefined>): string {
  const parts = Object.entries(q).flatMap(([k, v]) => (v === undefined ? [] : [`${enc(k)}=${enc(String(v))}`]));
  return parts.length ? `?${parts.join("&")}` : "";
}

/** A state vector as base64 for GET /docs/:id/state?sv= (D3). */
function svText(sv: Uint8Array): string {
  let s = "";
  for (let i = 0; i < sv.length; i++) s += String.fromCharCode(sv[i]);
  return btoa(s);
}

/** R5: after this many dials in a row that never opened, LiveSocket asks the app to re-check GET /me. */
export const DIAL_CHECK_AFTER = 3;
/** R2: waits before asking again for rooms the hub answered with `retry` (busy, query failed); the last one repeats. */
export const SUBSCRIBE_RETRY_DELAYS = [1000, 2000, 4000, 8000, 15_000, 30_000];

/** Ids in frames of at most SUBSCRIBE_MAX_ROOMS (the hub takes no more per subscribe; R3, bug 4). */
function chunks(ids: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += SUBSCRIBE_MAX_ROOMS) out.push(ids.slice(i, i + SUBSCRIBE_MAX_ROOMS));
  return out;
}

/**
 * One shared websocket for the whole app; reconnects with backoff and re-subscribes. After a drop it also tells
 * onReconnect listeners (the room list and the bell re-read what they missed). It tracks which rooms the server has
 * acknowledged on the current socket (isLiveFor) and tells onLiveChange listeners when that may have changed, so the
 * open room knows exactly when its events are flowing again (review round 3: "the socket opened" is not enough, the
 * hub subscribes asynchronously and a page read before that could miss a message). A close with code 4001
 * (the server ended the session: logout in any tab, or expiry) is not retried: onSessionEnded listeners run once
 * and the socket stays down until resume() (auth re-checked /me and I'm still in) or every handler is gone (signed
 * out; the next sign-in connects fresh). Exported for live-socket.test.ts.
 * Test crew run 2 (2026-12-02): subscribes and unsubscribes go out in chunks of SUBSCRIBE_MAX_ROOMS (a person in 201
 * rooms got nothing live: the hub refused the one big frame, R3 / bug 4); rooms an answer lists under `retry` are asked
 * for again with backoff (R2); a close or a message from a socket that is no longer the current one is ignored (R1: a
 * late 4001 from the socket closed when the last handler left used to end the NEW socket's session and forget it);
 * DIAL_CHECK_AFTER failed dials in a row ask the app to re-check /me (R5: a session ended while the socket was down
 * gives a 401 on the upgrade, which a browser reports only as close 1006); and the hub's unasked
 * {op:"unsubscribed", left} / {op:"subscribed", auto} make a room stop / start being live (R4: a leave and rejoin
 * through the API used to leave the room "live" across messages it never got, so an unseen one was marked read).
 */
export class LiveSocket {
  private ws?: WebSocket;
  private handlers = new Set<{ rooms: Set<string>; fn: LiveHandler }>();
  private reconnectListeners = new Set<() => void>();
  private refusedListeners = new Set<(roomIds: string[]) => void>();
  private liveListeners = new Set<() => void>();
  /** Rooms the server acknowledged ({op:"subscribed"}) on the current socket. */
  private confirmed = new Set<string>();
  /**
   * Subscribes sent for a room on the current socket and not yet acknowledged. A room becomes live only when this
   * reaches zero: an ack still on the wire from an EARLIER subscribe must not confirm a room that was unsubscribed
   * and re-subscribed since (HomePage does exactly that on every room click), or events posted while the hub works
   * through the unsubscribe and the re-subscribe would be missed with nothing asking again (verifier, round 4).
   */
  private pending = new Map<string, number>();
  private sessionEndedListeners = new Set<() => void>();
  /** The server ended this socket's session (close 4001): no retries, no new socket until resume() or a fresh start. */
  private ended = false;
  private retry = 0;
  /** Closes in a row that were the hub refusing this socket over a cap (LIVE_REFUSED_CLOSES); not reset by an open. */
  private refusals = 0;
  private closedByUs = false;
  /** The socket closed without us asking: the next open is a reconnect, with a gap in the event stream. */
  private dropped = false;
  /** R5: dials in a row that closed before they opened. */
  private failedDials = 0;
  /** R2: rooms the hub asked us to subscribe again later, on the current socket; one timer for all of them. */
  private retryRooms = new Set<string>();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryTries = 0;
  /**
   * Outside review 2026-12-02, M25: the one pending redial. It was a bare setTimeout nobody kept, so each failed dial
   * (and each room click while offline, which dials at once) started another chain of redials; now a new dial or a new
   * wait cancels the old one, and the last handler leaving or the page going away cancels it.
   */
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private readonly random: () => number;

  /** `random` (tests pin it): where in LIVE_JITTER_SHARE each wait lands. */
  constructor(opts: { random?: () => number } = {}) {
    this.random = opts.random ?? Math.random;
  }

  /** M25: `ms` plus 0 to LIVE_JITTER_SHARE of it. */
  private jittered(ms: number): number {
    return ms + Math.floor(ms * LIVE_JITTER_SHARE * this.random());
  }

  private cancelRedial() {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }

  /** M25: a frame on `ws`, or false when the socket refused it (closing, or anything else a browser throws). */
  private sendOn(ws: WebSocket, frame: unknown): boolean {
    try {
      ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private stopRetries() {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retryRooms.clear();
    this.retryTries = 0;
  }

  /** R2: ask again for `ids` after the next backoff step (if still wanted, unanswered by nothing newer, not live). */
  private scheduleRetry(ws: WebSocket, ids: string[]) {
    ids.forEach((id) => this.retryRooms.add(id));
    if (this.retryTimer || !this.retryRooms.size) return;
    const delay = this.jittered(SUBSCRIBE_RETRY_DELAYS[Math.min(this.retryTries++, SUBSCRIBE_RETRY_DELAYS.length - 1)]);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
      const wanted = new Set(this.wanted());
      const again = [...this.retryRooms].filter((id) => wanted.has(id) && !this.pending.has(id) && !this.confirmed.has(id));
      this.retryRooms.clear();
      this.sendSubscribe(ws, again);
    }, delay);
  }

  private tellSessionEnded() {
    this.sessionEndedListeners.forEach((fn) => {
      try { fn(); } catch { /* one listener must not stop the others */ }
    });
  }

  private tellLive() {
    this.liveListeners.forEach((fn) => {
      try { fn(); } catch { /* one listener must not stop the others */ }
    });
  }

  private wanted(): string[] {
    const all = new Set<string>();
    this.handlers.forEach((h) => h.rooms.forEach((r) => all.add(r)));
    return [...all];
  }

  private sendSubscribe(ws: WebSocket, roomIds: string[]) {
    for (const part of chunks(roomIds)) {
      // M25: counted as waiting only when the frame went out (a refused send leaves nothing to wait for; the socket's
      // close follows and the next open subscribes everything again).
      if (this.sendOn(ws, { op: "subscribe", roomIds: part })) part.forEach((r) => this.pending.set(r, (this.pending.get(r) ?? 0) + 1));
    }
  }

  private sendUnsubscribe(ws: WebSocket, roomIds: string[]) {
    for (const part of chunks(roomIds)) this.sendOn(ws, { op: "unsubscribe", roomIds: part });
  }

  private connect() {
    // Ended: the cookie is dead until the app re-checks /me (resume) or everyone unsubscribes (sign-out). Hidden: the
    // page went away (pageHidden) and dials again only if it comes back (pageShown).
    if (this.ended || this.hidden || this.handlers.size === 0) return;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    this.cancelRedial(); // M25: this dial replaces any redial still waiting (one chain, never one per failed dial)
    // Replacing a socket that is closing or closed but whose close event hasn't run (the hub or a proxy closed it, and
    // a new subscriber came first): R1 makes that late close a no-op, so the gap is counted here, and the new socket's
    // open runs the reconnect listeners (room list reload, bell re-read). Review of run 2, finding 7. A socket we
    // closed ourselves is forgotten at once (this.ws cleared), so it never gets here.
    if (this.ws && !this.closedByUs) this.dropped = true;
    this.pending.clear();
    this.stopRetries();
    if (this.confirmed.size) {
      // A new socket: nothing is acknowledged on it yet (the old one may have closed without telling us).
      this.confirmed.clear();
      this.tellLive();
    }
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    this.closedByUs = false;
    let opened = false;
    ws.onopen = () => {
      if (this.ws !== ws) return; // R1: not the current socket any more
      opened = true;
      this.retry = 0;
      this.failedDials = 0;
      this.sendSubscribe(ws, this.wanted());
      if (this.dropped) {
        this.dropped = false;
        this.reconnectListeners.forEach((fn) => {
          try { fn(); } catch { /* one listener must not stop the others */ }
        });
      }
    };
    ws.onmessage = (m) => {
      if (this.ws !== ws) return; // R1: a socket we already left behind; the current one carries what matters
      let ev: LiveEvent;
      try { ev = JSON.parse(String(m.data)); } catch { return; }
      // Home page: presence is user-scoped (roomId ""), for its own listeners only; no room handler hears it.
      if (ev.event === "presence") { this.presenceListeners.forEach((fn) => { try { fn(ev.data as PresenceEvent); } catch { /* one listener must not stop the others */ } }); return; }
      const op = (ev as { op?: unknown }).op;
      if (typeof op === "string" && op !== "subscribed" && op !== "unsubscribed") {
        // PHASE3-SPEC C0b: every other op frame goes to the onOp listeners for a prefix it starts with.
        this.tellOp(ev as unknown as OpFrame);
        return;
      }
      if (op !== undefined) {
        // Hub acks. "subscribed" = from here on this socket carries every event of those rooms, in order.
        const ids = (ev as { roomIds?: unknown }).roomIds;
        if (op === "unsubscribed" && (ev as { left?: unknown }).left === true && Array.isArray(ids)) {
          // R4: I left the room (any tab, the API): the hub dropped it from this socket. Not live until it says again.
          let changed = false;
          ids.forEach((id) => { if (typeof id === "string" && this.confirmed.delete(id)) changed = true; });
          if (changed) this.tellLive();
          return;
        }
        if (op === "subscribed" && (ev as { auto?: unknown }).auto === true && Array.isArray(ids)) {
          // R4: my own member.joined subscribed this socket (no subscribe of ours asked). Live now, unless a subscribe
          // of ours is still unanswered: its answer says what the socket holds and counts it off as usual.
          const wanted = new Set(this.wanted());
          let changed = false;
          ids.forEach((id) => {
            if (typeof id === "string" && wanted.has(id) && !this.pending.has(id) && !this.confirmed.has(id)) {
              this.confirmed.add(id);
              changed = true;
            }
          });
          if (changed) this.tellLive();
          return;
        }
        if (op === "subscribed" && Array.isArray(ids)) {
          // One ack answers one subscribe: count it off for every room it names, accepted or refused.
          const refused = (ev as { refused?: unknown }).refused;
          const settle = (id: unknown) => {
            if (typeof id !== "string") return;
            const left = (this.pending.get(id) ?? 1) - 1;
            if (left > 0) this.pending.set(id, left); else this.pending.delete(id);
          };
          ids.forEach(settle);
          if (Array.isArray(refused)) refused.forEach(settle);
          // Live only when no newer subscribe for the room is still unanswered, and someone still wants it.
          const wanted = new Set(this.wanted());
          ids.forEach((id) => {
            if (typeof id === "string" && !this.pending.has(id) && wanted.has(id)) this.confirmed.add(id);
          });
          // R2: refused for a passing reason (the hub was busy, its membership query failed, too many in one frame):
          // ask again later. Refused rooms not in `retry` are rooms I'm not in: asking again won't help.
          const retry = (ev as { retry?: unknown }).retry;
          const again = Array.isArray(retry) ? retry.filter((id): id is string => typeof id === "string" && wanted.has(id)) : [];
          if (again.length) this.scheduleRetry(ws, again);
          else if (!this.retryRooms.size && !this.retryTimer) this.retryTries = 0;
          // Room delete repair (2026-12-02): refused for good (not under retry) and still wanted: the room is gone for
          // me (deleted, or I was removed) and this tab may not have heard it. onRefused listeners re-read.
          const retrying = new Set(again);
          const gone = Array.isArray(refused)
            ? refused.filter((id): id is string => typeof id === "string" && wanted.has(id) && !retrying.has(id))
            : [];
          if (gone.length) {
            this.refusedListeners.forEach((fn) => {
              try { fn(gone); } catch { /* one listener must not stop the others */ }
            });
          }
          this.tellLive();
        }
        return;
      }
      // S4: the server subscribes this socket to a room I was just added to (a new DM) and says so with member.joined.
      // Nobody here asked for that room yet, so every handler hears ANY event for it (HomePage reloads the list;
      // others check roomId and ignore it). Repair: not only member.joined, so a first message that lands before
      // HomePage re-subscribes isn't dropped (its unread would be lost).
      const newRoom = ev.event !== "notification.created" && !!ev.roomId && !this.wanted().includes(ev.roomId);
      // Member-channel events (no room) reach every handler: a notification, and (TG 37158) a match made public or
      // private, which the GAMES lists and the match page re-read on.
      // FRIENDS (2026-12-06): friend.updated too (home's FRIENDS reads its list again).
      const anyRoom = ev.event === "notification.created" || ev.event === "match.visibility" || ev.event === "friend.updated";
      this.handlers.forEach((h) => {
        if (anyRoom || newRoom || h.rooms.has(ev.roomId)) h.fn(ev);
      });
    };
    ws.onclose = (e) => {
      // R1: the close of a socket that is no longer the current one (we closed it when the last handler left, and a
      // new one opened since) says nothing about the current socket or the session: a late 4001 here used to set
      // `ended` and forget the live new socket.
      if (this.ws !== ws) return;
      // D3: the close code first (4008 must reach the doc page before it hears the room stop being live).
      if (!this.closedByUs) this.closeListeners.forEach((fn) => { try { fn(e?.code ?? 1006); } catch { /* one listener must not stop the others */ } });
      this.pending.clear();
      this.stopRetries();
      if (this.confirmed.size) {
        this.confirmed.clear();
        this.tellLive();
      }
      if (this.closedByUs || this.handlers.size === 0) return;
      this.dropped = true;
      this.ws = undefined; // M25: a closed socket is let go (connect, isLiveFor and send all read "no socket")
      if (e?.code === SESSION_ENDED_CLOSE) {
        // Logout (any tab) or an expired session: retrying would only get 401s. Stop, and let the app decide.
        this.ended = true;
        this.ws = undefined;
        this.tellSessionEnded();
        return;
      }
      // R5: a dial that never opened. A session that ended while the socket was down gets 401 on the upgrade, which
      // the browser reports as a plain 1006: every DIAL_CHECK_AFTER such dials, the app re-checks /me (a 401 there
      // signs out as a 4001 would); the socket keeps retrying meanwhile.
      if (!opened && ++this.failedDials % DIAL_CHECK_AFTER === 0) this.tellSessionEnded();
      // Outside review 2026-12-02, H3 follow-up: the hub refuses a socket over a cap by letting it OPEN and then closing
      // it with one of LIVE_REFUSED_CLOSES. Open resets `retry`, so the usual backoff would redial every 500 ms for as
      // long as the cap holds (a 13th tab, or anyone while the hub is full). Refusals keep their own count, which an
      // open does not reset: REFUSED_RETRY_MS, doubling, up to REFUSED_RETRY_MAX_MS. Any other close clears it.
      const refused = LIVE_REFUSED_CLOSES.includes(e?.code);
      this.refusals = refused ? this.refusals + 1 : 0;
      const delay = refused
        ? Math.min(REFUSED_RETRY_MAX_MS, REFUSED_RETRY_MS * 2 ** (this.refusals - 1))
        : Math.min(30_000, 500 * 2 ** this.retry++);
      // M25: kept (one pending redial at a time) and spread (LIVE_JITTER_SHARE).
      this.cancelRedial();
      this.reconnectTimer = setTimeout(() => { this.reconnectTimer = undefined; this.connect(); }, this.jittered(delay));
    };
  }

  add(roomIds: string[], fn: LiveHandler): () => void {
    const entry = { rooms: new Set(roomIds), fn };
    this.handlers.add(entry);
    this.connect();
    if (this.ws?.readyState === WebSocket.OPEN) this.sendSubscribe(this.ws, roomIds);
    return () => {
      this.handlers.delete(entry);
      const still = new Set(this.wanted());
      const drop = roomIds.filter((r) => !still.has(r));
      if (drop.length && this.ws?.readyState === WebSocket.OPEN) this.sendUnsubscribe(this.ws, drop);
      let unconfirmed = false;
      drop.forEach((r) => { if (this.confirmed.delete(r)) unconfirmed = true; });
      if (unconfirmed) this.tellLive();
      if (this.handlers.size === 0) {
        this.closedByUs = true;
        this.ws?.close();
        this.ws = undefined;
        this.confirmed.clear();
        this.pending.clear();
        this.stopRetries();
        this.cancelRedial(); // M25: nobody wants live any more, so no redial either
        this.failedDials = 0;
        // Everyone unsubscribed (signed out, or nothing on screen needs live): the next subscriber starts fresh.
        this.ended = false;
        this.dropped = false;
      }
    };
  }

  onReconnect(fn: () => void): () => void {
    this.reconnectListeners.add(fn);
    return () => { this.reconnectListeners.delete(fn); };
  }

  onRefused(fn: (roomIds: string[]) => void): () => void {
    this.refusedListeners.add(fn);
    return () => { this.refusedListeners.delete(fn); };
  }

  isLiveFor(roomId: string): boolean {
    return this.ws?.readyState === WebSocket.OPEN && this.confirmed.has(roomId);
  }

  onLiveChange(fn: () => void): () => void {
    this.liveListeners.add(fn);
    return () => { this.liveListeners.delete(fn); };
  }

  onSessionEnded(fn: () => void): () => void {
    this.sessionEndedListeners.add(fn);
    return () => { this.sessionEndedListeners.delete(fn); };
  }

  resume() {
    if (!this.ended) return;
    this.ended = false;
    this.retry = 0;
    this.connect();
  }

  send(obj: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    return this.sendOn(this.ws, obj); // M25: a send the browser refuses is false, never a throw into the caller
  }

  /** D3: hear the close code of each socket that closed without us asking. */
  private closeListeners = new Set<(code: number) => void>();
  onSocketClose(fn: (code: number) => void): () => void {
    this.closeListeners.add(fn);
    return () => { this.closeListeners.delete(fn); };
  }

  /** WHO'S ONLINE repair (2026-12-02): the page is going away (pagehide). */
  private hidden = false;

  /**
   * The page is going away (pagehide: another address, the tab closing, or the back/forward cache). Say goodbye now so
   * the hub counts this tab gone at once. This is the fix that matters for a tab sent elsewhere: Chrome kept such a page
   * in its back/forward cache with the socket open, and its network layer kept answering the hub's pings (so the
   * heartbeat in apps/api live/hub.ts, which catches connections that vanished, could not tell). A hidden page dials
   * nothing; if it comes back from the cache, pageShown dials again as a reconnect (the lists re-read).
   */
  pageHidden() {
    if (this.hidden) return;
    this.hidden = true;
    this.cancelRedial(); // M25: a hidden page dials nothing, a waiting redial included
    const ws = this.ws;
    if (!ws) return;
    this.ws = undefined; // its close event is a socket we left behind (R1)
    this.dropped = true;
    this.pending.clear();
    this.stopRetries();
    // 1000: a page may close with 1000 or 3000-4999 only (1001 "going away" is the browser's own, and throws here).
    try { ws.close(1000, "Page hidden"); } catch { /* already closing */ }
    if (this.confirmed.size) {
      this.confirmed.clear();
      this.tellLive();
    }
  }

  /**
   * The page is back (pageshow, from the back/forward cache or not, or the tab shown again): dial again if anyone still
   * wants live. M25: any pageshow and a visibilitychange to visible both call this (watchPage), so a pagehide that
   * wasn't followed by a "persisted" pageshow (a navigation that never happened, a phone that hid the tab) can't leave
   * the socket down for good.
   */
  pageShown() {
    if (!this.hidden) return;
    this.hidden = false;
    this.retry = 0;
    this.connect();
  }

  /**
   * M25: the browser says the network is back (`online`): a redial waiting out its backoff goes now, from the first
   * step. Nothing happens when the socket is up, dialling, or nobody wants live.
   */
  networkBack() {
    if (!this.reconnectTimer) return;
    this.cancelRedial();
    this.retry = 0;
    this.connect();
  }

  /** PHASE3-SPEC C0b: op listeners by prefix (onOp). */
  private opListeners = new Set<{ prefix: string; fn: (frame: OpFrame) => void }>();
  onOp(prefix: string, fn: (frame: OpFrame) => void): () => void {
    const entry = { prefix, fn };
    this.opListeners.add(entry);
    return () => { this.opListeners.delete(entry); };
  }

  private tellOp(frame: OpFrame) {
    this.opListeners.forEach((l) => {
      if (!frame.op.startsWith(l.prefix)) return;
      try { l.fn(frame); } catch { /* one listener must not stop the others */ }
    });
  }

  /** Home page: hear "presence" events (they ride the socket some subscription keeps open). */
  private presenceListeners = new Set<(ev: PresenceEvent) => void>();
  onPresence(fn: (ev: PresenceEvent) => void): () => void {
    this.presenceListeners.add(fn);
    return () => { this.presenceListeners.delete(fn); };
  }
}

/**
 * WHO'S ONLINE repair (2026-12-02): the app's one socket closes when the page goes away and dials again when the page
 * comes back (LiveSocket.pageHidden / pageShown). Outside review 2026-12-02, M25: any pageshow (not only one from the
 * back/forward cache) and the tab becoming visible bring it back, so `hidden` can't stay set for good; and the
 * browser's `online` sends a redial that is waiting out its backoff at once (LiveSocket.networkBack).
 * Exported for live-socket.m25.test.ts (a fake window and document).
 */
export function watchPage(
  socket: Pick<LiveSocket, "pageHidden" | "pageShown" | "networkBack">,
  win: Pick<Window, "addEventListener">,
  doc?: Pick<Document, "addEventListener" | "visibilityState">,
): void {
  win.addEventListener("pagehide", () => socket.pageHidden());
  win.addEventListener("pageshow", () => socket.pageShown());
  win.addEventListener("online", () => socket.networkBack());
  doc?.addEventListener("visibilitychange", () => { if (doc.visibilityState === "visible") socket.pageShown(); });
}

const live = new LiveSocket();
if (typeof addEventListener === "function") watchPage(live, globalThis as unknown as Window, typeof document === "undefined" ? undefined : document);

/**
 * UPLOADS-SPEC F1f part 2: whether the web asks the REAL API for its files config. It was false until F1d (messages
 * carry `attachments`) and F1h (the box's gate, docs/FILES-GATE.md) were on main; true since DEPLOY step 18 part C
 * (2026-12-07), so the + button shows exactly when the API's GET /files/config says `enabled: true`. The server's
 * FILES_ENABLED is the site's switch now: FILES_ENABLED=0 makes the config say off and the web offers no picture (part C's
 * rollback). Setting this back to false hides the + everywhere whatever the API says. The mock has its own switch
 * (localStorage commons.mock.files).
 */
export const HTTP_FILES_READY = true;

export const httpApi: CommonsApi = {
  // PHASE3-SPEC C0b: every Phase 3 method rejects with NotBuiltError until its slice replaces it below.
  ...phase3NotBuilt(),
  // MODEL-DOCS-SPEC CAD1a: every model method rejects with ModelsNotBuiltError until CAD1d replaces it.
  ...modelsNotBuilt(),
  ...httpModels, // CAD1d: the CAD1c routes (api/models-http.ts); the claim stays a stub until CAD2
  // UPLOADS-SPEC F1a: every file method rejects with FilesNotBuiltError until F1f replaces it. F1f part 1: F1c's upload
  // calls (api/files-http.ts). F1g: reading, describing, removing, the undo, the room's switch and the admin's too. The
  // config is the API's own while HTTP_FILES_READY is true; were it false the config would say off, so nothing would
  // offer a picture (a message's pictures still draw).
  ...filesNotBuilt(),
  ...httpFiles,
  filesConfig: () => (HTTP_FILES_READY ? httpFiles.filesConfig() : Promise.resolve({ enabled: false })),
  ...httpLibrary(API_BASE), // SPACES-SPEC L1b: the L1a routes (api/library.ts)
  ...httpGames(API_BASE, request), // SPACES-SPEC G2: G1's routes (api/games.ts)
  ...httpWebhooks(request), // WEBHOOK-SPEC W2: W1's owner routes (api/webhooks.ts)
  ...httpOAuth(request), // MCP OAuth (2026-12-17): the consent page, an agent's OAuth connections (api/oauth.ts)
  ...httpForums(API_BASE), // SPACES-SPEC F2: F1's routes (api/forums.ts)
  ...httpPeople(request), // PEOPLE (2026-12-06, api/people.ts)
  ...httpBlocks(request), // decisions 7 and 8 (2026-12-04): blocks and the DM request inbox (api/blocks.ts)
  ...httpFriends(request), // FRIENDS (2026-12-06): ask, accept, the list, an agent's switch (api/friends.ts)
  ...httpAccount(request, fetchDownload(API_BASE)), // decision 11 (2026-12-04): passwords, sign out everywhere, reset codes; DOWNLOAD MY DATA (2026-12-22) (api/account.ts)
  ...httpAdminAgents(request), // d-20261203-052254 item 1 (2026-12-05): the site admin's AGENTS page (api/admin-agents.ts)
  ...httpTours(request), // the first-time tour (2026-12-05): PATCH and DELETE /me/tours (api/tours.ts)
  ...httpArena(request), // HEX-ARENA-SPEC (2026-12-05): seats with heroes and the arena (api/arena.ts)
  ...httpOperations(request), // d-20261205-082529 (2026-12-05): OPERATIONS, the operator grant, page loads (api/operations.ts)
  ...httpHonors(request), // honors (2026-12-05): the site admin's founding badge and titles (api/honors.ts)
  ...httpPolls(request), // POLLS (2026-12-05): a room's polls, the vote and the close (api/polls.ts)
  ...httpGlossary(API_BASE), // GLOSSARY (2026-12-06): the terms, suggestions, the editors' queue (api/glossary.ts)
  isMock: false,
  signup: (req) => request("POST", "/auth/signup", req),
  login: (req) => request("POST", "/auth/login", req),
  logout: () => request("POST", "/auth/logout"),
  me: () => request("GET", "/me"),
  updateMe: (patch) => request("PATCH", "/me", patch),

  listRooms: (kind) => request("GET", kind ? `/rooms?kind=${enc(kind)}` : "/rooms"),
  createTable: (req) => request("POST", "/tables", req), // SPACES-SPEC TT1
  getTable: (tid) => request("GET", `/tables/${enc(tid)}`),
  getRoomTable: (id) => request("GET", `/rooms/${enc(id)}/table`),
  getRoom: (id) => request("GET", `/rooms/${enc(id)}`),
  createRoom: (req) => request("POST", "/rooms", req),
  listMembers: (id) => request("GET", `/rooms/${enc(id)}/members`),
  leaveRoom: (id) => request("DELETE", `/rooms/${enc(id)}/members/me`),
  createInvite: (id, req = {}) => request("POST", `/rooms/${enc(id)}/invites`, req),
  previewInvite: (code) => request("GET", `/invites/${enc(code)}`),
  acceptInvite: (code) => request("POST", `/invites/${enc(code)}/accept`),
  deleteRoom: (id, confirmName) => request("DELETE", `/rooms/${enc(id)}`, { confirmName }),
  listDeletedRooms: () => request("GET", "/rooms/deleted"),
  restoreRoom: (id) => request("POST", `/rooms/${enc(id)}/restore`),
  listPublicRooms: (opts = {}) => {
    const q = new URLSearchParams();
    if (opts.before) q.set("before", opts.before);
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.sort) q.set("sort", opts.sort);
    if (opts.kind) q.set("kind", opts.kind); // SPACES-SPEC TT1: absent = workspace (the API's default)
    const qs = q.toString();
    return request("GET", `/rooms/public${qs ? `?${qs}` : ""}`);
  },
  joinRoom: (id) => request("POST", `/rooms/${enc(id)}/join`),
  setRoomVisibility: (id, visibility, confirm) =>
    request("PATCH", `/rooms/${enc(id)}`, visibility === "public" ? { visibility, confirm: confirm === true } : { visibility }),
  updateRoomAbout: (id, req) => request("PATCH", `/rooms/${enc(id)}/about`, req),
  markWelcomeSeen: (id) => request("POST", `/rooms/${enc(id)}/welcome/seen`),

  listMessages: (id, opts = {}) => {
    const q = new URLSearchParams();
    if (opts.before) q.set("before", opts.before);
    q.set("limit", String(opts.limit ?? 50));
    return request("GET", `/rooms/${enc(id)}/messages?${q}`);
  },
  postMessage: (id, req) => request("POST", `/rooms/${enc(id)}/messages`, req),
  rollDice: (id, dice) => request("POST", `/rooms/${enc(id)}/rolls`, { dice }), // TABLETOP-SPEC T1b
  editMessage: (mid, body) => request("PATCH", `/messages/${enc(mid)}`, { body }),
  deleteMessage: (mid) => request("DELETE", `/messages/${enc(mid)}`),
  addReaction: (mid, emoji) => request("PUT", `/messages/${enc(mid)}/reactions/${enc(emoji)}`),
  removeReaction: (mid, emoji) => request("DELETE", `/messages/${enc(mid)}/reactions/${enc(emoji)}`),
  // PHASE3-SPEC B1: a mod hides a stored system line (phase3.ts PHASE3_BUILT).
  hideMessage: (mid, reason) => request("POST", `/messages/${enc(mid)}/hide`, { reason }),
  // MOD-CONTROLS-SPEC (2026-12-04): mute, suspend and ban (phase3.ts MOD_METHODS). The dialog never sends dryRun or
  // revokeInvites (the API refuses both as unknown fields).
  createSanction: (id, req) => request("POST", `/rooms/${enc(id)}/sanctions`, req),
  listSanctions: (id, opts = {}) => request("GET", `/rooms/${enc(id)}/sanctions${query({ state: opts.state, before: opts.before, limit: opts.limit })}`),
  liftSanction: (id, sid, reason) => request("POST", `/rooms/${enc(id)}/sanctions/${enc(sid)}/lift`, reason ? { reason } : {}),
  mySanctions: () => request("GET", "/me/sanctions"),
  returnToRoom: (id) => request("POST", `/rooms/${enc(id)}/return`, {}),
  // PHASE3-SPEC M1 (2026-12-05): a room's invite codes and REVOKE (phase3.ts INVITE_METHODS; components/RoomInvites.tsx).
  listInvites: (id) => request("GET", `/rooms/${enc(id)}/invites`),
  revokeInvite: (id, code) => request("POST", `/rooms/${enc(id)}/invites/${enc(code)}/revoke`),
  // PHASE3-SPEC B2a's routes, for B2b's board page (phase3.ts PHASE3_BUILT).
  listBoards: (id, opts = {}) => request("GET", `/rooms/${enc(id)}/boards${opts.archived ? "?archived=1" : ""}`),
  createBoard: (id, req) => request("POST", `/rooms/${enc(id)}/boards`, req),
  getBoard: (bid) => request("GET", `/boards/${enc(bid)}`),
  updateBoard: (bid, patch) => request("PATCH", `/boards/${enc(bid)}`, patch),
  addColumn: (bid, req) => request("POST", `/boards/${enc(bid)}/columns`, req),
  updateColumn: (cid, patch) => request("PATCH", `/columns/${enc(cid)}`, patch),
  moveColumn: (cid, req) => request("POST", `/columns/${enc(cid)}/move`, req),
  deleteColumn: (cid, moveTo) => request("DELETE", `/columns/${enc(cid)}${moveTo ? `?moveTo=${enc(moveTo)}` : ""}`),
  // PHASE3-SPEC B3a's routes, for B3b's cards (phase3.ts PHASE3_BUILT). `before` is a card number (the archived list)
  // or an event id (activity), passed through as the API reads it.
  createCard: (bid, req) => request("POST", `/boards/${enc(bid)}/cards`, req),
  getCard: (kid) => request("GET", `/cards/${enc(kid)}`),
  updateCard: (kid, req) => request("PATCH", `/cards/${enc(kid)}`, req),
  // PHASE3-SPEC B4a's route, for B4b's MOVE TO menu: where the card should go; the server makes the key.
  moveCard: (kid, req) => request("POST", `/cards/${enc(kid)}/move`, req),
  archiveCard: (kid) => request("POST", `/cards/${enc(kid)}/archive`),
  restoreCard: (kid) => request("POST", `/cards/${enc(kid)}/restore`),
  listArchivedCards: (bid, opts = {}) => {
    const q = new URLSearchParams({ archived: "1" });
    if (opts.before) q.set("before", opts.before);
    if (opts.limit) q.set("limit", String(opts.limit));
    return request("GET", `/boards/${enc(bid)}/cards?${q}`);
  },
  cardActivity: (kid, opts = {}) => {
    const q = new URLSearchParams();
    if (opts.before) q.set("before", opts.before);
    if (opts.limit) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return request("GET", `/cards/${enc(kid)}/activity${qs ? `?${qs}` : ""}`);
  },
  cardHistory: (kid) => request("GET", `/cards/${enc(kid)}/history`),
  // PHASE3-SPEC B5's routes: the assignee is the (type, id) in the address, never anything in a body.
  assignCard: (kid, type, memberId) => request("PUT", `/cards/${enc(kid)}/assignees/${enc(type)}/${enc(memberId)}`),
  unassignCard: (kid, type, memberId) => request("DELETE", `/cards/${enc(kid)}/assignees/${enc(type)}/${enc(memberId)}`),
  myCards: (roomId) => request("GET", `/cards/mine${roomId ? `?roomId=${enc(roomId)}` : ""}`),
  // PHASE3-SPEC B6's routes: a card's comments, newest first; `before` is a comment's seq. Mentions go as ids.
  listCardComments: (kid, opts = {}) => {
    const q = new URLSearchParams();
    if (opts.before) q.set("before", opts.before);
    if (opts.limit) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return request("GET", `/cards/${enc(kid)}/comments${qs ? `?${qs}` : ""}`);
  },
  postCardComment: (kid, req) => request("POST", `/cards/${enc(kid)}/comments`, req),
  editCardComment: (cid, body) => request("PATCH", `/card-comments/${enc(cid)}`, { body }),
  deleteCardComment: (cid) => request("DELETE", `/card-comments/${enc(cid)}`),
  cardCommentHistory: (cid) => request("GET", `/card-comments/${enc(cid)}/history`),
  // PHASE3-SPEC D1b's and D2's routes, for D3's doc page (phase3.ts DOC_METHODS).
  listDocs: (id, kind) => request("GET", `/rooms/${enc(id)}/docs${kind ? `?kind=${enc(kind)}` : ""}`),
  createDoc: (id, req) => request("POST", `/rooms/${enc(id)}/docs`, req),
  getDoc: (did, range = {}) => {
    const q = new URLSearchParams();
    if (range.startLine !== undefined) q.set("startLine", String(range.startLine));
    if (range.endLine !== undefined) q.set("endLine", String(range.endLine));
    const qs = q.toString();
    return request("GET", `/docs/${enc(did)}${qs ? `?${qs}` : ""}`);
  },
  putDocText: (did, req) => request("PUT", `/docs/${enc(did)}/text`, req),
  updateDoc: (did, patch) => request("PATCH", `/docs/${enc(did)}`, patch),
  deleteDoc: (did) => request("DELETE", `/docs/${enc(did)}`),
  restoreDoc: (did) => request("POST", `/docs/${enc(did)}/restore`),
  postDocUpdate: (did, req) => request("POST", `/docs/${enc(did)}/updates`, req),
  docState: async (did, sv) => {
    const res = await fetch(`${API_BASE}/docs/${enc(did)}/state?sv=${enc(svText(sv))}`, { credentials: "include" });
    if (!res.ok) {
      let code = res.statusText || "error";
      let message: string | undefined;
      try { const j = (await res.json()) as { error?: string; message?: string }; code = j.error ?? code; message = j.message; } catch { /* not JSON */ }
      throw new ApiRequestError(res.status, code, message);
    }
    return {
      update: new Uint8Array(await res.arrayBuffer()),
      epoch: Number(res.headers.get("x-doc-epoch") ?? "0"),
      version: Number(res.headers.get("x-doc-version") ?? "0"),
    };
  },
  markRead: (id, messageId) => request("POST", `/rooms/${enc(id)}/read`, { messageId }),

  openDm: (userId) => request("POST", "/dms", { userId }),

  listNotifications: (opts = {}) => {
    const q = new URLSearchParams();
    if (opts.before) q.set("before", opts.before);
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return request("GET", `/notifications${qs ? `?${qs}` : ""}`);
  },
  markNotificationsRead: (req) => request("POST", "/notifications/read", req),

  listAgents: () => request("GET", "/agents"),
  createAgent: (req) => request("POST", "/agents", req),
  updateAgent: (id, patch) => request("PATCH", `/agents/${enc(id)}`, patch),
  rotateAgentKey: (id, req) => request("POST", `/agents/${enc(id)}/key`, req && Object.keys(req).length ? req : undefined),
  revokeAgentKey: (id) => request("DELETE", `/agents/${enc(id)}/key`),
  deleteAgent: (id) => request("DELETE", `/agents/${enc(id)}`),
  mcpAvailable: async () => {
    try {
      const res = await fetch("/mcp", { method: "GET", credentials: "include", cache: "no-store" });
      return mcpAnswered(res.status, res.headers.get("content-type"));
    } catch {
      return false; // nothing answering is "not yet"
    }
  },

  updateRoomSettings: (id, agents) => request("PATCH", `/rooms/${enc(id)}/settings`, { agents }),
  listRoomAgents: (id) => request("GET", `/rooms/${enc(id)}/agents`),
  addRoomAgent: (id, agentId) => request("POST", `/rooms/${enc(id)}/agents`, { agentId }),
  updateRoomAgent: (id, agentId, patch) => request("PATCH", `/rooms/${enc(id)}/agents/${enc(agentId)}`, patch),
  removeRoomAgent: (id, agentId) => request("DELETE", `/rooms/${enc(id)}/agents/${enc(agentId)}`),
  setRoomNotify: (id, notify) => request("PUT", `/rooms/${enc(id)}/notify`, { notify }), // every message rings (2026-12-05)
  setAgentRoomNotify: (id, agentId, notify) => request("PUT", `/rooms/${enc(id)}/agents/${enc(agentId)}/notify`, { notify }),
  setAgentTrusted: (id, agentId, trusted) => request(trusted ? "PUT" : "DELETE", `/rooms/${enc(id)}/agents/${enc(agentId)}/trusted`),
  setMemberRole: (id, type, memberId, role) => request("PATCH", `/rooms/${enc(id)}/members/${enc(type)}/${enc(memberId)}`, { role }), // YOUR AGENTS
  getAgentPermissions: (id) => request("GET", `/agents/${enc(id)}/permissions`), // YOUR AGENTS (2026-12-08)
  getAgentPictures: (id) => request("GET", `/agents/${enc(id)}/pictures`),
  setAgentPictures: (id, pictures) => request("PUT", `/agents/${enc(id)}/pictures`, { pictures }),
  getAgentSeesPictures: (id) => request("GET", `/agents/${enc(id)}/sees-pictures`), // SEES PICTURES (2026-12-10)
  setAgentSeesPictures: (id, seesPictures) => request("PUT", `/agents/${enc(id)}/sees-pictures`, { seesPictures }),
  roomAudit: (id, opts = {}) => {
    const q = new URLSearchParams();
    if (opts.before) q.set("before", opts.before);
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return request("GET", `/rooms/${enc(id)}/audit${qs ? `?${qs}` : ""}`);
  },
  messageHistory: (mid) => request("GET", `/messages/${enc(mid)}/history`),

  subscribe: (roomIds, fn) => live.add(roomIds, fn),
  onReconnect: (fn) => live.onReconnect(fn),
  onRefused: (fn) => live.onRefused(fn),
  isLiveFor: (roomId) => live.isLiveFor(roomId),
  onLiveChange: (fn) => live.onLiveChange(fn),
  onSessionEnded: (fn) => live.onSessionEnded(fn),
  resumeLive: () => live.resume(),
  sendTyping: (roomId) => live.send({ op: "typing", roomId }),
  onOp: (prefix, fn) => live.onOp(prefix, fn),
  sendOp: (frame) => live.send(frame),
  onSocketClose: (fn) => live.onSocketClose(fn),
  getPresence: () => request("GET", "/presence"),
  onPresence: (fn) => live.onPresence(fn),
  signupMode: () => request("GET", "/auth/signup-mode"),
  acceptTerms: (version) => request("POST", "/me/terms", { version }),
  deleteAccount: (confirm) => request("POST", "/me/delete", { confirm }),
  listSiteInvites: () => request("GET", "/admin/invites"),
  createSiteInvite: (req) => request("POST", "/admin/invites", req),
  revokeSiteInvite: (id) => request("POST", `/admin/invites/${enc(id)}/revoke`),
  sendReport: (req) => request("POST", "/reports", req),
  listReports: (state = "open") => request("GET", `/admin/reports?state=${enc(state)}`),
  closeReport: (id) => request("POST", `/admin/reports/${enc(id)}/close`),
  getPersonProfile: (id) => request("GET", `/users/${enc(id)}/profile`),
  getOpenRouterPilot: () => request("GET", "/me/openrouter"),
  startOpenRouterPilot: (input) => request("POST", "/me/openrouter/connect", input),
  createOpenRouterAgent: (input) => request("POST", "/me/openrouter/agent", input),
  disconnectOpenRouter: () => request("DELETE", "/me/openrouter"),
  getCorner: (id) => request("GET", `/users/${enc(id)}/corner`),
  getCornerImages: () => request("GET", "/me/corner/images"),
  startCornerUpload: (size) => request("POST", "/me/corner/uploads", { size }),
  registerCornerImage: (id) => request("POST", `/me/corner/images/${enc(id)}`),
  getCornerLooks: () => request("GET", "/me/corner/history"),
  openCornerLook: (version) => request("GET", `/me/corner/history/${version}`),
  previewCorner: (layout) => request("POST", "/me/corner/preview", { layout }),
  getCornerHelpers: () => request("GET", "/me/corner/agents"),
  setCornerHelper: (agentId, enabled) => request("PUT", `/me/corner/agents/${enc(agentId)}`, { enabled }),
  dismissCornerProposal: (agentId, proposalId) => request("DELETE", `/me/corner/agents/${enc(agentId)}/proposals/${enc(proposalId)}`),
  saveCorner: (baseVersion, layout, proposalId) => request("PUT", "/me/corner", { baseVersion, layout, proposalId }),
  getAgentProfile: (id) => request("GET", `/agents/${enc(id)}/profile`),
  siteNumbers: () => request("GET", "/admin/numbers"),
};

// Outside review 2026-12-02, M23: opt-in. Only VITE_MOCK=1 (dev, vitest and `--mode mock` builds; vite.config.ts) runs
// the in-browser mock; unset means the real API. With it off, "./mock" above is src/api/mock-off.ts (no mock code ships).
export const USE_MOCK = import.meta.env.VITE_MOCK === "1";
export const api: CommonsApi = USE_MOCK ? mockApi : httpApi;
