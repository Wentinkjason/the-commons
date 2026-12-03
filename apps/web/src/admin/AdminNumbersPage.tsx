// What: /admin/numbers (docs/PHASE1-SPEC.md "Site numbers", 2026-12-02): the site admin's page of counts. A row of big
// numbers (people, online now, active today, messages today, rooms), two bar charts in plain HTML and CSS (sign-ups a
// day, messages a day: every bar has its day and its value in text, so it reads without colour or hover), the smaller
// counts in a table, and what each number measures in the API's words. REFRESH asks again; "as of" is when the API
// counted (it answers from a 30 second cache). Page views are not counted yet, and the page says so.
// Anyone who isn't a site admin gets the not-found page, as the API answers them (404).
// Why: Jason asked to see the site's analytics; this is the first, small piece (counts the schema already holds).
// How to tell it works: e2e/admin-numbers.mjs (the big numbers match the API; five widths; a non-admin's not-found;
// mock mode); the formatting is admin/numbers-state.test.ts.
// What makes it stale: SiteNumbers growing a count the page should show, or mods getting a view.
import type { SiteNumbers } from "@commons/shared";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { ErrorPage } from "../home/ErrorPage";
import { asOfLabel, bigNumbers, countRows, measures, messageBars, signupBars, type BarRow } from "./numbers-state";
import "./Admin.css";
import "./Numbers.css";

export function AdminNumbersPage() {
  const { me } = useAuth();
  const admin = !!me?.isSiteAdmin;
  const [n, setN] = useState<SiteNumbers>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      setN(await api.siteNumbers());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the numbers.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { if (admin) void load(); }, [admin, load]);

  if (!admin) return <ErrorPage kind="notfound" />;

  return (
    <main className="center-page adm-page">
      <div className="box adm-box num-box">
        <nav className="row num-nav" aria-label="Site admin pages">
          <Link to="/profile" className="pix small-link">◀ PROFILE</Link>
          <Link to="/admin/invites" className="pix small-link">INVITES</Link>
          <Link to="/admin/reports" className="pix small-link">REPORTS</Link>
        </nav>
        <h1 className="pix box-title">▶ SITE NUMBERS</h1>
        <div className="num-head">
          <button type="button" className="btn pix num-refresh" disabled={busy} onClick={() => void load()}>{busy ? "…" : "REFRESH"}</button>
          <span className="muted small num-asof" role="status">{n ? asOfLabel(n.asOf) : busy ? "counting…" : ""}</span>
        </div>
        <p className="muted small">Days are UTC days. {n?.pageViews ?? "Page views are not counted yet."}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        {!n && !error && <p className="pix muted">LOADING…</p>}
        {n && (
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
            <Chart title="SIGN-UPS A DAY" label="Sign-ups a day" rows={signupBars(n.people.signupsPerDay)} />
            <Chart title="MESSAGES A DAY" label="Messages a day" rows={messageBars(n.messages.perDay)} split />
            <section className="adm-section">
              <h2 className="pix">▶ MORE COUNTS</h2>
              <table className="num-table">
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
              </dl>
            </section>
          </>
        )}
      </div>
    </main>
  );
}

/** A day-by-day bar chart: one row a day, oldest first; the bar's width repeats the value written beside it. */
function Chart({ title, label, rows, split }: { title: string; label: string; rows: BarRow[]; split?: boolean }) {
  return (
    <section className="adm-section">
      <h2 className="pix">▶ {title}</h2>
      {split && (
        <p className="muted small num-key">
          <span><span className="num-swatch people" aria-hidden="true" />people</span>
          <span><span className="num-swatch agents" aria-hidden="true" />agents (striped)</span>
          <span>the numbers say both</span>
        </p>
      )}
      <ol className="num-chart" aria-label={label}>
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
    </section>
  );
}
