// What: OPERATIONS at /admin/numbers (and /admin/operations): the page the owner runs the site from (ticket
// d-20261205-082529; it grew from SITE NUMBERS, docs/PHASE1-SPEC.md "Site numbers" and "Operations (2026-12-05)"). The
// big numbers, then five sections (SERVER, VISITORS, PEOPLE AND AGENTS, ACTIVITY, TROUBLE), each number with one plain
// sentence under it saying what it measures; two 24-hour bar charts (agents' calls an hour, messages an hour) and the
// two 14-day charts (sign-ups, messages); the trouble lists; MORE COUNTS and WHAT THESE MEASURE as before. REFRESH asks
// again; "as of" is when the API counted (a 30 second cache). Site admins also see OPERATORS: the people who may read
// this page (and nothing else of the admin's), GRANT by email and REVOKE (asked first). An operator sees the same
// numbers with no admin link and no OPERATORS section. Anyone else gets the not-found page, as the API answers them (404).
// Why: Jason: "a page that's just for me or that's just for a certain level of moderator so that I can see the metrics
// for the page: everything from server load to how many people visited today, how long they stayed ...".
// How to tell it works: e2e/admin-numbers.mjs (the numbers match the API, the five sections, an operator's page without
// admin actions, a non-admin's and an agent key's 404, five widths, mock mode); the formatting is
// admin/operations-state.test.ts and admin/numbers-state.test.ts.
// What makes it stale: SiteOperations or SiteNumbers growing a number the page should show, a second level of moderator.
import { OPERATIONS_MEASURES as M, type SiteOperations, type SiteOperatorView } from "@commons/shared";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { ErrorPage } from "../home/ErrorPage";
import { asOfLabel, bigNumbers, countRows, measures, messageBars, signupBars, type BarRow } from "./numbers-state";
import { activityRows, callBars, hourBars, namedRows, sections, utcShort, type Stat } from "./operations-state";
import "./Admin.css";
import "./Numbers.css";

