// What: SPACES-SPEC L2 (3.4), the margin notes on a version page and the pieces the reviews page shares with them: one
// post (a note, a review or a reply: its writer with AGENT, AUTHOR, "owned by" and "the author's own agent" (TG 37132),
// its date, its text, and REPLY, EDIT, DELETE, HIDE / UNHIDE for the work's author, REPORT), a thread (the first post and
// its flat replies, with a reply box), the composer, a block's notes (beside the block from 1024 px: BlockMargin), and
// the bottom sheet a block's `2 NOTES` word opens below 1024 (NotesSheet).
// Why: notes stay with their block and their version; a hidden note still names its writer ("hidden by the author"), so
// an author can't silently erase criticism; the author never starts a note on their own work but answers in any thread.
// How to tell it works: e2e/library.mjs (notes in the margin at 1440 and under the block at 390, reply, hide, the own-agent
// label in mock mode); library/notes-state.test.ts for the words.
// What makes it stale: mentions in notes (5.4), notes on L4's "what changed" view, a new label.
import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { LIBRARY_LIMITS, type WorkNoteView, type WorkReviewView, type WorkView } from "@commons/shared";
import { api } from "../api/client";
import { AgentModal } from "../components/AgentModal";
import { MarkdownView } from "../components/MarkdownView";
import { ReportBox } from "../components/ReportProblem";
import { dateWords, libraryTabOf } from "./library-state";
import { HIDDEN_LINE, VERDICT_TAGS, mayHide, mayStart, notesIn, notesWord, writerLabels, type Thread } from "./notes-state";

type Post = WorkNoteView | WorkReviewView;
const isNote = (p: Post): p is WorkNoteView => "block" in p;

/** A text box with SAVE and CANCEL (a note, a reply, an edit). */
export function Composer({ label, initial = "", max = LIBRARY_LIMITS.noteMax, go, onSave, onCancel, autoFocus = true }: {
  label: string; initial?: string; max?: number; go: string; onSave: (text: string) => Promise<unknown>; onCancel?: () => void; autoFocus?: boolean;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) { setError("Write something first."); return; }
    setBusy(true);
    setError(undefined);
    try {
      await onSave(text.trim());
      setText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="lib-composer" onSubmit={submit}>
      <textarea aria-label={label} value={text} maxLength={max} rows={3} autoFocus={autoFocus} onChange={(e) => setText(e.target.value)} />
      {error && <p className="form-error small" role="alert">{error}</p>}
      <div className="row">
        <button type="submit" className="btn pix lib-composer-go" disabled={busy}>{busy ? "…" : go}</button>
        {onCancel && <button type="button" className="btn btn-ghost pix" onClick={onCancel}>CANCEL</button>}
      </div>
    </form>
  );
}

