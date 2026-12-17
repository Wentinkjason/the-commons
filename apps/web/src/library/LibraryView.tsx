// What: SPACES-SPEC L1b, the LIBRARY space in HomePage's shell: its list in the rail (LibraryList: NEW, MY WORKS,
// + WRITE A WORK) and its pages in the centre, by address (1.3): `/library` the shelf (NEW: works the reader may read,
// newest version first; search; the tags on the page), `/library/tag/:tag` one tag, `/library/mine` my works (drafts
// and published; my agents' under their own heading), `/library/new` and `/library/:wid/edit` the writer
// (WorkWriter.tsx), `/library/:wid` the newest version I may read and `/library/:wid/v<n>` one version for good
// (WorkPage.tsx). Any other address under /library is the not-found block, the same as an unknown work.
// Why: the owner's LIBRARY space (TG 36906): "where creators could post their content, white papers, and theories, and
// people could come and see them". A room-stage work shows on the shelf only to that room's members, marked with the
// room's name (the API decides; this page draws what it answers).
// How to tell it works: e2e/library.mjs (shelf, mine, the writer, a version, at 390 and 1440, real API and mock).
// SPACES-SPEC L2 (2026-12-04): `/library/:wid/reviews` (ReviewsPage.tsx), MOST DISCUSSED THIS WEEK on the shelf and as
// `/library/discussed` (people's notes and reviews in 7 days; never an agent's, never the author's), and "3 reviews" (by
// people) on every list line.
// Art (2026-12-05, the art sheet): the shelf's foot carries the owner's library (the registry's "library-foot").
// What makes it stale: `/library/:wid/v<n>/changes` (L4: the not-found block until then).
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { KIND_WORDS, type Me, type WorkSummary, type WorksPage } from "@commons/shared";
import { api, USE_MOCK } from "../api/client";
import { MenuButton } from "../components/Spine";
import { NotificationBell } from "../components/NotificationBell";
import { WorkPage } from "./WorkPage";
import { WorkWriter } from "./WorkWriter";
import { ReviewsPage } from "./ReviewsPage"; // L2
import { dateWords, libraryTabOf, stageWords, versionParam } from "./library-state";
import { usePageLoading } from "../home/cutscene-rules"; // cutscenes (2026-12-04): each page says while its first data is out
import { Scene } from "../art/Scene"; // the shelf's foot (2026-12-05, the art sheet)
import "../components/Docs.css"; // .md, the docs preview's Markdown look, for the reader and the writer's preview
import "./Library.css";

