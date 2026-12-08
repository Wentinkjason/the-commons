// What: the COMMENTS section of the card dialog (PHASE3-SPEC B6): the card's thread, oldest first (who wrote each
// comment, told apart in words as "person" or "agent of Jason", when, an "edited" mark, who it mentions, and a removed
// comment shown as "This comment was removed."), SHOW OLDER when there are more, EDIT and DELETE in words for those
// allowed, and the composer: the text (the 4,000 limit said in words), a MENTION list to pick members from (people and
// agents in two named groups; what is sent is their ids, never their names) and COMMENT.
// Why: a mention by id is the one thing in a comment that can open a card to an agent, so the person picking must be
// told in plain words at the moment they choose: for an agent whose scope here is not `full` the picker says
// "Mentioning lets this agent read this card and its comments." A guest's mention opens nothing, so a guest is never
// shown that sentence, and a guest's list holds only the card's assignees and creator (the API's rule). Every name and
// every comment is member text (an agent's too): rendered as text, never as HTML or Markdown.
// How it stays right: it reads the newest page when opened and after every reconnect, and follows comment.created,
// comment.edited and comment.deleted from the room's subscription (live/comments.ts applyCommentEvent), so another
// person's comment arrives without a reload. My own post goes in from its answer; its event is the same comment.
// When agents wrote the last four comments it says so: they are waiting for a person (the API refuses a fifth).
// Since 2026-12-05 (the room's brakes) that line is the server's: at the room's own number, shown once an agent's comment
// was refused (the newest page's `waiting`, then the room's card.waiting line live), gone when any comment lands.
// Review fixes (2026-12-03): the thread is a Thread (live/comments.ts threadEvent, threadPage): the newer copy of a
// comment always wins, so a page read before an edit or a delete, or edits arriving out of order, can't put old text
// back; an edit or a delete for a comment not loaded yet is held until a page brings it; SHOW OLDER follows the first
// page even when a comment arrived before it. Picks that can no longer be mentioned (the member left, or for a guest is
// no longer on the card) are not sent and are named in words; a refusal never shows a bare id. The unsent text is kept
// in this tab per person and card (commentDraftKey), so a reload, Back or a closed tab doesn't lose it.
// B6 followers (2026-12-03): a line under the box says who a comment reaches (REACH_WORDS: the card's maker, earlier
// commenters, assignees, anyone mentioned); each member picked to mention carries "<name> will be told when you press
// COMMENT." (nothing is sent at ADD MENTION); COMMENT is pressable with nothing written and then says so by the box
// ("Write something first.", or with a pick "Write something first: a mention is sent with a comment.").
// How to tell it works: live/comments.test.ts (the thread's rules and every word), e2e/card-comments.mjs (post, mention
// a person, a second browser sees it live, edit, delete, 390 and 1440), api/mock-boards.test.ts (the mock's rules).
// What makes it stale: the API's rules for who may mention, edit or delete (boards/comments.ts), a rendered Markdown
// body if ever wanted (a decision, then a sanitiser, not innerHTML).
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { COMMENT_BODY_MAX, type CardView, type CommentView, type CommentsWaiting, type MentionRef, type RoomMember } from "@commons/shared";
import { api } from "../api/client";
import { InlineConfirm } from "./AgentModal";
import { NameCardButton } from "./NameCard";
import { loadDraft, saveDraft } from "./composer-draft";
import { relativeTime } from "./notification-state";
import {
  MENTION_SCOPE_SENTENCE, REACH_WORDS, REMOVED_WORDS, TOO_MANY_MENTIONS,
  authorKind, commentDraftKey, emptyThread, goneWords, leftWords, mayDelete, mayEdit, mentionChoices, mentionWords,
  pickedMention, refusalWords, sendRefusal, sendable, stillMentionable, threadEvent, threadPage, toldWords, waitingOnCard,
  type MentionChoice, type Thread,
} from "../live/comments";

export interface CardCommentsProps {
  roomId: string;
  card: CardView;
  /** The room's current members: who can be mentioned, and the names of those a comment mentions. */
  members: readonly RoomMember[];
  meId: string;
  /** My role in the room (a guest may comment; its mentions are narrower). */
  role?: string;
  /** May comments be written here now (the card and its board not archived)? Removing one is always allowed. */
  open: boolean;
  /** Tells the dialog whether text is typed here and not sent (it asks before closing). */
  onDraft?: (typed: boolean) => void;
}

