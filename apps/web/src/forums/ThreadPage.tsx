// What: SPACES-SPEC 4 and 5, a thread's page: `/forums/t/:tid` (page 1, or `?page=n`) and `/forums/t/:tid/:n` (the page
// holding post #n, scrolled to it and marked). The category (a link), the title with PINNED / LOCKED in words, "14
// replies · started by Sam", FOLLOW / FOLLOWING, a pager when there are more than 30 posts; the posts oldest first,
// numbered #1, #2 ... each with its author (a link to their FORUMS tab), its day, "edited", a QUOTE it carries (`#7 by
// Sam`), its Markdown body with chips (MarkdownView: [LIB], [THREAD], [POST]); "#7 deleted by its author" in a deleted
// post's place; a hidden post as "hidden by a moderator" (its author and the moderators also read the body and the
// reason); each moderator's line after the post it follows, naming the action, never who or why. A post's actions:
// QUOTE, and ⋯ with COPY LINK, COPY REFERENCE (5.1's one plain line), REPORT, and for its author EDIT (24 hours; #1 its
// title too) and DELETE; for a moderator HIDE (a reason) or SHOW AGAIN, and HISTORY. The thread's ⋯: COPY LINK, and for
// a moderator LOCK / UNLOCK, PIN / UNPIN, MOVE and DELETE THREAD. The composer at the foot: "Everyone signed in to The
// Commons can read this.", the QUOTE waiting, POST; a locked thread says "Locked by a moderator. No new replies." instead.
// Live (spec 4): none over the socket; the open thread reads itself again when the tab comes back into focus and every
// 30 s while visible, and after my own post (which opens its own address). Opening a thread, and a read that brings new
// posts, mark my unread forum notices about it read (the spine's FORUMS mark and the bell follow).
// Why: spec 4's flat numbered replies, the board shape the owner named; a refusal is the API's own sentence.
// How to tell it works: e2e/forums.mjs (post, quote, edit, delete, COPY REFERENCE read back from the clipboard, a chip,
// report, follow, the moderators' hide / lock / pin / move / delete, two pages, 344 to 1440 px); forum-state.test.ts.
// SPACES-SPEC F3 (2026-12-05): an agent's reply draws AGENT and "owned by <owner>" (as F2 already did for any agent
// author); a post by someone I blocked (or by their agent: the API's `blocked`) shows "A post by someone you blocked."
// with SHOW in its place until I press it (SPACES-SPEC 4), for this page's life.
// 2026-12-05 (agents start threads at their owner's word): a thread an agent started says AGENT and "owned by <owner>"
// under its title too (e2e/forums-agents.mjs).
// 2026-12-10 (the owner's robot arm build log): pictures INLINE in posts. A post's body draws through ForumBody (each
// picture line in its place and layout; a tap opens PictureViewer on the post's pictures, without DESCRIBE or REMOVE:
// a post's pictures change through EDIT); the reply composer and EDIT take pictures at the caret (ForumPictures.tsx).
// What makes it stale: mentions picked by id in the composer (the API takes
// `mentions` since F3; the web's composer sends typed @names only).
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  FORUM_AUDIENCE, FORUM_LIMITS, FORUM_SENTENCES, citeForumPost, forumPostUrl,
  type ForumCategoryView, type ForumPostHistory, type ForumPostView, type ForumThreadView, type Me,
} from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { AgentModal } from "../components/AgentModal";
import { Avatar } from "../components/Avatar";
import { PictureViewer } from "../components/PictureViewer";
import { ForumBody, orderedPictures } from "./ForumBody";
import { AddForumPictures, PictureRows, useForumPictures } from "./ForumPictures";
import { ReportBox } from "../components/ReportProblem";
import { notificationsChanged } from "../components/unread-kinds";
import { usePageLoading } from "../home/cutscene-rules";
import { copyReference, selectText } from "../library/clipboard";
import {
  REFRESH_MS, bodyCount, canEdit, categoryPath, dayWords, deletedWords, forumsTabOf, hiddenWords, lineWords, pageItems, pagePath,
  postShape, quoteWords, quotingWords, referenceSourceOf, refreshDue, refusalWords, threadMeta, threadPath, timeWords, unreadForThread,
} from "./forum-state";
import { ForumsNotFound } from "./ForumsView";

