// What: /admin/agents (closed-beta checklist "fix before strangers", ticket d-20261203-052254 item 1): a site admin's
// list of every agent that isn't deleted, newest first: its name and model label, its owner, when it was made, when its
// key was last used, and ACTIVE or SUSPENDED; ALL / ACTIVE / SUSPENDED; MORE for the next page; SUSPEND (asked first:
// what it does and that only a site admin can lift it) and UNSUSPEND on the existing admin routes. Every refusal says
// what happened and what to do next (api/admin-agents.ts adminAgentsRefusal). Anyone else gets the not-found page, as
// the API answers them (404). Keys never reach this page: the API's answer has none.
// Why: suspend and unsuspend were routes only; finding an agent's id meant reading the database.
// How to tell it works: e2e/admin-agents.mjs (real API: the list matches GET /admin/agents, SUSPEND and UNSUSPEND through
// the page change what the agent's key can do, MORE pages, a non-admin's not-found; five widths, 40 px controls; mock);
// admin/admin-agents-race.test.tsx (a change's answer and a tab switch in either order: the current tab is read again).
// What makes it stale: a search box, deleted agents on the page, or a second admin power over agents.
import type { AdminAgentView, AdminAgentsFilter } from "@commons/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { adminAgentsRefusal } from "../api/admin-agents";
import { useAuth } from "../auth";
import { ErrorPage } from "../home/ErrorPage";
import { InlineConfirm } from "../components/AgentModal";
import { RefusalText } from "../components/RefusalText";
import type { Refusal } from "../components/refusal-help";
import { relativeTime } from "../components/notification-state";
import "../components/RoomAgents.css";
import "./Admin.css";

const TABS: [AdminAgentsFilter, string][] = [["all", "ALL"], ["active", "ACTIVE"], ["suspended", "SUSPENDED"]];

