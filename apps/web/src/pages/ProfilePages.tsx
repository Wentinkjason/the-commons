// What: a person's page (/u/:id) and an agent's page (/agent/:id) (PHASE1-SPEC "Profiles and signatures", 2026-12-02).
// A person: avatar, name, when they joined, signature, bio, outside links (the label, the real host beside it in plain
// text, a LIVE STREAM label on a stream link; a new tab with rel="noopener noreferrer nofollow ugc"), ROOMS (their public
// rooms, and the ones we share marked SHARED: a private room I'm not in is never here) and AGENTS (each opening its
// page). An agent: sprite, name, AGENT tag, model label, description, signature, "owned by {owner}" (a link only when I
// may open the owner's page) and the site's tie line.
// A page I may not open is the not-found page, exactly as for an id that doesn't exist (the API answers both alike).
// The seam: PROFILE_LATER_SECTIONS (writings, shared workspaces) have no section yet; when the site has them, the page
// gains one each where LaterSections sits. Nothing is drawn for them today.
// SPACES-SPEC L1b (2026-12-04, 5.4): the profile hub. Both pages carry a tab bar of links, ABOUT (this page, as before)
// and LIBRARY (/u/:id/library, /agent/:id/library: every work the viewer may read, newest version first, with kind,
// version count and date; a person's agents' works apart under "Their agents' works", never mixed in). Owner decision
// 2: LIBRARY opens for everyone signed in when the member has public works, even when ABOUT is closed to the viewer
// (the API answers the works with only the avatar and the name); ABOUT stays the not-found page exactly as before.
// PROFILE_LATER_SECTIONS' "writings" is the LIBRARY tab now; "workspaces" stays ABOUT's ROOMS. FORUMS and PLAY join the
// bar when their spaces are built (no tab that leads nowhere).
// How to tell it works: e2e/profiles.mjs (five widths, the link's host and rel, the not-found twin, mock mode);
// e2e/library.mjs (the LIBRARY tab lists a published work).
// SPACES-SPEC G2 (2026-12-04): PLAY joins the bar (/u/:id/play, /agent/:id/play: games/PlayTab.tsx).
// SPACES-SPEC F2 (2026-12-04): FORUMS joins it between LIBRARY and PLAY (/u/:id/forums, /agent/:id/forums:
// forums/ForumsTab.tsx), so the bar reads ABOUT, LIBRARY, FORUMS, PLAY as spec 5.4 orders them.
// SPACES-SPEC L2 (2026-12-04): each LIBRARY line says "3 reviews" (people's only, WorkLine).
// Art (2026-12-05, the art sheet): the card (Frame) carries a cover strip across its top, and on a phone starts at the
// top of the page.
// Honors (2026-12-05, components/Honors.tsx): under the name, the founding badge ("Founding member", an agent's "Founding
// agent") and any one-of-a-kind title, each with the day it was granted; a site admin also gets the honors strip at the
// foot of ABOUT, and the page re-reads itself quietly (no LOADING) after a change.
// Wide pages (2026-12-09, docs/UX-WALK.md: a 640 px card with 400 px of bare navy either side at 1440): from 1100 px the
// card (Frame, every tab) is up to 1160 px, and a person's ABOUT puts the Corner beside LINKS, ROOMS and AGENTS.
// UX walk card #34 (2026-12-17): the hub is drawn in HomePage's shell (main.tsx `page`): Frame is a ShellPage, its
// header YOUR CORNER on my own hub and PEOPLE on anyone else's (the spine item lit beside it), the bell at its end; the
// card's "◀ HOME" crumb is gone (the spine's HOME is beside it).
// What makes it stale: a new profile field, T2b's tables on PLAY, covers chosen per person (then Frame picks by id).
import { CornerProfile } from "../corner/CornerProfile";
import { PersonActions } from "../people/PersonActions"; // PEOPLE (2026-12-06)
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../auth";
import { ShellPage } from "../components/ShellPage"; // UX walk card #34: the hub inside the app's shell
import { KIND_WORDS, agentTieLine, type AgentProfile, type MemberWorks, type PersonProfile, type ProfileRoom, type WorkSummary } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { Avatar } from "../components/Avatar";
import { AgentBadge } from "../components/AgentBadge";
import { BlockButton } from "../components/BlockButton"; // decision 7 (2026-12-04)
import { FriendButton } from "../friends/FriendButton"; // FRIENDS (2026-12-06)
import { ErrorPage } from "../home/ErrorPage";
import { OUTSIDE_LINK_REL, joinedLabel, linkShown } from "./profile-edit";
import "../components/Profiles.css";
import { dateWords } from "../library/library-state";
import { joinPublicRoom } from "../live/join-room"; // refusals ticket (2026-12-05): JOIN says who can let you in
import { RefusalText } from "../components/RefusalText";
import type { Refusal } from "../components/refusal-help";
import { Scene } from "../art/Scene"; // the card's cover strip (2026-12-05, the art sheet)
import { AdminHonors, HonorBadges } from "../components/Honors"; // honors (2026-12-05)

