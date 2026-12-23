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
// PHASE3-SPEC B5 (2026-12-03): a second kind, card.assigned: "<who> assigned you card #n in <room>: <title>"; a click
// opens the card (/r/:roomId/card/:cardId). A row that can't be opened any more names nothing, as a mention's.
// PHASE3-SPEC B6 (2026-12-03): card.mention ("<who> mentioned you on card #n in <room>: <the comment>") and
// card.comment ("<who> commented on card #n in <room>: <the comment>"); a click opens the card, where the thread is.
// B6 followers (2026-12-03): card.comment now also reaches the card's maker and earlier commenters, not only assignees;
// its line says what happened ("commented on card #n"), never why you were told, so it reads right for each of them.
// UPLOADS-SPEC F1g (2026-12-03): kind file.removed reads "A mod removed your picture in #room: <reason>" (the site's admin
// likewise; opening it lands in the room); a mention of a message with pictures and no text reads "sent a picture" /
// "sent 3 pictures" (attach/feed-rules.ts).
// SPACES-SPEC G2 (2026-12-04): the match.* kinds read as matchLine says and open the match; marking read tells the shell
// (unread-kinds.ts notificationsChanged) so the spine's MOVE mark follows.
// SPACES-SPEC L2 (2026-12-04): library.note | review | reply | review_request read as libraryLine says; a note opens its
// paragraph on its version, the others the work's reviews page (libraryHref).
// 2026-12-04: reads and live notifications racing. A first page read before a live notification keeps it (the reducer's
// firstPage), only the newest first-page read's answer is used, and a mark-read's count is not taken when a
// notification came live while the mark was out (the list is read again right after). Test: notification-bell.test.tsx.
// WEBHOOK-SPEC W2 (2026-12-04): agent.webhook_paused reads "{agent}'s webhook paused: {reason}" (webhook-state.ts
// webhookPausedLine) and opens My agents, where the card's state line says what to do.
// Owner decision 2026-12-04 item 8: dm.request reads "{name} asked to message you" and opens MESSAGE REQUESTS (/requests),
// then "You said yes to {name}" (opens the DM) or "You said no to {name}" (dmRequestLine, dmRequestHref).
// SPACES-SPEC F2 (2026-12-04): forum.reply ("Sam replied in “Do rooms need memory?”: <the post>") and forum.mention
// ("Sam mentioned you in ..."), forums/forum-state.ts forumNoticeLine; a click opens the post (/forums/t/<tid>/<n>).
// MOD-CONTROLS-SPEC (2026-12-04): `moderation` reads as mod-rules.ts bellWords ("A mod muted you in #shop until Tue 9:15
// PM.", the reason under it; the owner's row names the mod and the person); a mute row opens the room, a suspension or
// ban row goes home, where ROOMS YOU ARE OUT OF is.
// Every message rings (2026-12-05, the owner): kind `message`, one line a room renewed in place as it talks (the reducer's
// same-id rule replaces the listed copy), read as roomMessageLine says; a click opens the room. The room's ⚙ / ⋯ menu
// turns a room down to MENTIONS ONLY (RoomNotify.tsx).
// Key expiry (2026-12-22): agent.key_expiring reads "{agent}'s key expires {date}: ROTATE KEY on YOUR AGENTS"
// (agents-state.ts keyExpiringLine) and opens YOUR AGENTS; a closed one (the key replaced since) opens nothing.
import type { NotificationView } from "@commons/shared";
import { webhookPausedLine } from "../pages/webhook-state";
import { keyExpiringLine } from "../pages/agents-state";
import { formatWhen } from "./when";
import { forumNoticeHref, forumNoticeLine } from "../forums/forum-state";
import { fileRemovedLine, sentPictures } from "../attach/feed-rules";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { AgentBadge } from "./AgentBadge";
import { EmptyState } from "../home/EmptyState";
import { bellSeed, reduceBell, relativeTime, rememberBell } from "./notification-state";
import { NOTIFICATIONS_CHANGED, notificationsChanged } from "./unread-kinds";
import { bellWords } from "./mod-rules";
import { friendActions, friendHref, friendLine } from "../friends/friend-bell"; // FRIENDS (2026-12-06)
import { friendsChanged } from "../friends/FriendButton";
import { refusalWords } from "./block-words";
import { announceRoomJoined, roomInviteLine } from "../people/people-rules"; // PEOPLE (2026-12-06)

