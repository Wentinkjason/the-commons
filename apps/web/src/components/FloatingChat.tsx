// What: the floating chat (PLAN.md "Added 2026-12-04 (Jason, TG 36999)"): a room's chat in a small panel over any page
// of the shell (Home, WORK, a room's board, its docs and model pages, the Library, Tabletop, Browse). On a desktop it is
// a window: dragged by its header (or its ⠿ grip, arrow keys too), resized from any edge or corner (each with its own
// cursor) or from the dotted grip at its bottom right ("Drag to resize"; arrow keys on the grip too), shrunk
// to a bar (▁, or Escape while focus is in it), closed (✕), and a room picker in its header lists the rooms and DMs the
// shell already lists. On a phone (760 px and down) it is a drawer from the bottom: a bar to pull up (or tap), and down
// again. It remembers whether it is open, shrunk, its room, its place and its size, per person on this device
// (float-chat-state.ts, localStorage).
// It is the room page's own chat: RoomChat.tsx (the same feed state machine, the same message list, the same composer)
// on the app's one live socket (api.subscribe), never a second implementation or connection. While a room's chat is in
// the floating chat, that room's page shows a note in its place (PoppedOut) instead of a second copy, so one composer
// (and one draft) is in use per room. Shrunk, the chat is unmounted: its room's unread count climbs in the room list as
// for any room not on screen, and the bar shows it.
// Ways in: ⧉ on a room's header (chat, board or docs, from 761 px: PopOutButton) pops THAT room out; CHAT on the spine
// (Spine.tsx) opens or closes it on the room it remembers (else the page's room, else the first in the list).
// Why: the owner's words: "Would it be possible to take a chat and make it so it pops out into its own window that you
// can move around? If I'm on the CAD screen but I still wanted to chat with you without having to change locations."
// And (2026-12-04): "the pop-out chat window, which is amazing, needs to have the ability to be resized": it could, from
// a dim 16 px corner nobody found, so now every edge and corner resizes it and the corner's grip is one you can see.
// Focus: nothing here takes focus by itself (a message arriving, a reload with it open). A drag on the header keeps the
// focus where it was (a doc's text, a model's view). Escape shrinks it only while focus is inside it and no menu, picker
// or dialog of its own is open. Every place it is drawn is clamped to the window (float-chat-state.ts clampRect), so a
// smaller window never leaves it out of reach, and the bar is small and moves too.
// How to tell it works: float-chat-state.test.ts (place, size, saved state, picker), floating-chat.test.tsx (jsdom: the
// panel, Escape, focus, the picker); apps/web/e2e/floating-chat.mjs (two people, a doc page, drag, live both ways,
// reload, a smaller window, the phone drawer). Screenshots: docs/mockups/floating-chat-1440.png and -390.png.
// What makes it stale: RoomView's chat moving out of RoomChat, the shell (HomePage) no longer holding the room list, a
// page outside the shell wanting it (profile, agents and admin pages don't have it today), or the phone breakpoint.
import { tableHref, type Room, type RoomMember, type RoomSummary, type RoomUpdatedEvent } from "@commons/shared";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { applyMemberUpdate, applyMemberUpdateToRoom, applyMyRole } from "../live/members";
import { applyRoomUpdatedToRoom } from "../live/public-rooms";
import { browserStore } from "../live/seen-visibility";
import { RoomChat } from "./RoomChat";
import { PixelIcon } from "./Spine";
import {
  CLOSED, EDGES, arrowStep, barRect, clampRect, drawerHeight, isPhoneWidth, moveRect, optionText, pickerGroups, readFloatChat,
  resizeEdge, resizeRect, roomLabel, startRect, startRoom, writeFloatChat, type Edge, type FloatChatSaved, type Rect, type Viewport,
} from "./float-chat-state";
import { CHAT_ICON, useFloatChat, type FloatChatControls } from "./float-chat-context";
import "./FloatingChat.css";

export { FloatChatContext, useFloatChat, type FloatChatControls } from "./float-chat-context";

// ------------------------------------------------------------------ state (the shell provides it through FloatChatContext)

/**
 * The shell's floating-chat state: read from this device once per person, written back on every change. `rooms` is the
 * shell's list (a held room that left it is let go: the panel asks for a room); `pageRoomId` the room the page is about.
 */
