// RoomView: header, message feed (newest at the bottom, older pages load when you scroll to the
// top), reactions, reply quotes, the "X is typing…" line and the composer.
// Pages come newest-first from the API (spec S3); the feed keeps them oldest-first for display.
// member.joined/left over the socket become a JoinedDialog line (client-side only: the API doesn't store
// system messages, so they show for whoever was watching, not after a reload). The INVITE button makes a
// link (POST /rooms/:id/invites) for anyone but guests; without it the real API had no way to invite.
// S7: names/avatars on messages, quotes, the typing line and the reply bar come from the CURRENT member list
// (kept live by member.updated), falling back to the name stored on the message (live/members.ts).
import type { Invite, MessageView, Reaction, Room, RoomMember, TypingEvent } from "@commons/shared";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { Avatar } from "./Avatar";
import { AgentBadge } from "./AgentBadge";
import { Composer } from "./Composer";
import { JoinedDialog } from "./JoinedDialog";
import { authorShown, memberIndex } from "../live/members";
import { DmTitle } from "./DmList";
import { NotificationBell } from "./NotificationBell";

const PAGE = 50;
const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "🔧", "👀"];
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

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Plain text with @mentions of real members highlighted. No HTML is ever injected. */
function renderBody(body: string, names: string[], myName?: string): ReactNode {
  if (!names.length) return body;
  const re = new RegExp(`@(${names.map(escapeRe).join("|")})\\b`, "gi");
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of body.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push(body.slice(last, i));
    const isMe = myName && m[1].toLowerCase() === myName.toLowerCase();
    out.push(<span key={i} className={`mention${isMe ? " me" : ""}`}>{m[0]}</span>);
    last = i + m[0].length;
  }
  if (last < body.length) out.push(body.slice(last));
  return out;
}

/** Header button: make an invite link and show it with a copy button. One link per click (default: no expiry, no use cap). */
function InviteButton({ roomId }: { roomId: string }) {
  const [invite, setInvite] = useState<Invite>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const link = invite ? `${location.origin}/invite/${invite.code}` : "";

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
    <span className="invite-wrap">
      <button type="button" className="voice invite-btn pix" onClick={() => (open ? setOpen(false) : void make())} aria-expanded={open}>
        + INVITE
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
}

