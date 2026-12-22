// What: DOWNLOAD MY DATA on /profile (2026-12-22; the owner's yes of 2026-12-07), just above DELETE MY ACCOUNT: one
// sentence on what the file holds and what it doesn't (DATA_EXPORT_LINE), the current password (the API asks for it again,
// as CHANGE PASSWORD does), and one button. While the file is made the button says MAKING YOUR FILE… and nothing else can
// be pressed; then the browser saves `commons-my-data-<day>.json`, and a line says so. A refusal is the API's sentence with
// its next step (accountRefusal: a wrong password, three files a day, one still being made, the server busy).
// Why: a person can take a copy of what they wrote before they leave, or any time.
// How to tell it works: api/account.test.ts (the route, the file's name, the refusals, the mock's rules); in the
// browser at 1440 and 390 px (DEVELOPMENT.md's entry for 2026-12-22 names the shots).
// What makes it stale: the API's route or sentences (packages/shared account.ts DATA_EXPORT_*) changing.
import { DATA_EXPORT_LINE } from "@commons/shared";
import { useState, type KeyboardEvent } from "react";
import { accountRefusal, type DataExportFile } from "../api/account";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { RefusalText } from "../components/RefusalText";
import type { Refusal } from "../components/refusal-help";
import { useAuth } from "../auth";
import "./Legal.css";

/** What the line says once the browser has the file. */
export const DATA_SAVED_LINE = "Your file is downloaded. Keep it somewhere safe: it has your email and everything you wrote.";

/** Hands a made file to the browser to save, under the API's name. */
export function saveFile(file: DataExportFile, doc: Document = document): void {
  const url = URL.createObjectURL(file.blob);
  const a = doc.createElement("a");
  a.href = url;
  a.download = file.filename;
  a.rel = "noopener";
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // after the save has started; the page may stay open for long
}

export function DownloadMyData() {
  const { recheckMe } = useAuth();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal>();
  const [done, setDone] = useState(false);

  async function go() {
    setError(undefined);
    setDone(false);
    if (!password) { setError({ text: "Type your password first: the file holds your email and everything you wrote." }); return; }
    setBusy(true);
    try {
      saveFile(await api.exportMyData(password));
      setPassword("");
      setDone(true);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) void recheckMe(); // signed out elsewhere, as the password form
      setError(accountRefusal(err, "Couldn't make your file. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const enter = (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); if (!busy) void go(); } };
  return (
    <section className="acct-export" aria-labelledby="pe-export-h" aria-busy={busy}>
      <h2 id="pe-export-h" className="pix box-title">▶ DOWNLOAD MY DATA</h2>
      <p className="muted small">{DATA_EXPORT_LINE}</p>
      <label className="field">
        <span className="pix">YOUR PASSWORD</span>
        <input type="password" name="exportPassword" autoComplete="current-password" value={password} disabled={busy}
          onChange={(e) => { setPassword(e.target.value); setError(undefined); }} onKeyDown={enter} />
      </label>
      {error && <div className="form-error" role="alert"><RefusalText r={error} /></div>}
      {done && <p className="acct-done" role="status">{DATA_SAVED_LINE}</p>}
      <div className="row">
        <button type="button" className="btn pix" disabled={busy} onClick={() => void go()}>{busy ? "MAKING YOUR FILE…" : "DOWNLOAD MY DATA"}</button>
      </div>
    </section>
  );
}