export function useFloatChatState(userId: string | undefined, rooms: RoomSummary[] | undefined, pageRoomId: string | undefined): FloatChatControls {
  const [saved, setSaved] = useState<FloatChatSaved>(() => (userId ? readFloatChat(browserStore(), userId) : CLOSED));
  const [focusWanted, setFocusWanted] = useState(false);
  const readFor = useRef(userId);
  useEffect(() => {
    if (readFor.current === userId) return;
    readFor.current = userId;
    setSaved(userId ? readFloatChat(browserStore(), userId) : CLOSED);
  }, [userId]);
  const written = useRef<string>();
  useEffect(() => {
    if (!userId) return;
    const now = JSON.stringify(saved);
    if (written.current === now) return;
    written.current = now;
    writeFloatChat(browserStore(), userId, saved);
  }, [saved, userId]);

  // A held room that is no longer mine (left, removed, deleted): the panel stays where it is and asks for a room.
  const gone = !!rooms && !!saved.roomId && !rooms.some((r) => r.id === saved.roomId);
  useEffect(() => { if (gone) setSaved((s) => ({ ...s, roomId: undefined })); }, [gone]);

  const latest = useRef({ rooms, pageRoomId });
  latest.current = { rooms, pageRoomId };
  const popOut = useCallback((roomId: string) => { setSaved((s) => ({ ...s, open: true, shrunk: false, roomId })); setFocusWanted(true); }, []);
  const toggle = useCallback(() => {
    setSaved((s) => {
      if (s.open) return { ...s, open: false };
      return { ...s, open: true, shrunk: false, roomId: startRoom(s.roomId, latest.current.rooms, latest.current.pageRoomId) };
    });
  }, []);
  const close = useCallback(() => setSaved((s) => ({ ...s, open: false })), []);
  const shrink = useCallback(() => setSaved((s) => ({ ...s, shrunk: true })), []);
  const expand = useCallback(() => { setSaved((s) => ({ ...s, shrunk: false })); setFocusWanted(true); }, []);
  const pick = useCallback((roomId: string) => setSaved((s) => ({ ...s, roomId })), []);
  const moveTo = useCallback((rect: Rect) => setSaved((s) => ({ ...s, rect })), []);
  const focusDone = useCallback(() => setFocusWanted(false), []);

  const heldRoomId = saved.open && !gone ? saved.roomId : undefined;
  return useMemo(() => ({
    open: saved.open, shrunk: saved.shrunk, rect: saved.rect, heldRoomId, showingRoomId: saved.shrunk ? undefined : heldRoomId,
    popOut, toggle, close, shrink, expand, pick, moveTo, focusWanted, focusDone,
  }), [saved, heldRoomId, focusWanted, popOut, toggle, close, shrink, expand, pick, moveTo, focusDone]);
}

// ------------------------------------------------------------------ the window size

function readViewport(): Viewport {
  return typeof window === "undefined" ? { w: 1280, h: 800 } : { w: window.innerWidth, h: window.innerHeight };
}

