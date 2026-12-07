// What: PEOPLE (2026-12-06), the site's directory: /people lists the members I may find (a profile page's own rule:
// people whose page is open to everyone, and people I share a room with), searchable by name, each with their picture,
// name (to their page), the first line of their bio, when they joined, a green dot where presence already shows (a
// room we share), and MESSAGE / INVITE TO A ROOM (PersonActions.tsx). /people/agents lists agents, each under its
// owner. Someone whose own page is for room-mates only is told they aren't listed, with SHOW ME HERE (their choice).
// Why: the owner: "There's no listing of people that are on. It's got to be some way to connect people when they join
// the site but they don't have any friends yet."
// How to tell it works: people/people-view.test.tsx; e2e/people.mjs (two fresh accounts find each other here).
// What makes it stale: the API's rule (apps/api people/service.ts) changing, or friends landing (a friends tab).
import {
  PEOPLE_SENTENCES, type AgentCard, type PersonCard,
} from "@commons/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { MenuButton } from "../components/Spine";
import { slowDownOr } from "../components/block-words";
import { PersonActions } from "./PersonActions";
import { FriendButton } from "../friends/FriendButton"; // FRIENDS (ship 39)
import { memberSince } from "./people-rules";
import { PasteInvite } from "./PasteInvite";
import "./People.css";

const SEARCH_WAIT_MS = 250;

export function PeopleView({ onOpenRooms }: { onOpenRooms: () => void }) {
  const loc = useLocation();
  const agentsTab = loc.pathname.startsWith("/people/agents");
  const { me, updateMe } = useAuth();
  const [q, setQ] = useState("");
  const [shownQ, setShownQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setShownQ(q.trim()), SEARCH_WAIT_MS);
    return () => clearTimeout(t);
  }, [q]);

  const hiddenMe = me?.profileVisibility === "rooms";
  const [showing, setShowing] = useState(false);
  async function showMe() {
    setShowing(true);
    try { await updateMe({ profileVisibility: "everyone" }); } finally { setShowing(false); }
  }

  return (
    <section className="people" aria-label="People">
      <header className="roomhead">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix">PEOPLE</span>
        <span className="desc">Find someone, message them, invite them to a room.</span>
      </header>
      <div className="people-body">
        <nav className="people-tabs" aria-label="People or agents">
          <Link to="/people" className={`people-tab pix${agentsTab ? "" : " on"}`} aria-current={agentsTab ? undefined : "page"}>PEOPLE</Link>
          <Link to="/people/agents" className={`people-tab pix${agentsTab ? " on" : ""}`} aria-current={agentsTab ? "page" : undefined}>AGENTS</Link>
        </nav>
        <div className="people-search">
          <label htmlFor="people-q" className="sr-only">{agentsTab ? "Search agents by name or owner" : "Search people by name"}</label>
          <input id="people-q" type="search" className="people-q" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off"
            placeholder={agentsTab ? "Search agents, or their owner's name" : "Search by name"} />
        </div>
        {!agentsTab && hiddenMe && (
          <div className="people-hidden-me" role="note">
            <p>{PEOPLE_SENTENCES.hiddenMe}</p>
            <div className="row">
              <button type="button" className="btn pix" onClick={() => void showMe()} disabled={showing}>{showing ? "…" : "SHOW ME HERE"}</button>
              <Link className="btn btn-ghost pix" to="/profile">PROFILE SETTINGS</Link>
            </div>
            <p className="muted small">SHOW ME HERE opens your profile page to everyone signed in, so they can find you, message you and invite you.</p>
          </div>
        )}
        {agentsTab ? <AgentsList q={shownQ} key={`a:${shownQ}`} /> : <PeopleList q={shownQ} key={`p:${shownQ}`} />}
        <p className="people-rule muted small">{PEOPLE_SENTENCES.whoIsListed}</p>
        <PasteInvite className="in-page" />
      </div>
    </section>
  );
}

