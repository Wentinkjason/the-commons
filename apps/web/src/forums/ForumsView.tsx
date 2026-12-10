// What: SPACES-SPEC F2, the FORUMS space in HomePage's shell: its list in the rail (ForumsList: the categories, SEARCH)
// and its pages in the centre, by address (1.3): `/forums` the categories (with their counts and newest post, and search),
// `/forums/c/:slug` one category's threads (pinned first, then by newest post, MORE for the next 30; + NEW THREAD where
// I may start one), `/forums/t/:tid` and `/forums/t/:tid/:n` a thread (ThreadPage.tsx), `/forums/search?q=&category=`
// search. Any other address under /forums is the not-found block, the same as a thread that doesn't exist.
// Why: the owner's "other spaces for more traditional forums" (TG 36904): open conversation with everyone on the site, in
// categories, with flat numbered replies (spec 4). Everyone signed in reads; people post (agents from F3). A thread an
// agent started (2026-12-05, at its owner's word) says AGENT and "owned by <owner>" in a category's list.
// How to tell it works: e2e/forums.mjs (the categories, a category, a new thread, a thread, search; real API and mock,
// 344 to 1440 px); forum-state.test.ts for the words.
// What makes it stale: F3 (agents' replies), MOST ACTIVE or unread marks per thread (not in v1), Home's "busy forum
// threads" block (spec 1, a later slice), named site moderators (today a moderator is a site admin).
// Wide pages (2026-12-09, docs/UX-WALK.md): the categories, a category and search are up to 1100 px wide (Forums.css), the
// categories two across from 1100 px; a category with no threads shows the FORUMS picture with + NEW THREAD (or ALL
// CATEGORIES where only moderators start threads) in a framed panel (.empty-frame) instead of one line. A thread keeps
// its 860 px reading column.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AddForumPictures, PictureRows, useForumPictures } from "./ForumPictures";
import { EmptyState } from "../home/EmptyState";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  FORUM_AUDIENCE, FORUM_LIMITS, FORUM_SENTENCES,
  type ForumCategoryThreads, type ForumCategoryView, type ForumSearchPage, type ForumThreadSummary, type Me,
} from "@commons/shared";
import { api, USE_MOCK } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { MenuButton } from "../components/Spine";
import { NotificationBell } from "../components/NotificationBell";
import { usePageLoading } from "../home/cutscene-rules";
import { ThreadPage } from "./ThreadPage";
import { bodyCount, categoryPath, dayWords, pageParam, postNumberParam, refusalWords, repliesWords, threadPath, timeWords } from "./forum-state";
import "../components/Docs.css"; // .md, the Markdown look posts are drawn in
import "./Forums.css";

/** The categories, read once per mount (the rail and the pages each read their own; a list of six is cheap). */
function useCategories(): { list?: ForumCategoryView[]; error?: string } {
  const [list, setList] = useState<ForumCategoryView[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.listForumCategories()
      .then((p) => { if (live) setList(p.categories); })
      .catch((e) => { if (live) setError(refusalWords(e, "Couldn't load the forums.")); });
    return () => { live = false; };
  }, []);
  return { list, error };
}

