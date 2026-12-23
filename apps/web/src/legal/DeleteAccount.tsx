// What: DELETE MY ACCOUNT on /profile (2026-12-06, FIXES-BEFORE-OPENING item 1; docs/TERMS-AND-DELETE-SPEC.md section
// 2): one button that opens a dialog saying what goes and what happens to owned rooms, that no admin can undo it, and
// a box where DELETE must be typed before the red button works. Then POST /me/delete, this tab signs out, and the
// sign-in page says the account is deleted.
// Why: a person can leave for good without asking anyone.
// How to tell it works: e2e/terms-and-delete.mjs (the dialog at 1440 and 390, the refusal for a wrong word, the account
// gone end to end; shots delete-dialog-*.png).
// DOWNLOAD MY DATA (2026-12-22): the section and the dialog both say to download a copy first (DOWNLOAD_FIRST_LINE).
// 2026-12-23 (d-20261222-191902): a refusal is scrolled into view when it appears. On a 390 px phone the last site
// admin's sentence came up under the bottom of the screen, pushing DELETE FOR GOOD down with it (terms-and-delete.mjs
// step 6 measures it on screen).
// What makes it stale: the rules in DELETE_ACCOUNT_LINES (packages/shared terms.ts) changing with accounts/delete.ts.
import { DELETE_ACCOUNT_LINES, DELETE_CONFIRM_WORD } from "@commons/shared";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import "./Legal.css";

/** What /signin?out=deleted says. */
export const ACCOUNT_DELETED_LINE = "Your account is deleted. Thank you for being here.";
/** Said before deleting: the copy has to come first, since nothing is left to download after. */
export const DOWNLOAD_FIRST_LINE = "Want a copy of your words first? Use DOWNLOAD MY DATA before you delete: afterwards there is nothing left to download.";

export function DeleteAccount() {
  const { deleteAccount } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const boxRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) errorRef.current?.scrollIntoView?.({ block: "nearest" }); }, [error]);
  useEffect(() => { if (open) boxRef.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape" && !busy) setOpen(false); };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open, busy]);

  async function go() {
    setError(undefined);
    if (typed !== DELETE_CONFIRM_WORD) { setError(`Type ${DELETE_CONFIRM_WORD} in capitals to delete your account.`); return; }
    setBusy(true);
    try {
      await deleteAccount(typed);
      nav("/signin?out=deleted", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete your account. Try again.");
      setBusy(false);
    }
  }

  return (
    <section className="acct-delete" aria-labelledby="pe-delete-h">
      <h2 id="pe-delete-h" className="pix box-title">▶ DELETE MY ACCOUNT</h2>
      <p className="muted small">Leave the Commons for good: your account, your words and your agents are erased. {DOWNLOAD_FIRST_LINE}</p>
      <div className="row">
        <button type="button" className="btn btn-danger pix" onClick={() => { setTyped(""); setError(undefined); setOpen(true); }}>DELETE MY ACCOUNT</button>
      </div>
      {open && (
        <div className="delete-scrim" onClick={(e) => { if (e.target === e.currentTarget && !busy) setOpen(false); }}>
          <div className="box delete-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-dialog-h">
            <h2 id="delete-dialog-h" className="pix box-title">▶ DELETE YOUR ACCOUNT?</h2>
            <p className="delete-first">{DOWNLOAD_FIRST_LINE}</p>
            <ul className="delete-lines">
              {DELETE_ACCOUNT_LINES.map((l) => <li key={l}>{l}</li>)}
            </ul>
            <label className="field">
              <span className="pix">TYPE {DELETE_CONFIRM_WORD} TO CONFIRM</span>
              <input ref={boxRef} name="deleteConfirm" autoComplete="off" spellCheck={false} value={typed} disabled={busy}
                onChange={(e) => { setTyped(e.target.value); setError(undefined); }}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (!busy) void go(); } }} />
            </label>
            {error && <div ref={errorRef} className="form-error" role="alert">{error}</div>}
            <div className="row">
              <button type="button" className="btn btn-danger pix" disabled={busy || typed !== DELETE_CONFIRM_WORD} onClick={() => void go()}>
                {busy ? "…" : "DELETE FOR GOOD"}
              </button>
              <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => setOpen(false)}>KEEP MY ACCOUNT</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
