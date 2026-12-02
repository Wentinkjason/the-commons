// NotificationBell: the bell in the room header with my unread-notification count (hidden at 0) and a panel of
// notifications: "<who> mentioned you in <room>: <excerpt>" with a relative time. Clicking one marks it read and
// opens that room; "MARK ALL READ" clears the badge. A notification.created socket event (S5 user channel: it
// arrives with no room subscription) bumps the badge and prepends to the panel live.
// WHY: @mentions were stored server-side (S3) with no way to see them; this is the S5 surface for them.
// Every user string is rendered as React text, never as HTML. Phone width: the panel pins under the header.
// Works when: a mention from another tab lights the badge without a reload, and a click lands in the room with
// the count down by one. Stale when: a second notification kind arrives (then `line()` needs a case for it).
// Repair: the reducer, relative time and the mount cache live in notification-state.ts (unit-tested); the cache is
// keyed by `meId`, so a different account signing in on this tab never sees the last one's list. After the socket
// reconnects the bell re-reads GET /notifications (a mention sent while it was down never came as an event).
// A7a: a mention by an agent carries the AGENT tag after its name.
import type { NotificationView } from "@commons/shared";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { AgentBadge } from "./AgentBadge";
import { EmptyState } from "../home/EmptyState";
import { bellSeed, reduceBell, relativeTime, rememberBell } from "./notification-state";

const PAGE = 30;

/** One line of text for a notification; plain strings only. */
function line(n: NotificationView): { who: string; where: string } {
  if (!n.roomId) return { who: "Someone", where: "a room you can't open now" };
  return { who: n.by?.name ?? "Someone", where: n.dm ? "a direct message" : `#${n.roomName ?? "a room"}` };
}

/** 10x9 pixel bell drawn in currentColor, so it takes the header's colours. */
const BELL = ["....##....", "...####...", "..######..", "..######..", "..######..", ".########.", "##########", "..........", "....##...."];
function BellIcon() {
  return (
    <svg width="20" height="18" viewBox="0 0 10 9" shapeRendering="crispEdges" aria-hidden="true">
      {BELL.flatMap((row, y) => [...row].map((c, x) => (c === "#" ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="currentColor" /> : null)))}
    </svg>
  );
}

export function NotificationBell({ meId }: { meId: string }) {
  const nav = useNavigate();
  const [state, dispatch] = useReducer(reduceBell, meId, bellSeed);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [, tick] = useState(0);
  const wrap = useRef<HTMLSpanElement>(null);

  useEffect(() => { rememberBell(meId, state); }, [meId, state]);

  const load = useCallback(async (before?: string) => {
    setLoading(true);
    setError(undefined);
    try {
      const page = await api.listNotifications(before ? { before, limit: PAGE } : { limit: PAGE });
      dispatch({ type: "page", page, append: !!before });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load notifications.");
    } finally {
      setLoading(false);
    }
  }, []);

  // First page (and the unread count) on mount; live events after that.
  useEffect(() => { void load(); }, [load]);
  useEffect(() => api.subscribe([], (ev) => {
    if (ev.event === "notification.created") dispatch({ type: "live", n: ev.data as NotificationView });
  }), []);
  // Events sent while the socket was down are gone: re-read the count (and list) when it comes back.
  useEffect(() => api.onReconnect(() => void load()), [load]);

  // While open: re-sync once, keep relative times fresh, close on Escape or a click outside.
  useEffect(() => {
    if (!open) return;
    void load();
    const t = setInterval(() => tick((x) => x + 1), 30_000);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onDown = (e: MouseEvent | TouchEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    return () => {
      clearInterval(t);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [open, load]);

  async function markRead(ids: string[] | "all") {
    const at = new Date().toISOString();
    dispatch(ids === "all" ? { type: "read", all: true, at } : { type: "read", ids, at });
    try {
      const { unread } = await api.markNotificationsRead(ids === "all" ? { all: true } : { ids });
      dispatch({ type: "unread", unread });
    } catch { /* the next open re-syncs from the server */ }
  }

  async function openOne(n: NotificationView) {
    // Wait for the mark before navigating: the room view (and this bell inside it) remounts and re-reads the count.
    if (!n.readAt) await markRead([n.id]);
    if (n.roomId) {
      setOpen(false);
      nav(`/r/${n.roomId}`);
    }
  }

  const { items, unread, hasMore } = state;
  const label = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";
  return (
    <span className="nbell" ref={wrap}>
      <button type="button" className="iconbtn nbell-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog" aria-label={label} title={label}>
        <BellIcon />
        {unread > 0 && <span className="nbell-badge pix" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="nbell-panel" role="dialog" aria-label="Notifications">
          <div className="nbell-head">
            <span className="pix">NOTIFICATIONS</span>
            <span className="head-spacer" />
            <button type="button" className="nbell-all pix" onClick={() => void markRead("all")} disabled={unread === 0}>MARK ALL READ</button>
            <button type="button" className="iconbtn" onClick={() => setOpen(false)} aria-label="Close notifications">✕</button>
          </div>
          {error && <div className="compose-error" role="alert">{error}</div>}
          {items.length === 0 && !loading && !error && <EmptyState art="empty-no-notifications" size="small" title="Nothing yet. When someone @mentions you, it shows up here." />}
          <ul className="nbell-list">
            {items.map((n) => {
              const { who, where } = line(n);
              return (
                <li key={n.id}>
                  <button type="button" className={`nbell-item${n.readAt ? "" : " unread"}${n.roomId ? "" : " gone"}`} onClick={() => void openOne(n)}>
                    <span className="nbell-line"><b>{who}</b>{n.roomId && n.by?.isAgent && <AgentBadge who={n.by} showOwner={false} focusable={false} />} mentioned you in <b>{where}</b>{n.excerpt ? ":" : ""}</span>
                    {n.excerpt && <span className="nbell-excerpt">{n.excerpt}</span>}
                    <time className="nbell-time" dateTime={n.createdAt} title={new Date(n.createdAt).toLocaleString()}>{relativeTime(n.createdAt)}</time>
                  </button>
                </li>
              );
            })}
          </ul>
          {loading && <p className="nbell-empty pix muted">LOADING…</p>}
          {hasMore && !loading && (
            <button type="button" className="older pix nbell-more" onClick={() => void load(items[items.length - 1]?.id)}>▼ OLDER</button>
          )}
        </div>
      )}
    </span>
  );
}