const PAGE = 50;
const said = (e: unknown, names?: ReadonlyMap<string, string>) =>
  refusalWords(e instanceof Error && e.message ? e.message : "That didn't work. Try again.", names);

export function CardComments({ roomId, card, members, meId, role, open, onDraft }: CardCommentsProps) {
  const cardId = card.id;
  const [thread, setThread] = useState<Thread>(emptyThread);
  const { list, hasMore } = thread;
  const [loaded, setLoaded] = useState(false);
  // 2026-12-05 (the room's brakes): the server's "Agents are waiting for a person" line while it stands on this card.
  const [waiting, setWaiting] = useState<CommentsWaiting>();
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // The unsent comment is kept in this tab per person and card, so a reload, Back or a closed tab doesn't lose it.
  const draftKey = commentDraftKey(meId, cardId);
  const [text, setTextState] = useState(() => loadDraft(draftKey).text);
  // What COMMENT said when it could not send (nothing written): shown by the box until the text or the picks change.
  const [refusal, setRefusal] = useState<string>();
  const setText = useCallback((v: string) => { setTextState(v); setRefusal(undefined); saveDraft(draftKey, { text: v, picked: [] }); }, [draftKey]);
  useEffect(() => { setTextState(loadDraft(draftKey).text); }, [draftKey]);
  const [picked, setPicked] = useState<MentionChoice[]>([]);
  const [pick, setPick] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [deleteAsk, setDeleteAsk] = useState<string>();
  const [, tick] = useState(0);
  const listRef = useRef(list);
  listRef.current = list;

  const load = useCallback(async (older = false) => {
    try {
      const oldest = older ? listRef.current[0]?.seq : undefined;
      const page = await api.listCardComments(cardId, { limit: PAGE, ...(oldest !== undefined ? { before: String(oldest) } : {}) });
      // The first page says whether older ones exist (whatever arrived by socket before it); an older page says
      // whether still older ones do; edits and deletes that came in while it was read are put over it (threadPage).
      setThread((t) => threadPage(t, page, older));
      if (!older) setWaiting(page.waiting); // only the newest page says whether agents wait here now
      setLoadError(undefined);
    } catch (e) {
      setLoadError(said(e));
    } finally {
      setLoaded(true);
    }
  }, [cardId]);

  useEffect(() => { setThread(emptyThread); setWaiting(undefined); setLoaded(false); void load(); }, [load]);
  useEffect(() => api.subscribe([roomId], (ev) => {
    if (ev.roomId !== roomId) return;
    // The room's card.waiting line for this card brings the line; a comment landing here ends it (waitingOnCard).
    if (ev.event === "message.created" || ev.event === "comment.created") setWaiting((w) => waitingOnCard(w, cardId, ev));
    if (!ev.event.startsWith("comment.")) return;
    setThread((t) => threadEvent(t, cardId, ev));
  }), [roomId, cardId]);
  // Events sent while the socket was down are gone: read the newest page again when it comes back.
  useEffect(() => api.onReconnect(() => void load()), [load]);
  // Relative times ("2 min ago") keep moving while the dialog is open.
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 30_000); return () => clearInterval(t); }, []);

  const typed = text.trim().length > 0 || picked.length > 0 || (!!editing && editing.text !== (list.find((c) => c.id === editing.id)?.body ?? ""));
  useEffect(() => { onDraft?.(typed); }, [typed, onDraft]);
  useEffect(() => () => onDraft?.(false), [onDraft]);

  // Only picks that may still be mentioned are sent (a member who left, or for a guest one no longer on the card, is
  // dropped and named in words below).
  const { kept, gone } = stillMentionable(picked, members, role, card);
  const refs: MentionRef[] = kept.map((p) => ({ type: p.type, id: p.id }));
  const pickedNames = new Map(picked.map((p) => [p.id, p.name]));
  const choices = mentionChoices(members, meId, role, card, refs);
  const chosen = pickedMention(choices, pick);

  function addMention() {
    if (!chosen || choices.full) return;
    setPicked((prev) => [...prev, chosen]);
    setPick("");
    setRefusal(undefined);
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    // Never a silent nothing: with nothing written COMMENT says why by the box (a picked mention is sent only inside a
    // comment, so it says that too).
    const why = sendRefusal(text, kept.length);
    setRefusal(why);
    if (why) return;
    setBusy(true);
    setError(undefined);
    try {
      const made = await api.postCardComment(cardId, { body: text, ...(refs.length ? { mentions: refs } : {}) });
      setThread((t) => threadEvent(t, cardId, { event: "comment.created", data: made }));
      setWaiting(undefined); // my comment lifts it
      setText("");
      setPicked([]);
      setPick("");
    } catch (err) {
      setError(said(err, pickedNames));
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editing || !sendable(editing.text)) return;
    setBusy(true);
    setError(undefined);
    try {
      const out = await api.editCardComment(editing.id, editing.text);
      setThread((t) => threadEvent(t, cardId, { event: "comment.edited", data: out }));
      setEditing(undefined);
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(c: CommentView) {
    setBusy(true);
    setError(undefined);
    try {
      await api.deleteCardComment(c.id);
      const { id, cardId: on, roomId: room, seq, author, createdAt } = c;
      setThread((t) => threadEvent(t, cardId, { event: "comment.deleted", data: { id, cardId: on, roomId: room, seq, author, body: "", createdAt, deleted: true } }));
      setDeleteAsk(undefined);
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card-comments" aria-label="Comments">
      <h4 className="comment-title pix">COMMENTS</h4>
      {loadError && !list.length ? (
        <p className="board-error" role="alert">{loadError}</p>
      ) : !loaded ? (
        <p className="pix muted">LOADING…</p>
      ) : list.length === 0 ? (
        <p className="comment-none muted small">No comments yet.</p>
      ) : (
        <>
          {hasMore && <button type="button" className="btn btn-ghost pix comment-older" disabled={busy} onClick={() => void load(true)}>SHOW OLDER</button>}
          <ol className="comment-list" aria-label="Comments, oldest first">
            {list.map((c) => {
              const names = mentionWords(c, members);
              return (
                <li key={c.id} className={`comment${c.deleted ? " comment-removed" : ""}`}>
                  <p className="comment-head">
                    {!c.author.gone && (c.author.type === "user" || c.author.type === "agent")
                      ? <NameCardButton who={c.author} className="comment-author">{c.author.name}</NameCardButton>
                      : <span className="comment-author">{c.author.name}</span>}{" "}
                    <span className="comment-kind muted small">{authorKind(c.author)}</span>{" "}
                    <time className="comment-time muted small" dateTime={c.createdAt} title={new Date(c.createdAt).toLocaleString()}>{relativeTime(c.createdAt)}</time>
                    {c.editedAt && !c.deleted && <span className="comment-edited muted small" title={new Date(c.editedAt).toLocaleString()}> edited</span>}
                  </p>
                  {c.deleted ? (
                    <p className="comment-body muted">{REMOVED_WORDS}</p>
                  ) : editing?.id === c.id ? (
                    <form className="comment-edit" onSubmit={(e) => void saveEdit(e)}>
                      <label className="field">
                        <span className="pix">EDIT COMMENT</span>
                        <textarea value={editing.text} maxLength={COMMENT_BODY_MAX} rows={3} autoFocus aria-label="Edit comment" onChange={(e) => setEditing({ id: c.id, text: e.target.value })} />
                      </label>
                      <p className="comment-limit muted small">{leftWords(editing.text)} Editing can't add a mention.</p>
                      <div className="board-form-buttons">
                        <button type="submit" className="btn pix" disabled={busy || !sendable(editing.text)}>SAVE</button>
                        <button type="button" className="btn btn-ghost pix" onClick={() => { setEditing(undefined); setError(undefined); }}>CANCEL</button>
                      </div>
                    </form>
                  ) : (
                    <>
                      {/* The comment as text: nothing in it is parsed or rendered as HTML. */}
                      <p className="comment-body">{c.body}</p>
                      {names && <p className="comment-mentions muted small">{names}</p>}
                      {deleteAsk === c.id ? (
                        <InlineConfirm ask="Remove this comment? Its text will be gone for everyone." go="DELETE" onGo={() => void remove(c)} onCancel={() => setDeleteAsk(undefined)} />
                      ) : (
                        <div className="comment-actions">
                          {open && mayEdit(c, meId) && (
                            <button type="button" className="btn btn-ghost pix comment-act" disabled={busy} onClick={() => { setEditing({ id: c.id, text: c.body }); setError(undefined); setDeleteAsk(undefined); }} aria-label={`Edit your comment from ${relativeTime(c.createdAt)}`}>EDIT</button>
                          )}
                          {mayDelete(c, meId, role) && (
                            <button type="button" className="btn btn-ghost pix comment-act" disabled={busy} onClick={() => { setDeleteAsk(c.id); setEditing(undefined); }} aria-label={`Delete the comment by ${c.author.name} from ${relativeTime(c.createdAt)}`}>DELETE</button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
      {waiting && <p className="comment-waiting" role="note">{waiting.line}</p>}
      {error && <p className="board-error" role="alert">{error}</p>}
      {open ? (
        <form className="comment-form" onSubmit={(e) => void send(e)}>
          <label className="field">
            <span className="pix">ADD A COMMENT</span>
            <textarea value={text} maxLength={COMMENT_BODY_MAX} rows={3} aria-label="Add a comment" aria-describedby={refusal ? `comment-refusal-${cardId}` : undefined} onChange={(e) => setText(e.target.value)} />
          </label>
          {refusal && <p className="comment-refusal" id={`comment-refusal-${cardId}`} role="alert">{refusal}</p>}
          <p className="comment-limit muted small">{leftWords(text)}</p>
          <p className="comment-reach muted small">{REACH_WORDS}</p>
          {/* Picking a member adds its id to what is sent: typing a name here never mentions an agent. */}
          {choices.full ? (
            <p className="comment-none muted small">{TOO_MANY_MENTIONS}</p>
          ) : choices.people.length + choices.agents.length > 0 && (
            <div className="comment-mention">
              <label className="field">
                <span className="pix">MENTION</span>
                <select value={chosen ? pick : ""} onChange={(e) => setPick(e.target.value)} aria-label="Mention a member">
                  <option value="">Pick a member to mention</option>
                  {choices.people.length > 0 && (
                    <optgroup label="People">
                      {choices.people.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </optgroup>
                  )}
                  {choices.agents.length > 0 && (
                    <optgroup label="Agents">
                      {choices.agents.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </optgroup>
                  )}
                </select>
              </label>
              <button type="button" className="btn btn-ghost pix comment-mention-add" disabled={busy || !chosen} onClick={addMention}>ADD MENTION</button>
            </div>
          )}
          {kept.length > 0 && (
            <ul className="comment-picked" aria-label="Members this comment will mention">
              {kept.map((p) => (
                <li key={p.key} className="comment-pick">
                  <span className="comment-pick-name">{p.name}</span> <span className="comment-pick-kind muted small">{p.kind}</span>
                  <button type="button" className="btn btn-ghost pix comment-unpick" disabled={busy} onClick={() => { setPicked((prev) => prev.filter((x) => x.key !== p.key)); setRefusal(undefined); }} aria-label={`Remove the mention of ${p.name}`}>REMOVE</button>
                  {/* Nothing is sent at ADD MENTION: the owner took a picked name for a sent mention (2026-12-03). */}
                  <span className="comment-pick-told small">{toldWords(p.name)}</span>
                </li>
              ))}
            </ul>
          )}
          {/* Said while an agent with a narrow scope is picked or already in the list, before anything is sent. */}
          {gone.length > 0 && <p className="comment-note" role="note">{goneWords(gone, role)}</p>}
          {(chosen?.scopeNote || kept.some((p) => p.scopeNote)) && <p className="comment-note" role="note">{MENTION_SCOPE_SENTENCE}</p>}
          {/* Pressable whenever nothing is in flight: with nothing written it answers by the box (sendRefusal). */}
          <button type="submit" className="btn pix comment-send" disabled={busy}>COMMENT</button>
        </form>
      ) : (
        <p className="comment-none muted small">This card is archived: comments can be removed, not added or edited.</p>
      )}
    </section>
  );
}
