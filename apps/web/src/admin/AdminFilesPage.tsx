// What: /admin/files (UPLOADS-SPEC F1e "Site admin", F1g "the admin page"): the site admin's files page. The instruction
// for mods and the admin, word for word (docs/DEPLOY.md step 17 says the same); the numbers (GET /admin/files/usage:
// bytes of the ceiling, files, the disk, its state in words, pending, awaiting purge, held, orphans, missing, marked
// ready; the top rooms by bytes); the open reports that name a picture, each with LOOK (GET /admin/files/:id: its facts,
// and only after SHOW PICTURE its thumbnail, since every look is audited and some pictures should not be opened twice),
// HOLD and RELEASE, and REMOVE (the uploader is told the reason). `?file=<id>` opens one file (the reports page links
// here). Anyone who isn't a site admin gets the not-found page, as the API answers them (404).
// Why: F1e built these routes for the shell only ("no page for it yet"); this is the page.
// How to tell it works: e2e/files.mjs (mock mode: the seeded report's picture, LOOK, HOLD then RELEASE, five widths);
// the words are attach/feed-rules.ts (unit-tested).
// What makes it stale: the admin routes' shapes (apps/api/src/files/admin.ts), more than one page of reports, F2 (files
// that aren't pictures: no thumbnail to show).
import { FILE_LIMITS, filesMb, filesSizeLabel, type AdminFileView, type AdminFilesUsage, type ReportView } from "@commons/shared";
import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { ErrorPage } from "../home/ErrorPage";
import { ADMIN_INSTRUCTION, ADMIN_STATE_WORDS, filesCount } from "../attach/feed-rules";
import "./Admin.css";

