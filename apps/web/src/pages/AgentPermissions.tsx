// What: YOUR AGENTS' PERMISSIONS view for one agent (Beta card #31, 2026-12-08; Jason TG 37961/37980/37983/37985), opened
// from its card on /agents. It reads GET /agents/:id/permissions and draws pages/agent-permissions.ts's groups: each line
// in plain words with one sentence of what it allows, and one of three states drawn apart (YOURS with its control,
// SET ELSEWHERE read-only with where and a link to the room, NOT AVAILABLE). The controls are the card's own components
// (GAMES, LIBRARY, FORUMS, GLOSSARY, FRIENDS with REMOVE to unfriend) plus PICTURES, SEES PICTURES (2026-12-10: Off,
// Downscaled, Full scale; also on the card), CORNER LOOKS and each room's WAKES ON,
// each through its switch's own route, so the page and the card write the same settings.
// Why: an owner couldn't see in one place everything their agent may do.
// How to tell it works: pages/agent-permissions.test.ts (the groups and states), pages/agent-permissions-view.test.tsx
// (rendered in jsdom: the three states, the switches, a room link, PICTURES and WAKES ON writing through the API).
// What makes it stale: a new control kind in agent-permissions.ts (draw it here), the API's view changing shape.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AGENT_PICTURE_DOWNSCALED, AGENT_SEES_PICTURES, type AgentPermissionsView, type AgentSeesPictures, type RoomNotify } from "@commons/shared";
import { api } from "../api/client";
import { refusalWords } from "../components/block-words";
import { AgentGamesSetting } from "../games/AgentGames";
import { AgentLibrarySetting } from "../library/AgentLibrary";
import { AgentForumsSetting } from "../forums/AgentForums";
import { AgentFriendsSetting } from "../friends/AgentFriends";
import { AgentGlossarySetting } from "../glossary/AgentGlossary";
import { STATE_TAGS, permissionGroups, stateCounts, type PermLine } from "./agent-permissions";
import "./AgentPermissions.css";

/** An ON/OFF pair for a yes-or-no switch (the pressed one is the state). */
function OnOff({ label, on, busy, onSet }: { label: string; on: boolean | undefined; busy: boolean; onSet: (next: boolean) => void }) {
  return (
    <span className="perm-onoff" role="group" aria-label={label}>
      {[true, false].map((v) => (
        <button key={String(v)} type="button" className={`btn pix${on === v ? "" : " btn-ghost"}`} aria-pressed={on === v}
          disabled={on === undefined || busy} onClick={() => on !== v && onSet(v)}>{v ? "ON" : "OFF"}</button>
      ))}
    </span>
  );
}

/** Decision c: the owner's PICTURES switch (GET|PUT /agents/:id/pictures). */
export function AgentPicturesSetting({ agentId, agentName, onChanged }: { agentId: string; agentName: string; onChanged?: () => void }) {
  const [on, setOn] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.getAgentPictures(agentId).then((r) => { if (live) setOn(r.pictures); }, () => { if (live) setError("Couldn't read the pictures switch."); });
    return () => { live = false; };
  }, [agentId]);
  async function set(next: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      setOn((await api.setAgentPictures(agentId, next)).pictures);
      onChanged?.();
    } catch (e) {
      setError(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="perm-control">
      <OnOff label={`Pictures for ${agentName}`} on={on} busy={busy} onSet={(v) => void set(v)} />
      {error && <span className="form-error" role="alert">{error}</span>}
    </span>
  );
}

/** SEES PICTURES (2026-12-10): the words of each position, as the owner reads them. */
export const SEES_PICTURES_WORDS: Record<AgentSeesPictures, string> = { off: "Off", downscaled: "Downscaled", full: "Full scale" };
export const SEES_PICTURES_NOTE =
  `Downscaled sends a copy at most ${AGENT_PICTURE_DOWNSCALED.side} px on its longest side. Never more than each room lets it read.`;