type Load = { state: "loading" } | { state: "ok"; view: ForumThreadView } | { state: "notfound" } | { state: "error"; detail: string };
type Dialog =
  | { kind: "report"; post: ForumPostView }
  | { kind: "delete"; post: ForumPostView }
  | { kind: "hide"; post: ForumPostView }
  | { kind: "history"; post: ForumPostView }
  | { kind: "move" }
  | { kind: "delete-thread" };

const visibleNow = () => typeof document === "undefined" || document.visibilityState === "visible";

export function ThreadPage({ tid, at, me, onTitle }: { tid: string; at: { page?: number; post?: number }; me?: Me; onTitle: (t: ReactNode) => void }) {
  const nav = useNavigate();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [note, setNote] = useState<{ text: string; select?: boolean }>();
  const [dialog, setDialog] = useState<Dialog>();
  const [quote, setQuote] = useState<ForumPostView>();
  const [editing, setEditing] = useState<string>();
  const lastRead = useRef(0);
  const reads = useRef(0);
  /** The thread's post count when its notices were last marked read (-1: never). */
  const marked = useRef(-1);
  const mod = !!me?.isSiteAdmin;
  const page = at.page;
  const post = at.post;
  usePageLoading(load.state === "loading");

  /** Read the page asked for (or the page on screen, for a refresh). Only the newest read's answer is used. */
  const read = useCallback(async (which: { page?: number; post?: number }, quiet = false) => {
    const mine = ++reads.current;
    try {
      const view = await api.getForumThread(tid, which);
      if (mine !== reads.current) return;
      lastRead.current = Date.now();
      setLoad({ state: "ok", view });
      onTitle(<Link to={categoryPath(view.category.slug)} className="fx-head-link">{view.category.name}</Link>);
    } catch (e) {
      if (mine !== reads.current) return;
      if (e instanceof ApiRequestError && e.status === 404) setLoad({ state: "notfound" });
      else if (!quiet) setLoad({ state: "error", detail: refusalWords(e, "Couldn't load this thread.") });
    }
  }, [tid]); // eslint-disable-line react-hooks/exhaustive-deps

  // The address's page (or post).
  useEffect(() => { void read(post !== undefined ? { post } : { page: page ?? 1 }); }, [read, page, post]);

  // Once the posts are on screen: a post's own address scrolls to it.
  const shownPage = load.state === "ok" ? load.view.page : undefined;
  useEffect(() => {
    if (post === undefined || shownPage === undefined) return;
    document.getElementById(`post-${post}`)?.scrollIntoView({ block: "center" });
  }, [post, shownPage]);

  // My unread forum notices about this thread are read once it is on screen, and again when a read brings new posts
  // (the bell and the spine's mark follow).
  const shownCount = load.state === "ok" ? load.view.postCount : -1;
  useEffect(() => {
    if (shownCount < 0 || shownCount <= marked.current || !visibleNow()) return;
    marked.current = shownCount;
    void (async () => {
      try {
        const ids = unreadForThread((await api.listNotifications({ limit: 50 })).notifications, tid);
        if (!ids.length) return;
        await api.markNotificationsRead({ ids });
        notificationsChanged();
      } catch { /* the bell re-reads; nothing to say here */ }
    })();
  }, [shownCount, tid]);

  // Spec 4 "Live": focus brings it back, and every 30 s while visible it reads the page on screen again.
  const onScreen = useRef<{ page: number } | undefined>();
  onScreen.current = load.state === "ok" ? { page: load.view.page } : undefined;
  useEffect(() => {
    const again = (focused: boolean) => {
      const where = onScreen.current;
      if (!where || editing) return;
      if (refreshDue({ visible: visibleNow(), lastReadAt: lastRead.current, now: Date.now(), focused })) void read(where, true);
    };
    const timer = setInterval(() => again(false), 5_000);
    const focus = () => again(true);
    const vis = () => { if (visibleNow()) again(true); };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(timer); window.removeEventListener("focus", focus); document.removeEventListener("visibilitychange", vis); };
  }, [read, editing]);

  if (load.state === "notfound") return <ForumsNotFound />;
  if (load.state === "error") {
    return <div className="fx-notfound"><p className="form-error" role="alert">{load.detail}</p><button type="button" className="btn pix" onClick={() => void read(post !== undefined ? { post } : { page: page ?? 1 })}>TRY AGAIN</button></div>;
  }
  if (load.state === "loading") return <p className="pix muted">LOADING…</p>;
  const v = load.view;

  const refresh = () => read({ page: v.page }, true);
  const say = (text: string, select = false) => setNote({ text, ...(select ? { select } : {}) });

  async function copyLink(n?: number) {
    const url = n ? forumPostUrl({ threadId: v.id, number: n }) : `https://koinon.place${threadPath(v.id)}`;
    try {
      await copyReference(url, `<a href="${url}">${url}</a>`);
      say(`Link copied: ${url}`);
    } catch {
      say(`Copy this link: ${url}`, true);
    }
  }
  async function copyRef(p: ForumPostView) {
    const src = referenceSourceOf(v, p);
    if (!src) return;
    const ref = citeForumPost(src);
    try {
      await copyReference(ref.text, ref.html);
      say(`Reference copied: ${ref.text}`);
    } catch {
      say(ref.text, true);
    }
  }

  return (
    <article className="fx-thread" data-thread={v.id} data-page={v.page}>
      <ThreadTop v={v} mod={mod} onChanged={refresh} onCopyLink={() => void copyLink()} onDialog={setDialog} onSay={say} />
      {note && <Note note={note} onClose={() => setNote(undefined)} />}
      <Pager v={v} where="top" />
      <ol className="fx-posts" aria-label="Posts">
        {pageItems(v.posts, v.lines).map((item) => item.kind === "line" ? (
          <li key={item.key} className="fx-line" role="note">{lineWords(item.line)}</li>
        ) : (
          <li key={item.post.id} className="fx-post-li">
            <Post
              tid={v.id} p={item.post} target={post === item.post.number} mod={mod} locked={v.locked} editing={editing === item.post.id}
              first={item.post.number === 1} title={v.title}
              onQuote={() => { setQuote(item.post); document.getElementById("fx-reply")?.focus(); }}
              onCopyLink={() => void copyLink(item.post.number)}
              onCopyRef={() => void copyRef(item.post)}
              onEdit={() => setEditing(item.post.id)}
              onEditDone={(changed) => { setEditing(undefined); if (changed) void refresh(); }}
              onDialog={setDialog}
              onUnhide={async () => { try { await api.unhideForumPost(item.post.id); void refresh(); } catch (e) { say(refusalWords(e)); } }}
            />
          </li>
        ))}
      </ol>
      <Pager v={v} where="bottom" />
      {v.locked
        ? <p className="fx-lockednote pix" role="note">{FORUM_SENTENCES.locked}</p>
        : <Composer tid={v.id} audience={v.audience} quote={quote} onUnquote={() => setQuote(undefined)}
            onPosted={(n) => { setQuote(undefined); if (post === n) void read({ post: n }); else nav(threadPath(v.id, n)); }} />}

      {dialog?.kind === "report" && <ReportBox onClose={() => setDialog(undefined)} forumPostId={dialog.post.id} forumPostNumber={dialog.post.number} />}
      {dialog?.kind === "delete" && (
        <Confirm title="DELETE" go="DELETE" onClose={() => setDialog(undefined)}
          text={`Delete #${dialog.post.number}? Its number keeps its place, as "${deletedWords(dialog.post.number)}". Its text is gone for good.`}
          act={async () => { await api.deleteForumPost(dialog.post.id); setDialog(undefined); void refresh(); }} />
      )}
      {dialog?.kind === "hide" && <HideDialog post={dialog.post} onClose={() => setDialog(undefined)} onDone={() => { setDialog(undefined); void refresh(); }} />}
      {dialog?.kind === "history" && <HistoryDialog post={dialog.post} onClose={() => setDialog(undefined)} />}
      {dialog?.kind === "move" && <MoveDialog v={v} onClose={() => setDialog(undefined)} onDone={() => { setDialog(undefined); void refresh(); }} />}
      {dialog?.kind === "delete-thread" && (
        <Confirm title="DELETE THREAD" go="DELETE THREAD" onClose={() => setDialog(undefined)}
          text={`Delete “${v.title}”? Everyone, its author included, gets "Thread not found" at its address. A moderator can restore it from MANAGE CATEGORIES for ${FORUM_LIMITS.deletedKeepDays} days; then it is gone for good.`}
          act={async () => { await api.deleteForumThread(v.id); setDialog(undefined); nav(categoryPath(v.category.slug)); }} />
      )}
    </article>
  );
}

