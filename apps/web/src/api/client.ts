// The web app's one door to the API. Typed functions match docs/PHASE1-SPEC.md (S1-S5).
// WHY a single interface with two implementations: the real API is being built in parallel, so the
// UI runs against mock.ts until it lands; flipping VITE_MOCK=0 at build/dev time switches to HTTP
// with no UI change. Mock is ON by default (anything but "0").
// Rules every real request follows: credentials "include" (session cookie), and every mutating
// request sends `X-Commons: 1` (the spec's CSRF guard).
import type {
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

export const API_BASE = `/api/${API_VERSION}`;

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
  // live (websocket /ws)
  subscribe(roomIds: string[], onEvent: LiveHandler): () => void;
  /** Runs after the socket dropped and came back: events sent meanwhile are lost, so re-read what matters. */
  onReconnect(fn: () => void): () => void;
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
 * onReconnect listeners (the room list and the bell re-read what they missed). Exported for live-socket.test.ts.
 */
export class LiveSocket {
  private ws?: WebSocket;
  private handlers = new Set<{ rooms: Set<string>; fn: LiveHandler }>();
  private reconnectListeners = new Set<() => void>();
  private retry = 0;
  private closedByUs = false;
  /** The socket closed without us asking: the next open is a reconnect, with a gap in the event stream. */
  private dropped = false;

  private wanted(): string[] {
    const all = new Set<string>();
    this.handlers.forEach((h) => h.rooms.forEach((r) => all.add(r)));
    return [...all];
  }

  private connect() {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    this.closedByUs = false;
    ws.onopen = () => {
      this.retry = 0;
      const roomIds = this.wanted();
      if (roomIds.length) ws.send(JSON.stringify({ op: "subscribe", roomIds }));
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
      // S4: the server subscribes this socket to a room I was just added to (a new DM) and says so with member.joined.
      // Nobody here asked for that room yet, so every handler hears ANY event for it (HomePage reloads the list;
      // others check roomId and ignore it). Repair: not only member.joined, so a first message that lands before
      // HomePage re-subscribes isn't dropped (its unread would be lost).
      const newRoom = ev.event !== "notification.created" && !!ev.roomId && !this.wanted().includes(ev.roomId);
      this.handlers.forEach((h) => {
        if (ev.event === "notification.created" || newRoom || h.rooms.has(ev.roomId)) h.fn(ev);
      });
    };
    ws.onclose = () => {
      if (this.closedByUs || this.handlers.size === 0) return;
      this.dropped = true;
      const delay = Math.min(30_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  add(roomIds: string[], fn: LiveHandler): () => void {
    const entry = { rooms: new Set(roomIds), fn };
    this.handlers.add(entry);
    this.connect();
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op: "subscribe", roomIds }));
    return () => {
      this.handlers.delete(entry);
      const still = new Set(this.wanted());
      const drop = roomIds.filter((r) => !still.has(r));
      if (drop.length && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op: "unsubscribe", roomIds: drop }));
      if (this.handlers.size === 0) { this.closedByUs = true; this.ws?.close(); this.ws = undefined; }
    };
  }

  onReconnect(fn: () => void): () => void {
    this.reconnectListeners.add(fn);
    return () => { this.reconnectListeners.delete(fn); };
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

  subscribe: (roomIds, fn) => live.add(roomIds, fn),
  onReconnect: (fn) => live.onReconnect(fn),
  sendTyping: (roomId) => live.send({ op: "typing", roomId }),
};

export const USE_MOCK = import.meta.env.VITE_MOCK !== "0";
export const api: CommonsApi = USE_MOCK ? mockApi : httpApi;