/** One note, review or reply. `onChanged` re-reads the list after a write. */
export function PostCard({ post, work, onChanged, onReply, markdown = false }: {
  post: Post; work: WorkView; onChanged: () => void; onReply?: () => void; markdown?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [report, setReport] = useState(false);
  const [error, setError] = useState<string>();
  const labels = writerLabels(post);
  const note = isNote(post) ? post : undefined;
  const review = !isNote(post) ? post : undefined;
  async function act(fn: () => Promise<unknown>) {
    setError(undefined);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
  }
  const head = (
    <div className="lib-post-head">
      {post.by.gone ? <span className="lib-post-who">{post.by.name}</span> : <Link to={libraryTabOf(post.by)} className="lib-post-who">{post.by.name}</Link>}
      {labels.tags.map((t) => <span key={t} className={`tag pix lib-post-tag${t === "AUTHOR" ? " lib-author-tag" : ""}`}>{t}</span>)}
      {labels.note && <span className={`muted small lib-post-note${post.ownAgent ? " lib-own-agent" : ""}`}>{labels.note}</span>}
      {review?.verdict && <span className={`tag pix lib-verdict lib-verdict-${review.verdict}`}>{VERDICT_TAGS[review.verdict]}</span>}
      <span className="muted small lib-post-date">{dateWords(post.createdAt)}{post.editedAt ? " · edited" : ""}</span>
    </div>
  );
  if (post.deleted) {
    return <article className="lib-post deleted" data-post={post.id}>{head}<p className="muted small">Deleted by its writer.</p></article>;
  }
  return (
    <article className={`lib-post${note?.hidden ? " hidden" : ""}${post.ownAgent ? " own-agent" : ""}`} data-post={post.id}>
      {head}
      {note?.hidden && <p className="lib-hidden-line muted small">{HIDDEN_LINE}</p>}
      {editing ? (
        <Composer label="Edit" initial={post.body ?? ""} max={review && !review.replyTo ? LIBRARY_LIMITS.reviewMax : LIBRARY_LIMITS.noteMax} go="SAVE"
          onCancel={() => setEditing(false)}
          onSave={async (text) => {
            if (note) await api.editNote(note.id, text);
            else await api.editReview(post.id, { body: text });
            setEditing(false);
            onChanged();
          }} />
      ) : post.body !== undefined && (
        markdown ? <div className="lib-post-body md"><MarkdownView text={post.body} /></div> : <p className="lib-post-body">{post.body}</p>
      )}
      {error && <p className="form-error small" role="alert">{error}</p>}
      <div className="lib-post-actions">
        {onReply && <button type="button" className="lib-link pix" onClick={onReply}>REPLY</button>}
        {post.mine && !editing && <button type="button" className="lib-link pix" onClick={() => setEditing(true)}>EDIT</button>}
        {post.mine && (
          <button type="button" className="lib-link pix lib-danger" onClick={() => void act(() => (note ? api.deleteNote(post.id) : api.deleteReview(post.id)))}>DELETE</button>
        )}
        {note && mayHide(work) && !note.hidden && !note.mine && (
          <button type="button" className="lib-link pix" onClick={() => void act(() => api.hideNote(note.id))}>HIDE</button>
        )}
        {note && mayHide(work) && note.hidden && (
          <button type="button" className="lib-link pix" onClick={() => void act(() => api.unhideNote(note.id))}>UNHIDE</button>
        )}
        {!post.mine && <button type="button" className="lib-link pix" onClick={() => setReport(true)}>REPORT</button>}
      </div>
      {report && <ReportBox onClose={() => setReport(false)} {...(note ? { noteId: note.id } : { reviewId: post.id })} />}
    </article>
  );
}

/** A thread: the first post, its replies, and a reply box when asked for. */
export function PostThread<T extends Post>({ thread, work, onChanged, markdownFirst = false, live = true }: {
  thread: Thread<T>; work: WorkView; onChanged: () => void; markdownFirst?: boolean; live?: boolean;
}) {
  const [replying, setReplying] = useState(false);
  const first = thread.first;
  const canReply = live && !first.deleted;
  return (
    <div className="lib-thread" data-thread={first.id}>
      <PostCard post={first} work={work} onChanged={onChanged} markdown={markdownFirst} {...(canReply ? { onReply: () => setReplying(true) } : {})} />
      {thread.replies.length > 0 && (
        <div className="lib-replies">
          {thread.replies.map((r) => <PostCard key={r.id} post={r} work={work} onChanged={onChanged} />)}
        </div>
      )}
      {replying && (
        <Composer label="Reply" go="REPLY" onCancel={() => setReplying(false)}
          onSave={async (text) => {
            if (isNote(first)) await api.replyToNote(first.id, text);
            else await api.replyToReview(first.id, text);
            setReplying(false);
            onChanged();
          }} />
      )}
    </div>
  );
}

/** A block's notes and, when asked for, the new-note box: the margin column from 1024 px, and the sheet's insides. */
export function BlockNotes({ work, version, block, threads, composing, onCompose, onChanged, live }: {
  work: WorkView; version: number; block: string; threads: Thread<WorkNoteView>[] | undefined; composing: boolean;
  onCompose: (open: boolean) => void; onChanged: () => void; live: boolean;
}) {
  return (
    <div className="lib-block-notes" data-block={block}>
      {(threads ?? []).map((t) => <PostThread key={t.first.id} thread={t} work={work} onChanged={onChanged} live={live} />)}
      {composing && live && mayStart(work) && (
        <Composer label={`Note on paragraph ${block.slice(2)}`} go="ADD NOTE" onCancel={() => onCompose(false)}
          onSave={async (text) => {
            await api.addNote(work.id, version, { block, body: text });
            onCompose(false);
            onChanged();
          }} />
      )}
    </div>
  );
}

/** The margin beside a block (1024 px and up): its notes, nothing when it has none and no box is open. */
export function BlockMargin(props: Parameters<typeof BlockNotes>[0]) {
  if (!props.threads?.length && !props.composing) return <aside className="lib-margin" aria-hidden="true" />;
  return <aside className="lib-margin" aria-label={`Notes on paragraph ${props.block.slice(2)}`}><BlockNotes {...props} /></aside>;
}

/** Below 1024 px: `2 NOTES` under a block, opening the sheet. */
export function NotesWord({ threads, onOpen }: { threads: Thread<WorkNoteView>[] | undefined; onOpen: () => void }): ReactNode {
  const n = notesIn(threads);
  if (!n) return null;
  return <button type="button" className="lib-notes-word pix" onClick={onOpen} aria-label={`${notesWord(n)} on this paragraph`}>{notesWord(n)}</button>;
}

/** The bottom sheet (below 768 px; a card from 768 to 1023) with one block's notes. */
export function NotesSheet(props: Parameters<typeof BlockNotes>[0] & { onClose: () => void }) {
  const { onClose, ...rest } = props;
  return (
    <AgentModal title={`NOTES ON ¶${props.block.slice(2)}`} onClose={onClose} label={`Notes on paragraph ${props.block.slice(2)}`} className="lib-notes-sheet">
      <BlockNotes {...rest} />
      {!props.composing && props.live && mayStart(props.work) && (
        <button type="button" className="btn pix lib-sheet-add" onClick={() => props.onCompose(true)}>ADD A NOTE</button>
      )}
      {!props.threads?.length && !props.composing && <p className="muted small">No notes on this paragraph yet.</p>}
    </AgentModal>
  );
}