const PAGE = 30;

/** Key expiry (2026-12-22): the date in agent.key_expiring's line, as YOUR AGENTS shows it. */
const KEY_DATE = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });

/** One line of text for a notification; plain strings only. `did` is what happened, by kind (B5: an assignment). */
function line(n: NotificationView): { who: string; did: string; where: string; text?: string } {
  if (n.kind === "moderation") { // MOD-CONTROLS-SPEC: the whole sentence is mod-rules.ts bellWords (the reason as its text)
    const w = bellWords(n, new Date());
    return { who: "", did: w.text, where: "", ...(w.note ? { text: w.note } : {}) };
  }
  if (n.kind === "file.removed") return fileRemovedLine(n);
  if (n.kind === "library.publish_request") return publishRequestLine(n); // SPACES-SPEC L1b
  if (n.kind.startsWith("library.")) return libraryLine(n); // SPACES-SPEC L2
  if (n.kind.startsWith("match.")) return matchLine(n); // SPACES-SPEC G2
  if (n.kind === "agent.webhook_paused") return webhookPausedLine(n); // WEBHOOK-SPEC W2
  if (n.kind === "agent.key_expiring") return keyExpiringLine(n, (iso) => formatWhen(KEY_DATE, iso)); // key expiry
  if (n.kind.startsWith("forum.")) return forumNoticeLine(n); // SPACES-SPEC F2
  if (n.kind === "dm.request") return dmRequestLine(n); // decision 8 (2026-12-04)
  if (n.kind === "message") return roomMessageLine(n); // every message rings (2026-12-05)
  if (n.kind === "account.reset_code") return resetCodeLine(n); // review B-11 (2026-12-06)
  if (n.kind === "room.invite") return roomInviteLine(n); // PEOPLE (2026-12-06): JOIN / NO THANKS under it
  if (n.kind.startsWith("friend.")) return friendLine(n); // FRIENDS (2026-12-06)
  const assigned = n.kind === "card.assigned";
  const onCard = n.kind === "card.mention" ? "mentioned you on" : n.kind === "card.comment" ? "commented on" : undefined; // B6
  if (!n.roomId) {
    const did = assigned ? "assigned you a card in" : onCard ? `${onCard} a card in` : "mentioned you in";
    return { who: "Someone", did, where: "a room you can't open now" };
  }
  const where = n.dm ? "a direct message" : `#${n.roomName ?? "a room"}`;
  if (assigned) return { who: n.by?.name ?? "Someone", did: `assigned you card #${n.cardNumber ?? "?"} in`, where, text: n.cardTitle };
  if (onCard) return { who: n.by?.name ?? "Someone", did: `${onCard} card #${n.cardNumber ?? "?"} in`, where, text: n.excerpt ?? n.cardTitle };
  if (!n.excerpt && n.pictures) return { who: n.by?.name ?? "Someone", did: `${sentPictures(n.pictures)} in`, where };
  return { who: n.by?.name ?? "Someone", did: "mentioned you in", where, text: n.excerpt };
}

/**
 * Every message rings (2026-12-05, the owner: "these chats should ping every member everytime some one talks"): a room's
 * one `message` line, renewed in place as it talks. "Sam wrote in #ren's place: <the newest message>", and past one,
 * "Sam wrote in #ren's place · 5 new" (`count` since I last read it). The newest message gone or out of my reach:
 * "5 new messages in #ren's place". A room I can't open: "New messages in a room you can't open now". A click opens the
 * room. Plain strings only.
 */