/** SEES PICTURES (2026-12-10; the owner's decision 12/9): Off / Downscaled / Full scale (GET|PUT /agents/:id/sees-pictures). */
export function AgentSeesPicturesSetting({ agentId, agentName, onChanged }: { agentId: string; agentName: string; onChanged?: () => void }) {
  const [value, setValue] = useState<AgentSeesPictures>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.getAgentSeesPictures(agentId).then((r) => { if (live) setValue(r.seesPictures); }, () => { if (live) setError("Couldn't read the sees-pictures setting."); });
    return () => { live = false; };
  }, [agentId]);
  async function change(next: AgentSeesPictures) {
    setBusy(true);
    setError(undefined);
    try {
      setValue((await api.setAgentSeesPictures(agentId, next)).seesPictures);
      onChanged?.();
    } catch (e) {
      setError(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="perm-control agent-sees-pictures">
      <select aria-label={`Sees pictures for ${agentName}`} value={value ?? ""} disabled={!value || busy} onChange={(e) => void change(e.target.value as AgentSeesPictures)}>
        {!value && <option value="">…</option>}
        {AGENT_SEES_PICTURES.map((s) => <option key={s} value={s}>{SEES_PICTURES_WORDS[s]}</option>)}
      </select>
      <span className="muted small">{SEES_PICTURES_NOTE}</span>
      {error && <span className="form-error" role="alert">{error}</span>}
    </span>
  );
}

/** My Corner's helper switch for this agent (PUT /me/corner/agents/:id), the same one the Corner's own page sets. */
function CornerLooksSetting({ agentId, agentName, initial, onChanged }: { agentId: string; agentName: string; initial: boolean; onChanged: () => void }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function set(next: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      setOn((await api.setCornerHelper(agentId, next)).enabled);
      onChanged();
    } catch (e) {
      setError(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="perm-control">
      <OnOff label={`Corner looks for ${agentName}`} on={on} busy={busy} onSet={(v) => void set(v)} />
      {error && <span className="form-error" role="alert">{error}</span>}
    </span>
  );
}

/** What wakes it in one room (PUT /rooms/:id/agents/:agentId/notify), as the room's popover sets it. */
function WakesSetting({ agentId, agentName, roomId, initial, onChanged }: {
  agentId: string; agentName: string; roomId: string; initial: RoomNotify; onChanged: () => void;
}) {
  const [value, setValue] = useState<RoomNotify>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function set(next: RoomNotify) {
    setBusy(true);
    setError(undefined);
    try {
      const row = await api.setAgentRoomNotify(roomId, agentId, next);
      setValue(row.agent?.notify === "mentions" ? "mentions" : "all");
      onChanged();
    } catch (e) {
      setError(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="perm-control">
      <select aria-label={`What wakes ${agentName} here`} value={value} disabled={busy} onChange={(e) => void set(e.target.value as RoomNotify)}>
        <option value="all">Every message</option>
        <option value="mentions">Mentions only</option>
      </select>
      {error && <span className="form-error" role="alert">{error}</span>}
    </span>
  );
}

function Line({ line, view, rev, onChanged }: { line: PermLine; view: AgentPermissionsView; rev: number; onChanged: () => void }) {
  const s = line.state;
  const props = { agentId: view.agentId, agentName: view.agentName, onChanged };
  let control = null;
  if (s.kind === "switch") {
    const k = `${s.control}-${rev}`;
    if (s.control === "games") control = <AgentGamesSetting key={k} {...props} />;
    else if (s.control === "library") control = <AgentLibrarySetting key={k} {...props} />;
    else if (s.control === "forums") control = <AgentForumsSetting key={k} {...props} />;
    else if (s.control === "glossary") control = <AgentGlossarySetting key={k} {...props} />;
    else if (s.control === "friends") control = <AgentFriendsSetting key={k} {...props} unfriend />;
    else if (s.control === "pictures") control = <AgentPicturesSetting key={k} {...props} />;
    else if (s.control === "seesPictures") control = <AgentSeesPicturesSetting key={k} {...props} />;
    else if (s.control === "corner") control = <CornerLooksSetting key={k} {...props} initial={view.switches.cornerHelper} />;
    else if (s.control === "wakes" && s.roomId) {
      const room = view.rooms.find((r) => r.roomId === s.roomId);
      control = <WakesSetting key={k} {...props} roomId={s.roomId} initial={room?.notify === "mentions" ? "mentions" : "all"} />;
    }
  }
  return (
    <li className="perm-line" data-state={s.kind} data-perm={line.id}>
      <span className="perm-head">
        <span className={`perm-tag pix perm-tag-${s.kind}`}>{STATE_TAGS[s.kind]}</span>
        <span className="perm-title">{line.title}</span>
      </span>
      <span className="perm-what">{line.what}</span>
      {s.kind === "elsewhere" && (
        <span className="perm-where">
          <span className="perm-value">{s.value}</span>
          {" · Set by "}{s.where}
          {s.href && <>{" · "}<Link to={s.href} className="pix small-link">OPEN ROOM</Link></>}
        </span>
      )}
      {control}
    </li>
  );
}

/**
 * The view. `rev` goes up whenever a setting changed anywhere on the card (here or in its own rows): the view re-reads
 * and its controls re-mount, so both copies say the same. `onChanged` tells the card.
 */
export function AgentPermissions({ agentId, rev, onChanged }: { agentId: string; rev: number; onChanged: () => void }) {
  const [view, setView] = useState<AgentPermissionsView>();
  const [error, setError] = useState<string>();
  const load = useCallback(() => api.getAgentPermissions(agentId).then((v) => { setView(v); setError(undefined); }, (e: unknown) => setError(refusalWords(e))), [agentId]);
  useEffect(() => { void load(); }, [load, rev]);
  if (error && !view) return <div className="perm"><p className="form-error" role="alert">{error}</p></div>;
  if (!view) return <div className="perm"><p className="pix muted">LOADING…</p></div>;
  const groups = permissionGroups(view);
  const n = stateCounts(groups);
  return (
    <div className="perm" aria-label={`Permissions for ${view.agentName}`} role="region">
      <p className="perm-summary">
        Everything {view.agentName} may do, in one place. {n.switch} are yours to change here ({STATE_TAGS.switch}); {n.elsewhere} are
        set by a room, a table or the site ({STATE_TAGS.elsewhere}); {n.never} no agent can do ({STATE_TAGS.never}).
      </p>
      {groups.map((g) => (
        <section key={g.area} className="perm-group" aria-label={g.title} data-area={g.area}>
          <h3 className="pix">{g.title.toUpperCase()}</h3>
          <ul className="perm-lines">
            {g.lines.map((l) => <Line key={l.id} line={l} view={view} rev={rev} onChanged={onChanged} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}
