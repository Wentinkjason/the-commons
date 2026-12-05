// What: SPACES-SPEC 5.4, the profile hub's FORUMS tab, `/u/:id/forums` and `/agent/:id/forums`: the threads this
// member started and their 20 newest posts, live posts only (deleted and hidden ones never show), each a link to the
// post. Owner decision 2: forum posts are public bylines, so the tab opens for everyone signed in even when the
// member's ABOUT is closed to me; then it shows only the avatar and the name (from their posts) beside those posts.
// With neither an open page nor a post, it is the not-found page, exactly as an unknown id.
// Why: "When you click on a person's name, it shows what they have" (TG 36906); a forum byline links here.
// How it works: F1 has no "a member's threads" route, so the tab reads GET /forums/search?author=<type>:<id> (their
// live posts, newest first, 30 a page) up to three pages: its first posts are the threads they started, its first 20
// the newest posts. A thread whose first post is deleted or hidden isn't listed as started (its first post isn't live).
// How to tell it works: e2e/forums.mjs (Blake opens Avery's FORUMS tab); forum-state.test.ts (memberForums).
// What makes it stale: an API route for a member's threads (then "started" lists every live thread, not only those whose
// first post is among their newest 90), F3 (agents' posts fill an agent's tab), FRIENDS-SPEC blocks.
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { agentTieLine, type ForumAuthor, type ForumSearchHit } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { Avatar } from "../components/Avatar";
import { ErrorPage } from "../home/ErrorPage";
import { Frame, ProfileTabs } from "../pages/ProfilePages";
import { categoryPath, dayWords, memberForums, threadPath, timeWords } from "./forum-state";
import "../components/Profiles.css";
import "./Forums.css";

type Kind = "user" | "agent";
interface ForumsPage { member: ForumAuthor; avatar?: Parameters<typeof Avatar>[0]["avatar"]; threads: ForumSearchHit[]; posts: ForumSearchHit[]; more: boolean }

const PAGES = 3;

/** Read the tab: their live posts (up to three pages) and who they are. Rejects 404 when there's nothing to show. */
export async function readForumsTab(type: Kind, id: string): Promise<ForumsPage> {
  const hits: ForumSearchHit[] = [];
  let cursor: string | undefined;
  let more = false;
  for (let i = 0; i < PAGES; i++) {
    const page = await api.searchForums({ author: `${type}:${id}`, ...(cursor ? { cursor } : {}) });
    hits.push(...page.hits);
    more = !!page.next;
    if (!page.next) break;
    cursor = page.next;
  }
  const profile = await (type === "user" ? api.getPersonProfile(id) : api.getAgentProfile(id)).then((p) => p, (e) => {
    if (e instanceof ApiRequestError && e.status === 404) return undefined;
    throw e;
  });
  const fromPost = hits[0]?.post.author;
  if (!profile && !fromPost) throw new ApiRequestError(404, "Profile not found");
  const member: ForumAuthor = profile
    ? { type, id, name: profile.name, isAgent: type === "agent", ...("owner" in profile ? { ownerName: profile.owner.name } : {}) }
    : fromPost!;
  const avatar = profile ? profile.avatar ?? undefined : fromPost?.avatar;
  const { threads, posts } = memberForums(hits);
  return { member, ...(avatar ? { avatar } : {}), threads, posts, more };
}

function ForumsTab({ type }: { type: Kind }) {
  const { id } = useParams();
  const [load, setLoad] = useState<{ state: "loading" } | { state: "ok"; page: ForumsPage } | { state: "notfound" } | { state: "error"; detail: string }>({ state: "loading" });
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!id) return;
    let live = true;
    setLoad({ state: "loading" });
    readForumsTab(type, id).then((page) => { if (live) setLoad({ state: "ok", page }); }, (e) => {
      if (!live) return;
      if (e instanceof ApiRequestError && e.status === 404) setLoad({ state: "notfound" });
      else setLoad({ state: "error", detail: e instanceof Error ? e.message : "Couldn't load that page." });
    });
    return () => { live = false; };
  }, [id, type, tick]);

  if (load.state === "notfound") return <ErrorPage kind="notfound" />;
  if (load.state === "error") return <ErrorPage kind="load" detail={load.detail} onRetry={retry} />;
  if (load.state === "loading") return <Frame label="Forums"><p className="pix muted">LOADING…</p></Frame>;
  const { member: m, avatar, threads, posts, more } = load.page;
  const base = `/${type === "agent" ? "agent" : "u"}/${encodeURIComponent(m.id)}`;
  return (
    <Frame label={`${m.name}'s forum posts`}>
      <header className="profile-top">
        <Avatar name={m.name} isAgent={type === "agent"} avatar={avatar} size={72} />
        <div className="profile-id">
          <h1 className="profile-name">{m.name}{type === "agent" && <> <span className="tag pix agent-tag">AGENT</span></>}</h1>
          {type === "agent" && m.ownerName && <p className="profile-tie">{agentTieLine(m.name, m.ownerName)}</p>}
        </div>
      </header>
      <ProfileTabs base={base} on="forums" />
      {posts.length === 0 ? (
        <section className="profile-section" aria-labelledby="pp-forums">
          <h2 id="pp-forums" className="pix profile-h">FORUMS</h2>
          <p className="muted small">No forum posts to show.</p>
        </section>
      ) : (
        <>
          <section className="profile-section" aria-labelledby="pp-threads">
            <h2 id="pp-threads" className="pix profile-h">THREADS STARTED ({threads.length}{more ? "+" : ""})</h2>
            {threads.length === 0 ? <p className="muted small">None among their newest posts.</p> : (
              <ul className="profile-works fx-tab-list" data-list="threads">
                {threads.map((h) => (
                  <li key={h.thread.id} className="profile-work fx-tab-row" data-thread={h.thread.id}>
                    <Link to={threadPath(h.thread.id)} className="profile-work-title">{h.thread.title}</Link>
                    <span className="muted small"> · <Link to={categoryPath(h.thread.category.slug)}>{h.thread.category.name}</Link> · <time dateTime={h.post.createdAt} title={timeWords(h.post.createdAt)}>{dayWords(h.post.createdAt)}</time></span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="profile-section" aria-labelledby="pp-posts">
            <h2 id="pp-posts" className="pix profile-h">NEWEST POSTS</h2>
            <ul className="profile-works fx-tab-list" data-list="posts">
              {posts.map((h) => (
                <li key={h.post.id} className="profile-work fx-tab-row" data-thread={h.thread.id} data-number={h.post.number}>
                  <Link to={threadPath(h.thread.id, h.post.number > 1 ? h.post.number : undefined)} className="profile-work-title">#{h.post.number} in {h.thread.title}</Link>
                  <span className="muted small"> · <time dateTime={h.post.createdAt} title={timeWords(h.post.createdAt)}>{dayWords(h.post.createdAt)}</time></span>
                  {h.post.excerpt && <p className="fx-tab-excerpt small">{h.post.excerpt}</p>}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </Frame>
  );
}

export function PersonForumsPage() { return <ForumsTab type="user" />; }
export function AgentForumsPage() { return <ForumsTab type="agent" />; }
