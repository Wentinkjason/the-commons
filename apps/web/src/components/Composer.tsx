// Composer: message box with reply-to bar and @mention autocomplete (people AND agents, agents with their AGENT tag;
// A7a: the tag is on every agent entry and on the reply bar when replying to an agent).
// Enter sends, Shift+Enter is a newline; while the mention list is open, arrows move, Enter/Tab
// pick, Esc closes. Typing pings are throttled to one per 3 s (the spec's server limit).
// PHASE2-SPEC "A3 mentions by id": picking a member inserts "@Name" and remembers its {type, id} and where; every text
// change goes through track() (an edit inside "@Name" ends that pick); on send, every pick whose inserted "@Name" is
// still there goes out as `mentions` (the only way an agent is mentioned).
// A name typed by hand without picking still reaches people (the server's typed rule). Logic: mention-picks.ts.
import type { MentionRef, MessageView, RoomMember } from "@commons/shared";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar";
import { AgentBadge } from "./AgentBadge";
import { insertMention as insertAt, matchMembers, mentionQuery, mentionsToSend, remember, track, type Picked } from "./mention-picks";

export interface ComposerProps {
  roomName: string;
  /** S4: a DM reads "Message @Name", not "#Name". */
  dm?: boolean;
  members: RoomMember[];
  replyTo?: MessageView;
  onCancelReply: () => void;
  onSend: (body: string, replyTo?: string, mentions?: MentionRef[]) => Promise<void>;
  onTyping: () => void;
}

const MAX = 4000;

export function Composer({ roomName, dm, members, replyTo, onCancelReply, onSend, onTyping }: ComposerProps) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [picked, setPicked] = useState<Picked[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);

  const mq = dismissed ? null : mentionQuery(text, caret);
  const matches = useMemo(() => (mq ? matchMembers(members, mq.q) : []), [mq?.q, members]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setPick(0); }, [mq?.q]);
  useEffect(() => { if (replyTo) ref.current?.focus(); }, [replyTo]);

  // Auto-grow up to ~8 lines.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  function insertMention(m: RoomMember) {
    if (!mq) return;
    const next = insertAt(text, caret, mq, m);
    const start = mq.start;
    setPicked((p) => remember(track(p, text, next.text, next.caret), m, start));
    setText(next.text);
    requestAnimationFrame(() => {
      ref.current?.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  }

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    if (body.length > MAX) { setError(`Messages max out at ${MAX} characters.`); return; }
    setSending(true);
    setError(undefined);
    try {
      const mentions = mentionsToSend(text, picked, members); // the untrimmed text: the picks' offsets are into it
      await onSend(body, replyTo?.id, mentions.length ? mentions : undefined);
      setText("");
      setCaret(0);
      setPicked([]);
      onCancelReply();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send.");
    } finally {
      setSending(false);
      ref.current?.focus();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (matches.length > 0) {
      if (e.key === "ArrowDown") { e.preventDefault(); setPick((p) => (p + 1) % matches.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setPick((p) => (p - 1 + matches.length) % matches.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insertMention(matches[pick]); return; }
      if (e.key === "Escape") { e.preventDefault(); setDismissed(true); return; }
    }
    if (e.key === "Escape" && replyTo) { onCancelReply(); return; }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
  }

  return (
    <div className="composer-wrap">
      {matches.length > 0 && (
        <ul className="mentions" role="listbox" aria-label="Mention someone">
          {matches.map((m, i) => (
            <li
              key={`${m.type}:${m.id}`}
              role="option"
              aria-selected={i === pick}
              className={i === pick ? "on" : ""}
              onMouseDown={(e) => { e.preventDefault(); insertMention(m); }}
              onMouseEnter={() => setPick(i)}
            >
              <Avatar name={m.name} isAgent={m.isAgent} avatar={m.avatar} size={22} />
              <span>{m.name}</span>
              {m.isAgent && <AgentBadge who={m} focusable={false} />}
            </li>
          ))}
        </ul>
      )}
      <div className="compose">
        {replyTo && (
          <div className="replybar">
            <span className="pix replybar-label">REPLY ▸</span>
            <span className="replybar-who">{replyTo.author.name}</span>
            {replyTo.author.isAgent && <AgentBadge who={replyTo.author} showOwner={false} />}
            <span className="replybar-text">{replyTo.body}</span>
            <button type="button" className="iconbtn" onClick={onCancelReply} aria-label="Cancel reply">✕</button>
          </div>
        )}
        <div className="compose-row">
          <textarea
            ref={ref}
            rows={1}
            value={text}
            placeholder={`Message ${dm ? "@" : "#"}${roomName} — @ to mention a person or agent`}
            aria-label={`Message ${dm ? "@" : "#"}${roomName}`}
            maxLength={MAX + 200}
            onChange={(e) => {
              const next = e.target.value;
              const at = e.target.selectionStart; // A7b repair: the edit ends at the caret (mention-picks.ts track)
              setPicked((p) => track(p, text, next, at));
              setText(next);
              setCaret(e.target.selectionStart);
              setDismissed(false);
              const now = Date.now();
              if (e.target.value && now - lastTyping.current > 3000) { lastTyping.current = now; onTyping(); }
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="send pix" onClick={() => void send()} disabled={!text.trim() || sending}>
            SEND
          </button>
        </div>
        {error && <div className="compose-error" role="alert">{error}</div>}
      </div>
    </div>
  );
}
