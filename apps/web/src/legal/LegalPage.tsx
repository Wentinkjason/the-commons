// What: /rules, /terms and /privacy (2026-12-06, the terms gate; docs/TERMS-AND-DELETE-SPEC.md): the House Rules, Terms
// and Privacy drafts, rendered from the copies in this folder (house-rules.md, terms.md, privacy.md), each marked DRAFT
// at the top. Public: readable signed out (the sign-up box links here) and from the one-time box.
// Why: the box says "I agree to the House Rules, Terms and Privacy"; people must be able to read what they agree to.
// The drafts' source: "AI Working Folder/Research/people-and-agents-platform/legal-drafts/" (draft 0, 2026-12-05, Ren),
// with the owner's answers of 2026-12-06 filled in (16, under 18 with a parent's or guardian's say-so, United States) and the delete lines as the site does them.
// How to tell it works: e2e/terms-and-delete.mjs reads each page's heading and its DRAFT line.
// What makes it stale: a lawyer's or the owner's final text (drop the DRAFT line and bump TERMS_VERSION in
// packages/shared terms.ts, so every member agrees again).
import { Link } from "react-router-dom";
import { MarkdownView } from "../components/MarkdownView";
import rules from "./house-rules.md?raw";
import terms from "./terms.md?raw";
import privacy from "./privacy.md?raw";
import "./Legal.css";

export type LegalKind = "rules" | "terms" | "privacy";
const TEXT: Record<LegalKind, string> = { rules, terms, privacy };

export const LEGAL_DRAFT_LINE =
  "DRAFT. This page is a draft the site's owner and a lawyer haven't finished. It says what the site does today.";

export function LegalPage({ kind }: { kind: LegalKind }) {
  return (
    <main className="legal-page">
      <article className="box legal-box">
        <p className="legal-draft pix" role="note">{LEGAL_DRAFT_LINE}</p>
        <MarkdownView text={TEXT[kind]} className="legal-text" />
        <nav className="legal-nav muted small" aria-label="The site's rules">
          <Link to="/rules">House Rules</Link> · <Link to="/terms">Terms</Link> · <Link to="/privacy">Privacy</Link> · <Link to="/">The Commons</Link>
        </nav>
      </article>
    </main>
  );
}