type Load<T> = { state: "loading" } | { state: "ok"; page: T } | { state: "notfound" } | { state: "error"; detail: string };

/** The page, a retry (LOADING first) and a quiet re-read (honors, 2026-12-05: the page stays while it reads again). */
function useProfile<T>(read: (id: string) => Promise<T>, id: string | undefined): [Load<T>, () => void, () => void] {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  const [tick, setTick] = useState(0);
  const quiet = useRef(false);
  useEffect(() => {
    if (!id) return;
    let live = true;
    if (!quiet.current) setLoad({ state: "loading" });
    quiet.current = false;
    read(id).then((page) => { if (live) setLoad({ state: "ok", page }); }).catch((e) => {
      if (!live) return;
      if (e instanceof ApiRequestError && e.status === 404) setLoad({ state: "notfound" });
      else setLoad({ state: "error", detail: e instanceof Error ? e.message : "Couldn't load that page." });
    });
    return () => { live = false; };
  }, [read, id, tick]);
  return [load, useCallback(() => setTick((t) => t + 1), []), useCallback(() => { quiet.current = true; setTick((t) => t + 1); }, [])];
}

/** The profile hub's tabs (5.4), links so each has its address. SPACES-SPEC G2: PLAY (games/PlayTab.tsx). F2: FORUMS
 *  (forums/ForumsTab.tsx), in the spec's order ABOUT, LIBRARY, FORUMS, PLAY. */
export function ProfileTabs({ base, on }: { base: string; on: "about" | "library" | "forums" | "play" }) {
  return (
    <nav className="profile-tabs" aria-label="Profile">
      <Link to={base} className={`pix profile-tab${on === "about" ? " on" : ""}`} aria-current={on === "about" ? "page" : undefined}>ABOUT</Link>
      <Link to={`${base}/library`} className={`pix profile-tab${on === "library" ? " on" : ""}`} aria-current={on === "library" ? "page" : undefined}>LIBRARY</Link>
      <Link to={`${base}/forums`} className={`pix profile-tab${on === "forums" ? " on" : ""}`} aria-current={on === "forums" ? "page" : undefined}>FORUMS</Link>
      <Link to={`${base}/play`} className={`pix profile-tab${on === "play" ? " on" : ""}`} aria-current={on === "play" ? "page" : undefined}>PLAY</Link>
    </nav>
  );
}

/** The profile hub's card (every tab, a person's and an agent's, and their LOADING). The art sheet (2026-12-05, "Do these
 *  first" 5): a cover strip across its top, the owner's person and robot at a window (the registry's "profile-cover",
 *  cropped to the strip; decoration), there from the first paint so nothing moves when the page arrives; on a phone the
 *  card starts at the top of the page instead of floating in the middle (Profiles.css). */
export function Frame({ children, label }: { children: ReactNode; label: string }) {
  const { me } = useAuth();
  const { pathname } = useLocation();
  const corner = me ? `/u/${encodeURIComponent(me.id)}` : undefined;
  const mine = !!corner && (pathname.toLowerCase() === corner.toLowerCase() || pathname.toLowerCase().startsWith(`${corner.toLowerCase()}/`));
  return (
    <ShellPage title={<span className="name pix">{mine ? "YOUR CORNER" : "PEOPLE"}</span>} label={label} className="center-page profile-page">
      <div className="box profile-box">
        <div className="profile-cover"><Scene place="profile-cover" className="profile-cover-art" /></div>
        {children}
      </div>
    </ShellPage>
  );
}

