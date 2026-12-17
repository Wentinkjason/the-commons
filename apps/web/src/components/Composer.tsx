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
// UPLOADS-SPEC F1f part 2 (2026-12-03): with files on (the config says so; `files` is the app's attach/app-files.ts),
// the 44 px + sits left of the box, a pasted or dropped picture goes into the tray (AttachTray.tsx) above the box, and
// SEND is live with text or at least one READY picture and nothing still going, else "SEND waits for 1 upload (62%)".
// A message's pictures leave the tray while it is on its way and come back if it fails; the attach 400 drops that one
// picture with the expiry sentence and keeps the text (the raw "attachments[0] is not..." is never shown). With files
// off nothing changes: no +, and F0's sentence. The draft (text, picks, reply target, pictures) is attach/draft.ts's
// (localStorage `commons.draft.<user>.<room>`, written 300 ms after a change and on pagehide), no longer
// composer-draft.ts's sessionStorage.
// TABLETOP-SPEC T1b (2026-12-03): `/roll` and the dice sheet, all in composer-dice.tsx (onRoll; nothing without it).
// Beta card #32 (2026-12-17, the owner's design): a box beside each name in the @ list. A click on the box, a tap on it
// or Shift+Enter on the lit name ticks it; ticks stay while the query is typed to filter; Enter, Tab or a click on a
// name then adds that name AND every ticked one ("@Ana @Bo @Cy "), each a pick by id (mention-picks.ts insertMany),
// and ADD n adds just the ticked. With nothing ticked every pick works exactly as before. Esc closes and drops the
// ticks. A name already mentioned shows ticked and is never added twice; at MAX_MENTIONS the boxes stop and say so.
// For a screen reader the list is a listbox whose options carry aria-checked, the lit one aria-selected and named by
// the box's aria-activedescendant; the footer line is a polite status.
import { PICTURES_SOON, type MentionRef, type MessageView, type RoomMember } from "@commons/shared";
import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar";
import { AgentBadge } from "./AgentBadge";
import { AgentMentionHint } from "./AgentMentionHint"; // test crew run 3: an agent named by hand won't hear it
import {
  MENTION_CAP_WORDS, alreadyMentioned, clampPick, insertMany, insertMention as insertAt, isTicked, matchMembers, mentionKey, mentionQuery,
  mentionsToSend, remember, roomLeft, toggleTick, track, type Picked, type Ticked,
} from "./mention-picks";
import { putBack, sendQueue, type Outgoing } from "./composer-sends";
import { isPicked } from "./composer-draft";
import { hasPicture, pastedPicture, pictureHandlers } from "./composer-pictures";
import { ApiRequestError } from "../api/errors";
import { refusalWords } from "./block-words"; // decisions 7 and 9 (2026-12-04)
import type { AppFiles } from "../attach/app-files";
import { EXPIRED, attachRefusal, sendState, type WhoSeesRoom } from "../attach/attach-rules";
import { emptyDraft } from "../attach/draft";
import { AddPictures, AttachTray, addFiles, useTiles } from "./AttachTray";
import { useComposerDice } from "./composer-dice";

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
  onSend: (body: string, replyTo?: string, mentions?: MentionRef[], attachments?: string[]) => Promise<void>;
  onTyping: () => void;
  /**
   * F1f part 2: this room's id. With `files`, the draft is kept (attach/draft.ts) and, when the config says files are
   * on, pictures can be added. Without either, nothing is kept and there is no +.
   */
  roomId?: string;
  files?: AppFiles;
  /** For the who-sees line: the room's name, whether it's a DM and with whom. */
  whoSees?: WhoSeesRoom;
  /** Everyone in the room, me included (the who-sees line counts people and agents). */
  everyone?: RoomMember[];
  /** The room's own drop (DROP TO ADD, from 768 px) adds through the composer, so its sentences show here. */
  addRef?: { current: ((files: ArrayLike<File>) => void) | undefined };
  /** TABLETOP-SPEC T1b: roll on the server (`/roll`, the dice sheet); rejects with the API's sentence. */
  onRoll?: (dice: string) => Promise<void>;
  /** Floating chat (2026-12-04): a narrow box on any screen (the floating chat), so the short placeholder, as on a phone. */
  narrow?: boolean;
}