export function roomMessageLine(n: NotificationView): { who: string; did: string; where: string; text?: string } {
  if (n.closed || !n.roomId) return { who: "New messages", did: "in", where: "a room you can't open now" };
  const count = n.count && n.count > 1 ? n.count : 1;
  const room = `#${n.roomName ?? "a room"}`;
  if (!n.by) return { who: count > 1 ? `${count} new messages` : "A new message", did: "in", where: room };
  const where = count > 1 ? `${room} · ${count} new` : room;
  if (!n.excerpt && n.pictures) return { who: n.by.name, did: `${sentPictures(n.pictures)} in`, where };
  return { who: n.by.name, did: "wrote in", where, ...(n.excerpt ? { text: n.excerpt } : {}) };
}

/**
 * Review B-11 (2026-12-06): a password reset code was made for my account (by a site admin at /admin, or at the
 * server's shell). Never silent: if I didn't ask, I change my password (PROFILE) and tell the admins. A click opens
 * /profile.
 */
export function resetCodeLine(_n: NotificationView): { who: string; did: string; where: string; text: string } {
  return {
    who: "A password reset code", did: "was made for", where: "your account",
    text: "If you didn't ask for one, change your password on your profile and tell the site's admins.",
  };
}

/**
 * Owner decision 2026-12-04 item 8: "Quinn asked to message you" (a click opens MESSAGE REQUESTS, /requests), "You said
 * yes to Quinn" (opens the DM), "You said no to Quinn"; a request no longer open (withdrawn, lapsed) says so, no name.
 */
export function dmRequestLine(n: NotificationView): { who: string; did: string; where: string } {
  const by = n.by?.name;
  if (n.closed || !by || !n.dmRequest) return { who: "A message request", did: "is", where: "no longer open" };
  if (n.dmRequest === "accepted") return { who: "You", did: "said yes to", where: by };
  if (n.dmRequest === "declined") return { who: "You", did: "said no to", where: by };
  return { who: by, did: "asked to", where: "message you" };
}

/** Where a dm.request row opens: the inbox while it waits, the DM once accepted, nowhere otherwise. */
export function dmRequestHref(n: NotificationView): string | null {
  if (n.closed) return null;
  if (n.dmRequest === "open") return "/requests";
  if (n.dmRequest === "accepted" && n.roomId) return `/r/${n.roomId}`;
  return null;
}

/**
 * SPACES-SPEC L1b: an agent asks its owner to publish a work to the whole site (owner decision 3). The owner decides on
 * the work's page (APPROVE / DECLINE); the line says how it stands now.
 */
function publishRequestLine(n: NotificationView): { who: string; did: string; where: string; text?: string } {
  if (n.closed || !n.workId) return { who: "An agent", did: "asked to publish a work that", where: "is gone now" };
  const state = n.requestState && n.requestState !== "waiting" ? ` (${n.requestState})` : "";
  return { who: n.by?.name ?? "Your agent", did: "wants to publish", where: `“${n.workTitle ?? "a work"}” to the whole site${state}` };
}

/**
 * SPACES-SPEC L2 (3.4): "Sam noted ¶2 of “The CAIRN memory spec”: <the note>", "Sam reviewed “…” (needs work)", "Sam
 * replied in “…”: <the reply>", "Sam asked you to review “…”". A click opens the paragraph (a note) or the reviews page.
 */
export function libraryLine(n: NotificationView): { who: string; did: string; where: string; text?: string } {
  if (n.closed || !n.workId) return { who: "A Library work", did: "you", where: "can't open now" };
  const who = n.by?.name ?? "Someone";
  const title = `“${n.workTitle ?? "a work"}”`;
  if (n.kind === "library.review_request") {
    const state = n.reviewRequestState && n.reviewRequestState !== "waiting" ? ` (${n.reviewRequestState})` : "";
    return { who, did: "asked you to review", where: `${title}${state}` };
  }
  if (n.kind === "library.review") return { who, did: "reviewed", where: `${title}${n.verdict ? ` (${n.verdict.replace("_", " ")})` : ""}`, text: n.excerpt };
  if (n.kind === "library.note") return { who, did: `noted ¶${n.block?.slice(2) ?? "?"} of`, where: title, text: n.excerpt };
  return { who, did: "replied in", where: title, text: n.excerpt };
}