export function AdminFilesPage() {
  const { me } = useAuth();
  const admin = !!me?.isSiteAdmin;
  const [params] = useSearchParams();
  const asked = params.get("file") ?? undefined;
  const [usage, setUsage] = useState<AdminFilesUsage>();
  const [reports, setReports] = useState<ReportView[]>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const [u, r] = await Promise.all([api.adminFilesUsage(), api.listReports("open")]);
      setUsage(u);
      setReports(r.reports.filter((x) => x.fileId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the files numbers.");
    }
  }, []);
  useEffect(() => { if (admin) void load(); }, [admin, load]);
  if (!admin) return <ErrorPage kind="notfound" />;

  const files = [...new Set([...(asked ? [asked] : []), ...(reports ?? []).map((r) => r.fileId!)])];
  return (
    <main className="center-page adm-page">
      <div className="box adm-box">
        <div className="row">
          <Link to="/admin" className="pix small-link">◀ ADMIN</Link>{/* the Admin home (2026-12-05) */}
          <Link to="/admin/reports" className="pix small-link">REPORTS</Link>
          <Link to="/admin/numbers" className="pix small-link">OPERATIONS ▶</Link>
        </div>
        <h1 className="pix box-title">▶ FILES</h1>
        <section className="adm-section adm-instruction" aria-label="What to do">
          <h2 className="pix">WHAT MODS AND THE ADMIN DO</h2>
          {ADMIN_INSTRUCTION.map((line, i) => <p key={i} className={i === 0 ? "adm-warn" : undefined}>{line}</p>)}
        </section>
        {error && <p className="form-error" role="alert">{error}</p>}
        <section className="adm-section" aria-label="Numbers">
          <h2 className="pix">NUMBERS</h2>
          {!usage && !error && <p className="pix muted">LOADING…</p>}
          {usage && <Numbers u={usage} />}
          <div className="adm-actions"><button type="button" className="btn pix" onClick={() => void load()}>REFRESH</button></div>
        </section>
        <section className="adm-section" aria-label="Reported pictures">
          <h2 className="pix">REPORTED PICTURES</h2>
          <p className="muted small">Only a picture an open report names, or a held one, can be looked at here. Every look is written to the audit log.</p>
          {reports && !files.length && <p className="muted">No open report names a picture.</p>}
          <ul className="adm-list">
            {files.map((id) => (
              <AdminFileItem key={id} fileId={id} reports={(reports ?? []).filter((r) => r.fileId === id)} onChanged={() => void load()} />
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

function Numbers({ u }: { u: AdminFilesUsage }) {
  const rows: [string, string][] = [
    ["Stored", `${filesMb(u.bytes)} MB of ${filesSizeLabel(u.maxBytes)} (${filesCount(u.files)})`],
    ["Disk", `${u.diskUsedPercent}% used, ${(u.diskFreeBytes / 1024 ** 3).toFixed(1)} GB free`],
    ["State", ADMIN_STATE_WORDS[u.state]],
    ["Not yet attached", String(u.pending)],
    ["Removed, waiting to be erased", String(u.awaitingPurge)],
    ["Held", String(u.held)],
    ["Bytes with no row (orphans)", String(u.orphans)],
    ["Rows with no bytes (missing)", String(u.missing)],
    ["Ready rows that carry a removal marker", String(u.markedReady)],
  ];
  return (
    <>
      <dl className="adm-numbers">
        {rows.map(([k, v]) => (
          <div key={k} className={k === "State" && u.state !== "ok" ? "adm-bad" : undefined}><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
      {!!u.rooms.length && (
        <>
          <p className="muted small">Rooms by bytes (ids only):</p>
          <ul className="adm-rooms">
            {u.rooms.map((r) => <li key={r.roomId}><code>{r.roomId}</code> {filesMb(r.bytes)} MB · {filesCount(r.files)}</li>)}
          </ul>
        </>
      )}
    </>
  );
}

function AdminFileItem({ fileId, reports, onChanged }: { fileId: string; reports: ReportView[]; onChanged: () => void }) {
  const [view, setView] = useState<AdminFileView>();
  const [show, setShow] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  async function act(what: "look" | "hold" | "release" | "remove") {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      if (what === "look") setView(await api.adminGetFile(fileId));
      if (what === "hold") { setView(await api.adminHoldFile(fileId, reason.trim())); setDone("Held: nobody can open it, and it is kept out of every purge and the off-box backup."); }
      if (what === "release") { setView(await api.adminReleaseFile(fileId)); setDone("Released: it is back to what it was."); }
      if (what === "remove") {
        await api.adminRemoveFile(fileId, reason.trim());
        setView(await api.adminGetFile(fileId).catch(() => undefined));
        setDone("Removed for good. The person who added it is told the reason. Close the report when you're done.");
        onChanged();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't do that.");
    } finally {
      setBusy(false);
    }
  }
  const reasonOk = reason.trim().length >= FILE_LIMITS.removeReasonMin && reason.trim().length <= FILE_LIMITS.removeReasonMax;
  return (
    <li className="adm-item adm-file" aria-label={`File ${fileId}`}>
      <div className="adm-item-text">
        <code className="small">{fileId}</code>
        {reports.map((r) => <p key={r.id} className="adm-body">“{r.body}” · {r.by.name} · {new Date(r.createdAt).toLocaleString()}</p>)}
        {view && (
          <span className="muted small">
            {view.state.toUpperCase()}{view.held ? " · HELD" : ""} · {view.width && view.height ? `${view.width} x ${view.height} · ` : ""}{view.size ? `${filesMb(view.size)} MB · ` : ""}
            room {view.roomId ?? "gone"} · sha256 {view.sha256?.slice(0, 16) ?? "?"}…
          </span>
        )}
        {view && show && view.state !== "purged" && (
          <a href={api.adminFileUrl(fileId, "content")} target="_blank" rel="noopener noreferrer" className="adm-thumb-link">
            <img className="adm-thumb" src={api.adminFileUrl(fileId, "thumb")} alt="The reported picture" />
          </a>
        )}
        {view && (
          <label className="field">
            <span className="small">Reason (3 to 500 characters; for REMOVE the person who added it sees it)</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={FILE_LIMITS.removeReasonMax} disabled={busy} />
          </label>
        )}
        {done && <p className="small adm-done" role="status">{done}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="adm-actions">
          {!view && <button type="button" className="btn pix" onClick={() => void act("look")} disabled={busy}>LOOK</button>}
          {view && !show && view.state !== "purged" && <button type="button" className="btn btn-ghost pix" onClick={() => setShow(true)}>SHOW PICTURE</button>}
          {view && !view.held && <button type="button" className="btn pix" onClick={() => void act("hold")} disabled={busy || !reasonOk}>HOLD</button>}
          {view?.held && <button type="button" className="btn pix" onClick={() => void act("release")} disabled={busy}>RELEASE</button>}
          {view && view.state === "ready" && <button type="button" className="btn pix" onClick={() => void act("remove")} disabled={busy || !reasonOk}>REMOVE</button>}
        </div>
      </div>
    </li>
  );
}