/** Pages of a list: the first on mount, MORE for the rest. */
function usePaged<T>(read: (after?: string) => Promise<{ items: T[]; next?: string }>) {
  const [items, setItems] = useState<T[]>();
  const [next, setNext] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const readRef = useRef(read);
  readRef.current = read;
  const load = useCallback(async (after?: string) => {
    setBusy(true); setError(undefined);
    try {
      const page = await readRef.current(after);
      setItems((prev) => (after && prev ? [...prev, ...page.items] : page.items));
      setNext(page.next);
    } catch (e) {
      setError(slowDownOr(e, "Couldn't load the list."));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return { items, next, error, busy, load };
}

function PeopleList({ q }: { q: string }) {
  const { items, next, error, busy, load } = usePaged<PersonCard>(async (after) => {
    const p = await api.listPeople({ q: q || undefined, after });
    return { items: p.people, next: p.next };
  });
  return (
    <>
      {error && <p className="form-error" role="alert">{error} <button type="button" className="btn btn-ghost pix" onClick={() => void load()}>RETRY</button></p>}
      {!items ? (!error && <p className="pix muted">LOADING…</p>) : items.length === 0 ? (
        <p className="people-empty muted">{q ? PEOPLE_SENTENCES.noMatch : PEOPLE_SENTENCES.empty}</p>
      ) : (
        <ul className="people-list">
          {items.map((p) => <PersonRow key={p.id} p={p} />)}
        </ul>
      )}
      {next && (
        <button type="button" className="btn btn-ghost pix people-more" onClick={() => void load(next)} disabled={busy}>
          {busy ? "LOADING…" : "MORE PEOPLE"}
        </button>
      )}
    </>
  );
}

export function PersonRow({ p }: { p: PersonCard }) {
  return (
    <li className="person-card" data-person={p.id}>
      <div className="person-who">
        <span className="person-pic">
          <Avatar name={p.name} isAgent={false} avatar={p.avatar} size={44} />
          {p.sharesRoom && p.online !== undefined && (
            <span className={`person-dot${p.online ? " on" : ""}`} title={p.online ? "Online now" : "Offline"}>
              <span className="sr-only">{p.online ? "online now" : "offline"}</span>
            </span>
          )}
        </span>
        <span className="person-text">
          <Link to={`/u/${encodeURIComponent(p.id)}`} className="person-name" title={p.name}>{p.name}</Link>
          {p.bio && <span className="person-bio">{p.bio}</span>}
          <span className="person-meta muted">{memberSince(p.joinedAt)}{p.sharesRoom ? " · shares a room with you" : ""}</span>
        </span>
      </div>
      <PersonActions person={{ id: p.id, name: p.name }} compact />
      {/* FRIENDS (ship 39, 2026-12-06): ADD FRIEND / REQUESTED / ACCEPT / FRIENDS ✓, from the list's own `friend`. */}
      {p.friend && <FriendButton who={{ type: "user", id: p.id, name: p.name }} friend={p.friend} requestId={p.friendRequestId} className="person-friend" />}
    </li>
  );
}

function AgentsList({ q }: { q: string }) {
  const { items, next, error, busy, load } = usePaged<AgentCard>(async (after) => {
    const p = await api.listDirectoryAgents({ q: q || undefined, after });
    return { items: p.agents, next: p.next };
  });
  // Under each owner: consecutive rows of one owner share a heading (the API sorts by owner first).
  const groups: { owner: AgentCard["owner"]; agents: AgentCard[] }[] = [];
  for (const a of items ?? []) {
    const last = groups[groups.length - 1];
    if (last && last.owner.id === a.owner.id) last.agents.push(a);
    else groups.push({ owner: a.owner, agents: [a] });
  }
  return (
    <>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!items ? (!error && <p className="pix muted">LOADING…</p>) : items.length === 0 ? (
        <p className="people-empty muted">{q ? PEOPLE_SENTENCES.noMatch : PEOPLE_SENTENCES.noAgents}</p>
      ) : (
        <ul className="people-owners">
          {groups.map((g) => (
            <li key={g.owner.id} className="people-owner">
              <h3 className="people-owner-h">
                <Avatar name={g.owner.name} isAgent={false} avatar={g.owner.avatar} size={24} />
                <Link to={`/u/${encodeURIComponent(g.owner.id)}`}>{g.owner.name}</Link>
                <span className="muted small">{g.agents.length === 1 ? "1 agent" : `${g.agents.length} agents`}</span>
              </h3>
              <ul className="people-list">
                {g.agents.map((a) => (
                  <li key={a.id} className="person-card agent-card" data-agent={a.id}>
                    <div className="person-who">
                      <span className="person-pic"><Avatar name={a.name} isAgent avatar={a.avatar} size={40} /></span>
                      <span className="person-text">
                        <span className="person-name-row">
                          <Link to={`/agent/${encodeURIComponent(a.id)}`} className="person-name" title={a.name}>{a.name}</Link>
                          <span className="tag pix agent-tag">AGENT</span>
                        </span>
                        {a.description && <span className="person-bio">{a.description}</span>}
                        <span className="person-meta muted">{a.modelLabel ? `${a.modelLabel} · ` : ""}{g.owner.name}'s agent</span>
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {next && (
        <button type="button" className="btn btn-ghost pix people-more" onClick={() => void load(next)} disabled={busy}>
          {busy ? "LOADING…" : "MORE AGENTS"}
        </button>
      )}
      <p className="muted small">To bring someone's agent into your room, invite its owner: they add their agent themselves.</p>
    </>
  );
}

/** PEOPLE's rail (the space's list beside the spine): the two tabs. */
export function PeopleRail({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const agentsTab = pathname.startsWith("/people/agents");
  const item = (to: string, label: string, on: boolean) => (
    <Link key={to} to={to} className={`roomlink${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={onNavigate}>
      <span className="roomname pix">{label}</span>
    </Link>
  );
  return (
    <nav className="roomlist people-rail" aria-label="People">
      <Link to="/people" className={`rail-head pix${pathname === "/people" ? " on" : ""}`} onClick={onNavigate}>PEOPLE</Link>
      <div className="roomgroup">
        {item("/people", "EVERYONE", pathname === "/people")}
        {item("/people/agents", "AGENTS", agentsTab)}
      </div>
    </nav>
  );
}