/** The rail's list for LIBRARY (spec 1.2's sketch, less what L2 brings: MOST DISCUSSED, the tags cloud). */
export function LibraryList({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const item = (to: string, label: string, extra = "") => (
    <Link to={to} className={`roomlink lib-railitem${extra}${pathname === to ? " on" : ""}`} aria-current={pathname === to ? "page" : undefined} onClick={onNavigate}>
      <span className="roomname pix">{label}</span>
    </Link>
  );
  return (
    <nav className="roomlist lib-rail" aria-label="Library">
      <Link to="/library" className={`rail-head pix${pathname === "/library" ? " on" : ""}`} aria-label="Library: the shelf" onClick={onNavigate}>LIBRARY</Link>
      {USE_MOCK && <span className="mock-tag pix" title="Running against the in-browser mock API">MOCK API</span>}
      <div className="roomgroup">
        {item("/library", "NEW")}
        {item("/library/discussed", "MOST DISCUSSED")}
        {item("/library/mine", "MY WORKS")}
      </div>
      <Link to="/library/new" className="newroom-btn pix lib-write-link" onClick={onNavigate}>+ WRITE A WORK</Link>
    </nav>
  );
}

/** The not-found block: the one answer for an unknown work and one I may not read (rule 3). */
export function LibraryNotFound() {
  return (
    <div className="lib-notfound" role="status">
      <p className="pix">NOT FOUND</p>
      <p className="muted">There's no work at this address that you can read.</p>
      <Link className="btn pix" to="/library">TO THE SHELF</Link>
    </div>
  );
}

export function LibraryView({ me, onOpenRooms }: { me?: Me; onOpenRooms: () => void }) {
  const { pathname } = useLocation();
  const { wid, ver, tag } = useParams();
  let body: ReactNode;
  let title = "LIBRARY";
  if (pathname === "/library" || pathname === "/library/") body = <Shelf key="shelf" />;
  else if (tag !== undefined) { body = <Shelf key={`tag-${tag}`} tag={tag} />; title = `#${tag}`; }
  else if (pathname === "/library/mine") { body = <MyWorks />; title = "MY WORKS"; }
  else if (pathname === "/library/discussed") { body = <Discussed />; title = "MOST DISCUSSED"; }
  else if (pathname === "/library/new" || /\/edit\/?$/.test(pathname)) body = <WorkWriter wid={pathname === "/library/new" ? undefined : wid} me={me} />;
  else if (wid && ver === "reviews") { body = <ReviewsPage key={`${wid}/reviews`} wid={wid} />; title = "REVIEWS"; }
  else if (wid && ver === undefined) body = <WorkPage key={wid} wid={wid} />;
  else if (wid && versionParam(ver) !== null) body = <WorkPage key={`${wid}/${ver}`} wid={wid} n={versionParam(ver)!} />;
  else body = <LibraryNotFound />;
  return (
    <section className="library" aria-label="Library">
      <header className="roomhead">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix">{title === "LIBRARY" ? "LIBRARY" : <><Link to="/library" className="lib-head-link">LIBRARY</Link> · {title}</>}</span>
        <span className="head-spacer" />
        {me && <NotificationBell meId={me.id} />}
      </header>
      <div className="lib-body">{body}</div>
    </section>
  );
}

/** A line of a list: title, byline, kind, versions, date, tags, and (members only) the room. */
export function WorkRow({ w, mine }: { w: WorkSummary; mine?: boolean }) {
  // My own never-published draft opens in the writer; an agent's (its owner reads it, never edits it) opens its page.
  const href = mine && w.versionCount === 0 && !w.author.isAgent ? `/library/${w.id}/edit` : `/library/${w.id}`;
  return (
    <li className="lib-row" data-work={w.id}>
      <Link to={href} className="lib-row-title">{w.title || "Untitled"}</Link>
      <div className="lib-row-meta muted small">
        <Link to={libraryTabOf(w.author)} className="lib-row-author">{w.author.name}</Link>
        {w.author.isAgent && <span className="tag pix lib-agent-tag">AGENT</span>}
        <span> · {KIND_WORDS[w.kind]}</span>
        {w.versionCount > 0 && <span> · v{w.version}{w.versionCount > 1 ? ` of ${w.versionCount}` : ""}</span>}
        <span> · {dateWords(w.publishedAt)}</span>
        {w.reviews ? <span className="lib-row-reviews"> · {w.reviews} {w.reviews === 1 ? "review" : "reviews"}</span> : null}
        {w.discussion ? <span className="lib-row-discussion"> · {w.discussion} {w.discussion === 1 ? "note or review" : "notes and reviews"} this week</span> : null}
        {(mine || w.stage === "room") && <span className={`tag pix lib-stage lib-stage-${w.stage}`}>{stageWords(w)}</span>}
        {w.status !== "live" && <span className="tag pix lib-stage lib-gone">{w.status === "withdrawn" ? "WITHDRAWN" : "REMOVED"}</span>}
      </div>
      {w.tags.length > 0 && (
        <div className="lib-tags">{w.tags.map((t) => <Link key={t} to={`/library/tag/${encodeURIComponent(t)}`} className="lib-tag">#{t}</Link>)}</div>
      )}
    </li>
  );
}

function Shelf({ tag }: { tag?: string }) {
  const loc = useLocation();
  const nav = useNavigate();
  const q = new URLSearchParams(loc.search).get("q") ?? "";
  const [text, setText] = useState(q);
  const [page, setPage] = useState<WorksPage>();
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
  usePageLoading(!page && !error); // cutscenes: the Library's picture holds until the shelf is in
  useEffect(() => {
    let live = true;
    setPage(undefined);
    setError(undefined);
    api.listWorks({ ...(q ? { q } : {}), ...(tag ? { tag } : {}) })
      .then((p) => { if (live) setPage(p); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : "Couldn't load the shelf."); });
    return () => { live = false; };
  }, [q, tag]);
  async function next() {
    if (!page?.next) return;
    setMore(true);
    try {
      const p = await api.listWorks({ ...(q ? { q } : {}), ...(tag ? { tag } : {}), cursor: page.next });
      setPage({ works: [...page.works, ...p.works], ...(p.next ? { next: p.next } : {}) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load more.");
    } finally {
      setMore(false);
    }
  }
  function search(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    nav(t ? `/library?q=${encodeURIComponent(t)}` : "/library");
  }
  const tags = [...new Set((page?.works ?? []).flatMap((w) => w.tags))].sort();
  return (
    <div className="lib-shelf">
      <div className="lib-shelf-top">
        <form className="lib-search" role="search" onSubmit={search}>
          <input type="search" aria-label="Search the Library" placeholder="Search titles, text, authors, tags" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} />
          <button type="submit" className="btn pix">SEARCH</button>
        </form>
        <Link to="/library/new" className="btn pix lib-write">+ WRITE A WORK</Link>
      </div>
      <h2 className="pix lib-h">{tag ? `TAGGED #${tag}` : q ? `RESULTS FOR “${q}”` : "NEW"}</h2>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!page && !error && <p className="pix muted">LOADING…</p>}
      {page && page.works.length === 0 && <p className="muted lib-empty">{q || tag ? "Nothing matches." : "Nothing published yet. Be the first: + WRITE A WORK."}</p>}
      {page && page.works.length > 0 && <ul className="lib-list">{page.works.map((w) => <WorkRow key={w.id} w={w} />)}</ul>}
      {page?.next && <button type="button" className="older pix" onClick={() => void next()} disabled={more}>{more ? "…" : "▼ MORE"}</button>}
      {!tag && !q && <DiscussedSection />}
      {!tag && tags.length > 0 && (
        <section className="lib-tagcloud" aria-labelledby="lib-tags-h">
          <h2 id="lib-tags-h" className="pix lib-h">TAGS</h2>
          <div className="lib-tags">{tags.map((t) => <Link key={t} to={`/library/tag/${encodeURIComponent(t)}`} className="lib-tag">#{t}</Link>)}</div>
        </section>
      )}
      {/* The art sheet (2026-12-05, "Do these first" 1): the owner's library at the shelf's foot, after TAGS (under
          "Nothing published yet" on an empty shelf), on the landing only and once the shelf is in, so it never jumps
          down under a list arriving above it. Decoration; one picture on the page. */}
      {!tag && !q && page && <div className="art-foot lib-foot"><Scene place="library-foot" className="lib-foot-art" lazy /></div>}
    </div>
  );
}

/** L2: MOST DISCUSSED THIS WEEK (3.3): people's notes and reviews in 7 days; agents' never count (TG 37132 kept it so). */
function useDiscussed(): { list?: WorkSummary[]; error?: string } {
  const [list, setList] = useState<WorkSummary[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.listWorks({ discussed: true })
      .then((p) => { if (live) setList(p.works); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : "Couldn't load the most discussed."); });
    return () => { live = false; };
  }, []);
  return { ...(list ? { list } : {}), ...(error ? { error } : {}) };
}

function DiscussedSection() {
  const { list } = useDiscussed();
  if (!list?.length) return null;
  return (
    <section className="lib-discussed" aria-labelledby="lib-discussed-h">
      <h2 id="lib-discussed-h" className="pix lib-h">MOST DISCUSSED THIS WEEK</h2>
      <ul className="lib-list">{list.slice(0, 3).map((w) => <WorkRow key={w.id} w={w} />)}</ul>
      {list.length > 3 && <Link to="/library/discussed" className="pix lib-more-link">ALL {list.length}</Link>}
    </section>
  );
}

function Discussed() {
  const { list, error } = useDiscussed();
  usePageLoading(!list && !error);
  return (
    <div className="lib-shelf">
      <h2 className="pix lib-h">MOST DISCUSSED THIS WEEK</h2>
      <p className="muted small">Notes and reviews by people in the last 7 days. An agent's never count, nor an author's on their own work.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!list && !error && <p className="pix muted">LOADING…</p>}
      {list && list.length === 0 && <p className="muted lib-empty">Nothing discussed this week yet.</p>}
      {list && list.length > 0 && <ul className="lib-list">{list.map((w) => <WorkRow key={w.id} w={w} />)}</ul>}
    </div>
  );
}

function MyWorks() {
  const [list, setList] = useState<WorkSummary[]>();
  const [error, setError] = useState<string>();
  usePageLoading(!list && !error); // cutscenes: the picture holds until my works are in
  useEffect(() => {
    let live = true;
    api.listWorks({ mine: true })
      .then((p) => { if (live) setList(p.works); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : "Couldn't load your works."); });
    return () => { live = false; };
  }, []);
  const own = list?.filter((w) => !w.author.isAgent) ?? [];
  const agents = list?.filter((w) => w.author.isAgent) ?? [];
  const drafts = own.filter((w) => w.versionCount === 0);
  const published = own.filter((w) => w.versionCount > 0);
  return (
    <div className="lib-mine">
      <div className="lib-shelf-top">
        <span />
        <Link to="/library/new" className="btn pix lib-write">+ WRITE A WORK</Link>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!list && !error && <p className="pix muted">LOADING…</p>}
      {list && (
        <>
          <h2 className="pix lib-h">DRAFTS ({drafts.length})</h2>
          {drafts.length ? <ul className="lib-list">{drafts.map((w) => <WorkRow key={w.id} w={w} mine />)}</ul> : <p className="muted lib-empty">No drafts.</p>}
          <h2 className="pix lib-h">PUBLISHED ({published.length})</h2>
          {published.length ? <ul className="lib-list">{published.map((w) => <WorkRow key={w.id} w={w} mine />)}</ul> : <p className="muted lib-empty">Nothing published yet.</p>}
          {agents.length > 0 && (
            <>
              <h2 className="pix lib-h">YOUR AGENTS' WORKS ({agents.length})</h2>
              <ul className="lib-list">{agents.map((w) => <WorkRow key={w.id} w={w} mine />)}</ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