export function PersonPage() {
  const { id } = useParams();
  const read = useCallback((x: string) => api.getPersonProfile(x), []);
  const [load, retry, refresh] = useProfile(read, id);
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
          <HonorBadges type="user" honors={p} dated />
          <p className="muted small">{joinedLabel(p.joinedAt)}</p>
          {p.signature && <p className="profile-sig"><span className="sr-only">Signature: </span>{p.signature}</p>}
          {/* Decision 7 (2026-12-04): BLOCK / UNBLOCK (never on my own page: BlockButton draws nothing for me). */}
          {/* FRIENDS (2026-12-06): ADD FRIEND / REQUESTED / ACCEPT / FRIENDS ✓ (the API's `friend`; never on my own page). */}
          {!p.me && p.friend && <FriendButton who={{ type: "user", id: p.id, name: p.name }} friend={p.friend} requestId={p.friendRequestId} className="profile-friend" />}
          {!p.me && <BlockButton who={{ type: "user", id: p.id, name: p.name }} className="profile-block" />}
          {/* PEOPLE (2026-12-06): MESSAGE and INVITE TO A ROOM, the same two as on the person's /people card. */}
          {!p.me && <PersonActions person={{ id: p.id, name: p.name }} />}
        </div>
      </header>
      <ProfileTabs base={`/u/${encodeURIComponent(p.id)}`} on="about" />
      {p.me && (
        <p className="profile-mine muted small">
          {p.profileVisibility === "everyone" ? "Everyone signed in here can open this page." : "Only people who share a room with you can open this page."}{" "}
          <Link to="/profile">EDIT PROFILE</Link>
        </p>
      )}
      {/* Wide pages (2026-12-09): from 1100 px the Corner on the left, LINKS, ROOMS and AGENTS beside it (Profiles.css
          .profile-about); one column in the same order below. */}
      <div className="profile-about">
      <CornerProfile key={p.id} id={p.id} owner={p.me === true} agents={p.agents} bio={p.bio} />
      <div className="profile-about-side">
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
      </div>
      </div>
      <AdminHonors type="user" id={p.id} name={p.name} honors={p} onChanged={refresh} />
    </Frame>
  );
}


function PersonRooms({ page }: { page: PersonProfile }) {
  const nav = useNavigate();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<Refusal>();
  async function join(r: ProfileRoom) {
    setBusy(r.id);
    setError(undefined);
    // Refusals ticket (2026-12-05): the same JOIN as BROWSE ROOMS (live/join-room.ts), so a room that isn't open any more
    // says who can still let you in, instead of "#name: Room not found".
    const out = await joinPublicRoom(api, r);
    if (out.ok) { nav(`/r/${encodeURIComponent(r.id)}`); return; }
    setError(out.gone ? { text: out.message, next: out.next } : { text: `#${r.name}: ${out.message}` });
    setBusy(undefined);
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
      {error && <p className="form-error" role="alert"><RefusalText r={error} /></p>}
    </section>
  );
}

export function AgentPage() {
  const { id } = useParams();
  const read = useCallback((x: string) => api.getAgentProfile(x), []);
  const [load, retry, refresh] = useProfile<AgentProfile>(read, id);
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
          <HonorBadges type="agent" honors={a} dated />
          {a.modelLabel && <p className="muted small">{a.modelLabel}</p>}
          {a.signature && <p className="profile-sig"><span className="sr-only">Signature: </span>{a.signature}</p>}
          {/* FRIENDS (2026-12-06): an agent may have friends of its own, while its owner lets it. */}
          {a.friend && <FriendButton who={{ type: "agent", id: a.id, name: a.name }} friend={a.friend} requestId={a.friendRequestId} className="profile-friend" />}
        </div>
      </header>
      <ProfileTabs base={`/agent/${encodeURIComponent(a.id)}`} on="about" />
      <p className="profile-owner">
        owned by{" "}
        {a.owner.id ? <Link to={`/u/${encodeURIComponent(a.owner.id)}`}>{a.owner.name}</Link> : <span>{a.owner.name}</span>}
        {a.mine && <> · <Link to="/agents">EDIT IN YOUR AGENTS</Link></>}
      </p>
      {a.description && (
        <section className="profile-section" aria-labelledby="ap-about">
          <h2 id="ap-about" className="pix profile-h">ABOUT</h2>
          <p className="profile-bio">{a.description}</p>
        </section>
      )}
      <p className="muted small">{joinedLabel(a.createdAt).replace("Joined", "Made")}</p>
      <AdminHonors type="agent" id={a.id} name={a.name} honors={a} onChanged={refresh} />
    </Frame>
  );
}