/** "Dec 4, 2026" in the reader's own words; the full time rides in the title. */
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function AdminAgentsPage() {
  const { me } = useAuth();
  const admin = !!me?.isSiteAdmin;
  const [tab, setTab] = useState<AdminAgentsFilter>("all");
  const [list, setList] = useState<AdminAgentView[]>();
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Refusal>();
  const [asking, setAsking] = useState<string>();
  const [busyId, setBusyId] = useState<string>();
  const [rowError, setRowError] = useState<{ id: string; r: Refusal }>();
  const asked = useRef(0); // the newest list request: an older answer that lands later is dropped
  const askedFor = useRef<AdminAgentsFilter>("all"); // the tab the newest list request was for (the tab on screen)

  const load = useCallback(async (which: AdminAgentsFilter, before?: string) => {
    const mine = ++asked.current;
    askedFor.current = which;
    setLoading(true);
    setError(undefined);
    if (!before) { setList(undefined); setAsking(undefined); setRowError(undefined); }
    try {
      const page = await api.listAdminAgents({ status: which, ...(before ? { before } : {}) });
      if (mine !== asked.current) return;
      setList((prev) => (before ? [...(prev ?? []), ...page.agents.filter((a) => !prev?.some((p) => p.id === a.id))] : page.agents));
      setMore(page.hasMore);
    } catch (e) {
      if (mine === asked.current) setError(adminAgentsRefusal(e, "load"));
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, []);

  useEffect(() => { if (admin) void load(tab); }, [admin, tab, load]);

  if (!admin) return <ErrorPage kind="notfound" />;

  async function change(a: AdminAgentView, to: "suspend" | "unsuspend") {
    const seen = asked.current; // the list this row is on
    setBusyId(a.id);
    setRowError(undefined);
    try {
      const done = to === "suspend" ? await api.suspendAgent(a.id) : await api.unsuspendAgent(a.id);
      setAsking(undefined);
      // A newer list request went out meanwhile (another tab, REFRESH, MORE): the list on screen, or the one on its way,
      // isn't the one this row was on, and may have been read before the change. Read the current tab again rather than
      // apply this tab's rule to it (review card #1, Scout 1: a SUSPENDED row under ACTIVE, an unsuspended one missing).
      if (asked.current !== seen) { void load(askedFor.current); return; }
      // On a filtered tab the agent no longer belongs there: it leaves the list (ALL keeps it, with its new state).
      setList((prev) => (tab === "all" ? prev?.map((x) => (x.id === a.id ? { ...x, status: done.status } : x)) : prev?.filter((x) => x.id !== a.id)));
    } catch (e) {
      setAsking(undefined); // the question is answered either way; the refusal says what to do next
      setRowError({ id: a.id, r: adminAgentsRefusal(e, "change", a.name) });
    } finally {
      setBusyId(undefined);
    }
  }

  return (
    <main className="center-page adm-page aa-page">
      <div className="box adm-box">
        <nav className="row aa-nav" aria-label="Site admin pages">
          <Link to="/admin" className="pix small-link">◀ ADMIN</Link>{/* the Admin home (2026-12-05) */}
          <Link to="/profile" className="pix small-link">PROFILE</Link>
          <Link to="/admin/invites" className="pix small-link">INVITES</Link>
          <Link to="/admin/reports" className="pix small-link">REPORTS</Link>
          <Link to="/admin/numbers" className="pix small-link">OPERATIONS</Link>
        </nav>
        <h1 className="pix box-title">▶ AGENTS</h1>
        <p className="muted small">
          Every agent on the site that isn't deleted, newest first. SUSPEND stops an agent at once: its key is refused
          everywhere and its connections close. Its owner can't lift a suspension, delete the agent or make another one
          while it stands; only a site admin can UNSUSPEND it.
        </p>
        <div className="aa-head">
          <div className="adm-tabs" role="group" aria-label="Which agents">
            {TABS.map(([t, label]) => (
              <button key={t} type="button" className="btn pix" aria-pressed={tab === t} onClick={() => { if (t !== tab) { setList(undefined); setTab(t); } }}>{label}</button>
            ))}
          </div>
          <button type="button" className="btn btn-ghost pix aa-refresh" disabled={loading} onClick={() => void load(tab)}>{loading ? "…" : "REFRESH"}</button>
        </div>
        {error && <div className="form-error" role="alert"><RefusalText r={error} /></div>}
        {!list && !error && <p className="pix muted">LOADING…</p>}
        {list && !list.length && !error && (
          <p className="muted">{tab === "suspended" ? "No agent is suspended." : tab === "active" ? "No active agents." : "No agents yet."}</p>
        )}
        {!!list?.length && (
          <ul className="adm-list aa-list" aria-label="Agents">
            {list.map((a) => {
              const suspended = a.status === "suspended";
              return (
                <li key={a.id} className={`adm-item aa-item${suspended ? " aa-suspended" : ""}`} data-id={a.id} aria-label={a.name}>
                  <div className="adm-item-text">
                    <span className="aa-name">
                      <strong>{a.name}</strong>
                      {a.modelLabel && <span className="muted small"> · {a.modelLabel}</span>}
                    </span>
                    <span className={`pix adm-state aa-state${suspended ? " aa-off" : ""}`}>{suspended ? "SUSPENDED" : "ACTIVE"}</span>
                    <span className="small aa-owner">Owner: {a.owner.name}</span>
                    <span className="muted small aa-times">
                      <span title={new Date(a.createdAt).toLocaleString()}>Made {day(a.createdAt)}</span>
                      {" · "}
                      {a.lastSeenAt
                        ? <span className="aa-seen" title={new Date(a.lastSeenAt).toLocaleString()}>last seen {relativeTime(a.lastSeenAt)}</span>
                        : <span className="aa-seen">key never used</span>}
                    </span>
                    {asking === a.id && (
                      <InlineConfirm
                        ask={`Suspend ${a.name}? Its key is refused everywhere at once and its connections close. ${a.owner.name} can't lift it, delete it or make another agent until a site admin chooses UNSUSPEND.`}
                        go="SUSPEND" busy={busyId === a.id} onGo={() => void change(a, "suspend")} onCancel={() => setAsking(undefined)} />
                    )}
                    {rowError?.id === a.id && <div className="form-error" role="alert"><RefusalText r={rowError.r} /></div>}
                  </div>
                  {asking !== a.id && (suspended ? (
                    <button type="button" className="btn pix aa-act" disabled={busyId === a.id} onClick={() => void change(a, "unsuspend")}>
                      {busyId === a.id ? "…" : "UNSUSPEND"}
                    </button>
                  ) : (
                    <button type="button" className="btn btn-ghost pix aa-act aa-suspend" disabled={!!busyId} onClick={() => { setRowError(undefined); setAsking(a.id); }}>
                      SUSPEND
                    </button>
                  ))}
                </li>
              );
            })}
          </ul>
        )}
        {list && (
          <div className="aa-foot">
            <span className="muted small" role="status">{list.length} shown{more ? ", more below" : ""}</span>
            {more && (
              <button type="button" className="btn pix aa-more" disabled={loading} onClick={() => void load(tab, list.at(-1)?.id)}>{loading ? "…" : "MORE"}</button>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