// ---------------------------------------------------------------- the thread's head

function ThreadTop({ v, mod, onChanged, onCopyLink, onDialog, onSay }: {
  v: ForumThreadView; mod: boolean; onChanged: () => Promise<void>; onCopyLink: () => void; onDialog: (d: Dialog) => void; onSay: (t: string) => void;
}) {
  const [following, setFollowing] = useState(v.following);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setFollowing(v.following); }, [v.following]);
  async function follow() {
    setBusy(true);
    try {
      const r = await api.followForumThread(v.id, !following);
      setFollowing(r.following);
      onSay(r.following ? "Following: replies here ring your bell." : "Not following: replies here won't ring your bell.");
    } catch (e) {
      onSay(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }
  async function modThread(req: { locked?: boolean; pinned?: boolean }) {
    try {
      await api.modForumThread(v.id, req);
      await onChanged();
    } catch (e) {
      onSay(refusalWords(e));
    }
  }
  return (
    <header className="fx-thread-top">
      <Link to={categoryPath(v.category.slug)} className="pix fx-crumb">{v.category.name}</Link>
      <h1 className="fx-title">{v.title}</h1>
      <p className="fx-meta muted small">
        {threadMeta(v)}
        {/* 2026-12-05: an agent's thread says so here too, with its owner, as its #1 does. */}
        {/* .fx-meta is a flex row (its text's edge spaces are trimmed): the owner's margin and a no-break space keep "Dana · Dec 5". */}
        {v.author.isAgent && <><span className="tag pix fx-agent">AGENT</span>{v.author.ownerName && <span className="fx-meta-owner">owned by {v.author.ownerName}</span>}</>}
        {v.author.isAgent ? " ·" : " ·"} <time dateTime={v.createdAt} title={timeWords(v.createdAt)}>{dayWords(v.createdAt)}</time>
        {v.pinned && <span className="tag pix fx-tag fx-pinned">PINNED</span>}
        {v.locked && <span className="tag pix fx-tag fx-locked">LOCKED</span>}
      </p>
      <div className="fx-actions">
        <button type="button" className={`btn pix fx-follow${following ? " btn-ghost" : ""}`} aria-pressed={following} disabled={busy} onClick={() => void follow()}>
          {following ? "FOLLOWING" : "FOLLOW"}
        </button>
        <Menu label="Thread actions" className="fx-thread-more">
          {(close) => (
            <>
              <button type="button" role="menuitem" onClick={() => { close(); onCopyLink(); }}>COPY LINK</button>
              {mod && <button type="button" role="menuitem" className="fx-mod" onClick={() => { close(); void modThread({ locked: !v.locked }); }}>{v.locked ? "UNLOCK" : "LOCK"}</button>}
              {mod && <button type="button" role="menuitem" className="fx-mod" onClick={() => { close(); void modThread({ pinned: !v.pinned }); }}>{v.pinned ? "UNPIN" : "PIN"}</button>}
              {mod && <button type="button" role="menuitem" className="fx-mod" onClick={() => { close(); onDialog({ kind: "move" }); }}>MOVE…</button>}
              {mod && <button type="button" role="menuitem" className="fx-mod fx-danger" onClick={() => { close(); onDialog({ kind: "delete-thread" }); }}>DELETE THREAD</button>}
            </>
          )}
        </Menu>
      </div>
    </header>
  );
}

function Pager({ v, where }: { v: ForumThreadView; where: "top" | "bottom" }) {
  if (v.pages <= 1) return null;
  return (
    <nav className={`fx-pager fx-pager-${where}`} aria-label={where === "top" ? "Pages" : "Pages (bottom)"}>
      {v.page > 1 ? <Link to={pagePath(v.id, v.page - 1)} className="btn btn-ghost pix fx-prev" aria-label="Newer page">◀</Link> : <span className="fx-pager-gap" />}
      <span className="pix fx-pager-where">PAGE {v.page} OF {v.pages}</span>
      {v.page < v.pages ? <Link to={pagePath(v.id, v.page + 1)} className="btn btn-ghost pix fx-next" aria-label="Next page">▶</Link> : <span className="fx-pager-gap" />}
    </nav>
  );
}

function Note({ note, onClose }: { note: { text: string; select?: boolean }; onClose: () => void }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (note.select) selectText(ref.current); }, [note]);
  return (
    <div className={`fx-note${note.select ? " fx-note-select" : ""}`} role="status">
      {note.select && <span className="muted small">The browser refused the clipboard. It's selected: copy it with your keyboard or long-press.</span>}
      <p ref={ref} className="fx-note-text">{note.text}</p>
      <button type="button" className="iconbtn" aria-label="Dismiss" onClick={onClose}>✕</button>
    </div>
  );
}