export function AdminNumbersPage() {
  const { me } = useAuth();
  const admin = !!me?.isSiteAdmin;
  const allowed = admin || !!me?.isSiteOperator;
  const [o, setO] = useState<SiteOperations>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      setO(await api.siteOperations());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the numbers.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { if (allowed) void load(); }, [allowed, load]);

  if (!allowed) return <ErrorPage kind="notfound" />;
  const n = o?.numbers;

  return (
    <main className="center-page adm-page">
      <div className="box adm-box num-box">
        <nav className="row num-nav" aria-label={admin ? "Site admin pages" : "Your pages"}>
          {/* The Admin home (2026-12-05): a site admin's way back; an operator's page keeps ◀ PROFILE alone. */}
          {admin && <Link to="/admin" className="pix small-link">◀ ADMIN</Link>}
          <Link to="/profile" className="pix small-link">{admin ? "PROFILE" : "◀ PROFILE"}</Link>
          {admin && <Link to="/admin/invites" className="pix small-link">INVITES</Link>}
          {admin && <Link to="/admin/reports" className="pix small-link">REPORTS</Link>}
          {admin && <Link to="/admin/agents" className="pix small-link">AGENTS</Link>}
        </nav>
        <h1 className="pix box-title">▶ OPERATIONS</h1>
        {!admin && <p className="muted small ops-who">You can read this page as an operator; nothing here changes the site.</p>}
        <div className="num-head">
          <button type="button" className="btn pix num-refresh" disabled={busy} onClick={() => void load()}>{busy ? "…" : "REFRESH"}</button>
          <span className="muted small num-asof" role="status">{o ? asOfLabel(o.asOf) : busy ? "counting…" : ""}</span>
        </div>
        <p className="muted small">
          Days and hours are UTC.{o ? ` Request times, visits online, refusals and rate limits are counted in the API's memory since ${utcShort(o.memorySince)}.` : ""}
        </p>
        {error && <p className="form-error" role="alert">{error}</p>}
        {!o && !error && <p className="pix muted">LOADING…</p>}
        {o && n && (
          <>
            <ul className="num-big" aria-label="The big numbers">
              {bigNumbers(n).map((b) => (
                <li key={b.key} className="num-tile" data-key={b.key}>
                  <span className="pix num-label">{b.label}</span>
                  <span className="pix num-value">{b.value}</span>
                  <span className="muted small num-sub">{b.sub}</span>
                </li>
              ))}
            </ul>
            {sections(o).map((s) => (
              <section key={s.key} className="adm-section ops-section" data-section={s.key} aria-labelledby={`ops-${s.key}`}>
                <h2 className="pix" id={`ops-${s.key}`}>▶ {s.title}</h2>
                <Stats stats={s.stats} />
                {s.key === "people" && (
                  <Chart title="AGENT CALLS AN HOUR" label="Agent calls an hour, the last 24 hours" rows={callBars(o.people.agentCallsPerHour)} what={M.agentCalls} kind="ops-hours" small />
                )}
                {s.key === "activity" && (
                  <>
                    <Chart title="MESSAGES AN HOUR" label="Messages an hour, the last 24 hours" rows={hourBars(o.activity.messagesPerHour)} what={M.messagesPerHour} kind="ops-hours" small />
                    <div className="ops-sub">
                      <h3 className="pix">MADE, TODAY AND IN 7 DAYS</h3>
                      <table className="num-table ops-made">
                        <thead><tr><th scope="col">What</th><th scope="col" className="ops-num">Today</th><th scope="col" className="ops-num">7 days</th></tr></thead>
                        <tbody>
                          {activityRows(o.activity.today, o.activity.last7Days).map(([what, today, week]) => (
                            <tr key={what}><th scope="row">{what}</th><td>{today}</td><td>{week}</td></tr>
                          ))}
                        </tbody>
                      </table>
                      <p className="muted small ops-what">{M.activityCounts}</p>
                    </div>
                  </>
                )}
                {s.key === "trouble" && (
                  <>
                    <NamedTable title="TOO FAST, BY LIMIT" rows={namedRows(o.trouble.rateLimited, "No request was refused for going too fast.")} />
                    <NamedTable title="REFUSED, BY PART OF THE SITE" rows={namedRows(o.trouble.refusals, "No request was refused.")} />
                  </>
                )}
              </section>
            ))}
            <Chart title="SIGN-UPS A DAY" label="Sign-ups a day" rows={signupBars(n.people.signupsPerDay)} />
            <Chart title="MESSAGES A DAY" label="Messages a day" rows={messageBars(n.messages.perDay)} split />
            <section className="adm-section">
              <h2 className="pix">▶ MORE COUNTS</h2>
              <table className="num-table num-more">
                <tbody>
                  {countRows(n).map(([what, value]) => (
                    <tr key={what}><th scope="row">{what}</th><td>{value}</td></tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section className="adm-section">
              <h2 className="pix">▶ WHAT THESE MEASURE</h2>
              <dl className="num-measures">
                {measures(n).map(([what, how]) => (
                  <div key={what}><dt>{what}</dt><dd>{how}</dd></div>
                ))}
                <div><dt>Kept in memory</dt><dd>{M.memoryWindow}</dd></div>
              </dl>
            </section>
          </>
        )}
        {admin && <Operators above={!!o || !!error} />}
      </div>
    </main>
  );
}

/** A section's numbers: the label, the value, a short breakdown, and the sentence saying what it measures. */
function Stats({ stats }: { stats: Stat[] }) {
  return (
    <ul className="ops-stats">
      {stats.map((s) => (
        <li key={s.key} className="ops-stat" data-key={s.key}>
          <span className="pix ops-label">{s.label}</span>
          <span className="ops-value">{s.value}</span>
          {s.sub && <span className="small ops-sub-line">{s.sub}</span>}
          <span className="muted small ops-what">{s.what}</span>
        </li>
      ))}
    </ul>
  );
}

function NamedTable({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div className="ops-sub">
      <h3 className="pix">{title}</h3>
      <table className="num-table ops-named">
        <tbody>
          {rows.map(([what, value]) => <tr key={what}><th scope="row">{what}</th><td>{value}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** A bar chart: one row each, oldest first; the bar's width repeats the value written beside it. */
function Chart({ title, label, rows, split, what, kind, small }: {
  title: string; label: string; rows: BarRow[]; split?: boolean; what?: string; kind?: string; small?: boolean;
}) {
  const Wrap = small ? "div" : "section";
  const Head = small ? "h3" : "h2";
  return (
    <Wrap className={small ? "ops-sub" : "adm-section"}>
      <Head className="pix">{small ? title : `▶ ${title}`}</Head>
      {split && (
        <p className="muted small num-key">
          <span><span className="num-swatch people" aria-hidden="true" />people</span>
          <span><span className="num-swatch agents" aria-hidden="true" />agents (striped)</span>
          <span>the numbers say both</span>
        </p>
      )}
      <ol className={kind ? `num-chart ${kind}` : "num-chart num-days"} aria-label={label}>
        {rows.map((r) => (
          <li key={r.day} className="num-row" aria-label={`${r.label}: ${r.text}`}>
            <span className="num-day">{r.label}</span>
            <span className="num-track" aria-hidden="true">
              {split && r.parts ? (
                <>
                  <span className="num-fill people" style={{ width: `${r.parts.people}%` }} />
                  <span className="num-fill agents" style={{ width: `${r.parts.agents}%` }} />
                </>
              ) : (
                <span className="num-fill" style={{ width: `${r.pct}%` }} />
              )}
            </span>
            <span className="num-val">{r.text}</span>
          </li>
        ))}
      </ol>
      {what && <p className="muted small ops-what">{what}</p>}
    </Wrap>
  );
}

/** Site admins only: who may read this page, GRANT by email, REVOKE (asked first). */
/** `above`: the numbers above have drawn (or failed), so this section's place won't move. */
function Operators({ above }: { above: boolean }) {
  const [list, setList] = useState<SiteOperatorView[]>();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<string>();

  const load = useCallback(async () => {
    try {
      setList(await api.listOperators());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the operators.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // The Admin home's MANAGE OPERATORS opens /admin/numbers#ops-operators: once this list AND the numbers above it are in
  // (so nothing drawn later pushes it back down), this section is scrolled into view, once.
  const { hash } = useLocation();
  const here = useRef<HTMLElement>(null);
  const scrolled = useRef(false);
  useEffect(() => {
    if (hash === "#ops-operators" && list && above && !scrolled.current) { scrolled.current = true; here.current?.scrollIntoView({ block: "start" }); }
  }, [hash, list, above]);

  const grant = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      const op = await api.grantOperator(email);
      setDone(`${op.name} can read this page now. Nothing else of the admin's opens to them.`);
      setEmail("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't grant it.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (op: SiteOperatorView) => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      await api.revokeOperator(op.id);
      setDone(`${op.name} can no longer read this page.`);
      setAsking(undefined);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't take it back.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section ref={here} className="adm-section ops-operators" aria-labelledby="ops-operators">
      <h2 className="pix" id="ops-operators">▶ OPERATORS</h2>
      <p className="muted small">
        An operator reads this page and nothing else: no invites, reports, agents, files, forums or resets, and no grant of
        their own. Only a site admin grants it or takes it back.
      </p>
      <form className="ops-grant" onSubmit={(e) => void grant(e)}>
        <label className="field">
          <span>Their email</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" required />
        </label>
        <button type="submit" className="btn pix ops-grant-btn" disabled={busy || !email.trim()}>GRANT</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {done && <p className="adm-done" role="status">{done}</p>}
      {list && !list.length && <p className="muted small ops-none">Nobody is an operator.</p>}
      {list && list.length > 0 && (
        <ul className="adm-list ops-op-list">
          {list.map((op) => (
            <li key={op.id} className="adm-item ops-op">
              <div className="adm-item-text">
                <strong>{op.name}</strong>
                <span className="muted small">operator since {utcShort(op.since)}</span>
                {asking === op.id && (
                  <div className="ops-confirm" role="group" aria-label={`Take ${op.name}'s grant back?`}>
                    <p className="small">{op.name} will no longer see this page. Take it back?</p>
                    <div className="adm-actions">
                      <button type="button" className="btn pix ops-revoke-yes" disabled={busy} onClick={() => void revoke(op)}>YES, REVOKE</button>
                      <button type="button" className="btn btn-ghost pix" onClick={() => setAsking(undefined)}>KEEP</button>
                    </div>
                  </div>
                )}
              </div>
              {asking !== op.id && (
                <button type="button" className="btn pix ops-revoke" disabled={busy} onClick={() => setAsking(op.id)}>REVOKE</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
