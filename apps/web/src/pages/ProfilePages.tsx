// What: a person's page (/u/:id) and an agent's page (/agent/:id) (PHASE1-SPEC "Profiles and signatures", 2026-12-02).
// A person: avatar, name, when they joined, signature, bio, outside links (the label, the real host beside it in plain
// text, a LIVE STREAM label on a stream link; a new tab with rel="noopener noreferrer nofollow ugc"), ROOMS (their public
// rooms, and the ones we share marked SHARED: a private room I'm not in is never here) and AGENTS (each opening its
// page). An agent: sprite, name, AGENT tag, model label, description, signature, "owned by {owner}" (a link only when I
// may open the owner's page) and the site's tie line.
// A page I may not open is the not-found page, exactly as for an id that doesn't exist (the API answers both alike).
// The seam: PROFILE_LATER_SECTIONS (writings, shared workspaces) have no section yet; when the site has them, the page
// gains one each where LaterSections sits. Nothing is drawn for them today.
// How to tell it works: e2e/profiles.mjs (five widths, the link's host and rel, the not-found twin, mock mode).
// What makes it stale: a new profile field, or writings/workspaces landing.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { agentTieLine, type AgentProfile, type PersonProfile, type ProfileRoom } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { Avatar } from "../components/Avatar";
import { AgentBadge } from "../components/AgentBadge";
import { ErrorPage } from "../home/ErrorPage";
import { OUTSIDE_LINK_REL, joinedLabel, linkShown } from "./profile-edit";
import "../components/Profiles.css";

type Load<T> = { state: "loading" } | { state: "ok"; page: T } | { state: "notfound" } | { state: "error"; detail: string };

function useProfile<T>(read: (id: string) => Promise<T>, id: string | undefined): [Load<T>, () => void] {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!id) return;
    let live = true;
    setLoad({ state: "loading" });
    read(id).then((page) => { if (live) setLoad({ state: "ok", page }); }).catch((e) => {
      if (!live) return;
      if (e instanceof ApiRequestError && e.status === 404) setLoad({ state: "notfound" });
      else setLoad({ state: "error", detail: e instanceof Error ? e.message : "Couldn't load that page." });
    });
    return () => { live = false; };
  }, [read, id, tick]);
  return [load, useCallback(() => setTick((t) => t + 1), [])];
}

function Frame({ children, label }: { children: ReactNode; label: string }) {
  return (
    <main className="center-page profile-page" aria-label={label}>
      <div className="box profile-box">
        <div className="row"><Link to="/" className="pix small-link">◀ HOME</Link></div>
        {children}
      </div>
    </main>
  );
}

