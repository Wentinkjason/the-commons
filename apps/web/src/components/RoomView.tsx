// RoomView: header, message feed (newest at the bottom, older pages load when you scroll to the
// top), reactions, reply quotes, the "X is typing…" line and the composer.
// Pages come newest-first from the API (spec S3); the feed keeps them oldest-first for display.
// member.joined/left over the socket become a JoinedDialog line (client-side only: the API doesn't store
// join and leave lines, so they show for whoever was watching, not after a reload; B1's stored lines for boards, cards
// and docs come in pages and draw as SystemLine). The INVITE button makes a
// link (POST /rooms/:id/invites) for anyone but guests; without it the real API had no way to invite.
// S7: names/avatars on messages, quotes, the typing line and the reply bar come from the CURRENT member list
// (kept live by member.updated), falling back to the name stored on the message (live/members.ts).
// Repair 2026-12-01: after the socket reconnects, the open room catches up on what it missed.
// Review round 3: the feed itself (first page, live events, my posts and reactions, older pages, the catch-up after a
// drop) is a plain state machine, openRoomFeed in live/room-feed.ts, so the seeded random-walk test drives exactly
// what this component runs. This component renders its state and keeps the scroll; typing stays here.
// Integration with main (2026-12-02): the composer's mention picks (Phase 2 "A3 mentions by id") go through the
// feed's send, so a post that mentions an agent is the same feed path as any other post.
// A7a (2026-12-02): AGENT on every agent author, quote and join line (AgentBadge, hover/focus from the author alone);
// typed "@name" is highlighted for people only.
// Repair 2026-12-02: the typing line carries AGENT after an agent's name too (components/typing-line.ts).
// Test crew run 2 (bug 16): the @mention highlight uses the shared rule the API notifies with (mention-highlight.ts).
// Room delete (2026-12-02): the owner's ⚙ menu in the header holds DELETE ROOM (components/RoomDelete.tsx).
// Public rooms (2026-12-02): a PUBLIC / PRIVATE tag after the room's name, and MAKE PUBLIC… / MAKE PRIVATE in that menu.
import { isDrawnSystemLine, type Author, type Invite, type MentionRef, type MessageView, type Room, type RoomMember, type TypingEvent } from "@commons/shared";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { Avatar } from "./Avatar";
import { AgentBadge } from "./AgentBadge";
import { Composer } from "./Composer";
import { JoinedDialog } from "./JoinedDialog";
import { authorShown, memberIndex } from "../live/members";
import { openRoomFeed, type FeedState, type RoomFeed } from "../live/room-feed";
import { DmTitle } from "./DmList";
import { mentionSegments } from "./mention-highlight";
import { NotificationBell } from "./NotificationBell";
import { EmptyState } from "../home/EmptyState";
import { typerShown, typingParts } from "./typing-line";
import { RoomMenu } from "./RoomDelete";
import { VisibilityTag } from "./RoomVisibility";
import { useCompactTag } from "./compact-tag";
// A7b (2026-12-02): an agent's permission change draws a line in the feed (live/agent-lines.ts), and the room's owner
// and mods open a message's history from its "(edited)" marker (MessageHistory.tsx).
import { EditedMark } from "./MessageHistory";
// PHASE3-SPEC B1 (2026-12-02): stored system lines ("Jason moved card #12") drawn from their kind and ids.
import { SystemLine } from "./SystemLine";
import { ReplyQuote } from "./ReplyQuote";
import { isAgentLine, mergeLines, useAgentLines } from "../live/agent-lines";
// Profiles (2026-12-02): a message's author name and avatar open the name card (NameCard.tsx).
import { NameCardButton } from "./NameCard";
// Test crew run 3 (2026-12-02): Edit and Delete on a message for the people the API allows, the reaction picker on top
// and in view on a touch screen (MessageActions.tsx), LEAVE ROOM for everyone but the owner (LeaveRoom.tsx), and the
// composer's draft kept per person and room (composer-draft.ts).
import { DeleteMessageDialog, MessageActionBar, MessageEditBox } from "./MessageActions";
import { canDelete, canEdit, isMine } from "./message-actions";
import { RoomOptions } from "./LeaveRoom";
// UPLOADS-SPEC F1f part 2 (2026-12-03): the composer's pictures (AttachTray.tsx) through this person's app-level queue
// (attach/app-files.ts); a message's pictures ride its send; from 768 px a drag of files over the room shows
// "DROP TO ADD TO #room". The draft (with its reply target) is attach/draft.ts's now: a kept reply comes back once its
// message is in the feed.
import { DropOverlay, useAppFiles, useRoomDrop } from "./AttachTray";
// UPLOADS-SPEC F1g (2026-12-03): a message's pictures in the feed (MessagePictures.tsx), the viewer (PictureViewer.tsx),
// the remover's "You removed a picture. UNDO (58 min)" over the composer, SOMETHING WRONG? on a picture, and the DM
// cover lifting once I've written in the DM.
import { MessagePictures, uncoverDm, type PicturesContext } from "./MessagePictures";
import { PictureViewer } from "./PictureViewer";
import { ReportBox } from "./ReportProblem";
import { YOU_REMOVED, undoLabel, undoMinutes } from "../attach/feed-rules";
import { useAuth } from "../auth";
import { isRemovedFile, type FileView, type RemoveFileRequest } from "@commons/shared";
import { linkPieces } from "./linkify";
import { WorkChip } from "../library/WorkChip"; // SPACES-SPEC L1b: chips in chat
import { workLinkOf } from "../library/link-resolver";
import { Link } from "react-router-dom";
import { RoomTabs } from "./RoomTabs";
import { MenuButton } from "./Spine"; // SPACES-SPEC S1: the ☰ carries a dot when another space has unread
// SPACES-SPEC TT1 (2026-12-04): a table room's STORY is this same view; dice (onRoll) are passed only when the room's kind
// is `table` (diceShown), and a table never shows the workspace's CHAT | BOARD | DOCS switch (RoomTabs itself unchanged).
import { diceShown } from "./tabletop-rules";