const MAX = 4000;

/** A screen with no hover and a coarse pointer (a phone or tablet): its return key can't be Shift+Enter. */
function touchOnly(): boolean {
  return typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;
}

export function Composer({ roomName, dm, members, replyTo, onCancelReply, onReplyAgain, onSend, onTyping, roomId, files, whoSees, everyone, addRef, onRoll, narrow }: ComposerProps) {
  const book = roomId ? files?.book : undefined;
  const initial = useMemo(() => {
    const d = book && roomId ? book.get(roomId) : emptyDraft();
    return { text: d.text, picked: d.picked.filter(isPicked), replyTo: d.replyTo };
  }, [book, roomId]);
  const [text, setText] = useState(initial.text);
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string>();
  const [picked, setPicked] = useState<Picked[]>(initial.picked);
  const [tickedNames, setTicks] = useState<Ticked[]>([]); // card #32: names ticked in the @ list, not yet added
  // One who left the room while the list was open is ticked no more: their id would not be sent (cold review, 2026-12-17).
  const ticks = useMemo(() => tickedNames.filter((t) => members.some((m) => m.type === t.type && m.id === t.id)), [tickedNames, members]);
  const [capNote, setCapNote] = useState<string>();
  // Names an add left out at the cap: said under the box, since the list closes on the add (cleared by the next edit).
  const [cutNote, setCutNote] = useState<string>();
  const listId = useId();
  const [pictureNote, setPictureNote] = useState(false); // F0
  const pictures = useMemo(() => pictureHandlers(() => setPictureNote(true)), []);
  // F1f part 2: files on for this room (the config answered enabled), the tray's tiles, and the pictures of messages
  // still on their way (out of the tray until the answer; back in it if the send fails).
  const filesOn = !!(files && roomId && files.enabled());
  const allTiles = useTiles(filesOn ? files : undefined, roomId);
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(new Set());
  const tiles = allTiles.filter((t) => !t.uploadId || !inFlight.has(t.uploadId));
  const [attachNotice, setAttachNotice] = useState<string>();
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const touch = useMemo(touchOnly, []);
  // The box as it is now, for a failed send's put-back (the queue answers long after this render).
  const box = useRef({ text, picked });
  box.current = { text, picked };
  const props = useRef({ onSend, onReplyAgain, replyTo, roomId, files });
  props.current = { onSend, onReplyAgain, replyTo, roomId, files };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // The draft's reply target: asked for again on open (the room finds the message once its page is in), kept in the
  // draft until a reply is cancelled or sent.
  const keptReply = useRef(initial.replyTo);
  useEffect(() => { if (initial.replyTo) onReplyAgain?.(initial.replyTo); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (replyTo) keptReply.current = replyTo.id; }, [replyTo]);
  const cancelReply = () => { keptReply.current = undefined; onCancelReply(); };
  // Written 300 ms after a change (attach/draft.ts); only what changed since the last write, so opening a room never
  // overwrites its draft.
  const lastSaved = useRef(JSON.stringify({ t: initial.text, p: initial.picked, r: initial.replyTo }));
  useEffect(() => {
    if (!book || !roomId) return;
    const r = replyTo?.id ?? keptReply.current;
    const now = JSON.stringify({ t: text, p: picked, r });
    if (now === lastSaved.current) return;
    lastSaved.current = now;
    book.setText(roomId, { text, picked, ...(r ? { replyTo: r } : {}) });
  }, [book, roomId, text, picked, replyTo?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const release = (ids: readonly string[] | undefined) => {
    if (!ids?.length || !mounted.current) return;
    setInFlight((s) => { const n = new Set(s); for (const id of ids) n.delete(id); return n; });
  };

  const queue = useMemo(() => sendQueue(
    async (o: Outgoing) => {
      await props.current.onSend(o.body, o.replyTo, o.mentions, o.attachments);
      const { files: f, roomId: r } = props.current;
      if (o.attachments?.length && f && r) f.queue.sent(r, o.attachments); // the 201: those pictures are the message's
      release(o.attachments);
    },
    (unsent, e) => {
      const { files: f, roomId: r } = props.current;
      // The attach 400 (a picture expired or was taken away): that one picture goes, with the expiry sentence; the text
      // comes back. Its raw sentence ("attachments[0] is not...") is never shown to a person.
      const refused = e instanceof ApiRequestError && e.status === 400 ? attachRefusal(e.message) : null;
      const refusedId = refused ? unsent[0].attachments?.[refused.index] : undefined;
      if (refusedId && f && r) f.queue.attachRefused(r, refusedId);
      for (const o of unsent) release(o.attachments);
      if (!mounted.current) {
        // The room was left: the text is kept in its draft for when it is opened again.
        if (f && r) { const d = f.book.get(r); const back = putBack(unsent, { text: d.text, picked: d.picked.filter(isPicked) }); f.book.setText(r, { ...back, ...(d.replyTo ? { replyTo: d.replyTo } : {}) }); }
        return;
      }
      const back = putBack(unsent, box.current);
      setText(back.text);
      setPicked(back.picked);
      const where = back.text.trim() ? ` ${unsent.length > 1 ? "Your messages are" : "Your message is"} back in the box.` : "";
      // Decisions 7 and 9 (2026-12-04): the refusal in a person's words ("You can't message this person.", "Slow down:
      // ... Try again in 40 seconds."), the API's sentence otherwise (block-words.ts refusalWords).
      // Refusals ticket (2026-12-05): a mention of someone who left says who, by the name picked (never a bare id).
      const names = new Map(back.picked.flatMap((p) => (p.spans[0] ? [[p.id.toLowerCase(), p.spans[0].name] as const] : [])));
      const why = refused ? EXPIRED : refusalWords(e, "Couldn't send.", names);
      setError(`${why}${where}`);
      const reply = unsent[0].replyTo;
      if (reply && !props.current.replyTo) props.current.onReplyAgain?.(reply);
      setPending(0);
    },
    (n) => { if (mounted.current) setPending(n); },
  ), []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Picked, pasted or dropped files into this room's tray (a GIF or the eleventh is said, and stays out). */
  const add = (list: ArrayLike<File>) => {
    if (!filesOn) return;
    setAttachNotice(undefined);
    addFiles(files!, roomId!, list, setAttachNotice);
  };
  if (addRef) addRef.current = filesOn ? add : undefined;
  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (filesOn && pastedPicture(e.clipboardData)) {
      e.preventDefault();
      add(Array.from(e.clipboardData.files ?? []).filter((f) => f.type.startsWith("image/")));
      return;
    }
    pictures.onPaste(e);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (filesOn && hasPicture(e.dataTransfer)) {
      e.preventDefault();
      e.stopPropagation(); // the room's own drop handler (the overlay) must not add them twice
      add(e.dataTransfer.files);
      return;
    }
    pictures.onDrop(e);
  };
  const sendRule = sendState(text, tiles.map((t) => t.state));

  const mq = dismissed ? null : mentionQuery(text, caret, members);
  const matches = useMemo(() => (mq ? matchMembers(members, mq.q) : []), [mq?.q, members]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setPick(0); }, [mq?.q]);
  // Card #32: ticks live only while the list is open (typing to filter keeps it open); closed, they are dropped.
  const open = matches.length > 0;
  useEffect(() => { if (!mq) { setTicks([]); setCapNote(undefined); } }, [!mq]); // eslint-disable-line react-hooks/exhaustive-deps
  const mentioned = useMemo(() => (open ? alreadyMentioned(text, picked, members) : new Set<string>()), [open, text, picked, members]);
  const left = roomLeft(mentioned.size, ticks.length);
  function tick(m: RoomMember) {
    if (mentioned.has(mentionKey(m))) return; // already in the message: shown ticked, never added twice
    if (!isTicked(ticks, m) && left <= 0) { setCapNote(MENTION_CAP_WORDS); return; }
    setCapNote(undefined);
    setTicks((t) => toggleTick(t, m));
  }
  // Outside review 2026-12-02, M24: the list can shrink under the pick with the query unchanged (someone left the room
  // while the popup was open), so the pick is read clamped to it: Enter takes the last one there, never `undefined`.
  const at = clampPick(pick, matches.length);
  useEffect(() => { if (replyTo) ref.current?.focus(); }, [replyTo]);

  // Auto-grow; the cap is the CSS max-height (by screen height, UX 12). An empty box stays one line: its placeholder
  // wrapping on a phone used to grow it to five (UX 44).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    if (text) el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const dice = useComposerDice({
    onRoll, text, onError: setError,
    onRolled: (rolled) => { if (box.current.text === rolled) { setText(""); setCaret(0); setPicked([]); } },
  });

  /** Card #32: add the ticked names (and `also`, the name picked, if any) in one go, each a pick by id. */
  function addTicked(also?: RoomMember) {
    if (!mq) return;
    const add = also && !isTicked(ticks, also) ? [...ticks, also] : ticks;
    const next = insertMany(text, caret, mq, add, picked, members);
    setPicked(next.picked);
    setText(next.text);
    setTicks([]);
    setCapNote(undefined);
    setCutNote(next.cut ? `${MENTION_CAP_WORDS} ${next.cut === 1 ? "One name was" : `${next.cut} names were`} left out.` : undefined);
    requestAnimationFrame(() => {
      ref.current?.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  }

  function insertMention(m: RoomMember) {
    if (!mq) return;
    if (ticks.length) { addTicked(m); return; }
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
    if (body && dice.tryRoll()) return; // T1b: a `/roll` goes to the server's dice, not the chat
    // F1f part 2: SEND waits while a picture is still going; with none going, a READY picture is enough on its own.
    if (!sendRule.live) return;
    const ids = filesOn ? files!.queue.sendIds(roomId!).filter((id) => !inFlight.has(id)) : [];
    if (!body && !ids.length) return;
    if (body.length > MAX) { setError(`Messages max out at ${MAX} characters.`); return; }
    setError(undefined);
    setPictureNote(false);
    setCutNote(undefined);
    setAttachNotice(undefined);
    const mentions = mentionsToSend(text, picked, members); // the untrimmed text: the picks' offsets are into it
    if (ids.length) setInFlight((s) => new Set([...s, ...ids]));
    queue.push({ text, picked, body, replyTo: replyTo?.id, ...(mentions.length ? { mentions } : {}), ...(ids.length ? { attachments: ids } : {}) });
    // Out of the box now: whatever is typed from here on is the next message.
    setText("");
    setCaret(0);
    setPicked([]);
    setPending(queue.pending);
    if (replyTo || keptReply.current) cancelReply();
    ref.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (matches.length > 0) {
      if (e.key === "ArrowDown") { e.preventDefault(); setPick((at + 1) % matches.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setPick((at - 1 + matches.length) % matches.length); return; }
      // Card #32: Shift+Enter ticks or unticks the lit name (Enter alone picks it, as always).
      if (e.key === "Enter" && e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); tick(matches[at]); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insertMention(matches[at]); return; }
      if (e.key === "Escape") { e.preventDefault(); setDismissed(true); setTicks([]); return; }
    }
    // Floating chat (2026-12-04): this Escape is taken (preventDefault), so the floating chat doesn't also shrink on it.
    if (e.key === "Escape" && replyTo) { e.preventDefault(); cancelReply(); return; }
    // UX 10: a phone's return key makes a new line; SEND sends.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !touch) { e.preventDefault(); send(); }
  }

  const label = `Message ${dm ? "@" : "#"}${roomName}`;
  // Read at render: a phone turned sideways or a window resized gets the right one at its next render.
  const narrowScreen = () => typeof matchMedia === "function" && matchMedia("(max-width: 640px)").matches;
  return (
    <div className="composer-wrap">
      {open && (
        <div className="mentions">
          <ul className="mentions-list" id={listId} role="listbox" aria-label="Mention someone">
            {matches.map((m, i) => {
              const k = mentionKey(m);
              const already = mentioned.has(k);
              const on = already || isTicked(ticks, m);
              const full = !on && left <= 0;
              return (
                <li
                  key={k}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === at}
                  aria-checked={on}
                  className={`${i === at ? "on" : ""}${on ? " ticked" : ""}`.trim() || undefined}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    // Card #32: the box ticks; the rest of the row picks, as always.
                    if ((e.target as HTMLElement).closest(".mention-tick")) tick(m);
                    else insertMention(m);
                  }}
                  onMouseEnter={() => setPick(i)}
                >
                  <span className={`mention-tick${on ? " is-on" : ""}${already || full ? " is-off" : ""}`} aria-hidden="true"
                    title={already ? "Already in this message" : full ? MENTION_CAP_WORDS : on ? "Untick" : "Tick to add with others"}>
                    <span className="mention-box">{on ? "\u2713" : ""}</span>
                  </span>
                  <Avatar name={m.name} isAgent={m.isAgent} avatar={m.avatar} size={22} />
                  <span className="mention-name">{m.name}</span>
                  {m.isAgent && <AgentBadge who={m} focusable={false} />}
                  {already && <span className="mention-already muted small">in message</span>}
                </li>
              );
            })}
          </ul>
          <div className="mentions-foot">
            <span className="mentions-status small" role="status">
              {capNote ?? (ticks.length
                ? `${ticks.length} ticked: ${ticks.map((t) => t.name).join(", ")}.`
                : touch ? "Tick the boxes to add several at once." : "Tick boxes, or Shift+Enter, to add several at once.")}
            </span>
            {ticks.length > 0 && (
              <button type="button" className="btn pix mentions-add" onMouseDown={(e) => e.preventDefault()} onClick={() => addTicked()}>
                ADD {ticks.length}
              </button>
            )}
          </div>
        </div>
      )}
      <div className="compose" onPaste={onPaste} onDrop={onDrop} data-tour="room.composer" data-tour-name={label} /* the first-time tour (2026-12-05) */>
        {replyTo && (
          <div className="replybar">
            <span className="pix replybar-label">REPLY ▸</span>
            <span className="replybar-who">{replyTo.author.name}</span>
            {replyTo.author.isAgent && <AgentBadge who={replyTo.author} showOwner={false} />}
            <span className="replybar-text">{replyTo.body}</span>
            <button type="button" className="iconbtn" onClick={cancelReply} aria-label="Cancel reply">✕</button>
          </div>
        )}
        {filesOn && (
          <AttachTray files={files!} roomId={roomId!} tiles={tiles} room={whoSees ?? { name: roomName, dm }} everyone={everyone ?? members}
            notice={attachNotice} onNotice={setAttachNotice} />
        )}
        <div className="compose-row">
          {filesOn && <AddPictures onFiles={add} />}
          <textarea
            ref={ref}
            rows={1}
            value={text}
            // Jason, 2026-12-02, on his phone: "the words in the background get cut off by the send button". A textarea's
            // placeholder can't be ellipsised reliably, so a narrow screen gets the short one (the room's name alone).
            placeholder={dm || narrow || narrowScreen() ? label : `${label} — @ to mention a person or agent`}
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
              setCutNote(undefined);
              const now = Date.now();
              if (e.target.value && now - lastTyping.current > 3000) { lastTyping.current = now; onTyping(); }
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open ? `${listId}-${at}` : undefined}
            aria-autocomplete="list"
          />
          {dice.rowButton}
          <button type="button" className="send pix" onClick={send} disabled={!sendRule.live}>
            SEND
          </button>
        </div>
        {sendRule.wait && <div className="compose-wait muted" role="status">{sendRule.wait}</div>}
        {/* Merge seam (run 3): two crews each wrote the "typed, not picked" line. One is shown: AgentMentionHint (the
            agent pages' crew; e2e/agents-in-rooms.mjs reads it). The pages crew's typedAgents() stays in
            mention-picks.ts with its tests, not drawn here, so the line is never said twice. */}
        <AgentMentionHint text={text} picked={picked} members={members} />
        {cutNote && <div className="compose-note compose-cap" role="status">{cutNote}</div>}
        {pictureNote && <PicturesSoon />}
        {dice.hint}
        {pending > 0 && <div className="compose-sending muted" role="status">Sending{pending > 1 ? ` ${pending} messages` : ""}…</div>}
        {error && <div className="compose-error" role="alert">{error}</div>}
      </div>
      {dice.sheet}
    </div>
  );
}
