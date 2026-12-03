// Composer: message box with reply-to bar and @mention autocomplete (people AND agents, agents with their AGENT tag;
// A7a: the tag is on every agent entry and on the reply bar when replying to an agent).
// Enter sends, Shift+Enter is a newline; while the mention list is open, arrows move, Enter/Tab
// pick, Esc closes. Typing pings are throttled to one per 3 s (the spec's server limit).
// PHASE2-SPEC "A3 mentions by id": picking a member inserts "@Name" and remembers its {type, id} and where; every text
// change goes through track() (an edit inside "@Name" ends that pick); on send, every pick whose inserted "@Name" is
// still there goes out as `mentions` (the only way an agent is mentioned).
// A name typed by hand without picking still reaches people (the server's typed rule). Logic: mention-picks.ts.
// Test crew run 3 (2026-12-02):
//  - bug 1: a message leaves the box the moment it is sent, so what is typed during the POST stays; a second Enter
//    queues the next message behind the first; a failed send comes back into the box with everything queued behind it
//    (composer-sends.ts). The box is never cleared by an answer.
//  - UX 10: on a touch-only screen the keyboard's return key makes a new line and SEND sends (no Shift key there).
//  - UX 4: the @ list stays open across the space of a two-word name; an agent's @Name typed but not picked is said
//    under the box (the server never lets typed text reach an agent).
//  - UX 44 / UX 12: the empty box is one line (the placeholder no longer grows it), a DM's placeholder drops the agent
//    hint, and the box and the @ list are capped by the screen's height (styles.css).
//  - UX 55: the unsent draft is kept per person and room in this tab's sessionStorage (composer-draft.ts) and comes
//    back after a room switch or a reload.
// Uploads spec F0 (2026-12-03): a pasted or dropped picture is not inserted; PICTURES_SOON shows under the box until the
// next edit or send. Pasted text is untouched. Logic and tests: composer-pictures.ts.
import { PICTURES_SOON, type MentionRef, type MessageView, type RoomMember } from "@commons/shared";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar";
import { AgentBadge } from "./AgentBadge";
import { AgentMentionHint } from "./AgentMentionHint"; // test crew run 3: an agent named by hand won't hear it
import { insertMention as insertAt, matchMembers, mentionQuery, mentionsToSend, remember, track, type Picked } from "./mention-picks";
import { putBack, sendQueue, type Outgoing } from "./composer-sends";
import { loadDraft, saveDraft } from "./composer-draft";
import { pictureHandlers } from "./composer-pictures";

/** F0: the line under the box after a pasted or dropped picture (exported for composer-pictures.test.ts). */
export function PicturesSoon() {
  return <div className="compose-note compose-pictures" role="status">{PICTURES_SOON}</div>;
}

export interface ComposerProps {
  roomName: string;
  /** S4: a DM reads "Message @Name", not "#Name". */
  dm?: boolean;
  members: RoomMember[];
  replyTo?: MessageView;
  onCancelReply: () => void;
  /** Run 3: a failed send that was a reply comes back as a reply (the room finds the message by id). */
  onReplyAgain?: (messageId: string) => void;
  onSend: (body: string, replyTo?: string, mentions?: MentionRef[]) => Promise<void>;
  onTyping: () => void;
  /** Run 3 (UX 55): where the draft is kept (this person, this room). Without it, nothing is kept. */
  draftKey?: string;
}

const MAX = 4000;

/** A screen with no hover and a coarse pointer (a phone or tablet): its return key can't be Shift+Enter. */
function touchOnly(): boolean {
  return typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;
}

