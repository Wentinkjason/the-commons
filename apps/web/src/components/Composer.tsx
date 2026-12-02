// Composer: message box with reply-to bar and @mention autocomplete (people AND agents).
// Enter sends, Shift+Enter is a newline; while the mention list is open, arrows move, Enter/Tab
// pick, Esc closes. Typing pings are throttled to one per 3 s (the spec's server limit).
import type { MessageView, RoomMember } from "@commons/shared";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar";

export interface ComposerProps {
  roomName: string;
  /** S4: a DM reads "Message @Name", not "#Name". */
  dm?: boolean;
  members: RoomMember[];
  replyTo?: MessageView;
  onCancelReply: () => void;
  onSend: (body: string, replyTo?: string) => Promise<void>;
  onTyping: () => void;
}

const MAX = 4000;

/** The "@partial" right before the caret, if any. */
function mentionQuery(text: string, caret: number): { start: number; q: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([\p{L}\p{N}_.-]*)$/u.exec(before);
  if (!m) return null;
  return { start: caret - m[2].length - 1, q: m[2].toLowerCase() };
}

export function Composer({ roomName, dm, members, replyTo, onCancelReply, onSend, onTyping }: ComposerProps) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);

  const mq = dismissed ? null : mentionQuery(text, caret);
  const matches = useMemo(() => {
    if (!mq) return [];
    return members
      .filter((m) => m.name.toLowerCase().startsWith(mq.q) || m.name.toLowerCase().includes(mq.q))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(mq.q)) - Number(a.name.toLowerCase().startsWith(mq.q)))
      .slice(0, 6);
  }, [mq?.q, members]); // eslint-disable-line react-hooks/exhaustive-deps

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
    const after = text.slice(caret);
    const next = `${text.slice(0, mq.start)}@${m.name} ${after.replace(/^\S*/, "")}`;
    const pos = mq.start + m.name.length + 2;
    setText(next);
    requestAnimationFrame(() => {
      ref.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  }

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    if (body.length > MAX) { setError(`Messages max out at ${MAX} characters.`); return; }
    setSending(true);
    setError(undefined);
    try {
      await onSend(body, replyTo?.id);
      setText("");
      setCaret(0);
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
              {m.isAgent && <span className="tag pix">AGENT</span>}
              {m.isAgent && m.ownerName && <span className="owner">· {m.ownerName}</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="compose">
        {replyTo && (
          <div className="replybar">
            <span className="pix replybar-label">REPLY ▸</span>
            <span className="replybar-who">{replyTo.author.name}</span>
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
              setText(e.target.value);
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