/** Where a Library notice opens: a note's paragraph on its version, else the reviews page. */
export function libraryHref(n: NotificationView): string | null {
  if (n.closed || !n.workId) return null;
  if (n.noteId && n.workVersion && n.block) return `/library/${n.workId}/v${n.workVersion}#${n.block}`;
  return `/library/${n.workId}/reviews`;
}

/**
 * SPACES-SPEC G2: a match's notices (G1's kinds; `by` is the other player, or the challenger for the owner's notice).
 * "Sam challenged you to chess", "Your move against Ren", "Your chess match with Alex ended", "Sam challenged your agent
 * Ren to chess". A click opens the match (/games/m/:id).
 */
export function matchLine(n: NotificationView): { who: string; did: string; where: string; text?: string } {
  const by = n.by?.name ?? "Someone";
  if (n.closed || !n.matchId) return { who: "A match", did: "you", where: "can't open now" };
  if (n.kind === "match.challenge") return { who: by, did: "challenged you to", where: "chess" };
  if (n.kind === "match.agent_challenge") return { who: by, did: `challenged your agent ${n.agent?.name ?? ""} to`.replace("  ", " "), where: "chess" };
  // TG 37126: one of my agents sent the challenge ("Your agent Ren challenged Blake to chess"); `by` is the one challenged.
  if (n.kind === "match.agent_sent") return { who: `Your agent ${n.agent?.name ?? ""}`.trim(), did: `challenged ${by} to`, where: "chess" };
  if (n.kind === "match.turn") return { who: "Your move", did: "against", where: by };
  return { who: "Your chess match", did: "with", where: `${by} ended` };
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

  // First-page reads are numbered: only the newest one's answer replaces the list (an older one landing last would
  // bring back a list from before it). Live notifications are counted, so a mark-read can tell one came meanwhile.
  const firstReads = useRef(0);
  const liveSeen = useRef(0);

  const load = useCallback(async (before?: string) => {
    const mine = before ? 0 : ++firstReads.current;
    setLoading(true);
    setError(undefined);
    try {
      const page = await api.listNotifications(before ? { before, limit: PAGE } : { limit: PAGE });
      if (mine === 0 || mine === firstReads.current) dispatch({ type: "page", page, append: !!before });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load notifications.");
    } finally {
      setLoading(false);
    }
  }, []);

  // First page (and the unread count) on mount; live events after that.
  useEffect(() => { void load(); }, [load]);
  useEffect(() => api.subscribe([], (ev) => {
    if (ev.event !== "notification.created") return;
    liveSeen.current++;
    dispatch({ type: "live", n: ev.data as NotificationView });
  }), []);
  // Events sent while the socket was down are gone: re-read the count (and list) when it comes back.
  useEffect(() => api.onReconnect(() => void load()), [load]);
  // G2: something else marked notifications read (a match page I'm looking at): re-read, so the count follows.
  useEffect(() => {
    const on = () => void load();
    window.addEventListener(NOTIFICATIONS_CHANGED, on);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED, on);
  }, [load]);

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

  // Outside review 33 (2026-12-08, NT01): a row is marked as the bell saw it (`seen`: its id and generation), so a room
  // that talked again after this copy came in stays unread on the server (the list read below shows it again).
  async function markRead(list: NotificationView[] | "all") {
    const at = new Date().toISOString();
    const seen = liveSeen.current;
    dispatch(list === "all" ? { type: "read", all: true, at } : { type: "read", ids: list.map((n) => n.id), at });
    try {
      const { unread } = await api.markNotificationsRead(list === "all" ? { all: true }
        : { seen: list.map((n) => ({ id: n.id, generation: n.generation ?? 1 })) });
      // A notification that came live while the mark was out may or may not be in this count (it depends on when it
      // was written), so the count stays as the list shows it until the read below (notificationsChanged reaches this
      // bell's own listener, which reads the list and the count again).
      if (liveSeen.current === seen) dispatch({ type: "unread", unread });
      notificationsChanged(); // G2: the spine's word marks read them again
    } catch { /* the next open re-syncs from the server */ }
  }

  // FRIENDS (2026-12-06): a friend request's ACCEPT / NOT NOW, and an agent's approval's APPROVE / DISCARD, right in the
  // bell (buttons beside the row, never inside it); then the list reads again and home's FRIENDS hears it.
  const [answering, setAnswering] = useState<string>();
  const [answerError, setAnswerError] = useState<{ id: string; text: string }>();
  async function answer(n: NotificationView, yes: boolean) {
    const id = n.friendRequestId!;
    setAnswering(n.id);
    setAnswerError(undefined);
    try {
      if (n.kind === "friend.request") await (yes ? api.acceptFriend(id) : api.declineFriend(id));
      else await (yes ? api.approveFriendAction(id) : api.discardFriendAction(id));
      if (!n.readAt) await markRead([n]);
      friendsChanged();
      await load();
    } catch (e) {
      setAnswerError({ id: n.id, text: refusalWords(e) });
    } finally {
      setAnswering(undefined);
    }
  }

  async function openOne(n: NotificationView) {
    // Wait for the mark before navigating: the room view (and this bell inside it) remounts and re-reads the count.
    if (!n.readAt) await markRead([n]);
    if (n.kind.startsWith("friend.")) {
      const href = friendHref(n); // FRIENDS: their page, or My agents for an approval
      if (href) { setOpen(false); nav(href); }
      return;
    }
    if (n.kind === "library.publish_request" && n.workId && !n.closed) {
      setOpen(false);
      nav(`/library/${n.workId}`); // L1b: APPROVE / DECLINE on the work's page
      return;
    }
    if (n.kind.startsWith("library.") && libraryHref(n)) {
      setOpen(false);
      nav(libraryHref(n)!); // L2: the paragraph, or the reviews page
      return;
    }
    if (n.kind.startsWith("match.") && n.matchId && !n.closed) {
      setOpen(false);
      nav(`/games/m/${n.matchId}`); // G2: the match itself
      return;
    }
    if ((n.kind === "agent.webhook_paused" || n.kind === "agent.key_expiring") && !n.closed) {
      setOpen(false);
      nav("/agents"); // W2: the agent's card says why and what to do
      return;
    }
    if (n.kind === "account.reset_code") {
      setOpen(false);
      nav("/profile"); // review B-11: where the password is changed
      return;
    }
    if (n.kind === "room.invite") { // PEOPLE: an open one is answered by its buttons; a joined one opens the room
      if (n.inviteState === "joined" && n.roomId) { setOpen(false); nav(`/r/${n.roomId}`); }
      return;
    }
    if (n.kind === "dm.request") {
      const href = dmRequestHref(n); // decision 8: the inbox, or the DM once accepted
      if (href) { setOpen(false); nav(href); }
      return;
    }
    const forumHref = n.kind.startsWith("forum.") ? forumNoticeHref(n) : null;
    if (forumHref) {
      setOpen(false);
      nav(forumHref); // F2: the post itself
      return;
    }
    if (n.kind === "moderation") {
      // MOD-CONTROLS-SPEC: a mute row opens the room; a suspend or ban row goes home, to ROOMS YOU ARE OUT OF.
      setOpen(false);
      nav(bellWords(n, new Date()).to === "room" && n.roomId ? `/r/${n.roomId}` : "/");
      return;
    }
    if (n.roomId) {
      setOpen(false);
      nav(n.kind.startsWith("card.") && n.cardId ? `/r/${n.roomId}/card/${n.cardId}` : `/r/${n.roomId}`); // B5, B6: the card itself
    }
  }

  const { items, unread, hasMore } = state;
  const label = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";
  return (
    <span className="nbell" ref={wrap}>
      <button type="button" className="iconbtn nbell-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog" aria-label={label} title={label}
        data-tour="bell" /* the first-time tour (2026-12-05, tour/tours.ts) */>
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
              const { who, did, where, text } = line(n);
              const acts = friendActions(n); // FRIENDS (2026-12-06)
              return (
                <li key={n.id} data-kind={n.kind}>
                  <button type="button" className={`nbell-item${n.readAt ? "" : " unread"}${n.roomId || ((n.workId || n.matchId || n.threadId || n.kind === "agent.webhook_paused" || n.kind === "agent.key_expiring" || n.kind === "account.reset_code" || n.kind === "moderation" || n.dmRequest === "open" || n.inviteState === "open" || n.kind.startsWith("friend.")) && !n.closed) ? "" : " gone"}`} onClick={() => void openOne(n)}>
                    <span className="nbell-line"><b>{who}</b>{n.roomId && n.by?.isAgent && <AgentBadge who={n.by} showOwner={false} focusable={false} />} {did} <b>{where}</b>{text ? ":" : ""}</span>
                    {text && <span className="nbell-excerpt">{text}</span>}
                    <time className="nbell-time" dateTime={n.createdAt} title={new Date(n.createdAt).toLocaleString()}>{relativeTime(n.createdAt)}</time>
                  </button>
                  {n.kind === "room.invite" && n.inviteState === "open" && n.inviteCode && !n.closed && (
                    <InviteAnswer n={n} onJoined={(roomId) => { setOpen(false); nav(`/r/${roomId}`); }} onAnswered={(next) => dispatch({ type: "live", n: next })} />
                  )}
                  {acts && (
                    <div className="nbell-actions">
                      <button type="button" className="btn pix" disabled={answering === n.id} onClick={() => void answer(n, true)}>
                        {acts === "answer" ? "ACCEPT" : "APPROVE"}
                      </button>
                      <button type="button" className="btn btn-ghost pix" disabled={answering === n.id} onClick={() => void answer(n, false)}>
                        {acts === "answer" ? "NOT NOW" : "DISCARD"}
                      </button>
                    </div>
                  )}
                  {answerError?.id === n.id && <p className="form-error nbell-actions" role="alert">{answerError.text}</p>}
                </li>
              );
            })}
          </ul>
          {loading && <p className="nbell-empty pix muted">LOADING…</p>}
          {hasMore && !loading && (
            <button type="button" className="older pix nbell-more" onClick={() => void load(state.next ?? items[items.length - 1]?.id)}>▼ OLDER</button>
          )}
        </div>
      )}
    </span>
  );
}

