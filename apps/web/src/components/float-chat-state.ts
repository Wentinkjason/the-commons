// What: the pure rules of the floating chat (FloatingChat.tsx; PLAN.md "Added 2026-12-04 (Jason, TG 36999)"): where
// the panel may sit and how big it may be (clampRect, moveRect, resizeRect, resizeEdge: any edge or corner, barRect),
// what this device remembers
// (readFloatChat / writeFloatChat: open, shrunk, room, place and size, localStorage per person), which rooms the
// picker offers (pickerGroups) and which room it opens on (startRoom), and when the screen is a phone (isPhoneWidth).
// Why: the owner's words: "take a chat and make it so it pops out into its own window that you can move around. If I'm
// on the CAD screen but I still wanted to chat with you without having to change locations." A window that can be
// dragged off the screen, or come back on a smaller one where it can't be reached, is worse than none, so every place
// the panel is drawn goes through clampRect (the whole panel inside the window, at least the minimum size where the
// window allows it); the stored place is what the person chose, clamped again whenever the window changes.
// How to tell it works: float-chat-state.test.ts; apps/web/e2e/floating-chat.mjs (drag, reload, a smaller window).
// What makes it stale: the shell's phone breakpoint (760 px, styles.css) moving, RoomSummary losing `kind`/`dm`/`dmWith`,
// or a third kind of room.
import { roomKindOf, type RoomSummary } from "@commons/shared";

export interface Rect { x: number; y: number; w: number; h: number }
export interface Viewport { w: number; h: number }

/** The smallest panel (a message and the composer still fit). */
export const MIN_W = 280;
export const MIN_H = 260;
/** The panel's size the first time it opens. */
export const START_W = 380;
export const START_H = 500;
/** The shrunk panel: its header alone (44 px targets on a touch screen, FloatingChat.css). */
export const BAR_H = 48;
/** Space kept from the window's edge the first time. */
export const EDGE = 16;
/** One arrow-key press moves or resizes this much (Shift: BIG_STEP). */
export const STEP = 16;
export const BIG_STEP = 64;
/** The shell's phone breakpoint (styles.css: 760 px and down the rails are drawers): the chat is a bottom drawer there. */
export const PHONE_MAX = 760;

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), Math.max(lo, hi));

export const isPhoneWidth = (w: number) => w <= PHONE_MAX;

/** The first place: bottom right, EDGE from both edges, clamped to the window. */
export function startRect(vp: Viewport): Rect {
  return clampRect({ x: vp.w - START_W - EDGE, y: vp.h - START_H - EDGE, w: START_W, h: START_H }, vp);
}

/**
 * The panel as it may be drawn in this window: at least MIN_W x MIN_H (never more than the window), wholly inside the
 * window. A rect with a missing or non-finite number is the start place.
 */
export function clampRect(r: Partial<Rect> | undefined, vp: Viewport): Rect {
  if (!r || !finite(r.x) || !finite(r.y) || !finite(r.w) || !finite(r.h)) return startRect(vp);
  const vw = Math.max(0, Math.floor(vp.w));
  const vh = Math.max(0, Math.floor(vp.h));
  const w = Math.round(Math.min(Math.max(r.w, MIN_W), vw));
  const h = Math.round(Math.min(Math.max(r.h, MIN_H), vh));
  return { x: Math.round(clamp(r.x, 0, vw - w)), y: Math.round(clamp(r.y, 0, vh - h)), w, h };
}

/**
 * The shrunk panel (its header, BAR_H tall) as drawn: the panel's width and left edge, its top edge, all inside the
 * window. It may sit lower than the whole panel could (the bar is what the person moved there); opening it again
 * draws the panel through clampRect, which lifts it as far as it needs.
 */
export function barRect(r: Partial<Rect> | undefined, vp: Viewport): Rect {
  const full = r && finite(r.x) && finite(r.y) && finite(r.w) && finite(r.h) ? (r as Rect) : startRect(vp);
  const vw = Math.max(0, Math.floor(vp.w));
  const vh = Math.max(0, Math.floor(vp.h));
  const w = Math.round(Math.min(Math.max(full.w, MIN_W), vw));
  const h = Math.min(BAR_H, vh);
  return { x: Math.round(clamp(full.x, 0, vw - w)), y: Math.round(clamp(full.y, 0, vh - h)), w, h };
}