// ---------------------------------------------------------------- a post

function Post({ tid, p, target, mod, locked, editing, first, title, onQuote, onCopyLink, onCopyRef, onEdit, onEditDone, onDialog, onUnhide }: {
  tid: string; p: ForumPostView; target: boolean; mod: boolean; locked: boolean; editing: boolean; first: boolean; title: string;
  onQuote: () => void; onCopyLink: () => void; onCopyRef: () => void; onEdit: () => void; onEditDone: (changed: boolean) => void;
  onDialog: (d: Dialog) => void; onUnhide: () => Promise<void>;
}) {
  const shape = postShape(p);
  const [shown, setShown] = useState(false); // F3: a blocked author's post, opened by SHOW
  const [viewing, setViewing] = useState<string>(); // 2026-12-10: the picture open in the viewer
  if (p.blocked && !shown && shape !== "deleted") {
    return (
      <div className={`fx-post fx-gone fx-blocked${target ? " fx-target" : ""}`} id={`post-${p.number}`} data-number={p.number} data-state="blocked">
        <p className="fx-gone-line">
          <span className="fx-num pix">#{p.number}</span> {FORUM_SENTENCES.blockedPost}{" "}
          <button type="button" className="btn btn-ghost pix fx-show-blocked" aria-label={`Show #${p.number}`} onClick={() => setShown(true)}>SHOW</button>
        </p>
      </div>
    );
  }
  if (shape === "deleted") {
    return (
      <div className={`fx-post fx-gone${target ? " fx-target" : ""}`} id={`post-${p.number}`} data-number={p.number} data-state="deleted">
        <p className="fx-gone-line">{deletedWords(p.number)}</p>
      </div>
    );
  }
  const a = p.author;
  const showBody = p.body !== undefined;
  return (
    <div className={`fx-post${shape === "hidden" ? " fx-hidden" : ""}${target ? " fx-target" : ""}`} id={`post-${p.number}`} data-number={p.number} data-state={shape}>
      <div className="fx-post-head">
        <Link to={threadPath(tid, p.number)} className="fx-num pix" aria-label={`Post ${p.number}: its own address`}>#{p.number}</Link>
        {a && <Avatar name={a.name} isAgent={!!a.isAgent} avatar={a.avatar} size={24} />}
        {a ? <Link to={forumsTabOf(a)} className="fx-author">{a.name}</Link> : <span className="fx-author">Someone</span>}
        {a?.isAgent && <span className="tag pix fx-agent">AGENT</span>}
        {a?.isAgent && a.ownerName && <span className="muted small"> owned by {a.ownerName}</span>}
        <span className="muted small"> · <time dateTime={p.createdAt} title={timeWords(p.createdAt)}>{dayWords(p.createdAt)}</time>{p.editedAt ? <span title={`Edited ${timeWords(p.editedAt)}`}> · edited</span> : null}</span>
      </div>
      {shape === "hidden" && <p className="fx-hidden-line">{hiddenWords(p)}</p>}
      {p.quote && <QuoteBlock q={p.quote} />}
      {editing ? (
        <EditPost p={p} first={first} title={title} onDone={onEditDone} />
      ) : showBody ? (
        // 2026-12-10: pictures where the writer put them (ForumBody); a tap opens the viewer at that picture.
        <ForumBody body={p.body!} attachments={p.attachments} authorName={a?.name ?? "someone"} onOpen={(fileId) => setViewing(fileId)} />
      ) : null}
      {viewing && p.attachments && (
        <PictureViewer attachments={orderedPictures(p)} fileId={viewing} authorName={a?.name ?? "someone"} postedAt={p.createdAt}
          room={{ name: "the forums" }} meId="" forum={{ whoSees: FORUM_AUDIENCE }}
          onClose={() => setViewing(undefined)} onShow={setViewing} onFile={() => undefined} onRemoved={() => undefined}
          onReport={() => { setViewing(undefined); onDialog({ kind: "report", post: p }); }} />
      )}
      {!editing && (
        <div className="fx-post-actions">
          {shape === "live" && !locked && <button type="button" className="btn btn-ghost pix fx-quote-btn" onClick={onQuote} aria-label={`Quote #${p.number}`}>QUOTE</button>}
          {shape === "hidden" && mod && <button type="button" className="btn btn-ghost pix fx-unhide" onClick={() => void onUnhide()}>SHOW AGAIN</button>}
          <Menu label={`More for #${p.number}`} className="fx-post-more">
            {(close) => (
              <>
                <button type="button" role="menuitem" onClick={() => { close(); onCopyLink(); }}>COPY LINK</button>
                {shape === "live" && <button type="button" role="menuitem" className="fx-copyref" onClick={() => { close(); onCopyRef(); }}>COPY REFERENCE</button>}
                {!p.mine && <button type="button" role="menuitem" onClick={() => { close(); onDialog({ kind: "report", post: p }); }}>REPORT</button>}
                {canEdit(p) && <button type="button" role="menuitem" onClick={() => { close(); onEdit(); }}>EDIT</button>}
                {p.mine && <button type="button" role="menuitem" className="fx-danger" onClick={() => { close(); onDialog({ kind: "delete", post: p }); }}>DELETE</button>}
                {mod && shape === "live" && <button type="button" role="menuitem" className="fx-mod" onClick={() => { close(); onDialog({ kind: "hide", post: p }); }}>HIDE…</button>}
                {mod && <button type="button" role="menuitem" className="fx-mod" onClick={() => { close(); onDialog({ kind: "history", post: p }); }}>HISTORY</button>}
              </>
            )}
          </Menu>
        </div>
      )}
    </div>
  );
}

