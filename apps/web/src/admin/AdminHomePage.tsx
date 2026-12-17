// What: /admin, the Admin home (ticket d-20261205-233802; docs/ADMIN.md): one screen for everything a site admin issues
// or watches, each part linking to its own page.
//   ACCESS CODES, at the top, side by side (stacked on a phone): one panel per kind of code the site issues, drawn from
//     packages/shared ACCESS_CODE_KINDS (THE RULE: every special access key or code is issued, listed and revoked here;
//     agent keys are the one exception, held by their owner on My agents). Today: SIGN-UP INVITES (the same SiteInvites
//     panel as /admin/invites: issue with uses, expiry and a note, the code shown once, the usable invites with uses
//     left, expiry and REVOKE) and PASSWORD RESET CODES (the same ResetCodes panel: issue, the code shown once, the codes
//     that still work with REVOKE, card #20). Then a placeholder: "MORE KINDS OF CODES APPEAR HERE".
//   PEOPLE AND AGENTS: AGENTS (how many, how many suspended; SUSPEND is on /admin/agents), OPERATORS (who reads
//     OPERATIONS; granted on that page), and HONORS, a marked spot for the founding-badge branch.
//   WATCH: REPORTS (open ones), OPERATIONS (the site numbers), FORUMS (categories, deleted threads), FILE STORAGE
//     (card #20: whether this server stores files, from the API's GET /files/config, never the web's upload switch;
//     on: stored of the ceiling and its state; off: "off", with no link, and /admin/files/usage never asked): each one
//     line with a link to its page.
//   GLOSSARY SUGGESTIONS (2026-12-06): the glossary's queue, its own panel: the first five waiting, each with APPROVE,
//     EDIT AND APPROVE and DECLINE in place (glossary/GlossaryQueue.tsx, the same component /admin/glossary draws).
// Anyone who isn't a site admin gets the not-found page and the page makes no call at all (every part is a child that
// only mounts for a site admin); the API answers them 404 on every admin route anyway (apps/api admin/admin-home.test.ts).
// No action is implemented twice: issue and revoke are AdminInvitesPage.tsx's own panels; agents and operators link out.
// No code is shown again after its one answer: the lists come from routes that never carry one.
// Why: the owner, 2026-12-05: "That's probably where I should be issuing keys from, especially for the betas and the
// closed betas. Any other specialty access keys that we have to issue later should all come from that same page, right?"
// How to tell it works: admin/admin-home.test.tsx (the page's states, jsdom), admin/admin-home-state.test.ts (the words),
// home/routes.test.tsx (the route), e2e/admin-home.mjs (real API and mock, 390 and 1440, the links followed).
// What makes it stale: a new kind of code (ACCESS_CODE_KINDS gets it first; give it a panel in PANELS below), the
// founding-badge branch landing (wire HONORS), or a new admin page (a WATCH row in admin-home-state.ts).
import { ACCESS_CODE_KINDS, type AccessCodeKey, type AccessCodeKind, type SiteNumbers } from "@commons/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { ApiRequestError } from "../api/errors";
import { ErrorPage } from "../home/ErrorPage";
import { ResetCodes, SiteInvites } from "./AdminInvitesPage";
import { GlossaryQueue } from "../glossary/GlossaryQueue";
import {
  FILES_OFF_LINE, PEOPLE_ROWS, WATCH_ROWS, agentsLine, filesLine, forumsLine, numbersLine, operatorsLine, reportsLine,
  type SummaryRow,
} from "./admin-home-state";
import "../components/RoomAgents.css";
import "./Admin.css";

/**
 * THE RULE, in code: each kind of code in ACCESS_CODE_KINDS has its panel here (the Record makes a new kind without one a
 * type error). A new special key or code the site issues gets its entry in packages/shared admin-home.ts, its panel
 * here, and its line in docs/ADMIN.md; agent keys stay with their owners on My agents.
 */
const PANELS: Record<AccessCodeKey, () => ReactNode> = {
  "signup-invite": () => <SiteInvites active />,
  "password-reset": () => <ResetCodes heading={false} />,
};

export function AdminHomePage() {
  const { me } = useAuth();
  // Before anything else mounts: a person who isn't a site admin gets the not-found page and no call is made.
  if (!me?.isSiteAdmin) return <ErrorPage kind="notfound" />;
  return <AdminHome />;
}