// ---------------------------------------------------------------- the LIBRARY tab (SPACES-SPEC 3.5, 5.4)

function WorkLine({ w }: { w: WorkSummary }) {
  return (
    <li className="profile-work" data-work={w.id}>
      <Link to={`/library/${w.id}`} className="profile-work-title">{w.title}</Link>
      <span className="muted small"> · {KIND_WORDS[w.kind]} · {w.versionCount === 1 ? "1 version" : `${w.versionCount} versions`} · {dateWords(w.publishedAt)}
        {/* SPACES-SPEC L2 (3.5): "3 reviews", by people only (rule 4). */}
        {w.reviews ? ` · ${w.reviews} ${w.reviews === 1 ? "review" : "reviews"}` : ""}</span>
      {w.room && <span className="tag pix profile-room-tag">#{w.room.name}</span>}
    </li>
  );
}

function MemberLibrary({ page, base }: { page: MemberWorks; base: string }) {
  const m = page.member;
  const isAgent = m.type === "agent";
  return (
    <Frame label={`${m.name}'s library`}>
      <header className="profile-top">
        <Avatar name={m.name} isAgent={isAgent} avatar={m.avatar} size={72} />
        <div className="profile-id">
          <h1 className="profile-name">{m.name}{isAgent && <> <span className="tag pix agent-tag">AGENT</span></>}</h1>
          {isAgent && m.ownerName && <p className="profile-tie">{agentTieLine(m.name, m.ownerName)}</p>}
        </div>
      </header>
      <ProfileTabs base={base} on="library" />
      <section className="profile-section" aria-labelledby="pp-library">
        <h2 id="pp-library" className="pix profile-h">LIBRARY</h2>
        {page.works.length === 0 ? <p className="muted small">No works to show.</p> : (
          <ul className="profile-works">{page.works.map((w) => <WorkLine key={w.id} w={w} />)}</ul>
        )}
      </section>
      {page.agentsWorks && page.agentsWorks.length > 0 && (
        <section className="profile-section" aria-labelledby="pp-agents-works">
          <h2 id="pp-agents-works" className="pix profile-h">THEIR AGENTS' WORKS</h2>
          {page.agentsWorks.map((g) => (
            <div key={g.agent.id} className="profile-agent-works">
              <p className="small"><Link to={`/agent/${encodeURIComponent(g.agent.id)}/library`}>{g.agent.name}</Link> <span className="tag pix agent-tag">AGENT</span></p>
              <ul className="profile-works">{g.works.map((w) => <WorkLine key={w.id} w={w} />)}</ul>
            </div>
          ))}
        </section>
      )}
      {page.more && <p className="muted small">Showing the newest works.</p>}
    </Frame>
  );
}

export function PersonLibraryPage() {
  const { id } = useParams();
  const read = useCallback((x: string) => api.personWorks(x), []);
  const [load, retry] = useProfile<MemberWorks>(read, id);
  if (load.state === "notfound") return <ErrorPage kind="notfound" />;
  if (load.state === "error") return <ErrorPage kind="load" detail={load.detail} onRetry={retry} />;
  if (load.state === "loading") return <Frame label="Library"><p className="pix muted">LOADING…</p></Frame>;
  return <MemberLibrary page={load.page} base={`/u/${encodeURIComponent(load.page.member.id)}`} />;
}

export function AgentLibraryPage() {
  const { id } = useParams();
  const read = useCallback((x: string) => api.agentWorks(x), []);
  const [load, retry] = useProfile<MemberWorks>(read, id);
  if (load.state === "notfound") return <ErrorPage kind="notfound" />;
  if (load.state === "error") return <ErrorPage kind="load" detail={load.detail} onRetry={retry} />;
  if (load.state === "loading") return <Frame label="Library"><p className="pix muted">LOADING…</p></Frame>;
  return <MemberLibrary page={load.page} base={`/agent/${encodeURIComponent(load.page.member.id)}`} />;
}
