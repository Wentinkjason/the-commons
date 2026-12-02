// The web app's one door to the API. Typed functions match docs/PHASE1-SPEC.md (S1-S5).
// WHY a single interface with two implementations: the real API is being built in parallel, so the
// UI runs against mock.ts until it lands; flipping VITE_MOCK=0 at build/dev time switches to HTTP
// with no UI change. Mock is ON by default (anything but "0").
// Rules every real request follows: credentials "include" (session cookie), and every mutating
// request sends `X-Commons: 1` (the spec's CSRF guard).
// A7a (2026-12-02): the My agents calls (list, create, edit, rotate, revoke, delete) and the /mcp probe.
import type {
  AgentView,
  CreateAgentRequest,
  CreatedAgentKey,
  UpdateAgentRequest,
  CreateInviteRequest,
  CreateRoomRequest,
  Invite,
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
  ServerEvent,
  SignupRequest,
} from "@commons/shared";
import { API_VERSION } from "@commons/shared";
import { ApiRequestError } from "./errors";
import { mockApi } from "./mock";
import { mcpAnswered } from "../pages/agents-state";

export const API_BASE = `/api/${API_VERSION}`;

/** Close code the API's hub uses for "your session ended" (logout or expiry); mirrors apps/api live/hub.ts. */
export const SESSION_ENDED_CLOSE = 4001;

export { ApiRequestError };

/** Live events the UI cares about. `notification.created` is S5's user-channel event. */
export type LiveEvent = ServerEvent<unknown> | { event: "notification.created"; roomId: string; data: unknown; at: string };
export type LiveHandler = (ev: LiveEvent) => void;

export interface CommonsApi {
  readonly isMock: boolean;
  // S1 accounts
  signup(req: SignupRequest): Promise<Me>;
  login(req: LoginRequest): Promise<Me>;
  logout(): Promise<void>;
  me(): Promise<Me>;
  updateMe(patch: MePatch): Promise<Me>;
  // S2 rooms
  listRooms(): Promise<RoomSummary[]>;
  getRoom(roomId: string): Promise<Room>;
  createRoom(req: CreateRoomRequest): Promise<Room>;
  listMembers(roomId: string): Promise<RoomMember[]>;
  leaveRoom(roomId: string): Promise<void>;
  createInvite(roomId: string, req?: CreateInviteRequest): Promise<Invite>;
  previewInvite(code: string): Promise<InvitePreview>;
  acceptInvite(code: string): Promise<Room>;
  // S3 chat
  listMessages(roomId: string, opts?: { before?: string; limit?: number }): Promise<MessagePage>;
  /** PHASE2-SPEC "A3 mentions by id": `req.mentions` ids are the only way to mention an agent (the composer sends picks). */
  postMessage(roomId: string, req: PostMessageRequest): Promise<MessageView>;
  editMessage(messageId: string, body: string): Promise<MessageView>;
  deleteMessage(messageId: string): Promise<void>;
  addReaction(messageId: string, emoji: string): Promise<Reaction[]>;
  removeReaction(messageId: string, emoji: string): Promise<Reaction[]>;
  markRead(roomId: string, messageId: string): Promise<void>;
  // S4 DMs (request body is OpenDmRequest; the Room comes back with dm: true and dmWith set)
  openDm(userId: string): Promise<Room>;
  // S5 notifications
  listNotifications(opts?: { before?: string; limit?: number }): Promise<NotificationsPage>;
  markNotificationsRead(req: MarkNotificationsReadRequest): Promise<{ unread: number }>;
  // Phase 2 A7a: my agents (PHASE2-SPEC A1a routes). A key comes back ONLY from createAgent and rotateAgentKey; the
  // caller shows it once and keeps it nowhere else (pages/agents-state.ts ShownKey). 403/409 carry the API's sentence.
  listAgents(): Promise<AgentView[]>;
  createAgent(req: CreateAgentRequest): Promise<CreatedAgentKey>;
  updateAgent(agentId: string, patch: UpdateAgentRequest): Promise<AgentView>;
  rotateAgentKey(agentId: string): Promise<CreatedAgentKey>;
  revokeAgentKey(agentId: string): Promise<AgentView>;
  deleteAgent(agentId: string): Promise<void>;
  /** Whether the MCP endpoint (A6) answers yet: GET /mcp is anything but 404 or the web app's own HTML. */
  mcpAvailable(): Promise<boolean>;
  // live (websocket /ws)
  subscribe(roomIds: string[], onEvent: LiveHandler): () => void;
  /** Runs after the socket dropped and came back: events sent meanwhile are lost, so re-read what matters. */
  onReconnect(fn: () => void): () => void;
  /**
   * True while the socket is open AND the server has acknowledged this room's subscription on it ({op:"subscribed"}):
   * from then on every event for the room reaches me, in order, until the socket closes. The open room's catch-up
   * keys on this, not on "the socket opened" (live/room-feed.ts).
   */
  isLiveFor(roomId: string): boolean;
  /** Runs whenever isLiveFor may have changed for some room (a subscription acknowledged, the socket closed). */
  onLiveChange(fn: () => void): () => void;
  /** Runs once when the server closed the socket with 4001 (session ended); the socket then stays down. */
  onSessionEnded(fn: () => void): () => void;
  /** After a session-ended close, when GET /me says I'm still signed in: reconnect (and re-sync, like a drop). */
  resumeLive(): void;
  sendTyping(roomId: string): void;
}