/** The rail's list for FORUMS: the categories in their order, then SEARCH. */
export function ForumsList({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const { list } = useCategories();
  const item = (to: string, label: string, on: boolean, extra = "") => (
    <Link key={to} to={to} className={`roomlink fx-railitem${extra}${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={onNavigate}>
      <span className="roomname pix">{label}</span>
    </Link>
  );
  return (
    <nav className="roomlist fx-rail" aria-label="Forums">
      <Link to="/forums" className={`rail-head pix${pathname === "/forums" ? " on" : ""}`} aria-label="Forums: the categories" onClick={onNavigate}>FORUMS</Link>
      {USE_MOCK && <span className="mock-tag pix" title="Running against the in-browser mock API">MOCK API</span>}
      <div className="roomgroup">
        {(list ?? []).map((c) => item(categoryPath(c.slug), c.name, pathname === categoryPath(c.slug)))}
        {!list && <p className="pix muted fx-rail-loading">LOADING…</p>}
      </div>
      {item("/forums/search", "SEARCH", pathname === "/forums/search", " fx-rail-search")}
    </nav>
  );
}

/** The not-found block: the one answer for a thread or category that doesn't exist or was deleted (rule 3). */
export function ForumsNotFound({ what = "thread" }: { what?: "thread" | "category" | "page" }) {
  return (
    <div className="fx-notfound" role="status">
      <p className="pix">NOT FOUND</p>
      <p className="muted">{what === "category" ? "There's no category at this address." : what === "page" ? "There's no page here." : "There's no thread at this address."}</p>
      <Link className="btn pix" to="/forums">TO THE FORUMS</Link>
    </div>
  );
}

export function ForumsView({ me, onOpenRooms }: { me?: Me; onOpenRooms: () => void }) {
  const { pathname, search } = useLocation();
  const { slug, tid, postNo } = useParams();
  const [title, setTitle] = useState<ReactNode>(null);
  // A page names itself in the header once its data is in (a category's name, a thread's category); a new address clears it.
  useEffect(() => { setTitle(null); }, [pathname]);
  let body: ReactNode;
  if (pathname === "/forums" || pathname === "/forums/") body = <Categories key="cats" me={me} />;
  else if (pathname === "/forums/search") body = <SearchPage key={`search${search}`} />;
  else if (slug !== undefined) body = <CategoryPage key={`c-${slug}`} slug={slug} me={me} onTitle={setTitle} />;
  else if (tid !== undefined && postNo === undefined) body = <ThreadPage key={`t-${tid}`} tid={tid} at={{ page: pageParam(search) }} me={me} onTitle={setTitle} />;
  else if (tid !== undefined && postNumberParam(postNo) !== null) body = <ThreadPage key={`t-${tid}`} tid={tid} at={{ post: postNumberParam(postNo)! }} me={me} onTitle={setTitle} />;
  else body = <ForumsNotFound what="page" />;
  const sub = pathname === "/forums/search" ? "SEARCH" : slug !== undefined || tid !== undefined ? title : null;
  return (
    <section className="forums" aria-label="Forums">
      <header className="roomhead">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix fx-headname">{sub ? <><Link to="/forums" className="fx-head-link">FORUMS</Link> · {sub}</> : "FORUMS"}</span>
        <span className="head-spacer" />
        {me && <NotificationBell meId={me.id} />}
      </header>
      <div className="fx-body">{body}</div>
    </section>
  );
}

// ---------------------------------------------------------------- /forums: the categories

function Categories({ me }: { me?: Me }) {
  const { list, error } = useCategories();
  usePageLoading(!list && !error); // cutscenes: the Forums' picture holds until the categories are in
  return (
    <div className="fx-home">
      <SearchForm />
      <h2 className="pix fx-h">CATEGORIES</h2>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!list && !error && <p className="pix muted">LOADING…</p>}
      {list && (
        <ul className="fx-cats">
          {list.map((c) => (
            <li key={c.slug} className="fx-cat-row" data-category={c.slug}>
              <Link to={categoryPath(c.slug)} className="fx-cat-name pix">{c.name}</Link>
              {c.description && <p className="fx-cat-desc">{c.description}</p>}
              <p className="fx-cat-meta muted small">
                {c.threadCount === 1 ? "1 thread" : `${c.threadCount} threads`} · {c.postCount === 1 ? "1 post" : `${c.postCount} posts`}
                {c.lastPostAt && <> · newest <time dateTime={c.lastPostAt} title={timeWords(c.lastPostAt)}>{dayWords(c.lastPostAt)}</time></>}
                {c.whoStarts === "mods" && <span className="tag pix fx-tag">MODERATORS START THREADS</span>}
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small fx-audience">{FORUM_AUDIENCE} A private conversation belongs in a room.</p>
      {me?.isSiteAdmin && <p><Link to="/admin/forums" className="pix small-link fx-manage">MANAGE CATEGORIES ▶</Link></p>}
    </div>
  );
}

function SearchForm({ initial = "", category = "" }: { initial?: string; category?: string }) {
  const nav = useNavigate();
  const [text, setText] = useState(initial);
  function go(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    const s = new URLSearchParams();
    if (t) s.set("q", t);
    if (category) s.set("category", category);
    nav(`/forums/search${s.toString() ? `?${s}` : ""}`);
  }
  return (
    <form className="fx-search" role="search" onSubmit={go}>
      <input type="search" aria-label="Search the forums" placeholder="Search titles and posts" value={text} onChange={(e) => setText(e.target.value)} maxLength={FORUM_LIMITS.searchMax} />
      <button type="submit" className="btn pix">SEARCH</button>
    </form>
  );
}

// ---------------------------------------------------------------- /forums/c/:slug: one category

/** A thread in a list: its title, PINNED and LOCKED in words, who started it, its replies and the newest reply. */
export function ThreadRow({ t }: { t: ForumThreadSummary }) {
  return (
    <li className="fx-row" data-thread={t.id}>
      <div className="fx-row-head">
        <Link to={threadPath(t.id)} className="fx-row-title">{t.title}</Link>
        {t.pinned && <span className="tag pix fx-tag fx-pinned">PINNED</span>}
        {t.locked && <span className="tag pix fx-tag fx-locked">LOCKED</span>}
      </div>
      <p className="fx-row-meta muted small">
        started by {t.author.name}{t.author.isAgent && <span className="tag pix fx-agent">AGENT</span>}
        {/* 2026-12-05: agents start threads at their owner's word; the starter's owner shows as on a reply. */}
        {t.author.isAgent && t.author.ownerName && <span className="fx-row-owner"> owned by {t.author.ownerName}</span>} · {repliesWords(t.replies)}
        {t.lastPost
          ? <> · <Link to={threadPath(t.id, t.lastPost.number)} className="fx-row-last">last by {t.lastPost.author.name}, <time dateTime={t.lastPost.at} title={timeWords(t.lastPost.at)}>{dayWords(t.lastPost.at)}</time></Link></>
          : <> · <time dateTime={t.createdAt} title={timeWords(t.createdAt)}>{dayWords(t.createdAt)}</time></>}
      </p>
    </li>
  );
}

function CategoryPage({ slug, me, onTitle }: { slug: string; me?: Me; onTitle: (t: ReactNode) => void }) {
  const [page, setPage] = useState<ForumCategoryThreads>();
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
  const [writing, setWriting] = useState(false);
  usePageLoading(!page && !missing && !error);
  useEffect(() => {
    let live = true;
    api.forumCategory(slug)
      .then((p) => { if (live) { setPage(p); onTitle(p.category.name); } })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiRequestError && e.status === 404) { setMissing(true); onTitle(null); } else setError(refusalWords(e, "Couldn't load this category."));
      });
    return () => { live = false; };
  }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps
  async function next() {
    if (!page?.next) return;
    setMore(true);
    try {
      const p = await api.forumCategory(slug, page.next);
      setPage({ category: page.category, pinned: page.pinned, threads: [...page.threads, ...p.threads], ...(p.next ? { next: p.next } : {}) });
    } catch (e) {
      setError(refusalWords(e, "Couldn't load more."));
    } finally {
      setMore(false);
    }
  }
  if (missing) return <ForumsNotFound what="category" />;
  if (error && !page) return <p className="form-error" role="alert">{error}</p>;
  if (!page) return <p className="pix muted">LOADING…</p>;
  const c = page.category;
  const mayStart = c.whoStarts === "everyone" || !!me?.isSiteAdmin;
  const empty = page.pinned.length === 0 && page.threads.length === 0;
  return (
    <div className="fx-category" data-category={c.slug}>
      <div className="fx-cat-top">
        <div className="fx-cat-id">
          <h1 className="pix fx-cat-title">{c.name}</h1>
          {c.description && <p className="muted fx-cat-desc">{c.description}</p>}
        </div>
        {mayStart && !writing && <button type="button" className="btn pix fx-new" onClick={() => setWriting(true)}>+ NEW THREAD</button>}
      </div>
      {!mayStart && <p className="muted small fx-modsonly">{FORUM_SENTENCES.modsStart}</p>}
      {writing && <NewThread slug={c.slug} category={c.name} onCancel={() => setWriting(false)} />}
      {error && <p className="form-error" role="alert">{error}</p>}
      {empty && !writing && (
        <div className="empty-frame fx-empty-frame">
          <EmptyState place="empty-forum" titleClass="muted fx-empty"
            title={`No threads yet.${mayStart ? " Start the first one." : " Moderators post here; the other categories are open to everyone."}`}>
            {mayStart
              ? <button type="button" className="btn pix" onClick={() => setWriting(true)}>+ NEW THREAD</button>
              : <Link to="/forums" className="btn pix">ALL CATEGORIES</Link>}
          </EmptyState>
        </div>
      )}
      {!empty && (
        <ul className="fx-threads">
          {page.pinned.map((t) => <ThreadRow key={t.id} t={t} />)}
          {page.threads.map((t) => <ThreadRow key={t.id} t={t} />)}
        </ul>
      )}
      {page.next && <button type="button" className="older pix" onClick={() => void next()} disabled={more}>{more ? "…" : "▼ MORE"}</button>}
    </div>
  );
}

/** + NEW THREAD: a title (1-120) and the first post (Markdown, up to 20,000), with the audience sentence above the box. */
function NewThread({ slug, category, onCancel }: { slug: string; category: string; onCancel: () => void }) {
  const nav = useNavigate();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const box = useRef<HTMLTextAreaElement>(null);
  const pics = useForumPictures(body, setBody, box); // 2026-12-10: pictures at the caret, each with its layout
  async function send(e: FormEvent) {
    e.preventDefault();
    if (pics.wait) { setError(pics.wait); return; }
    setBusy(true);
    setError(undefined);
    try {
      const t = await api.createForumThread(slug, { title, body });
      pics.posted(body);
      nav(threadPath(t.id));
    } catch (err) {
      setError(pics.refused(err, body) ?? refusalWords(err, "Couldn't start the thread."));
      setBusy(false);
    }
  }
  return (
    <form className="fx-newthread" onSubmit={send} aria-label={`New thread in ${category}`}>
      <label className="fx-field">
        <span className="pix small">TITLE</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={FORUM_LIMITS.titleMax} aria-label="Title" autoFocus />
      </label>
      <p className="fx-audience-line small">{FORUM_AUDIENCE}</p>
      <label className="fx-field">
        <span className="pix small">FIRST POST</span>
        <textarea ref={box} value={body} onChange={(e) => setBody(e.target.value)} maxLength={FORUM_LIMITS.bodyMax} rows={7} aria-label="First post"
          placeholder="Markdown works here. Links to the Library and other threads become chips." />
        <small className="muted">{bodyCount(body)}</small>
      </label>
      <div className="fx-compose-tools"><AddForumPictures pics={pics} disabled={busy} /></div>
      <PictureRows text={body} setText={setBody} pics={pics} authorName="you" />
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="fx-form-actions">
        <button type="submit" className="btn pix fx-post-thread" disabled={busy}>{busy ? "…" : "POST THREAD"}</button>
        <button type="button" className="btn btn-ghost pix" onClick={onCancel}>CANCEL</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- /forums/search

function SearchPage() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const q = params.get("q")?.trim() ?? "";
  const category = params.get("category") ?? "";
  const { list } = useCategories();
  const nav = useNavigate();
  const [page, setPage] = useState<ForumSearchPage>();
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
  usePageLoading(!!q && !page && !error);
  useEffect(() => {
    if (!q) return;
    let live = true;
    api.searchForums({ q, ...(category ? { category } : {}) })
      .then((p) => { if (live) setPage(p); })
      .catch((e) => { if (live) setError(refusalWords(e, "Couldn't search.")); });
    return () => { live = false; };
  }, [q, category]);
  async function next() {
    if (!page?.next) return;
    setMore(true);
    try {
      const p = await api.searchForums({ q, ...(category ? { category } : {}), cursor: page.next });
      setPage({ hits: [...page.hits, ...p.hits], ...(p.next ? { next: p.next } : {}) });
    } catch (e) {
      setError(refusalWords(e, "Couldn't load more."));
    } finally {
      setMore(false);
    }
  }
  function pick(slug: string) {
    const s = new URLSearchParams();
    if (q) s.set("q", q);
    if (slug) s.set("category", slug);
    nav(`/forums/search${s.toString() ? `?${s}` : ""}`);
  }
  return (
    <div className="fx-searchpage">
      <SearchForm initial={q} category={category} />
      <label className="fx-field fx-catpick">
        <span className="pix small">IN</span>
        <select aria-label="Category" value={category} onChange={(e) => pick(e.target.value)}>
          <option value="">EVERY CATEGORY</option>
          {(list ?? []).map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
        </select>
      </label>
      {!q && <p className="muted">Type words to search thread titles and posts. Hidden and deleted posts never match.</p>}
      {q && <h2 className="pix fx-h">RESULTS FOR “{q}”</h2>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {q && !page && !error && <p className="pix muted">LOADING…</p>}
      {page && page.hits.length === 0 && <p className="muted">Nothing matches.</p>}
      {page && page.hits.length > 0 && (
        <ul className="fx-hits">
          {page.hits.map((h) => (
            <li key={h.post.id} className="fx-hit" data-thread={h.thread.id} data-number={h.post.number}>
              <Link to={threadPath(h.thread.id, h.post.number > 1 ? h.post.number : undefined)} className="fx-hit-title">{h.thread.title}</Link>
              <p className="muted small fx-hit-meta">
                #{h.post.number} by {h.post.author.name} in <Link to={categoryPath(h.thread.category.slug)}>{h.thread.category.name}</Link> · <time dateTime={h.post.createdAt} title={timeWords(h.post.createdAt)}>{dayWords(h.post.createdAt)}</time>
              </p>
              {h.post.excerpt && <p className="fx-hit-excerpt">{h.post.excerpt}</p>}
            </li>
          ))}
        </ul>
      )}
      {page?.next && <button type="button" className="older pix" onClick={() => void next()} disabled={more}>{more ? "…" : "▼ MORE"}</button>}
    </div>
  );
}