const PAGE = 50;
const TYPING_TTL = 5000;

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yest = new Date();
  yest.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "TODAY";
  if (d.toDateString() === yest.toDateString()) return "YESTERDAY";
  return dayFmt.format(d).toUpperCase();
}

/**
 * Plain text with typed @mentions highlighted: the shared rule's spans (components/mention-highlight.ts), so what lights
 * up is exactly who the server notified (test crew run 2, bug 16), agents picked in the composer included (by id,
 * MessageView.agentMentions; review of run 2, finding 2). Cached per member list and body (finding 13). No HTML is
 * ever injected.
 */
function renderBody(body: string, members: RoomMember[], meId: string, agentIds?: string[]): ReactNode {
  const segs = mentionSegments(body, members, meId, agentIds);
  return segs.map((s, i) => (s.mention ? <span key={i} className={`mention${s.mention.me ? " me" : ""}`}>{s.text}</span> : <Linked key={i} text={s.text} />));
}

/** Test crew run 3 (UX 7): web addresses in plain text are links; one on this site opens in the app (linkify.ts). */
function Linked({ text }: { text: string }): ReactNode {
  const pieces = linkPieces(text, location.origin);
  if (pieces.length === 1 && !pieces[0].href) return text;
  return pieces.map((p, i) => {
    // SPACES-SPEC L1b: a Library work's address (on koinon.place or this origin) is a chip (library/WorkChip.tsx).
    const work = p.href ? workLinkOf(p.href, location.origin) : null;
    if (work && p.href) return <WorkChip key={i} link={work} href={p.href}>{p.text}</WorkChip>;
    if (p.inApp) return <Link key={i} to={p.inApp} className="msg-link">{p.text}</Link>;
    if (p.href) return <a key={i} href={p.href} className="msg-link" target="_blank" rel="noopener noreferrer nofollow ugc">{p.text}</a>;
    return <Fragment key={i}>{p.text}</Fragment>;
  });
}