/** The window's size, kept current (a resize, a phone turned sideways). */
export function useViewport(): Viewport {
  const [vp, setVp] = useState(readViewport);
  useEffect(() => {
    const on = () => setVp((prev) => { const n = readViewport(); return n.w === prev.w && n.h === prev.h ? prev : n; });
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return vp;
}

// ------------------------------------------------------------------ the held room's details

interface PanelRoom { id: string; room?: Room; members: RoomMember[]; error?: string }

/**
 * The room and members the chat needs. When it is the shell's open room (a board or docs page of the same room, or its
 * chat page with the chat popped out) the shell's own copies, kept live by the shell; otherwise read here once (and again
 * after a reconnect) and kept live from the same socket's member and room events.
 */
function usePanelRoom(roomId: string | undefined, shellRoom: Room | undefined, shellMembers: RoomMember[], meId: string, on: boolean): PanelRoom | undefined {
  const fromShell = !!roomId && shellRoom?.id === roomId;
  const [own, setOwn] = useState<PanelRoom>();
  // Kept as the shell has it, so when the page moves to another room the chat goes on drawing (no LOADING, no new feed)
  // while its own read below brings it up to date.
  useEffect(() => { if (fromShell && roomId && shellRoom) setOwn({ id: roomId, room: shellRoom, members: shellMembers }); }, [fromShell, roomId, shellRoom, shellMembers]);
  useEffect(() => {
    if (!roomId || fromShell || !on) return;
    let live = true;
    setOwn((prev) => (prev?.id === roomId ? prev : { id: roomId, members: [] }));
    const load = () => {
      Promise.all([api.getRoom(roomId), api.listMembers(roomId)])
        .then(([room, members]) => { if (live) setOwn({ id: roomId, room, members }); })
        .catch(() => { if (live) setOwn({ id: roomId, members: [], error: "That room doesn't exist or you're not in it." }); });
    };
    load();
    const offEvents = api.subscribe([roomId], (ev) => {
      if (ev.roomId !== roomId) return;
      if (ev.event === "member.joined" || ev.event === "member.left") {
        const m = ev.data as RoomMember;
        setOwn((p) => {
          if (!p || p.id !== roomId) return p;
          const rest = p.members.filter((x) => !(x.type === m.type && x.id === m.id));
          return { ...p, members: ev.event === "member.joined" ? [...rest, m] : rest };
        });
      } else if (ev.event === "member.updated") {
        const m = ev.data as RoomMember;
        setOwn((p) => (p && p.id === roomId ? {
          ...p, members: applyMemberUpdate(p.members, m), room: applyMyRole(p.room && applyMemberUpdateToRoom(p.room, m), roomId, m, meId),
        } : p));
      } else if (ev.event === "room.updated") {
        const d = ev.data as RoomUpdatedEvent;
        setOwn((p) => (p && p.id === roomId ? { ...p, room: applyRoomUpdatedToRoom(p.room, d) } : p));
      }
    });
    const offReconnect = api.onReconnect(load);
    return () => { live = false; offEvents(); offReconnect(); };
  }, [roomId, fromShell, on, meId]);
  if (!roomId) return undefined;
  if (fromShell) return { id: roomId, room: shellRoom, members: shellMembers };
  return own?.id === roomId ? own : { id: roomId, members: [] };
}

// ------------------------------------------------------------------ Escape

/** An open menu, picker, list or dialog inside the panel takes Escape first (they close on it themselves). */
const LAYERS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .is-picking, .dice-sheet';

/** Whether this Escape is the panel's: focus inside the panel itself, nothing of its own open to close first. */
export function escapeShrinks(e: { key: string; defaultPrevented: boolean; target: EventTarget | null }, panel: HTMLElement | null): boolean {
  if (e.key !== "Escape" || e.defaultPrevented || !panel) return false;
  const t = e.target as Node | null;
  if (!t || !panel.contains(t)) return false; // a dialog it opened in a portal, or anything outside it
  if ((t as Element).closest?.(LAYERS)) return false;
  return !panel.querySelector(LAYERS);
}

// ------------------------------------------------------------------ the panel

export interface FloatingChatProps {
  ctl: FloatChatControls;
  rooms: RoomSummary[] | undefined;
  meId: string;
  /** The shell's open room and its members (live): used when the chat holds that same room. */
  shellRoom?: Room;
  shellMembers: RoomMember[];
  onRead: (roomId: string, messageId: string) => void;
}

/**
 * A drag under way: which pointer, where it began, the rect then, whether the bar is shrunk, whether it began on the bar's
 * name, and for a resize which edge or corner.
 */
type Drag = { kind: "move" | "resize"; id: number; x: number; y: number; start: Rect; bar: boolean; onName: boolean; edge: Edge };

/** The resize grip: six dots in a triangle, the corner a window is pulled out by (drawn in currentColor, 3 px a dot). */
const GRIP = [
  "....#",
  ".....",
  "..#.#",
  ".....",
  "#.#.#",
];
/** The edges and corners that resize by a drag alone (the bottom right is the grip, a button the keyboard reaches). */
const DRAG_EDGES = EDGES.filter((e) => e !== "se");

export function FloatingChat({ ctl, rooms, meId, shellRoom, shellMembers, onRead }: FloatingChatProps) {
  const nav = useNavigate();
  const vp = useViewport();
  const phone = isPhoneWidth(vp.w);
  const panel = useRef<HTMLElement>(null);
  const [live, setLive] = useState<Rect>(); // the place while a drag or resize is under way
  const drag = useRef<Drag>();
  const liveRect = useRef<Rect>(); // the last place a drag drew (dropDrag keeps it)
  const pulled = useRef<{ id: number; y: number; moved: boolean }>();
  const roomId = ctl.heldRoomId;
  const shown = ctl.open && !ctl.shrunk;
  const data = usePanelRoom(roomId, shellRoom, shellMembers, meId, ctl.open);
  const summary = rooms?.find((r) => r.id === roomId);
  const label = summary ? roomLabel(summary) : data?.room ? roomLabel(data.room) : "Chat";
  const unread = summary && !shown ? summary.unread : 0;
  const groups = useMemo(() => pickerGroups(rooms), [rooms]);

  const stored = ctl.rect;
  const full = live ?? clampRect(stored, vp);
  const bar = live && ctl.shrunk ? barRect(live, vp) : barRect(stored ?? startRect(vp), vp);

  // The composer takes the caret only when a person asked for the chat (⧉, or opening the bar), once it is drawn.
  const { focusWanted, focusDone } = ctl;
  useEffect(() => {
    if (!focusWanted || !shown) return;
    if (phone) { focusDone(); return; } // a phone's keyboard would cover the drawer it just pulled up
    if (!data?.room) return;
    panel.current?.querySelector<HTMLTextAreaElement>(".compose textarea")?.focus({ preventScroll: true });
    focusDone();
  }, [focusWanted, shown, data?.room, focusDone, phone]);
  // Escape shrank it: the bar's name (it opens the chat again) takes the focus the chat had, so a keyboard keeps its place.
  const focusBar = useRef(false);
  useEffect(() => {
    if (!focusBar.current || !ctl.shrunk) return;
    focusBar.current = false;
    panel.current?.querySelector<HTMLElement>(".floatchat-barname, .floatchat-pull")?.focus({ preventScroll: true });
  }, [ctl.shrunk]);

  const visible = useCallback(() => document.visibilityState === "visible", []);

  if (!ctl.open) return null;

  // ---- drag and resize (desktop)
  const begin = (kind: Drag["kind"], e: ReactPointerEvent<HTMLElement>, edge: Edge) => {
    if (e.button !== 0) return;
    const el = e.target as HTMLElement;
    // The header's own controls (the picker, its buttons) work as controls; the grip and the bare header drag.
    if (kind === "move" && el.closest("select, option, button:not(.floatchat-grip):not(.floatchat-barname)")) return;
    e.preventDefault(); // no text selection, and the focus stays where it is (a doc's text, a model's view)
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = {
      kind, id: e.pointerId, x: e.clientX, y: e.clientY, start: ctl.shrunk ? { ...bar, h: full.h } : full, bar: ctl.shrunk,
      onName: !!el.closest(".floatchat-barname"), edge,
    };
  };
  const dragTo = (d: Drag, dx: number, dy: number) => (d.kind === "move" ? moveRect(d.start, dx, dy, vp, d.bar) : resizeEdge(d.start, d.edge, dx, dy, vp));
  const moveDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    const r = dragTo(d, dx, dy);
    liveRect.current = r;
    setLive(r);
  };
  /** The drag ended without its release reaching us (capture lost, a touch taken over): it stays where it was last drawn. */
  const dropDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = undefined;
    const last = liveRect.current;
    liveRect.current = undefined;
    setLive(undefined);
    if (last) ctl.moveTo(last);
  };
  const endDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = undefined;
    liveRect.current = undefined;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    const moved = Math.abs(dx) + Math.abs(dy) > 2;
    setLive(undefined);
    if (moved) ctl.moveTo(dragTo(d, dx, dy));
    else if (d.bar && d.onName) ctl.expand(); // a click (not a drag) on the bar's name opens it
  };
  const dragHandlers = (kind: Drag["kind"], edge: Edge = "se") => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => begin(kind, e, edge),
    onPointerMove: moveDrag,
    onPointerUp: endDrag,
    onPointerCancel: dropDrag,
    onLostPointerCapture: dropDrag,
  });
  const keyMove = (e: KeyboardEvent<HTMLElement>) => {
    const step = arrowStep(e.key, e.shiftKey);
    if (!step) return;
    e.preventDefault();
    ctl.moveTo(ctl.shrunk ? moveRect({ ...bar, h: full.h }, step[0], step[1], vp, true) : moveRect(full, step[0], step[1], vp));
  };
  const keyResize = (e: KeyboardEvent<HTMLElement>) => {
    const step = arrowStep(e.key, e.shiftKey);
    if (!step) return;
    e.preventDefault();
    ctl.moveTo(resizeRect(full, step[0], step[1], vp));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!shown || !escapeShrinks(e, panel.current)) return;
    e.preventDefault();
    focusBar.current = true;
    ctl.shrink();
  };

  const putBack = () => {
    const r = summary ?? data?.room;
    ctl.close();
    if (r) nav(tableHref(r) ?? `/r/${r.id}`);
  };

  const picker = (
    <select className="floatchat-pick" aria-label="Chat room" value={roomId ?? ""} onChange={(e) => { if (e.target.value) ctl.pick(e.target.value); }}>
      {!roomId && <option value="">Pick a room…</option>}
      {groups.map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.options.map((o) => <option key={o.id} value={o.id}>{optionText(o, roomId)}</option>)}
        </optgroup>
      ))}
    </select>
  );

  const body = (
    <div className="floatchat-body">
      {!roomId ? (
        <p className="floatchat-note">{groups.length ? "Pick a room to chat in." : "No rooms yet. Make one, or open an invite link."}</p>
      ) : data?.error ? (
        <p className="floatchat-note">{data.error}</p>
      ) : !data?.room ? (
        <p className="floatchat-note pix muted">LOADING…</p>
      ) : (
        <RoomChat key={data.room.id} room={data.room} members={data.members} meId={meId} onRead={onRead} visible={visible} narrow />
      )}
    </div>
  );
  const badge = unread > 0 ? <span className="badge pix" aria-hidden="true">{unread > 99 ? "99+" : unread}</span> : null;
  const barName = `${ctl.shrunk ? "Open the chat" : "The chat"}: ${label}${unread ? `, ${unread} unread` : ""}`;
  const closeBtn = <button type="button" className="iconbtn floatchat-close" onClick={ctl.close} aria-label="Close the floating chat" title="Close">✕</button>;

  // ---- phone: a drawer from the bottom
  if (phone) {
    const up = !ctl.shrunk;
    const pull = {
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        if ((e.target as HTMLElement).closest("select, .floatchat-close")) return;
        pulled.current = { id: e.pointerId, y: e.clientY, moved: false };
      },
      onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
        const p = pulled.current;
        if (p && p.id === e.pointerId && Math.abs(e.clientY - p.y) > 12) p.moved = true;
      },
      onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
        const p = pulled.current;
        pulled.current = undefined;
        if (!p || p.id !== e.pointerId || !p.moved) return;
        const dy = e.clientY - p.y;
        if (dy < -24 && !up) ctl.expand();
        else if (dy > 24 && up) ctl.shrink();
        // The click that follows a pull isn't a tap: ignore it.
        const stop = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
        window.addEventListener("click", stop, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 400);
      },
    };
    return (
      <section ref={panel} className={`floatchat is-drawer${up ? " is-up" : ""}`} aria-label={`Floating chat: ${label}`} onKeyDown={onKeyDown}
        style={up ? { height: drawerHeight(vp.h) } : undefined}>
        <div className="floatchat-handle" {...pull}>
          <button type="button" className="floatchat-pull" aria-expanded={up} onClick={() => (up ? ctl.shrink() : ctl.expand())}
            aria-label={up ? `Pull the chat down: ${label}` : `Pull up the chat: ${label}${unread ? `, ${unread} unread` : ""}`}>
            <span className="floatchat-nub" aria-hidden="true" />
            <PixelIcon rows={CHAT_ICON} width={18} />
            {!up && <span className="floatchat-barlabel">{label}</span>}
            {badge}
            <span className="floatchat-arrow pix" aria-hidden="true">{up ? "▼" : "▲"}</span>
          </button>
          {up && picker}
          {closeBtn}
        </div>
        {up && body}
      </section>
    );
  }

  // ---- desktop: shrunk to a bar
  if (ctl.shrunk) {
    return (
      <section ref={panel} className="floatchat is-bar" aria-label={`Floating chat: ${label}`} onKeyDown={onKeyDown}
        style={{ left: bar.x, top: bar.y, width: bar.w, height: bar.h }}>
        <div className="floatchat-head" {...dragHandlers("move")}>
          <button type="button" className="floatchat-grip" aria-label="Move the chat" title="Drag to move it; arrow keys move it too" onKeyDown={keyMove}>⠿</button>
          {/* A pointer's click is the drag's (endDrag: no move = open); Enter and Space click with detail 0. */}
          <button type="button" className="floatchat-barname" aria-label={barName} title="Open the chat"
            onClick={(e) => { if (e.detail === 0) ctl.expand(); }}>
            <PixelIcon rows={CHAT_ICON} width={18} />
            <span className="floatchat-barlabel">{label}</span>
            {badge}
          </button>
          {closeBtn}
        </div>
      </section>
    );
  }

  // ---- desktop: the window
  return (
    <section ref={panel} className={`floatchat${live ? (drag.current?.kind === "resize" ? ` is-resizing rs-${drag.current.edge}` : " is-moving") : ""}`}
      aria-label={`Floating chat: ${label}`} onKeyDown={onKeyDown} style={{ left: full.x, top: full.y, width: full.w, height: full.h }}>
      {/* Every edge and corner resizes (a pointer only; the grip below is the keyboard's way): thin strips over the border. */}
      {DRAG_EDGES.map((edge) => (
        <div key={edge} className={`floatchat-edge e-${edge}`} aria-hidden="true" title="Drag to resize" {...dragHandlers("resize", edge)} />
      ))}
      <div className="floatchat-head" {...dragHandlers("move")}>
        <button type="button" className="floatchat-grip" aria-label="Move the chat" title="Drag to move it; arrow keys move it too" onKeyDown={keyMove}>⠿</button>
        {picker}
        <span className="floatchat-spacer" />
        {roomId && (
          <button type="button" className="iconbtn" onClick={putBack} aria-label="Put the chat back in its room" title="Back to the room's page">⤓</button>
        )}
        <button type="button" className="iconbtn" onClick={ctl.shrink} aria-label="Shrink the chat to a bar" title="Shrink (Esc)">▁</button>
        {closeBtn}
      </div>
      {body}
      <button type="button" className="floatchat-resize" aria-label="Resize the chat (arrow keys)" title="Drag to resize"
        onKeyDown={keyResize} {...dragHandlers("resize", "se")}><PixelIcon rows={GRIP} width={15} /></button>
    </section>
  );
}

