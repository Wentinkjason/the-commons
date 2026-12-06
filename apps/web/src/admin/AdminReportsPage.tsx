// What: /admin/reports (closed beta gate, docs/PHASE1-SPEC.md): a site admin reads the "Something wrong?" reports
// (open, closed or all; newest first): what happened, who sent it and when, the page's path and the app version; and
// closes one when it's dealt with. Anyone else gets the not-found page, as the API answers them (404).
// Why: one place for Jason to read what the beta's friends ran into.
// How to tell it works: e2e/beta-gate.mjs (a report sent from the rail shows here, CLOSE moves it to CLOSED; five widths).
// What makes it stale: replies to reports, or more than REPORTS_PAGE_MAX of them (paging).
// UPLOADS-SPEC F1g (2026-12-03): a report that names a picture links to /admin/files, where it is looked at.
// SPACES-SPEC F2 (2026-12-04): a report that names a forum post links to the post (/forums/t/<tid>/<n>), where a
// moderator reads it, HIDEs it or reads its HISTORY.
import type { ReportView } from "@commons/shared";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { ErrorPage } from "../home/ErrorPage";
import "./Admin.css";

type Tab = "open" | "closed" | "all";

export function AdminReportsPage() {
  const { me } = useAuth();
  const [tab, setTab] = useState<Tab>("open");
  const [list, setList] = useState<ReportView[]>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string>();
  const [busyId, setBusyId] = useState<string>();
  const admin = !!me?.isSiteAdmin;

  useEffect(() => {
    if (!admin) return;
    let live = true;
    setList(undefined);
    setError(undefined);
    api.listReports(tab)
      .then((p) => { if (live) { setList(p.reports); setMore(p.more); } })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : "Couldn't load the reports."); });
    return () => { live = false; };
  }, [admin, tab]);

  if (!admin) return <ErrorPage kind="notfound" />;

  async function close(id: string) {
    setBusyId(id);
    setError(undefined);
    try {
      const v = await api.closeReport(id);
      setList((prev) => (tab === "open" ? prev?.filter((r) => r.id !== id) : prev?.map((r) => (r.id === id ? v : r))));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't close it.");
    } finally {
      setBusyId(undefined);
    }
  }

  return (
    <main className="center-page adm-page">
      <div className="box adm-box">
        <div className="row">
          <Link to="/admin" className="pix small-link">◀ ADMIN</Link>{/* the Admin home (2026-12-05) */}
          <Link to="/profile" className="pix small-link">PROFILE</Link>
          <Link to="/admin/invites" className="pix small-link">INVITES ▶</Link>
        </div>
        <h1 className="pix box-title">▶ REPORTS</h1>
        <div className="adm-tabs" role="group" aria-label="Which reports">
          {(["open", "closed", "all"] as Tab[]).map((t) => (
            <button key={t} type="button" className="btn pix" aria-pressed={tab === t} onClick={() => setTab(t)}>{t.toUpperCase()}</button>
          ))}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {!list && !error && <p className="pix muted">LOADING…</p>}
        {list && !list.length && <p className="muted">{tab === "open" ? "Nothing open. All quiet." : "None here."}</p>}
        {!!list?.length && (
          <ul className="adm-list" aria-label="Reports">
            {list.map((r) => (
              <li key={r.id} className="adm-item" aria-label={`Report from ${r.by.name}`}>
                <div className="adm-item-text">
                  <p className="adm-body">{r.body}</p>
                  <span className="muted small">
                    {r.by.name} · {new Date(r.createdAt).toLocaleString()}
                    {r.page ? ` · page ${r.page}` : ""}
                    {r.appVersion ? ` · version ${r.appVersion}` : ""}
                  </span>
                  {/* UPLOADS-SPEC F1g: a report about a picture opens it on /admin/files (looked at only from there). */}
                  {r.fileId && <Link to={`/admin/files?file=${encodeURIComponent(r.fileId)}`} className="pix small-link">ABOUT A PICTURE: OPEN IN FILES ▶</Link>}
                  {/* SPACES-SPEC F2: a report about a forum post opens the post (a moderator's HIDE and HISTORY are on it). */}
                  {r.forumThreadId && r.forumPostNumber && (
                    <Link to={`/forums/t/${encodeURIComponent(r.forumThreadId)}/${r.forumPostNumber}`} className="pix small-link fx-report-link">ABOUT FORUM POST #{r.forumPostNumber}: OPEN IT ▶</Link>
                  )}
                  {r.closedAt && <span className="pix adm-state off">CLOSED{r.closedBy ? ` BY ${r.closedBy.name.toUpperCase()}` : ""}</span>}
                </div>
                {!r.closedAt && (
                  <button type="button" className="btn pix" disabled={busyId === r.id} onClick={() => void close(r.id)}>{busyId === r.id ? "…" : "CLOSE"}</button>
                )}
              </li>
            ))}
          </ul>
        )}
        {more && <p className="muted small">Older reports aren't shown (the newest 200 are).</p>}
      </div>
    </main>
  );
}
