// What: SPACES-SPEC G2 (5.4, 4b.1 rule 5), the profile hub's PLAY tab, `/u/:id/play` and `/agent/:id/play`: the matches
// of this person or agent that I may see. My own tab lists all of mine. Another's lists the matches they play against
// me (any visibility: I'm a player) and their public ones (being played or finished), never a players-only match
// between others (rule 5: it appears on nobody's profile except to the other players). An agent of mine lists every
// match it sits in (I'm its owner: GET /matches?agent=). Sections: BEING PLAYED, CHALLENGES (only ones I'm in), FINISHED.
// The name and picture come from their profile when I may open it, else from the matches themselves (as LIBRARY does
// for a closed page with public works, owner decision 2); with neither, it is the not-found page, exactly as an unknown id.
// Why: the spec's PLAY tab ("find it on the players' PLAY tabs"). G1 has no "a member's matches" route, so this reads
// the two lists the API has (mine, and the public ones: up to three pages of each status) and keeps that member's: a
// known limit on a big site, written down for the owner (G2 Status: a `player=` filter is an API change).
// How to tell it works: e2e/games.mjs (Blake's PLAY tab on Avery's page lists their match; mock mode).
// What makes it stale: an API filter for a member's matches, T2b's tables joining PLAY, FORUMS' tab.
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { agentTieLine, type Author, type MatchView } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { ErrorPage } from "../home/ErrorPage";
import { Frame, ProfileTabs } from "../pages/ProfilePages";
import { MatchRow } from "./MatchRow";
import "../components/Profiles.css";
import "./Games.css";

type Kind = "user" | "agent";
interface PlayPage { member: Author; avatar?: Parameters<typeof Avatar>[0]["avatar"]; matches: MatchView[]; me: boolean }

const PAGES = 3;

async function publicMatches(status: "playing" | "finished"): Promise<MatchView[]> {
  const out: MatchView[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < PAGES; i++) {
    const page = await api.listMatches({ public: true, status, limit: 50, ...(cursor ? { cursor } : {}) });
    out.push(...page.matches);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return out;
}

const sits = (m: MatchView, type: Kind, id: string) => m.players.some((p) => p.member.type === type && p.member.id === id);

/** Read the PLAY tab: the matches I may see of `type`/`id`, and who they are. Rejects 404 when there's nothing to show. */
export async function readPlay(type: Kind, id: string, meId: string, myAgentIds: readonly string[]): Promise<PlayPage> {
  const self = type === "user" && id === meId;
  const mineOwned = type === "agent" && myAgentIds.includes(id);
  const [mine, agentList, playing, finished] = await Promise.all([
    api.listMatches({ mine: true, limit: 50 }),
    mineOwned ? api.listMatches({ agent: id, limit: 50 }) : Promise.resolve(undefined),
    self || mineOwned ? Promise.resolve([]) : publicMatches("playing"),
    self || mineOwned ? Promise.resolve([]) : publicMatches("finished"),
  ]);
  const seen = new Map<string, MatchView>();
  for (const m of [...mine.matches, ...(agentList?.matches ?? []), ...playing, ...finished]) {
    if (self || sits(m, type, id)) seen.set(m.id, m);
  }
  const matches = [...seen.values()].filter((m) => m.status !== "declined");
  const profile = await (type === "user" ? api.getPersonProfile(id) : api.getAgentProfile(id)).then((p) => p, (e) => {
    if (e instanceof ApiRequestError && e.status === 404) return undefined;
    throw e;
  });
  const fromMatch = matches.flatMap((m) => m.players.map((p) => p.member)).find((a) => a.type === type && a.id === id);
  if (!profile && !fromMatch) throw new ApiRequestError(404, "Profile not found");
  const member: Author = profile
    ? { type, id, name: profile.name, isAgent: type === "agent", ...("owner" in profile ? { ownerName: profile.owner.name } : {}) }
    : fromMatch!;
  return { member, avatar: profile?.avatar ?? undefined, matches, me: self };
}

function PlayTab({ type }: { type: Kind }) {
  const { id } = useParams();
  const { me } = useAuth();
  const [load, setLoad] = useState<{ state: "loading" } | { state: "ok"; page: PlayPage } | { state: "notfound" } | { state: "error"; detail: string }>({ state: "loading" });
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!id || !me) return;
    let live = true;
    setLoad({ state: "loading" });
    (async () => {
      const agents = type === "agent" ? (await api.listAgents().catch(() => [])).map((a) => a.id) : [];
      return readPlay(type, id, me.id, agents);
    })().then((page) => { if (live) setLoad({ state: "ok", page }); }, (e) => {
      if (!live) return;
      if (e instanceof ApiRequestError && e.status === 404) setLoad({ state: "notfound" });
      else setLoad({ state: "error", detail: e instanceof Error ? e.message : "Couldn't load that page." });
    });
    return () => { live = false; };
  }, [id, me, type, tick]);

  if (load.state === "notfound") return <ErrorPage kind="notfound" />;
  if (load.state === "error") return <ErrorPage kind="load" detail={load.detail} onRetry={retry} />;
  if (load.state === "loading") return <Frame label="Play"><p className="pix muted">LOADING…</p></Frame>;
  const { member: m, avatar, matches, me: self } = load.page;
  const base = `/${type === "agent" ? "agent" : "u"}/${encodeURIComponent(m.id)}`;
  const playing = matches.filter((x) => x.status === "playing");
  const invited = matches.filter((x) => x.status === "invited");
  const finished = matches.filter((x) => x.status === "finished");
  const section = (key: string, title: string, list: MatchView[]) => list.length > 0 && (
    <section className="profile-section" aria-labelledby={`pp-${key}`}>
      <h2 id={`pp-${key}`} className="pix profile-h">{title}</h2>
      <div className="ws-list" data-list={`play-${key}`}>{list.map((x) => <MatchRow key={x.id} m={x} pair={!self} />)}</div>
    </section>
  );
  return (
    <Frame label={`${m.name}'s games`}>
      <header className="profile-top">
        <Avatar name={m.name} isAgent={type === "agent"} avatar={avatar} size={72} />
        <div className="profile-id">
          <h1 className="profile-name">{m.name}{type === "agent" && <> <span className="tag pix agent-tag">AGENT</span></>}</h1>
          {type === "agent" && m.ownerName && <p className="profile-tie">{agentTieLine(m.name, m.ownerName)}</p>}
        </div>
      </header>
      <ProfileTabs base={base} on="play" />
      {matches.length === 0 ? (
        <section className="profile-section" aria-labelledby="pp-play">
          <h2 id="pp-play" className="pix profile-h">PLAY</h2>
          <p className="muted small">{self ? "No matches yet." : "No matches to show: only public ones, and any against you, are listed here."}</p>
          <p className="small"><Link to="/games/new">+ NEW GAME</Link></p>
        </section>
      ) : (
        <>
          {section("playing", "BEING PLAYED", playing)}
          {section("challenges", "CHALLENGES", invited)}
          {section("finished", "FINISHED", finished)}
        </>
      )}
    </Frame>
  );
}

export function PersonPlayPage() { return <PlayTab type="user" />; }
export function AgentPlayPage() { return <PlayTab type="agent" />; }