/**
 * A drag (or arrow keys) moved the panel by dx, dy from `start` (the rect drawn when the drag began). `bar`: it is shrunk,
 * so only its header must stay inside. The answer keeps the panel's full size (the stored place, see barRect).
 */
export function moveRect(start: Rect, dx: number, dy: number, vp: Viewport, bar = false): Rect {
  const moved = { ...start, x: start.x + dx, y: start.y + dy };
  if (!bar) return clampRect(moved, vp);
  const b = barRect(moved, vp);
  return { x: b.x, y: b.y, w: start.w, h: start.h };
}

/** The corner grip (or arrow keys on it) resized the panel by dw, dh from `start`: its top left stays put. */
export function resizeRect(start: Rect, dw: number, dh: number, vp: Viewport): Rect {
  return resizeEdge(start, "se", dw, dh, vp);
}

/**
 * Which edge or corner a resize drags (2026-12-04, the owner: the pop-out chat "needs to have the ability to be
 * resized"; the corner grip alone was too hard to find): n, s, e, w and the four corners, as CSS's cursors name them.
 */
export type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const EDGES: readonly Edge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

/**
 * A drag of one edge or corner by dx, dy from `start` (the rect drawn when the drag began). The edge dragged moves with
 * the pointer and the opposite one stays put: dragging the left edge left widens the panel leftwards. It stops at the
 * window's edge and at the minimum size (MIN_W x MIN_H), where the window allows it.
 */
export function resizeEdge(start: Rect, edge: Edge, dx: number, dy: number, vp: Viewport): Rect {
  const vw = Math.floor(vp.w);
  const vh = Math.floor(vp.h);
  let { x, y, w, h } = start;
  if (edge.includes("e")) w = clamp(start.w + dx, MIN_W, vw - start.x);
  if (edge.includes("s")) h = clamp(start.h + dy, MIN_H, vh - start.y);
  if (edge.includes("w")) {
    const right = start.x + start.w;
    x = clamp(start.x + dx, 0, right - MIN_W);
    w = right - x;
  }
  if (edge.includes("n")) {
    const bottom = start.y + start.h;
    y = clamp(start.y + dy, 0, bottom - MIN_H);
    h = bottom - y;
  }
  return clampRect({ x, y, w, h }, vp);
}

/** An arrow key's move (or resize) in px: [dx, dy], or undefined for any other key. */
export function arrowStep(key: string, shift: boolean): [number, number] | undefined {
  const s = shift ? BIG_STEP : STEP;
  if (key === "ArrowLeft") return [-s, 0];
  if (key === "ArrowRight") return [s, 0];
  if (key === "ArrowUp") return [0, -s];
  if (key === "ArrowDown") return [0, s];
  return undefined;
}

/** The phone drawer pulled up: 72% of the screen's height, never under 320 px unless the screen is smaller. */
export function drawerHeight(vh: number): number {
  return Math.round(Math.min(vh, Math.max(320, vh * 0.72)));
}

// ------------------------------------------------------------------ what this device remembers

/** What the floating chat keeps per person on this device (localStorage). `rect` is the open panel's place and size. */
export interface FloatChatSaved {
  open: boolean;
  shrunk: boolean;
  roomId?: string;
  rect?: Rect;
}

export const FLOAT_CHAT_PREFIX = "commons.floatchat.";
export const floatChatKey = (userId: string) => `${FLOAT_CHAT_PREFIX}${userId}`;
export const CLOSED: FloatChatSaved = { open: false, shrunk: false };

/**
 * Forget every person's floating chat in this browser at sign-out (api/session.ts), the same privacy rule as forgetSeen
 * and forgetLastRoom: the next person on a shared computer must not find which room the last one had open, or that
 * anyone used the floating chat here. Every commons.floatchat.* key goes, not only the signer-out's (a key left by someone
 * who closed the browser without signing out is the same leak). Caught by public-rooms.mjs's after-SIGN-OUT storage check
 * on ship run 23 (2026-12-04). A refused storage throws nothing.
 */
export function forgetFloatChat(store: Pick<Storage, "key" | "length" | "removeItem"> | undefined): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith(FLOAT_CHAT_PREFIX)) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
  } catch { /* storage refused: nothing was readable either */ }
}

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;