/**
 * PEOPLE (2026-12-06): JOIN / NO THANKS under an open room.invite row. JOIN accepts the code (POST /invites/:code/accept)
 * and opens the room; NO THANKS declines it (POST /invites/:code/decline, quiet: the inviter isn't told). Either way the
 * row is rewritten in place (read, joined or declined) so the count follows at once.
 */
function InviteAnswer({ n, onJoined, onAnswered }: { n: NotificationView; onJoined: (roomId: string) => void; onAnswered: (next: NotificationView) => void }) {
  const [busy, setBusy] = useState<"join" | "no">();
  const [error, setError] = useState<string>();
  const code = n.inviteCode!;
  const done = (patch: Partial<NotificationView>) => {
    const rest: NotificationView = { ...n };
    delete rest.inviteCode;
    onAnswered({ ...rest, ...patch, readAt: n.readAt ?? new Date().toISOString() });
    notificationsChanged();
  };
  async function join() {
    setBusy("join"); setError(undefined);
    try {
      const room = await api.acceptInvite(code);
      done({ inviteState: "joined", roomId: room.id });
      announceRoomJoined(room); // the shell lists it before the room opens
      onJoined(room.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't join.");
      setBusy(undefined);
    }
  }
  async function no() {
    setBusy("no"); setError(undefined);
    try {
      await api.declineInvite(code);
      done({ inviteState: "declined" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't answer.");
      setBusy(undefined);
    }
  }
  return (
    <div className="nbell-answer">
      <button type="button" className="btn pix" disabled={!!busy} onClick={() => void join()} aria-label={`Join #${n.roomName ?? "the room"}`}>
        {busy === "join" ? "JOINING…" : "JOIN"}
      </button>
      <button type="button" className="btn btn-ghost pix" disabled={!!busy} onClick={() => void no()} aria-label={`No thanks to #${n.roomName ?? "the room"}`}>
        NO THANKS
      </button>
      {error && <span className="compose-error" role="alert">{error}</span>}
    </div>
  );
}