export function RoomView({ room, members, meId, meName, onOpenRooms, onOpenMembers, onRead }: RoomViewProps) {
  const [messages, setMessages] = useState<MessageView[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [replyTo, setReplyTo] = useState<MessageView>();
  const [typing, setTyping] = useState<Record<string, { name: string; until: number }>>({});
  const [pickerFor, setPickerFor] = useState<string>();
  const feed = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ mode: "bottom" } | { mode: "keep"; height: number; top: number } | null>(null);

  const authors = useMemo(() => memberIndex(members), [members]);
  const names = useMemo(() => members.map((m) => m.name), [members]);
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const replyShown = useMemo(
    () => replyTo && { ...replyTo, author: { ...replyTo.author, name: authorShown(replyTo.author, authors).name } },
    [replyTo, authors],
  );

  // Initial page whenever the room changes.
  useEffect(() => {
    let live = true;
    setLoading(true);
    setMessages([]);
    setReplyTo(undefined);
    setTyping({});
    api.listMessages(room.id, { limit: PAGE }).then((page) => {
      if (!live) return;
      anchor.current = { mode: "bottom" };
      setMessages([...page.messages].reverse());
      setHasMore(page.hasMore);
      setLoading(false);
      if (page.messages[0]) onRead(room.id, page.messages[0].id);
    }).catch(() => live && setLoading(false));
    return () => { live = false; };
  }, [room.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the scroll where it should be after messages change.
  useLayoutEffect(() => {
    const el = feed.current;
    const a = anchor.current;
    if (!el || !a) return;
    if (a.mode === "bottom") el.scrollTop = el.scrollHeight;
    else el.scrollTop = a.top + (el.scrollHeight - a.height);
    anchor.current = null;
  }, [messages]);

  const nearBottom = () => {
    const el = feed.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const append = useCallback((m: MessageView) => {
    if (nearBottom() || m.author.id === meId) anchor.current = { mode: "bottom" };
    setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
  }, [meId]);

  // Live events for this room.
  useEffect(() => {
    return api.subscribe([room.id], (ev) => {
      if (ev.roomId !== room.id) return;
      if (ev.event === "typing") {
        const t = ev.data as TypingEvent;
        if (t.actor.id === meId) return;
        setTyping((prev) => ({ ...prev, [t.actor.id]: { name: t.actor.name, until: Date.now() + TYPING_TTL } }));
      } else if (ev.event === "message.created") {
        const m = ev.data as MessageView;
        setTyping((prev) => { const n = { ...prev }; delete n[m.author.id]; return n; });
        append(m);
        if (document.visibilityState === "visible") onRead(room.id, m.id);
      } else if (ev.event === "message.edited" || ev.event === "message.deleted") {
        const m = ev.data as MessageView;
        setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, ...m } : x)));
      } else if (ev.event === "reaction.added" || ev.event === "reaction.removed") {
        const d = ev.data as { messageId: string; reactions: Reaction[] };
        setMessages((prev) => prev.map((x) => (x.id === d.messageId ? { ...x, reactions: d.reactions } : x)));
      } else if (ev.event === "member.joined" || ev.event === "member.left") {
        const who = ev.data as RoomMember;
        if (who.id === meId) return;
        append({
          id: `sys:${ev.event}:${who.type}:${who.id}:${ev.at}`,
          roomId: room.id,
          author: { type: who.type, id: who.id, name: who.name, isAgent: who.isAgent, ownerName: who.ownerName },
          body: "",
          createdAt: ev.at,
          system: { kind: ev.event, actor: { type: who.type, id: who.id, name: who.name, isAgent: who.isAgent, ownerName: who.ownerName } },
        });
      }
    });
  }, [room.id, meId, append]); // eslint-disable-line react-hooks/exhaustive-deps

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

  async function loadOlder() {
    if (loadingOlder || !hasMore || !messages[0]) return;
    setLoadingOlder(true);
    try {
      const page = await api.listMessages(room.id, { before: messages[0].id, limit: PAGE });
      const el = feed.current;
      if (el) anchor.current = { mode: "keep", height: el.scrollHeight, top: el.scrollTop };
      setMessages((prev) => [...[...page.messages].reverse().filter((m) => !prev.some((p) => p.id === m.id)), ...prev]);
      setHasMore(page.hasMore);
    } finally {
      setLoadingOlder(false);
    }
  }

  async function send(body: string, reply?: string) {
    const m = await api.postMessage(room.id, { body, replyTo: reply });
    append(m);
  }

  async function toggleReaction(m: MessageView, emoji: string) {
    setPickerFor(undefined);
    const mine = m.reactions?.find((r) => r.emoji === emoji)?.mine;
    const reactions = mine ? await api.removeReaction(m.id, emoji) : await api.addReaction(m.id, emoji);
    setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, reactions } : x)));
  }

  const typers = Object.entries(typing).map(([id, t]) => members.find((x) => x.id === id)?.name ?? t.name);
  const typingLine =
    typers.length === 0 ? "" :
    typers.length === 1 ? `${typers[0]} is typing…` :
    typers.length === 2 ? `${typers[0]} and ${typers[1]} are typing…` :
    "Several people are typing…";
  const inVoice = members.filter((m) => m.inVoice).length;

  return (
    <section className="roomview" aria-label={`#${room.name}`}>
      <header className="roomhead">
        <button type="button" className="iconbtn only-phone" onClick={onOpenRooms} aria-label="Open rooms">☰</button>
        {room.dm && room.dmWith ? <DmTitle member={room.dmWith} /> : (
          <span className="name pix">{room.dm ? "@" : "#"}{room.name.toUpperCase()}</span>
        )}
        {room.description && <span className="desc">{room.description}</span>}
        <span className="head-spacer" />
        {inVoice > 0 && (
          <button type="button" className="voice pix" title="Voice arrives in a later phase">▶ VOICE · {inVoice} IN</button>
        )}
        {!room.dm && room.myRole !== "guest" && <InviteButton roomId={room.id} />}
        <button type="button" className="iconbtn only-narrow members-btn" onClick={onOpenMembers} aria-label="Show members">
          <span className="pix">{members.length}</span> ☺
        </button>
        <NotificationBell meId={meId} />
      </header>

      <div className="feed" ref={feed} onScroll={(e) => { if (e.currentTarget.scrollTop < 80) void loadOlder(); }} role="log" aria-live="polite">
        <div className="feed-top">
          {loading ? <span className="pix muted">LOADING…</span> :
            hasMore ? (
              <button type="button" className="pix older" onClick={() => void loadOlder()} disabled={loadingOlder}>
                {loadingOlder ? "▲ LOADING OLDER…" : "▲ SCROLL UP FOR OLDER"}
              </button>
            ) : (
              <span className="pix muted">★ THE BEGINNING OF {room.dm ? "@" : "#"}{room.name.toUpperCase()}</span>
            )}
        </div>

        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
          const divider = newDay && <div className="daydiv pix"><span>{dayLabel(m.createdAt)}</span></div>;
          if (m.system) {
            return (
              <Fragment key={m.id}>
                {divider}
                <JoinedDialog name={authorShown(m.system.actor, authors).name} isAgent={m.system.actor.isAgent} ownerName={m.system.actor.ownerName} kind={m.system.kind} />
              </Fragment>
            );
          }
          const shown = authorShown(m.author, authors);
          const quoted = m.replyTo ? byId.get(m.replyTo) : undefined;
          return (
            <Fragment key={m.id}>
              {divider}
              <article className={`msg${m.author.id === meId ? " mine" : ""}`}>
                <Avatar name={shown.name} isAgent={m.author.isAgent} avatar={shown.avatar} size={40} />
                <div className="msg-main">
                  {m.replyTo && (
                    <div className="quote">
                      <span className="quote-arrow">↪</span>
                      {quoted ? <><b>{authorShown(quoted.author, authors).name}</b> {quoted.deleted ? "(deleted)" : quoted.body}</> : <i>an earlier message</i>}
                    </div>
                  )}
                  <div className="msg-head">
                    <span className="who">{shown.name}</span>
                    {m.author.isAgent && <AgentBadge ownerName={m.author.ownerName} />}
                    <time className="time" dateTime={m.createdAt}>{timeFmt.format(new Date(m.createdAt))}</time>
                    {m.editedAt && <span className="time">(edited)</span>}
                  </div>
                  <div className="body">{m.deleted ? <i className="muted">message deleted</i> : renderBody(m.body, names, meName)}</div>
                  {!!m.reactions?.length && (
                    <div className="reactions">
                      {m.reactions.map((r) => (
                        <button
                          type="button"
                          key={r.emoji}
                          className={`react${r.mine ? " mine" : ""}`}
                          aria-pressed={r.mine}
                          onClick={() => void toggleReaction(m, r.emoji)}
                        >
                          {r.emoji} {r.count}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {!m.deleted && (
                  <div className="msg-actions">
                    <button type="button" className="iconbtn" title="Reply" aria-label="Reply" onClick={() => setReplyTo(m)}>↩</button>
                    <button type="button" className="iconbtn" title="React" aria-label="React" aria-expanded={pickerFor === m.id}
                      onClick={() => setPickerFor(pickerFor === m.id ? undefined : m.id)}>☺</button>
                    {pickerFor === m.id && (
                      <div className="picker" role="menu">
                        {QUICK_REACTIONS.map((e) => (
                          <button type="button" role="menuitem" key={e} onClick={() => void toggleReaction(m, e)}>{e}</button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            </Fragment>
          );
        })}
      </div>

      <div className="typing" aria-live="polite">{typingLine}</div>
      <Composer
        roomName={room.name}
        dm={room.dm}
        members={members.filter((m) => m.id !== meId)}
        replyTo={replyShown}
        onCancelReply={() => setReplyTo(undefined)}
        onSend={send}
        onTyping={() => api.sendTyping(room.id)}
      />
    </section>
  );
}