/** The saved state, or closed when there is none or it doesn't parse. Only the known fields of the right types are kept. */
export function parseFloatChat(raw: string | null): FloatChatSaved {
  if (!raw) return CLOSED;
  let d: unknown;
  try { d = JSON.parse(raw); } catch { return CLOSED; }
  if (!d || typeof d !== "object") return CLOSED;
  const o = d as Record<string, unknown>;
  const r = o.rect as Record<string, unknown> | undefined;
  const rect = r && typeof r === "object" && finite(r.x) && finite(r.y) && finite(r.w) && finite(r.h) && r.w > 0 && r.h > 0
    ? { x: r.x, y: r.y, w: r.w, h: r.h } : undefined;
  return {
    open: o.open === true,
    shrunk: o.shrunk === true,
    ...(typeof o.roomId === "string" && o.roomId ? { roomId: o.roomId } : {}),
    ...(rect ? { rect } : {}),
  };
}

export function readFloatChat(store: ReadStore | undefined, userId: string): FloatChatSaved {
  try { return parseFloatChat(store?.getItem(floatChatKey(userId)) ?? null); } catch { return CLOSED; }
}

export function writeFloatChat(store: WriteStore | undefined, userId: string, s: FloatChatSaved): void {
  const keep: FloatChatSaved = {
    open: s.open, shrunk: s.shrunk,
    ...(s.roomId ? { roomId: s.roomId } : {}),
    ...(s.rect ? { rect: { x: Math.round(s.rect.x), y: Math.round(s.rect.y), w: Math.round(s.rect.w), h: Math.round(s.rect.h) } } : {}),
  };
  try { store?.setItem(floatChatKey(userId), JSON.stringify(keep)); } catch { /* full or blocked: it opens at the start place next time */ }
}

// ------------------------------------------------------------------ the room picker

export interface PickerOption { id: string; label: string; unread: number }
export interface PickerGroup { label: "ROOMS" | "DIRECT" | "TABLES"; options: PickerOption[] }

type PickRoom = Pick<RoomSummary, "id" | "name" | "dm" | "dmWith" | "unread" | "kind">;

/** How a room is named in the picker and the bar: #name, @person for a DM, a table by its name. */
export function roomLabel(r: Pick<RoomSummary, "name" | "dm" | "dmWith" | "kind">): string {
  if (r.dm) return `@${r.dmWith?.name ?? r.name}`;
  if (roomKindOf(r) === "table") return r.name;
  return `#${r.name}`;
}

/**
 * The picker's lists: the rooms and DMs this person can already see (the shell's own room list, nothing fetched), in
 * the room list's order: ROOMS (workspace rooms), DIRECT (DMs), TABLES (TABLETOP's tables). Empty groups are left out.
 */
export function pickerGroups(rooms: readonly PickRoom[] | undefined): PickerGroup[] {
  const list = rooms ?? [];
  const opt = (r: PickRoom): PickerOption => ({ id: r.id, label: roomLabel(r), unread: Math.max(0, r.unread | 0) });
  const groups: PickerGroup[] = [
    { label: "ROOMS", options: list.filter((r) => !r.dm && roomKindOf(r) === "workspace").map(opt) },
    { label: "DIRECT", options: list.filter((r) => r.dm).map(opt) },
    { label: "TABLES", options: list.filter((r) => !r.dm && roomKindOf(r) === "table").map(opt) },
  ];
  return groups.filter((g) => g.options.length > 0);
}

/** An option's text: its name, and its unread count when it has one and isn't the room shown. */
export function optionText(o: PickerOption, shown: string | undefined): string {
  return o.unread > 0 && o.id !== shown ? `${o.label} (${o.unread > 99 ? "99+" : o.unread})` : o.label;
}

/**
 * The room the chat opens on: the one it remembers while this person still has it, else the room the page is about,
 * else the first room the picker lists (undefined when there is none: the panel asks for one).
 */
export function startRoom(remembered: string | undefined, rooms: readonly PickRoom[] | undefined, pageRoomId?: string): string | undefined {
  if (!rooms) return remembered;
  const has = (id: string | undefined) => !!id && rooms.some((r) => r.id === id);
  if (has(remembered)) return remembered;
  if (has(pageRoomId)) return pageRoomId;
  return pickerGroups(rooms)[0]?.options[0]?.id;
}