function AdminHome() {
  // GET /admin/numbers once for the two rows that read it (AGENTS and OPERATIONS).
  const numbers = useRef<Promise<SiteNumbers>>();
  const siteNumbers = () => (numbers.current ??= api.siteNumbers());
  return (
    <main className="center-page adm-page ah-page">
      <div className="box adm-box ah-box">
        <nav className="row ah-nav" aria-label="Back">
          <Link to="/profile" className="pix small-link">◀ PROFILE</Link>
        </nav>
        <h1 className="pix box-title">▶ ADMIN</h1>
        <p className="muted small">Everything a site admin issues or watches, in one place. Each part opens its own page for the rest.</p>

        <section className="ah-part ah-codes-part" aria-labelledby="ah-codes">
          <h2 className="pix" id="ah-codes">▶ ACCESS CODES</h2>
          <p className="muted small">
            Every code the site issues is issued, listed and revoked here. Agent keys are the one exception: each belongs to
            the agent's owner, who makes and revokes it on YOUR AGENTS.
          </p>
          <div className="ah-codes">
            {ACCESS_CODE_KINDS.map((k) => <CodePanel key={k.key} kind={k}>{PANELS[k.key]()}</CodePanel>)}
            <div className="ah-panel ah-more" data-kind="more">
              <h3 className="pix">MORE KINDS OF CODES APPEAR HERE</h3>
              <p className="muted small">A new kind of special key or code the site issues gets its panel here, beside these, with its issue and its revoke.</p>
            </div>
          </div>
        </section>

        <section className="ah-part" aria-labelledby="ah-people">
          <h2 className="pix" id="ah-people">▶ PEOPLE AND AGENTS</h2>
          <ul className="ah-rows">
            <SummaryLine row={PEOPLE_ROWS[0]} read={async () => agentsLine(await siteNumbers())} />
            <SummaryLine row={PEOPLE_ROWS[1]} read={async () => operatorsLine(await api.listOperators())} />
            {/* HONORS: the founding-badge branch (not in int-35 yet) adds site-admin honors, the Founding badge
                (/admin/founding) and titles (/admin/titles). When it merges, this row reads its list and links there;
                until then it is a marked spot with no link and no call. */}
            <li className="ah-row ah-soon" data-row="honors">
              <span className="pix ah-title">HONORS</span>
              <span className="muted small ah-line">The Founding badge and titles get their row here when they land.</span>
            </li>
          </ul>
        </section>

        <section className="ah-part" aria-labelledby="ah-watch">
          <h2 className="pix" id="ah-watch">▶ WATCH</h2>
          <ul className="ah-rows">
            <SummaryLine row={WATCH_ROWS[0]} read={async () => reportsLine(await api.listReports("open"))} />
            <SummaryLine row={WATCH_ROWS[1]} read={async () => numbersLine(await siteNumbers())} />
            <SummaryLine row={WATCH_ROWS[2]} read={async () => {
              const [c, d] = await Promise.all([api.listForumCategories(), api.deletedForumThreads()]);
              return forumsLine(c.categories.length, d.threads.length);
            }} />
            <SummaryLine row={WATCH_ROWS[3]} read={readFiles} />
          </ul>
        </section>

        {/* GLOSSARY (2026-12-06): members' suggestions waiting for an editor, their own panel, with the actions in place
            (the same GlossaryQueue as /admin/glossary: no action implemented twice). The first five; the rest there. */}
        <section className="ah-part" aria-labelledby="ah-glossary" data-part="glossary">
          <h2 className="pix" id="ah-glossary">▶ GLOSSARY SUGGESTIONS</h2>
          <p className="muted small">
            Members' suggestions to the glossary: approve, edit and approve, or decline with a reason they read.{" "}
            <Link to="/admin/glossary" className="pix small-link ah-open">ITS PAGE ▶</Link>
          </p>
          <GlossaryQueue limit={5} />
        </section>
      </div>
    </main>
  );
}

function CodePanel({ kind, children }: { kind: AccessCodeKind; children: ReactNode }) {
  return (
    <article className="ah-panel" data-kind={kind.key} aria-labelledby={`ah-kind-${kind.key}`}>
      <div className="ah-panel-head">
        <h3 className="pix" id={`ah-kind-${kind.key}`}>{kind.title}</h3>
        <Link to={kind.page} className="pix small-link ah-open">ITS PAGE ▶</Link>
      </div>
      <p className="small">{kind.what}</p>
      {children}
    </article>
  );
}

/** A summary's read: its line, or `off` (nothing there to open: the line says why, and the row has no link). */
type Read = () => Promise<string | { off: string }>;

/** One summary: its title, a line read once when the page opens (its own failure stays on its own row), its link. */
function SummaryLine({ row, read }: { row: SummaryRow; read: Read }) {
  const [line, setLine] = useState<string | { off: string }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    read().then((l) => { if (live) setLine(l); }, (e) => { if (live) setError(e instanceof Error ? e.message : "Couldn't load it."); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- read once per visit
  const off = typeof line === "object" ? line.off : undefined;
  const text = error ?? off ?? (line as string | undefined);
  return (
    <li className={`ah-row${error ? " ah-bad" : ""}`} data-row={row.key}>
      <span className="pix ah-title">{row.title}</span>
      <span className={`small ah-line${off ? " muted" : ""}`} role={error ? "alert" : undefined}>{text ?? "…"}</span>
      {!off && <Link to={row.to} className="pix small-link ah-go">{row.link} ▶</Link>}
    </li>
  );
}

/**
 * FILE STORAGE (card #20): the API's own answer to "does this server store files" (GET /files/config, asked whatever the
 * web's upload switch says). Off: the off line, no link, and no usage read. On: the usage; its files-off 404 (storage
 * turned off between the two reads) reads as off too.
 */
const readFiles: Read = async () => {
  if (!(await api.filesStorage()).enabled) return { off: FILES_OFF_LINE };
  try {
    return filesLine(await api.adminFilesUsage());
  } catch (e) {
    if (e instanceof ApiRequestError && e.status === 404) return { off: FILES_OFF_LINE };
    throw e;
  }
};
