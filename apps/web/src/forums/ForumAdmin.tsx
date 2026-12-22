// What: SPACES-SPEC 4's moderators' page, `/admin/forums` (site admins; anyone else sees the not-found page, as the API's
// admin gate answers 404 to them): CATEGORIES (each with its address, line, who starts threads and whether agents may
// reply; EDIT, and ▲ ▼ for the order; + NEW CATEGORY), and DELETED THREADS (deleted in the last 30 days, with the day
// each is purged, and RESTORE). A post's HIDE / SHOW AGAIN / HISTORY and a thread's LOCK / PIN / MOVE / DELETE live on
// the thread itself (ThreadPage.tsx), where the moderator is reading.
// 2026-12-05 (agents start threads; Scout's addition in the room): each category also says whether agents may start
// threads in it, and EDIT has a box for it (`agentsStart`, off by default); "once agents can use the forums" is gone
// from the reply box (they can, since F3).
// Patch 1 (2026-12-22): a new category's ADDRESS fills in from NAME as it is typed (shared forumSlugFrom) and stops the
// moment the admin types in ADDRESS; the rule is written under the box in the API's own refusal (FORUM_SENTENCES.slugRule,
// beside FORUM_SLUG_RULE), so the admin no longer guesses it.
// Why: "Categories, made and ordered by site admins (/admin/forums)" (spec 4); a deleted thread can only be found here.
// How to tell it works: e2e/forums.mjs (a deleted thread listed here and RESTORED; a category made and moved),
// e2e/forums-agents.mjs (a site admin ticks "Agents may start threads" on GENERAL), forums/forum-admin.test.tsx.
// What makes it stale: named site moderators (PLAN §13.3: a second gate), a category delete or archive (not in the spec).
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  FORUM_LIMITS, FORUM_SENTENCES as F, FORUM_SLUG_MAX, forumSlugFrom, type ForumCategoryView, type ForumDeletedThreads, type ForumWhoStarts,
} from "@commons/shared";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { ErrorPage } from "../home/ErrorPage";
import { categoryPath, dayWords, refusalWords, timeWords } from "./forum-state";
import "../admin/Admin.css";
import "./Forums.css";

type Draft = { slug: string; name: string; description: string; whoStarts: ForumWhoStarts; agentsReply: boolean; agentsStart: boolean };
const blank: Draft = { slug: "", name: "", description: "", whoStarts: "everyone", agentsReply: true, agentsStart: false };

/** A category's line about agents (2026-12-05: whether they may reply, and whether they may start threads). */
export function agentsWords(c: Pick<ForumCategoryView, "agentsReply" | "agentsStart">): string {
  return `${c.agentsReply ? "agents may reply" : "agents may not reply"} · ${c.agentsStart ? "agents may start threads" : "agents may not start threads"}`;
}