// ---------------------------------------------------------------- HTTP implementation

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET" && method !== "HEAD") headers["X-Commons"] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(API_BASE + path, {
    method,
    headers,
    credentials: "include",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let code = res.statusText || "error";
    let message: string | undefined;
    try {
      const j = (await res.json()) as { error?: string; message?: string };
      code = j.error ?? code;
      message = j.message;
    } catch { /* non-JSON error body */ }
    throw new ApiRequestError(res.status, code, message);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const enc = encodeURIComponent;

/**
 * One shared websocket for the whole app; reconnects with backoff and re-subscribes. After a drop it also tells
 * onReconnect listeners (the room list and the bell re-read what they missed). It tracks which rooms the server has
 * acknowledged on the current socket (isLiveFor) and tells onLiveChange listeners when that may have changed, so the
 * open room knows exactly when its events are flowing again (review round 3: "the socket opened" is not enough, the
 * hub subscribes asynchronously and a page read before that could miss a message). A close with code 4001
 * (the server ended the session: logout in any tab, or expiry) is not retried: onSessionEnded listeners run once
 * and the socket stays down until resume() (auth re-checked /me and I'm still in) or every handler is gone (signed
 * out; the next sign-in connects fresh). Exported for live-socket.test.ts.
 */
export class LiveSocket {
  private ws?: WebSocket;
  private handlers = new Set<{ rooms: Set<string>; fn: LiveHandler }>();
  private reconnectListeners = new Set<() => void>();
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
  private closedByUs = false;
  /** The socket closed without us asking: the next open is a reconnect, with a gap in the event stream. */
  private dropped = false;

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
    if (!roomIds.length) return;
    roomIds.forEach((r) => this.pending.set(r, (this.pending.get(r) ?? 0) + 1));
    ws.send(JSON.stringify({ op: "subscribe", roomIds }));
  }

  private connect() {
    // Ended: the cookie is dead until the app re-checks /me (resume) or everyone unsubscribes (sign-out).
    if (this.ended || this.handlers.size === 0) return;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    this.pending.clear();
    if (this.confirmed.size) {
      // A new socket: nothing is acknowledged on it yet (the old one may have closed without telling us).
      this.confirmed.clear();
      this.tellLive();
    }
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    this.closedByUs = false;
    ws.onopen = () => {
      this.retry = 0;
      this.sendSubscribe(ws, this.wanted());
      if (this.dropped) {
        this.dropped = false;
        this.reconnectListeners.forEach((fn) => {
          try { fn(); } catch { /* one listener must not stop the others */ }
        });
      }
    };
    ws.onmessage = (m) => {
      let ev: LiveEvent;
      try { ev = JSON.parse(String(m.data)); } catch { return; }
      const op = (ev as { op?: unknown }).op;
      if (op !== undefined) {
        // Hub acks. "subscribed" = from here on this socket carries every event of those rooms, in order.
        const ids = (ev as { roomIds?: unknown }).roomIds;
        if (op === "subscribed" && this.ws === ws && Array.isArray(ids)) {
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
          this.tellLive();
        }
        return;
      }
      // S4: the server subscribes this socket to a room I was just added to (a new DM) and says so with member.joined.
      // Nobody here asked for that room yet, so every handler hears ANY event for it (HomePage reloads the list;
      // others check roomId and ignore it). Repair: not only member.joined, so a first message that lands before
      // HomePage re-subscribes isn't dropped (its unread would be lost).
      const newRoom = ev.event !== "notification.created" && !!ev.roomId && !this.wanted().includes(ev.roomId);
      this.handlers.forEach((h) => {
        if (ev.event === "notification.created" || newRoom || h.rooms.has(ev.roomId)) h.fn(ev);
      });
    };
    ws.onclose = (e) => {
      if (this.ws === ws) this.pending.clear();
      if (this.ws === ws && this.confirmed.size) {
        this.confirmed.clear();
        this.tellLive();
      }
      if (this.closedByUs || this.handlers.size === 0) return;
      this.dropped = true;
      if (e?.code === SESSION_ENDED_CLOSE) {
        // Logout (any tab) or an expired session: retrying would only get 401s. Stop, and let the app decide.
        this.ended = true;
        this.ws = undefined;
        this.sessionEndedListeners.forEach((fn) => {
          try { fn(); } catch { /* one listener must not stop the others */ }
        });
        return;
      }
      const delay = Math.min(30_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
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
      if (drop.length && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op: "unsubscribe", roomIds: drop }));
      let unconfirmed = false;
      drop.forEach((r) => { if (this.confirmed.delete(r)) unconfirmed = true; });
      if (unconfirmed) this.tellLive();
      if (this.handlers.size === 0) {
        this.closedByUs = true;
        this.ws?.close();
        this.ws = undefined;
        this.confirmed.clear();
        this.pending.clear();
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

  send(obj: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }
}

const live = new LiveSocket();

export const httpApi: CommonsApi = {
  isMock: false,
  signup: (req) => request("POST", "/auth/signup", req),
  login: (req) => request("POST", "/auth/login", req),
  logout: () => request("POST", "/auth/logout"),
  me: () => request("GET", "/me"),
  updateMe: (patch) => request("PATCH", "/me", patch),

  listRooms: () => request("GET", "/rooms"),
  getRoom: (id) => request("GET", `/rooms/${enc(id)}`),
  createRoom: (req) => request("POST", "/rooms", req),
  listMembers: (id) => request("GET", `/rooms/${enc(id)}/members`),
  leaveRoom: (id) => request("DELETE", `/rooms/${enc(id)}/members/me`),
  createInvite: (id, req = {}) => request("POST", `/rooms/${enc(id)}/invites`, req),
  previewInvite: (code) => request("GET", `/invites/${enc(code)}`),
  acceptInvite: (code) => request("POST", `/invites/${enc(code)}/accept`),

  listMessages: (id, opts = {}) => {
    const q = new URLSearchParams();
    if (opts.before) q.set("before", opts.before);
    q.set("limit", String(opts.limit ?? 50));
    return request("GET", `/rooms/${enc(id)}/messages?${q}`);
  },
  postMessage: (id, req) => request("POST", `/rooms/${enc(id)}/messages`, req),
  editMessage: (mid, body) => request("PATCH", `/messages/${enc(mid)}`, { body }),
  deleteMessage: (mid) => request("DELETE", `/messages/${enc(mid)}`),
  addReaction: (mid, emoji) => request("PUT", `/messages/${enc(mid)}/reactions/${enc(emoji)}`),
  removeReaction: (mid, emoji) => request("DELETE", `/messages/${enc(mid)}/reactions/${enc(emoji)}`),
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
  rotateAgentKey: (id) => request("POST", `/agents/${enc(id)}/key`),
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

  subscribe: (roomIds, fn) => live.add(roomIds, fn),
  onReconnect: (fn) => live.onReconnect(fn),
  isLiveFor: (roomId) => live.isLiveFor(roomId),
  onLiveChange: (fn) => live.onLiveChange(fn),
  onSessionEnded: (fn) => live.onSessionEnded(fn),
  resumeLive: () => live.resume(),
  sendTyping: (roomId) => live.send({ op: "typing", roomId }),
};

export const USE_MOCK = import.meta.env.VITE_MOCK !== "0";
export const api: CommonsApi = USE_MOCK ? mockApi : httpApi;