/** Header button: make an invite link and show it with a copy button. One link per click (default: no expiry, no use cap). */
function InviteButton({ roomId }: { roomId: string }) {
  const [invite, setInvite] = useState<Invite>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const link = invite ? `${location.origin}/invite/${invite.code}` : "";
  const wrap = useRef<HTMLSpanElement>(null);
  // Test crew run 3 (UX 51): Escape and a click or tap outside close it, as the bell and the ⚙ menu do.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  async function make() {
    setOpen(true);
    if (invite) return;
    setBusy(true);
    setError(undefined);
    try {
      setInvite(await api.createInvite(roomId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't make an invite.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: the link is selectable */ }
  }

  return (
    <span className="invite-wrap" ref={wrap}>
      {/* Repair (2026-12-02): on a narrow phone the word goes (the button reads "+", its name stays), so the room's name
          keeps at least 12 characters of the header (PublicRooms.css). */}
      <button type="button" className="voice invite-btn pix" onClick={() => (open ? setOpen(false) : void make())} aria-expanded={open} aria-label="Invite people" title="Invite people">
        + <span className="invite-word">INVITE</span>
      </button>
      {open && (
        <div className="invite-pop" role="dialog" aria-label="Invite link">
          {busy && <span className="pix muted">MAKING LINK…</span>}
          {error && <span className="compose-error" role="alert">{error}</span>}
          {invite && (
            <>
              <span className="pix muted">SEND THIS LINK</span>
              <input className="invite-link" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
              <div className="row">
                <button type="button" className="send pix" onClick={() => void copy()}>{copied ? "COPIED" : "COPY"}</button>
                <button type="button" className="iconbtn" onClick={() => setOpen(false)} aria-label="Close">✕</button>
              </div>
            </>
          )}
        </div>
      )}
    </span>
  );
}

export interface RoomViewProps {
  room: Room;
  members: RoomMember[];
  meId: string;
  meName: string;
  onOpenRooms: () => void;
  onOpenMembers: () => void;
  onRead: (roomId: string, messageId: string) => void;
  /** Room delete (2026-12-02): my DELETE ROOM went through (204); the page leaves the room. Owner's ⚙ menu only. */
  onDeleted?: (roomId: string) => void;
  /** Public rooms (2026-12-02): the owner's switch answered with this Room (HomePage updates the tag at once). */
  onVisibility?: (room: Room) => void;
  /** Test crew run 3: my LEAVE ROOM went through (204); the page drops the room. Everyone but the owner, never a DM. */
  onLeft?: (roomId: string) => void;
}

const EMPTY: FeedState = { messages: [], hasMore: false, loading: true, loadingOlder: false };

export function RoomView({ room, members, meId, meName, onOpenRooms, onOpenMembers, onRead, onDeleted, onVisibility, onLeft }: RoomViewProps) {
  const [view, setView] = useState<FeedState>(EMPTY);
  const { messages, hasMore, loading, loadingOlder } = view;
  const [replyTo, setReplyTo] = useState<MessageView>();
  const [typing, setTyping] = useState<Record<string, { actor: Author; until: number }>>({});
  const [pickerFor, setPickerFor] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [deleting, setDeleting] = useState<MessageView>();
  const feed = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ mode: "bottom" } | { mode: "keep"; height: number; top: number } | null>(null);
  const ctl = useRef<RoomFeed>();
  // The feed my sends go through, kept after the room closes: a message queued in the composer still reaches this room
  // (a stopped feed posts and ignores the answer) instead of going nowhere.
  const sendFeed = useRef<RoomFeed>();
  const readRef = useRef(onRead);
  readRef.current = onRead;
  const files = useAppFiles();
  const filesOn = !!files?.enabled(); // F1g: pictures draw only while files are on (owner decision 2026-12-03 22:58)
  const addPictures = useRef<((list: ArrayLike<File>) => void) | undefined>();
  const drop = useRoomDrop(files?.enabled() ? (list) => addPictures.current?.(list) : undefined);
  // A reply kept in the draft whose message isn't in the feed yet: set once its page arrives.
  const pendingReply = useRef<string>();
  // F1g: the open viewer (a message and one of its pictures), my removal's undo, a picture being reported.
  const [viewing, setViewing] = useState<{ messageId: string; fileId: string }>();
  const [undo, setUndo] = useState<{ messageId: string; fileId: string; until: string }>();
  const [reporting, setReporting] = useState<string>();
  const [, tickUndo] = useState(0);
  const { recheckMe } = useAuth();

  const nearBottom = () => {
    const el = feed.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const authors = useMemo(() => memberIndex(members), [members]);
  // A7b; review finding 1: a new line follows the bottom like a new message (decided before it renders; an older page's
  // "keep" anchor still pending wins).
  const agentLines = useAgentLines(api, room.id, members, () => { if (!anchor.current && nearBottom()) anchor.current = { mode: "bottom" }; });
  const items = useMemo(() => mergeLines(messages, agentLines, hasMore), [messages, agentLines, hasMore]);
  const modView = !room.dm && (room.myRole === "owner" || room.myRole === "mod"); // A7b: history for owner and mods
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const replyShown = useMemo(
    () => replyTo && { ...replyTo, author: { ...replyTo.author, name: authorShown(replyTo.author, authors).name } },
    [replyTo, authors],
  );

  // One feed per open room (live/room-feed.ts). Its changes arrive here before React renders them, so the scroll
  // anchor is decided against the old layout: older pages keep the reading place, everything else follows the
  // bottom when the reader is there (and always for my own post, the first page and a restart).
  useEffect(() => {
    const roomId = room.id;
    setReplyTo(undefined);
    setTyping({});
    const feedCtl = openRoomFeed({
      api,
      roomId,
      meId,
      limit: PAGE,
      visible: () => document.visibilityState === "visible",
      onRead: (messageId) => readRef.current(roomId, messageId),
      onChange: (state, why) => {
        const el = feed.current;
        if (why === "older") { if (el) anchor.current = { mode: "keep", height: el.scrollHeight, top: el.scrollTop }; }
        else if (why === "first" || why === "restart" || why === "mine" || nearBottom()) anchor.current = { mode: "bottom" };
        setView(state);
      },
    });
    ctl.current = feedCtl;
    sendFeed.current = feedCtl;
    return () => { feedCtl.stop(); ctl.current = undefined; };
  }, [room.id, meId]);

  // Keep the scroll where it should be after the feed's items change (messages, and A7b's permission lines).
  useLayoutEffect(() => {
    const el = feed.current;
    const a = anchor.current;
    if (!el || !a) return;
    if (a.mode === "bottom") el.scrollTop = el.scrollHeight;
    else el.scrollTop = a.top + (el.scrollHeight - a.height);
    anchor.current = null;
  }, [items]);

  // Typing for this room (messages, edits, reactions and join/leave lines are the feed's).
  useEffect(() => {
    return api.subscribe([room.id], (ev) => {
      if (ev.roomId !== room.id) return;
      if (ev.event === "typing") {
        const t = ev.data as TypingEvent;
        if (t.actor.id === meId) return;
        setTyping((prev) => ({ ...prev, [t.actor.id]: { actor: t.actor, until: Date.now() + TYPING_TTL } }));
      } else if (ev.event === "message.created") {
        const m = ev.data as MessageView;
        setTyping((prev) => { const n = { ...prev }; delete n[m.author.id]; return n; });
      }
    });
  }, [room.id, meId]);

  // Expire stale typing entries.
  useEffect(() => {
    const t = setInterval(() => {
      setTyping((prev) => {
        const now = Date.now();
        const keep = Object.entries(prev).filter(([, v]) => v.until > now);
        return keep.length === Object.keys(prev).length ? prev : Object.fromEntries(keep);
      });
    }, 1000);
    return () => clearInterval(t);
  }, []);

  function loadOlder() {
    void ctl.current?.loadOlder();
  }

  async function send(body: string, reply?: string, mentions?: MentionRef[], attachments?: string[]) {
    const f = sendFeed.current;
    if (!f) throw new Error("This room isn't open.");
    await f.send(body, reply, mentions, attachments);
    if (room.dm) uncoverDm(meId, room.id); // F1g: this device has written here, so the other person's pictures show
  }

  // F1g: a picture's file view replaced (a failed load found it removed, a restore, a description).
  const setFile = (messageId: string, f: FileView) => ctl.current?.setFile(messageId, f);
  const pictures: PicturesContext = {
    meId, roomId: room.id, dm: room.dm,
    onFile: setFile,
    onOpen: (messageId, fileId) => setViewing({ messageId, fileId }),
    onReport: (fileId) => setReporting(fileId),
    onRestored: (messageId, f) => { setFile(messageId, f); setUndo((u) => (u?.fileId === f.id ? undefined : u)); },
    onSignedOut: () => void recheckMe(),
  };
  /** REMOVE went through: my own stub (with its undo, when there is one) replaces the picture, and the bar offers UNDO. */
  async function removed(messageId: string, fileId: string, req: RemoveFileRequest) {
    setViewing(undefined);
    try {
      const v = await api.getFile(fileId);
      setFile(messageId, v);
      if (isRemovedFile(v) && v.removed.canRestore && v.removed.restoreUntil && !req.now && !req.report) setUndo({ messageId, fileId, until: v.removed.restoreUntil });
    } catch { /* the live file.removed already swapped the tile */ }
  }
  async function undoRemove() {
    const u = undo;
    if (!u) return;
    try {
      setFile(u.messageId, await api.restoreFile(u.fileId));
    } catch { /* the hour is over, or the message went: the tile says what is true */ }
    setUndo(undefined);
  }
  const undoLeft = undo ? undoMinutes(undo.until) : 0;
  useEffect(() => {
    if (!undo) return;
    const t = setInterval(() => tickUndo((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, [undo]);
  const viewed = viewing ? byId.get(viewing.messageId) : undefined;
  const viewedLive = !!viewed && !viewed.deleted && !!viewed.attachments?.some((a) => a.id === viewing?.fileId && !isRemovedFile(a));
  // F1g: a deleted message (or my picture removed elsewhere, or the room gone) closes an open viewer.
  useEffect(() => { if (viewing && !loading && !viewedLive) setViewing(undefined); }, [viewing, viewedLive, loading]);
  useEffect(() => { setViewing(undefined); setUndo(undefined); setReporting(undefined); }, [room.id]);

  useEffect(() => {
    const id = pendingReply.current;
    if (!id) return;
    const m = byId.get(id);
    if (m) { pendingReply.current = undefined; if (!m.deleted) setReplyTo(m); }
  }, [byId]);

  const onPick = (id: string) => (open: boolean) => setPickerFor(open ? id : undefined);

  async function toggleReaction(m: MessageView, emoji: string) {
    setPickerFor(undefined);
    await ctl.current?.toggleReaction(m, emoji);
  }

  const typingLine = typingParts(Object.values(typing).map((t) => typerShown(t.actor, members))).map((p, i) =>
    typeof p === "string" ? <Fragment key={i}>{p}</Fragment> : (
      <Fragment key={i}>{p.name}{p.agent && <AgentBadge who={p.agent} showOwner={false} focusable={false} />}</Fragment>
    ),
  );
  const inVoice = members.filter((m) => m.inVoice).length;
  const headRef = useRef<HTMLElement>(null);
  const compactTag = useCompactTag(headRef, room.name, room.visibility);

  return (
    <section className={`roomview${drop.over ? " is-dropping" : ""}`} aria-label={`#${room.name}`} {...drop.handlers}>
      {drop.over && <DropOverlay roomName={room.name} />}
      <header className="roomhead with-tabs" ref={headRef}>
        <MenuButton onClick={onOpenRooms} />
        {room.dm && room.dmWith ? <DmTitle member={room.dmWith} /> : (
          // Public rooms: the name and its PUBLIC / PRIVATE tag share one box, stacked on a narrow phone so the tag
          // never squeezes the name out of the header (PublicRooms.css); beside the name, the tag shrinks to an icon
          // before the name would show fewer than 12 characters (compact-tag.ts, repair 2026-12-02).
          <span className="head-title">
            <span className="name pix" title={diceShown(room) ? room.name : `#${room.name}`}>{room.dm ? "@" : diceShown(room) ? "" : "#"}{room.name.toUpperCase()}</span>
            <VisibilityTag room={room} compact={compactTag} />
          </span>
        )}
        {/* PHASE3-SPEC B2b: CHAT | BOARD (hidden in a DM and in mock mode; on a phone it takes its own row). SPACES-SPEC
            TT1: never at a table (a table's page is its STORY; boards and docs are the workspace's). */}
        {!diceShown(room) && <RoomTabs room={room} current="chat" />}
        {diceShown(room) && <span className="table-tag pix" aria-label="A TABLETOP table">STORY</span>}
        {room.description && <span className="desc">{room.description}</span>}
        <span className="head-spacer" />
        {inVoice > 0 && (
          <button type="button" className="voice pix" title="Voice arrives in a later phase">▶ VOICE · {inVoice} IN</button>
        )}
        {!room.dm && room.myRole !== "guest" && <InviteButton roomId={room.id} />}
        {!room.dm && room.myRole === "owner" && onDeleted && (
          <RoomMenu roomId={room.id} roomName={room.name} onDeleted={onDeleted} visibility={room.visibility} onVisibility={onVisibility} />
        )}
        {!room.dm && room.myRole !== "owner" && onLeft && <RoomOptions room={room} onLeft={onLeft} />}
        <button type="button" className="iconbtn only-narrow members-btn" onClick={onOpenMembers} aria-label="Show members">
          <span className="pix">{members.length}</span> ☺
        </button>
        <NotificationBell meId={meId} />
      </header>

      <div className="feed" ref={feed} onScroll={(e) => { if (e.currentTarget.scrollTop < 80) loadOlder(); }} role="log" aria-live="polite">
        <div className="feed-top">
          {loading ? <span className="pix muted">LOADING…</span> :
            hasMore ? (
              <button type="button" className="pix older" onClick={loadOlder} disabled={loadingOlder}>
                {loadingOlder ? "▲ LOADING OLDER…" : "▲ SCROLL UP FOR OLDER"}
              </button>
            ) : (
              <span className="pix muted">★ THE BEGINNING OF {room.dm ? "@" : diceShown(room) ? "" : "#"}{room.name.toUpperCase()}</span>
            )}
        </div>
        {/* Home page (2026-12-02). PHASE3-SPEC B1 (decided 2026-12-02, checker's question): a stored line is not "something
            said" (it is never unread either), so a room with only "X made a board" still shows the empty state. */}
        {!loading && !hasMore && messages.every((m) => m.system) && <EmptyState place="empty-room" title="Nothing said here yet. Say hi!" />}

        {items.map((m, i) => {
          const prev = items[i - 1];
          const newDay = !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
          const divider = newDay && <div className="daydiv pix"><span>{dayLabel(m.createdAt)}</span></div>;
          if (isAgentLine(m)) return <Fragment key={m.id}>{divider}<div className="agent-line" role="status">{m.line}</div></Fragment>;
          // PHASE3-SPEC B1: a stored line (or a hidden one) from its kind and ids (SystemLine); never a chat bubble.
          if (m.system && !isDrawnSystemLine(m.system)) {
            return <Fragment key={m.id}>{divider}<SystemLine m={m} members={members} /></Fragment>;
          }
          if (m.system && isDrawnSystemLine(m.system)) {
            return (
              <Fragment key={m.id}>
                {divider}
                <JoinedDialog
                  name={authorShown(m.system.actor, authors).name}
                  // The line's actor carries the model label from its event (live/room-feed.ts), so a LEFT line keeps it
                  // after the agent is gone from the member list (A4a, finishing A7a's repair note).
                  actor={m.system.actor}
                  kind={m.system.kind}
                />
              </Fragment>
            );
          }
          const shown = authorShown(m.author, authors);
          const quoted = m.replyTo ? byId.get(m.replyTo) : undefined;
          return (
            <Fragment key={m.id}>
              {divider}
              <article className={`msg${isMine(m, meId) ? " mine" : ""}${pickerFor === m.id ? " is-picking" : ""}`}>
                <NameCardButton who={{ ...m.author, name: shown.name, avatar: shown.avatar }} className="avatar-btn" decorative>
                  <Avatar name={shown.name} isAgent={m.author.isAgent} avatar={shown.avatar} size={40} />
                </NameCardButton>
                <div className="msg-main">
                  {m.replyTo && <ReplyQuote quoted={quoted} authors={authors} />}
                  <div className="msg-head">
                    <NameCardButton who={{ ...m.author, name: shown.name, avatar: shown.avatar }} className="who">{shown.name}</NameCardButton>
                    {m.author.isAgent && <AgentBadge who={m.author} />}
                    <time className="time" dateTime={m.createdAt}>{timeFmt.format(new Date(m.createdAt))}</time>
                    <EditedMark m={m} canSee={modView} members={members} meId={meId} />
                  </div>
                  {editing === m.id && !m.deleted ? (
                    <MessageEditBox m={m} onSave={(body) => ctl.current?.edit(m, body) ?? Promise.resolve()} onClose={() => setEditing(undefined)} />
                  ) : (
                    <div className="body">{m.deleted ? <i className="muted">message deleted</i> : renderBody(m.body, members, meId, m.agentMentions)}</div>
                  )}
                  {/* F1g: the message's pictures (a pictures-only message is never an empty bubble). */}
                  {/* Owner decision 2026-12-03 22:58 (PLAN.md item 6): with files switched off, a message shows no picture
                      entries and no removed stubs, whatever the view carries. */}
                  {filesOn && !m.deleted && !!m.attachments?.length && <MessagePictures m={m} authorName={shown.name} ctx={pictures} />}
                  {!!m.reactions?.length && (
                    <div className="reactions">
                      {m.reactions.map((r) => (
                        <button
                          type="button"
                          key={r.emoji}
                          className={`react${r.mine ? " mine" : ""}`}
                          aria-pressed={r.mine}
                          onClick={() => void toggleReaction(m, r.emoji)}
                          aria-label={`${r.emoji}: ${r.count}${r.mine ? ", yours" : ""}`}
                        >
                          {/* Test crew run 3 (UX 27): name and count apart, so "+1" with 1 never reads as "+11". */}
                          <span className="react-emoji">{r.emoji}</span> <span className="react-count">{r.count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {!m.deleted && editing !== m.id && (
                  <MessageActionBar
                    m={{ ...m, author: { ...m.author, name: shown.name } }}
                    picking={pickerFor === m.id}
                    onReply={() => setReplyTo(m)}
                    onPick={onPick(m.id)}
                    onReact={(e) => void toggleReaction(m, e)}
                    onEdit={canEdit(m, meId) ? () => { setPickerFor(undefined); setEditing(m.id); } : undefined}
                    onDelete={canDelete(m, meId, room.myRole, room.dm) ? () => { setPickerFor(undefined); setDeleting({ ...m, author: { ...m.author, name: shown.name } }); } : undefined}
                  />
                )}
              </article>
            </Fragment>
          );
        })}
      </div>

      {deleting && (
        <DeleteMessageDialog m={deleting} mine={isMine(deleting, meId)} dm={room.dm}
          onDelete={() => ctl.current?.remove(deleting) ?? Promise.resolve()} onClose={() => setDeleting(undefined)} />
      )}
      {viewing && viewed && viewedLive && (
        <PictureViewer attachments={viewed.attachments ?? []} fileId={viewing.fileId} authorName={authorShown(viewed.author, authors).name}
          postedAt={viewed.createdAt} room={{ name: room.name, dm: room.dm, dmWithName: room.dmWith?.name, myRole: room.myRole }} meId={meId}
          onClose={() => setViewing(undefined)} onShow={(fileId) => setViewing({ messageId: viewed.id, fileId })}
          onFile={(f) => setFile(viewed.id, f)} onRemoved={(fileId, req) => void removed(viewed.id, fileId, req)}
          onReport={(fileId) => { setViewing(undefined); setReporting(fileId); }} />
      )}
      {reporting && <ReportBox fileId={reporting} onClose={() => setReporting(undefined)} />}
      {undo && undoLeft > 0 && (
        <div className="undo-bar" role="status">
          <span>{YOU_REMOVED}</span>
          <button type="button" className="pic-btn pix" onClick={() => void undoRemove()}>{undoLabel(undoLeft)}</button>
          <button type="button" className="iconbtn" onClick={() => setUndo(undefined)} aria-label="Dismiss">✕</button>
        </div>
      )}
      <div className="typing" aria-live="polite">{typingLine}</div>
      <Composer
        roomName={room.name}
        dm={room.dm}
        members={members.filter((m) => m.id !== meId)}
        replyTo={replyShown}
        onCancelReply={() => setReplyTo(undefined)}
        onReplyAgain={(id) => { const m = byId.get(id); if (m) { if (!m.deleted) setReplyTo(m); } else pendingReply.current = id; }}
        onSend={send}
        roomId={room.id}
        files={files}
        whoSees={{ name: room.name, dm: room.dm, dmWithName: room.dmWith?.name }}
        everyone={members}
        addRef={addPictures}
        // TABLETOP-SPEC T1b's onRoll is passed only at a table (SPACES-SPEC TT1, 2.1; Jason TG 36902/36904, 2026-12-03:
        // games get their own space, "not every feature jammed onto a single page"). In a workspace room or a DM the
        // composer shows no DICE button, `/roll` hint or sheet (and the API refuses a roll there); stored roll lines
        // still draw.
        {...(diceShown(room) ? { onRoll: (dice: string) => sendFeed.current?.roll(dice) ?? Promise.reject(new Error("This room isn't open.")) } : {})}
        onTyping={() => api.sendTyping(room.id)}
      />
    </section>
  );
}