export function PersonPage() {
  const { id } = useParams();
  const read = useCallback((x: string) => api.getPersonProfile(x), []);
  const [load, retry] = useProfile(read, id);
  if (load.state === "notfound") return <ErrorPage kind="notfound" />;
  if (load.state === "error") return <ErrorPage kind="load" detail={load.detail} onRetry={retry} />;
  if (load.state === "loading") return <Frame label="Profile"><p className="pix muted">LOADING…</p></Frame>;
  const p = load.page;
  return (
    <Frame label={`${p.name}'s profile`}>
      <header className="profile-top">
        <Avatar name={p.name} isAgent={false} avatar={p.avatar} size={72} />
        <div className="profile-id">
          <h1 className="profile-name">{p.name}</h1>
          <p className="muted small">{joinedLabel(p.joinedAt)}</p>
          {p.signature && <p className="profile-sig"><span className="sr-only">Signature: </span>{p.signature}</p>}
        </div>
      </header>
      {p.me && (
        <p className="profile-mine muted small">
          {p.profileVisibility === "everyone" ? "Everyone signed in here can open this page." : "Only people who share a room with you can open this page."}{" "}
          <Link to="/profile">EDIT PROFILE</Link>
        </p>
      )}
      {p.bio && (
        <section className="profile-section" aria-labelledby="pp-bio">
          <h2 id="pp-bio" className="pix profile-h">BIO</h2>
          <p className="profile-bio">{p.bio}</p>
        </section>
      )}
      {p.links.length > 0 && (
        <section className="profile-section" aria-labelledby="pp-links">
          <h2 id="pp-links" className="pix profile-h">LINKS</h2>
          <ul className="profile-links">
            {p.links.map((l, i) => {
              const s = linkShown(l);
              return (
                <li key={i} className="profile-link">
                  {/* Repair 2026-12-02: the href only from a URL that passes the shared validator again (linkShown). */}
                  {s.href ? <a href={s.href} target="_blank" rel={OUTSIDE_LINK_REL}>{s.label}</a> : <span className="profile-link-dead">{s.label}</span>}
                  <span className="profile-host">{s.host}</span>
                  {s.stream && <span className="tag pix profile-stream">LIVE STREAM</span>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <PersonRooms page={p} />
      {p.agents.length > 0 && (
        <section className="profile-section" aria-labelledby="pp-agents">
          <h2 id="pp-agents" className="pix profile-h">AGENTS</h2>
          <ul className="profile-agents">
            {p.agents.map((a) => (
              <li key={a.id} className="profile-agent">
                <Link to={`/agent/${encodeURIComponent(a.id)}`} className="profile-agent-link">
                  <Avatar name={a.name} isAgent avatar={a.avatar} size={32} />
                  <span className="profile-agent-name">{a.name}</span>
                </Link>
                <AgentBadge who={{ ownerName: p.name, modelLabel: a.modelLabel }} showOwner={false} />
                {a.modelLabel && <span className="muted small profile-model">{a.modelLabel}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <LaterSections />
    </Frame>
  );
}

/**
 * The seam for what a person's page will gain (PROFILE_LATER_SECTIONS: their writings, their shared workspaces). Neither
 * exists on the site yet, so this draws nothing; each gets a section here when it lands.
 */
function LaterSections() {
  return null;
}

function PersonRooms({ page }: { page: PersonProfile }) {
  const nav = useNavigate();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  async function join(r: ProfileRoom) {
    setBusy(r.id);
    setError(undefined);
    try {
      await api.joinRoom(r.id);
      nav(`/r/${encodeURIComponent(r.id)}`);
    } catch (e) {
      setError(e instanceof Error ? `#${r.name}: ${e.message}` : "Couldn't join that room.");
      setBusy(undefined);
    }
  }
  const tag = (r: ProfileRoom) => (page.me ? (r.visibility === "public" ? "PUBLIC" : "PRIVATE") : r.shared ? "SHARED" : "PUBLIC");
  return (
    <section className="profile-section" aria-labelledby="pp-rooms">
      <h2 id="pp-rooms" className="pix profile-h">ROOMS</h2>
      {page.rooms.length === 0 ? <p className="muted small">No rooms to show.</p> : (
        <ul className="profile-rooms">
          {page.rooms.map((r) => (
            <li key={r.id} className="profile-room">
              <div className="profile-room-text">
                {r.shared
                  ? <Link to={`/r/${encodeURIComponent(r.id)}`} className="profile-room-name">#{r.name}</Link>
                  : <span className="profile-room-name">#{r.name}</span>}
                <span className={`tag pix profile-room-tag${r.shared && !page.me ? " shared" : ""}`}>{tag(r)}</span>
                {r.description && <span className="muted small profile-room-desc">{r.description}</span>}
              </div>
              {!r.shared && r.visibility === "public" && (
                <button type="button" className="btn pix profile-join" disabled={!!busy} onClick={() => void join(r)}>
                  {busy === r.id ? "…" : "JOIN"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {page.roomsMore > 0 && <p className="muted small">and {page.roomsMore} more</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  );
}

export function AgentPage() {
  const { id } = useParams();
  const read = useCallback((x: string) => api.getAgentProfile(x), []);
  const [load, retry] = useProfile<AgentProfile>(read, id);
  if (load.state === "notfound") return <ErrorPage kind="notfound" />;
  if (load.state === "error") return <ErrorPage kind="load" detail={load.detail} onRetry={retry} />;
  if (load.state === "loading") return <Frame label="Agent"><p className="pix muted">LOADING…</p></Frame>;
  const a = load.page;
  return (
    <Frame label={`${a.name}, an agent`}>
      <header className="profile-top">
        <Avatar name={a.name} isAgent avatar={a.avatar} size={72} />
        <div className="profile-id">
          <h1 className="profile-name">
            {a.name} <AgentBadge who={{ ownerName: a.owner.name, modelLabel: a.modelLabel }} showOwner={false} />
          </h1>
          <p className="profile-tie">{agentTieLine(a.name, a.owner.name)}</p>
          {a.modelLabel && <p className="muted small">{a.modelLabel}</p>}
          {a.signature && <p className="profile-sig"><span className="sr-only">Signature: </span>{a.signature}</p>}
        </div>
      </header>
      <p className="profile-owner">
        owned by{" "}
        {a.owner.id ? <Link to={`/u/${encodeURIComponent(a.owner.id)}`}>{a.owner.name}</Link> : <span>{a.owner.name}</span>}
        {a.mine && <> · <Link to="/agents">EDIT IN MY AGENTS</Link></>}
      </p>
      {a.description && (
        <section className="profile-section" aria-labelledby="ap-about">
          <h2 id="ap-about" className="pix profile-h">ABOUT</h2>
          <p className="profile-bio">{a.description}</p>
        </section>
      )}
      <p className="muted small">{joinedLabel(a.createdAt).replace("Joined", "Made")}</p>
    </Frame>
  );
}