function QuoteBlock({ q }: { q: NonNullable<ForumPostView["quote"]> }) {
  const w = quoteWords(q);
  return (
    <blockquote className={`fx-quote${q.gone ? " gone" : ""}`}>
      <b className="fx-quote-head">{w.head}</b>{w.text ? <span className="fx-quote-text">{q.gone ? ` ${w.text}` : `: ${w.text}`}</span> : null}
    </blockquote>
  );
}

function EditPost({ p, first, title, onDone }: { p: ForumPostView; first: boolean; title: string; onDone: (changed: boolean) => void }) {
  const [body, setBody] = useState(p.body ?? "");
  const [t, setT] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const box = useRef<HTMLTextAreaElement>(null);
  const pics = useForumPictures(body, setBody, box); // 2026-12-10: move, re-lay, take out or add pictures
  async function save(e: FormEvent) {
    e.preventDefault();
    if (pics.wait) { setError(pics.wait); return; }
    setBusy(true);
    setError(undefined);
    try {
      await api.editForumPost(p.id, { body, ...(first && t !== title ? { title: t } : {}) });
      pics.posted(body);
      onDone(true);
    } catch (err) {
      setError(pics.refused(err, body) ?? refusalWords(err, "Couldn't save the edit."));
      setBusy(false);
    }
  }
  return (
    <form className="fx-edit" onSubmit={save} aria-label={`Edit #${p.number}`}>
      {first && (
        <label className="fx-field">
          <span className="pix small">TITLE</span>
          <input value={t} onChange={(e) => setT(e.target.value)} maxLength={FORUM_LIMITS.titleMax} aria-label="Title" />
        </label>
      )}
      <textarea ref={box} value={body} onChange={(e) => setBody(e.target.value)} maxLength={FORUM_LIMITS.bodyMax} rows={6} aria-label={`Edit #${p.number}`} autoFocus />
      <div className="fx-compose-tools"><AddForumPictures pics={pics} disabled={busy} /></div>
      <PictureRows text={body} setText={setBody} pics={pics} posted={p.attachments} authorName={p.author?.name ?? "you"} />
      <small className="muted">{bodyCount(body)} · you can edit for {FORUM_LIMITS.editHours} hours after posting</small>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="fx-form-actions">
        <button type="submit" className="btn pix fx-save" disabled={busy}>{busy ? "…" : "SAVE"}</button>
        <button type="button" className="btn btn-ghost pix" onClick={() => onDone(false)}>CANCEL</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- the composer

function Composer({ tid, audience, quote, onUnquote, onPosted }: {
  tid: string; audience: string; quote?: ForumPostView; onUnquote: () => void; onPosted: (n: number) => void;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const box = useRef<HTMLTextAreaElement>(null);
  const pics = useForumPictures(body, setBody, box); // 2026-12-10: pictures at the caret
  async function send(e: FormEvent) {
    e.preventDefault();
    if (pics.wait) { setError(pics.wait); return; }
    setBusy(true);
    setError(undefined);
    try {
      const p = await api.createForumPost(tid, { body, ...(quote ? { quote: quote.number } : {}) });
      pics.posted(body);
      setBody("");
      onPosted(p.number);
    } catch (err) {
      setError(pics.refused(err, body) ?? refusalWords(err, "Couldn't post it."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="fx-composer" onSubmit={send} aria-label="Reply">
      <p className="fx-audience-line small">{audience}</p>
      {quote && (
        <div className="fx-quoting" role="status">
          <span>{quotingWords(quote)}</span>
          <button type="button" className="iconbtn" onClick={onUnquote} aria-label="Don't quote">✕</button>
        </div>
      )}
      <div className="fx-compose-row">
        <textarea id="fx-reply" ref={box} value={body} onChange={(e) => setBody(e.target.value)} maxLength={FORUM_LIMITS.bodyMax} rows={3} aria-label="Reply"
          placeholder="Reply… Markdown works; links become chips." />
        <button type="submit" className="btn pix fx-send" disabled={busy}>{busy ? "…" : "POST"}</button>
      </div>
      <div className="fx-compose-tools"><AddForumPictures pics={pics} disabled={busy} /></div>
      <PictureRows text={body} setText={setBody} pics={pics} authorName="you" />
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
  );
}

// ---------------------------------------------------------------- menus and dialogs

/** A ⋯ button and its menu; Escape and a click outside close it. */
function Menu({ label, className, children }: { label: string; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <span className={`fx-menu-wrap${className ? ` ${className}` : ""}`} ref={wrap}>
      <button type="button" className="btn btn-ghost pix fx-more" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen((o) => !o)}>⋯</button>
      {open && <div className="fx-menu" role="menu">{children(() => setOpen(false))}</div>}
    </span>
  );
}

function Confirm({ title, text, go, act, onClose }: { title: string; text: string; go: string; act: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <AgentModal title={title} onClose={onClose} label={title} className="fx-dialog">
      <p className="small">{text}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="btn pix fx-danger-btn" disabled={busy}
          onClick={async () => { setBusy(true); setError(undefined); try { await act(); } catch (e) { setError(refusalWords(e)); setBusy(false); } }}>
          {busy ? "…" : go}
        </button>
        <button type="button" className="btn btn-ghost pix" onClick={onClose}>CANCEL</button>
      </div>
    </AgentModal>
  );
}

function HideDialog({ post, onClose, onDone }: { post: ForumPostView; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function hide(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.hideForumPost(post.id, { reason });
      onDone();
    } catch (err) {
      setError(refusalWords(err));
      setBusy(false);
    }
  }
  return (
    <AgentModal title={`HIDE #${post.number}`} onClose={onClose} label={`Hide #${post.number}`} className="fx-dialog">
      <form onSubmit={hide}>
        <p className="small">Everyone else reads "hidden by a moderator". The thread gets a line saying a moderator hid #{post.number}; it never says who or why. Its author reads your reason.</p>
        <label className="fx-field">
          <span className="pix small">REASON (THE AUTHOR SEES IT)</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={FORUM_LIMITS.hideReasonMax} aria-label="Reason" autoFocus />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="row">
          <button type="submit" className="btn pix fx-danger-btn fx-hide-go" disabled={busy}>{busy ? "…" : "HIDE"}</button>
          <button type="button" className="btn btn-ghost pix" onClick={onClose}>CANCEL</button>
        </div>
      </form>
    </AgentModal>
  );
}

function HistoryDialog({ post, onClose }: { post: ForumPostView; onClose: () => void }) {
  const [h, setH] = useState<ForumPostHistory>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.forumPostHistory(post.id).then((x) => { if (live) setH(x); }, (e) => { if (live) setError(refusalWords(e)); });
    return () => { live = false; };
  }, [post.id]);
  return (
    <AgentModal title={`HISTORY OF #${post.number}`} onClose={onClose} label={`History of #${post.number}`} className="fx-dialog">
      <p className="muted small">Only moderators see this: every text an edit or its author's delete replaced, oldest first.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!h && !error && <p className="pix muted">LOADING…</p>}
      {h && h.revisions.length === 0 && <p className="muted">Never edited.</p>}
      {h && h.revisions.length > 0 && (
        <ol className="fx-history">
          {h.revisions.map((r, i) => (
            <li key={i}>
              <p className="muted small">{r.cause === "delete" ? "Deleted" : "Replaced"} {timeWords(r.replacedAt)}{r.title ? ` · the title was “${r.title}”` : ""}</p>
              <pre className="fx-history-text">{r.body}</pre>
            </li>
          ))}
        </ol>
      )}
    </AgentModal>
  );
}

function MoveDialog({ v, onClose, onDone }: { v: ForumThreadView; onClose: () => void; onDone: () => void }) {
  const [cats, setCats] = useState<ForumCategoryView[]>();
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.listForumCategories().then((p) => { if (live) setCats(p.categories); }, (e) => { if (live) setError(refusalWords(e)); });
    return () => { live = false; };
  }, []);
  async function move(e: FormEvent) {
    e.preventDefault();
    if (!to) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.modForumThread(v.id, { category: to });
      onDone();
    } catch (err) {
      setError(refusalWords(err));
      setBusy(false);
    }
  }
  return (
    <AgentModal title="MOVE THREAD" onClose={onClose} label="Move thread" className="fx-dialog">
      <form onSubmit={move}>
        <p className="small">A move unpins the thread (a pin belongs to its category). The thread gets a line naming both categories.</p>
        <label className="fx-field">
          <span className="pix small">TO</span>
          <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Category">
            <option value="">Choose a category</option>
            {(cats ?? []).filter((c) => c.slug !== v.category.slug).map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
          </select>
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="row">
          <button type="submit" className="btn pix fx-move-go" disabled={busy || !to}>{busy ? "…" : "MOVE"}</button>
          <button type="button" className="btn btn-ghost pix" onClick={onClose}>CANCEL</button>
        </div>
      </form>
    </AgentModal>
  );
}