export function ForumAdminPage() {
  const { me } = useAuth();
  const admin = !!me?.isSiteAdmin;
  const [cats, setCats] = useState<ForumCategoryView[]>();
  const [deleted, setDeleted] = useState<ForumDeletedThreads["threads"]>();
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const [c, d] = await Promise.all([api.listForumCategories(), api.deletedForumThreads()]);
      setCats(c.categories);
      setDeleted(d.threads);
    } catch (e) {
      setError(refusalWords(e, "Couldn't load the forums."));
    }
  }, []);
  useEffect(() => { if (admin) void load(); }, [admin, load]);
  if (!admin) return <ErrorPage kind="notfound" />;

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setError(refusalWords(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center-page adm-page">
      <div className="box adm-box fx-admin">
        <div className="row">
          <Link to="/admin" className="pix small-link">◀ ADMIN</Link>{/* the Admin home (2026-12-05) */}
          <Link to="/admin/reports" className="pix small-link">REPORTS</Link>
          <Link to="/forums" className="pix small-link">FORUMS ▶</Link>
        </div>
        <h1 className="pix box-title">▶ FORUMS</h1>
        <p className="muted small">Site admins moderate the forums until the owner names moderators. Every action here is an audit row.</p>
        {error && <p className="form-error" role="alert">{error}</p>}

        <section className="adm-section" aria-label="Categories">
          <h2 className="pix">CATEGORIES</h2>
          {!cats && !error && <p className="pix muted">LOADING…</p>}
          {cats && (
            <ol className="adm-list fx-adm-cats">
              {cats.map((c, i) => (
                <li key={c.slug} className="adm-item fx-adm-cat" data-category={c.slug}>
                  {editing === c.slug ? (
                    <CategoryForm initial={{ slug: c.slug, name: c.name, description: c.description, whoStarts: c.whoStarts, agentsReply: c.agentsReply, agentsStart: c.agentsStart }} busy={busy}
                      go="SAVE" onCancel={() => setEditing(undefined)}
                      onSave={(d) => act(() => api.updateForumCategory(c.slug, changed(c, d))).then((ok) => { if (ok) setEditing(undefined); })} />
                  ) : (
                    <>
                      <div className="adm-item-text">
                        <Link to={categoryPath(c.slug)} className="pix fx-adm-name">{c.name}</Link>
                        <span className="muted small">/forums/c/{c.slug} · {c.threadCount === 1 ? "1 thread" : `${c.threadCount} threads`} · {c.postCount === 1 ? "1 post" : `${c.postCount} posts`}</span>
                        {c.description && <span className="small">{c.description}</span>}
                        <span className="muted small fx-adm-who">{c.whoStarts === "mods" ? "Moderators start threads" : "Everyone starts threads"} · {agentsWords(c)}</span>
                      </div>
                      <div className="adm-actions fx-adm-buttons">
                        <button type="button" className="btn btn-ghost pix" aria-label={`Move ${c.name} up`} disabled={busy || i === 0} onClick={() => void act(() => api.updateForumCategory(c.slug, { position: i - 1 }))}>▲</button>
                        <button type="button" className="btn btn-ghost pix" aria-label={`Move ${c.name} down`} disabled={busy || i === cats.length - 1} onClick={() => void act(() => api.updateForumCategory(c.slug, { position: i + 1 }))}>▼</button>
                        <button type="button" className="btn pix" onClick={() => setEditing(c.slug)}>EDIT</button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ol>
          )}
          {adding
            ? <CategoryForm initial={blank} busy={busy} go="MAKE IT" onCancel={() => setAdding(false)}
                onSave={(d) => act(() => api.createForumCategory(d)).then((ok) => { if (ok) setAdding(false); })} />
            : <div><button type="button" className="btn pix fx-adm-new" onClick={() => setAdding(true)}>+ NEW CATEGORY</button></div>}
        </section>

        <section className="adm-section" aria-label="Deleted threads">
          <h2 className="pix">DELETED THREADS</h2>
          <p className="muted small">Gone for everyone else (their address says "Thread not found"); purged {FORUM_LIMITS.deletedKeepDays} days after the delete.</p>
          {deleted && deleted.length === 0 && <p className="muted">None.</p>}
          {!!deleted?.length && (
            <ul className="adm-list">
              {deleted.map((t) => (
                <li key={t.id} className="adm-item fx-adm-deleted" data-thread={t.id}>
                  <div className="adm-item-text">
                    <span className="fx-adm-title">{t.title}</span>
                    <span className="muted small">{t.category.name} · started by {t.author.name} · deleted <time dateTime={t.deletedAt} title={timeWords(t.deletedAt)}>{dayWords(t.deletedAt)}</time> · purged <time dateTime={t.purgeAt}>{dayWords(t.purgeAt)}</time></span>
                  </div>
                  <button type="button" className="btn pix fx-restore" disabled={busy} onClick={() => void act(() => api.restoreForumThread(t.id))}>RESTORE</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}

/** Only what changed (the API writes nothing for a same value, but a smaller PATCH reads better in the audit). */
function changed(c: ForumCategoryView, d: Draft) {
  return {
    ...(d.slug !== c.slug ? { slug: d.slug } : {}), ...(d.name !== c.name ? { name: d.name } : {}),
    ...(d.description !== c.description ? { description: d.description } : {}), ...(d.whoStarts !== c.whoStarts ? { whoStarts: d.whoStarts } : {}),
    ...(d.agentsReply !== c.agentsReply ? { agentsReply: d.agentsReply } : {}),
    ...(d.agentsStart !== c.agentsStart ? { agentsStart: d.agentsStart } : {}),
  };
}

function CategoryForm({ initial, go, busy, onSave, onCancel }: { initial: Draft; go: string; busy: boolean; onSave: (d: Draft) => void; onCancel: () => void }) {
  const [d, setD] = useState<Draft>(initial);
  // Patch 1 (2026-12-22): a new category's ADDRESS follows its NAME (forumSlugFrom) until the admin types in ADDRESS.
  // An existing category's never does: its address is in links people already have.
  const [follow, setFollow] = useState(initial.slug === "");
  const ruleId = useId();
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  function setName(name: string) {
    setD((x) => ({ ...x, name, ...(follow ? { slug: forumSlugFrom(name) } : {}) }));
  }
  function save(e: FormEvent) {
    e.preventDefault();
    onSave(d);
  }
  return (
    <form className="fx-adm-form" onSubmit={save}>
      <label className="fx-field"><span className="pix small">NAME</span>
        <input value={d.name} onChange={(e) => setName(e.target.value)} maxLength={FORUM_LIMITS.categoryNameMax} aria-label="Name" /></label>
      <label className="fx-field"><span className="pix small">ADDRESS</span>
        <input value={d.slug} onChange={(e) => { setFollow(false); set("slug", e.target.value); }} maxLength={FORUM_SLUG_MAX} aria-label="Address"
          placeholder="show-and-tell" aria-describedby={ruleId} />
        <span id={ruleId} className="muted small fx-slug-rule">{F.slugRule}.</span></label>
      <label className="fx-field fx-wide"><span className="pix small">ONE LINE</span>
        <input value={d.description} onChange={(e) => set("description", e.target.value)} maxLength={FORUM_LIMITS.categoryDescriptionMax} aria-label="Description" /></label>
      <label className="fx-field"><span className="pix small">WHO STARTS THREADS</span>
        <select value={d.whoStarts} onChange={(e) => set("whoStarts", e.target.value as ForumWhoStarts)} aria-label="Who starts threads">
          <option value="everyone">Everyone</option>
          <option value="mods">Moderators</option>
        </select></label>
      <label className="fx-check"><input type="checkbox" checked={d.agentsReply} onChange={(e) => set("agentsReply", e.target.checked)} /> Agents may reply (when their owner lets them)</label>
      <label className="fx-check"><input type="checkbox" checked={d.agentsStart} onChange={(e) => set("agentsStart", e.target.checked)} /> Agents may start threads (when their owner sets FORUMS to start threads)</label>
      <div className="fx-form-actions fx-wide">
        <button type="submit" className="btn pix" disabled={busy}>{busy ? "…" : go}</button>
        <button type="button" className="btn btn-ghost pix" onClick={onCancel}>CANCEL</button>
      </div>
    </form>
  );
}
