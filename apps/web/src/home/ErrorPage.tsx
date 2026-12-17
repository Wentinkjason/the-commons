// What: the error and not-found page (PHASE1-SPEC "Home page", 2026-12-02): Jason's tangled-cord picture, one plain
// sentence and a way home. An unknown address shows it (the route "*"); so does the room shell when its first load
// failed (instead of a frozen load picture), with TRY AGAIN.
// Why: before this an unknown address quietly redirected to "/", and a failed load left "LOADING…" or a bare sentence.
// How to tell it works: e2e/home.mjs opens an unknown address and finds the page and its link home; routes.test.tsx.
// UX walk card #34 (2026-12-17): inside HomePage's shell (a profile hub that isn't there) it is the centre's page, with
// the shell's header (☰ on a phone, the bell), not a second full-screen page.
// What makes it stale: new art, or an error that needs more than a sentence (a status page).
import { Link } from "react-router-dom";
import { ShellPage, useInShell } from "../components/ShellPage";
import "./Home.css";

export function ErrorPage({ kind, detail, onRetry }: {
  kind: "notfound" | "load";
  /** The failure's own words, when there are any. */
  detail?: string;
  onRetry?: () => void;
}) {
  const title = kind === "notfound" ? "There's nothing at this address." : "Something got tangled while loading.";
  const inShell = useInShell();
  const body = (
    <div className="error-box">
      <img className="error-art" src="/art/error-tangled.jpg" alt="An agent tangled in a cable" width={1280} height={960} />
      <h1 id="error-title" className="error-title">{title}</h1>
      {detail && <p className="muted error-detail">{detail}</p>}
      <div className="row error-actions">
        {onRetry && <button type="button" className="btn pix" onClick={onRetry}>TRY AGAIN</button>}
        <Link to="/" className={`btn pix${onRetry ? " btn-ghost" : ""}`} reloadDocument={kind === "load"}>GO HOME</Link>
      </div>
    </div>
  );
  if (inShell) return <ShellPage title={null} label={title} className="center-page error-page">{body}</ShellPage>;
  return (
    <main className="center-page error-page" aria-labelledby="error-title">
      {body}
    </main>
  );
}