export function Composer({ roomName, dm, members, replyTo, onCancelReply, onReplyAgain, onSend, onTyping, draftKey }: ComposerProps) {
  const initial = useMemo(() => loadDraft(draftKey), [draftKey]);
  const [text, setText] = useState(initial.text);
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string>();
  const [picked, setPicked] = useState<Picked[]>(initial.picked);
  const [pictureNote, setPictureNote] = useState(false); // F0
  const pictures = useMemo(() => pictureHandlers(() => setPictureNote(true)), []);
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const touch = useMemo(touchOnly, []);
  // The box as it is now, for a failed send's put-back (the queue answers long after this render).
  const box = useRef({ text, picked });
  box.current = { text, picked };
  const props = useRef({ onSend, onReplyAgain, replyTo, draftKey });
  props.current = { onSend, onReplyAgain, replyTo, draftKey };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const queue = useMemo(() => sendQueue(
    (o: Outgoing) => props.current.onSend(o.body, o.replyTo, o.mentions),
    (unsent, e) => {
      const key = props.current.draftKey;
      if (!mounted.current) { saveDraft(key, putBack(unsent, loadDraft(key))); return; } // the room was left: kept for it
      const back = putBack(unsent, box.current);
      setText(back.text);
      setPicked(back.picked);
      const why = e instanceof Error ? e.message : "Couldn't send.";
      setError(`${why} ${unsent.length > 1 ? "Your messages are" : "Your message is"} back in the box.`);
      const reply = unsent[0].replyTo;
      if (reply && !props.current.replyTo) props.current.onReplyAgain?.(reply);
      setPending(0);
    },
    (n) => { if (mounted.current) setPending(n); },
  ), []);

  const mq = dismissed ? null : mentionQuery(text, caret, members);
  const matches = useMemo(() => (mq ? matchMembers(members, mq.q) : []), [mq?.q, members]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setPick(0); }, [mq?.q]);
  useEffect(() => { if (replyTo) ref.current?.focus(); }, [replyTo]);
  useEffect(() => { saveDraft(draftKey, { text, picked }); }, [draftKey, text, picked]);

  // Auto-grow; the cap is the CSS max-height (by screen height, UX 12). An empty box stays one line: its placeholder
  // wrapping on a phone used to grow it to five (UX 44).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    if (text) el.style.height = `${el.scrollHeight}px`;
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

  function send() {
    const body = text.trim();
    if (!body) return;
    if (body.length > MAX) { setError(`Messages max out at ${MAX} characters.`); return; }
    setError(undefined);
    setPictureNote(false);
    const mentions = mentionsToSend(text, picked, members); // the untrimmed text: the picks' offsets are into it
    queue.push({ text, picked, body, replyTo: replyTo?.id, ...(mentions.length ? { mentions } : {}) });
    // Out of the box now: whatever is typed from here on is the next message.
    setText("");
    setCaret(0);
    setPicked([]);
    setPending(queue.pending);
    if (replyTo) onCancelReply();
    ref.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (matches.length > 0) {
      if (e.key === "ArrowDown") { e.preventDefault(); setPick((p) => (p + 1) % matches.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setPick((p) => (p - 1 + matches.length) % matches.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insertMention(matches[pick]); return; }
      if (e.key === "Escape") { e.preventDefault(); setDismissed(true); return; }
    }
    if (e.key === "Escape" && replyTo) { onCancelReply(); return; }
    // UX 10: a phone's return key makes a new line; SEND sends.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !touch) { e.preventDefault(); send(); }
  }

  const label = `Message ${dm ? "@" : "#"}${roomName}`;
  // Read at render: a phone turned sideways or a window resized gets the right one at its next render.
  const narrowScreen = () => typeof matchMedia === "function" && matchMedia("(max-width: 640px)").matches;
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
      <div className="compose" onPaste={pictures.onPaste} onDrop={pictures.onDrop}>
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
            // Jason, 2026-12-02, on his phone: "the words in the background get cut off by the send button". A textarea's
            // placeholder can't be ellipsised reliably, so a narrow screen gets the short one (the room's name alone).
            placeholder={dm || narrowScreen() ? label : `${label} — @ to mention a person or agent`}
            aria-label={label}
            maxLength={MAX + 200}
            enterKeyHint={touch ? "enter" : "send"}
            onChange={(e) => {
              const next = e.target.value;
              const at = e.target.selectionStart; // A7b repair: the edit ends at the caret (mention-picks.ts track)
              setPicked((p) => track(p, text, next, at));
              setText(next);
              setCaret(e.target.selectionStart);
              setDismissed(false);
              setPictureNote(false);
              const now = Date.now();
              if (e.target.value && now - lastTyping.current > 3000) { lastTyping.current = now; onTyping(); }
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="send pix" onClick={send} disabled={!text.trim()}>
            SEND
          </button>
        </div>
        {/* Merge seam (run 3): two crews each wrote the "typed, not picked" line. One is shown: AgentMentionHint (the
            agent pages' crew; e2e/agents-in-rooms.mjs reads it). The pages crew's typedAgents() stays in
            mention-picks.ts with its tests, not drawn here, so the line is never said twice. */}
        <AgentMentionHint text={text} picked={picked} members={members} />
        {pictureNote && <PicturesSoon />}
        {pending > 0 && <div className="compose-sending muted" role="status">Sending{pending > 1 ? ` ${pending} messages` : ""}…</div>}
        {error && <div className="compose-error" role="alert">{error}</div>}
      </div>
    </div>
  );
}
