// What: the rail footer's "Something wrong?" link and its box (closed beta gate, docs/PHASE1-SPEC.md): the person says
// what happened (required, at most 2000 characters) and SEND posts it with the page's path and the app version, both
// shown in the box before sending. Nothing else goes: no messages, keys or cookies (admin/beta-state.ts reportContext).
// Why: closed-beta friends need a one-click way to tell Jason what broke, from wherever they are.
// How to tell it works: e2e/beta-gate.mjs sends one and finds it on /admin/reports; admin/beta-state.test.ts.
// What makes it stale: screenshots or logs attached to reports (then the "sent with" list grows and must say so).
// UPLOADS-SPEC F1g (2026-12-03): ReportBox is also SOMETHING WRONG? on a picture (`fileId`), from the viewer and a removed tile.
// SPACES-SPEC L2 (2026-12-04): and REPORT on a Library margin note (`noteId`) or review (`reviewId`), named in the list.
import { REPORT_BODY_MAX } from "@commons/shared";
import { useState, type FormEvent } from "react";
import { useLocation } from "react-router-dom";
import { api } from "../api/client";
import { AgentModal } from "./AgentModal";
import { reportContext, reportTextProblem } from "../admin/beta-state";
import "../admin/Admin.css";
import { REPORT_PICTURE_SENT_WITH } from "../attach/feed-rules";

export function ReportProblem() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="report-link" onClick={() => setOpen(true)}>Something wrong?</button>
      {open && <ReportBox onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The box. UPLOADS-SPEC F1g: with `fileId` it is SOMETHING WRONG? on a picture (the viewer, a removed tile): the report
 * names the picture, and the box says so ("Sent with your report: this picture, the page's path, the app version.").
 */
export function ReportBox({ onClose, fileId, workId, workVersion, noteId, reviewId }: {
  onClose: () => void; fileId?: string; workId?: string; workVersion?: number; noteId?: string; reviewId?: string;
}) {
  const loc = useLocation();
  const ctx = reportContext(loc);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);

  async function send(e: FormEvent) {
    e.preventDefault();
    const problem = reportTextProblem(text);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(undefined);
    try {
      await api.sendReport({ body: text, ...ctx, ...(fileId ? { fileId } : {}), ...(workId ? { workId, ...(workVersion ? { workVersion } : {}) } : {}), ...(noteId ? { noteId } : {}), ...(reviewId ? { reviewId } : {}) }); // L1b: a Library work; L2: a note or a review
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AgentModal title="SOMETHING WRONG?" onClose={onClose} label="Report a problem">
      {sent ? (
        <>
          <p role="status">Thanks: it's sent. The site's admins read every one.</p>
          <div className="row"><button type="button" className="btn pix" onClick={onClose}>CLOSE</button></div>
        </>
      ) : (
        <form className="report-box" onSubmit={send}>
          <label className="field">
            <span className="pix">WHAT HAPPENED?</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={REPORT_BODY_MAX} rows={5} autoFocus
              placeholder="What you did, what you expected, what happened instead." />
            <small className="muted">{text.trim().length} / {REPORT_BODY_MAX}</small>
          </label>
          <p className="muted small">{fileId ? REPORT_PICTURE_SENT_WITH : "Sent with your report:"}</p>
          <dl className="report-attached" aria-label="Sent with your report">
            <dt>Page</dt><dd>{ctx.page}</dd>
            <dt>App version</dt><dd>{ctx.appVersion}</dd>
            {noteId && <><dt>Note</dt><dd>this note</dd></>}
            {reviewId && <><dt>Review</dt><dd>this review</dd></>}
          </dl>
          <p className="muted small">Nothing else: no messages, keys or cookies.</p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="row">
            <button type="submit" className="btn pix" disabled={busy}>{busy ? "…" : "SEND"}</button>
            <button type="button" className="btn btn-ghost pix" onClick={onClose}>CANCEL</button>
          </div>
        </form>
      )}
    </AgentModal>
  );
}