// ------------------------------------------------------------------ the ways in, and the room page's note

/** ⧉ on a room's header (chat, board, docs): pop this room's chat out. Hidden on a phone (CHAT on the spine there). */
export function PopOutButton({ roomId }: { roomId: string }) {
  const fc = useFloatChat();
  if (!fc) return null;
  const held = fc.heldRoomId === roomId;
  return (
    <button type="button" className="iconbtn float-pop" aria-pressed={held}
      onClick={() => (held ? fc.close() : fc.popOut(roomId))}
      aria-label={held ? "Put the chat back in the room" : "Pop the chat out"}
      title={held ? "Put the chat back in the room" : "Pop the chat out: it floats over any page"}>
      <PixelIcon rows={CHAT_ICON} width={18} />
    </button>
  );
}

/** The room's chat page while its chat is in the floating chat: one composer per room, so a note here instead. */
export function PoppedOut({ roomName, dm }: { roomName: string; dm?: boolean }) {
  const fc = useFloatChat();
  if (!fc) return null;
  return (
    <div className="popped-out" role="status">
      <p className="pix">{dm ? "@" : "#"}{roomName.toUpperCase()} IS IN THE FLOATING CHAT</p>
      <p className="muted small">It floats over every page, so you can keep talking while you work on a board, a doc or a model.</p>
      <div className="row">
        {fc.shrunk && <button type="button" className="btn pix" onClick={fc.expand}>SHOW IT</button>}
        <button type="button" className={`btn pix${fc.shrunk ? " btn-ghost" : ""}`} onClick={fc.close}>PUT IT BACK HERE</button>
      </div>
    </div>
  );
}
