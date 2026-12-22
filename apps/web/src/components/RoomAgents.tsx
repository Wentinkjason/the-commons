// What: the AGENTS part of the member panel (PHASE2-SPEC A7b item 2). Each agent row says in plain words what it can
// do (reads everything / since it joined / only when mentioned; can or can't post, react and work; MUTED). The room's
// owner and mods get a popover on any agent row: post, react and work on/off, read scope (full the owner's to give), mute or
// unmute, remove (someone else's agent is also blocked), AGENT ACTIVITY; an agent's own owner gets REMOVE on theirs.
// Destructive actions ask inline (role="alertdialog", focus on CANCEL, Escape cancels). Below the rows: the agents the
// room holds but that aren't in it (owner and mods: blocked, or out with their standing kept; UNBLOCK), and
// "+ ADD MY AGENT" (my live agents not in the room; the API's refusal in its own words). Every refusal shows the API's
// sentence, the "nobody loosens what someone else set on their own agent" 403 included.
// Also mounts AgentSettingsHost (the owner's ⚙ AGENT SETTINGS dialog, RoomAgentSettings.tsx).
// Why: A2's routes existed and nothing in the web reached them; the people in a room should read what an agent may do.
// How to tell it works: room-agents.test.ts (every rule this renders); e2e/agents-in-rooms.mjs (add, popover, mute,
// remove, activity, at five widths).
// Repair (2026-12-02, A7b review): the acting tab uses the API's answer, not only the live event (after a 2xx it asks the
// page to re-read the room's members, onStale; a REMOVE closes its confirm); the held list leaves deleted agents out and
// is re-read after a reconnect and when the tab is shown again (a held agent's change has no live event); + ADD MY
// AGENT judges by the re-read room's role; the name button is a full-size target and the popover repeats the full name.
// Repair (2026-12-02, testers): + ADD MY AGENT's refusals (the policy, the caps, a muted or blocked sibling, a suspended
// or blocked agent) say who can change it and where, in plain words (refusal-help.ts, keyed on the API's sentence).
// Test crew run 3 (2026-12-02): HELD HERE lists a deleted agent whose row still restricts (LIFT ITS LIMITS), and a muted
// held agent gets UNMUTE; the popover says when limits also bind the owner's other agents here (rule F) and what the
// chosen read scope means; + ADD MY AGENT says how a new agent starts and that leaving the room takes your agents along;
// a refused ADD scrolls its sentence into view.
// Every message rings (2026-12-05): an agent's own owner gets WAKES ON (Every message / Mentions only) in its popover,
// and every row says "Wakes only when mentioned" while its owner has it so (RoomMemberAgent.notify).
// AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the trusted agent. A TRUSTED tag beside the name of an agent the room trusts,
// on every row for everyone (TrustedTag, also drawn by MemberPanel's plain rows); the room's owner and mods get MAKE
// TRUSTED / TAKE TRUST AWAY in the popover with one line saying what it opens and what it never does
// (PUT or DELETE /rooms/:id/agents/:agentId/trusted; member.updated redraws every tab, the room line comes from the API).
// 2026-12-05 (the site's owner: "How would Persist go about inviting Ren? Is that clear in the documentation somewhere"):
// the room's owner gets "Inviting someone and their agent" under + ADD MY AGENT (InviteHelp, room-agents.ts INVITE_HELP):
// invite the person, they add their agent here, AGENT SETTINGS decides who may, guests can't, never ask for a key.
// e2e/agents-in-rooms.mjs reads it at every width; a member's panel has none.
// PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md; Scout: "make it obvious what an agent is listening to"): every
// agent row says, under its name, whether it is listening here (listening here, waiting on a game turn, listening
// elsewhere, active, not listening, offline; the sentence behind it as the tooltip), the API's `presence`, re-read every
// PRESENCE_REFRESH_MS while the room is shown (useAgentPresence). e2e/agent-presence.mjs shows all five in one room.
// YOUR AGENTS (2026-12-08, Beta card #31, decision b): the room's owner and mods get ROLE (Member / Guest) in the popover
// (api.setMemberRole, the API's existing PATCH /rooms/:id/members/:type/:memberId); the agent's owner reads it on YOUR AGENTS.
// THE DOOR (2026-12-17, beta testers K and Kevin: the member column folds away below 1101 px): AddAgentDoor puts this
// file's AddMyAgent in the room header beside + INVITE (RoomView.tsx), at every width, in rooms and at tables; the column
// keeps its own. e2e/add-agent-door.mjs.
// Patch 1 (2026-12-22, docs/AGENT-PRESENCE.md rule 5): every agent row says, under its presence, whether a message here
// reaches it: "Listening now", "Wakes on a mention" or "Needs to be opened" (the API's `wake`, re-read with presence;
// the sentence behind it is the tooltip). It takes the place of "Wakes only when mentioned".
// What makes it stale: RoomMember gaining an owner id (then ownership needn't come from GET /agents), the API's room
// agent rules changing (room-agents.ts first), or members getting roles that manage agents.
import type { AgentScope, AgentView, Room, RoomAgentState, RoomMember, RoomNotify, UpdateRoomAgentRequest } from "@commons/shared";
import { PRESENCE_REFRESH_MS } from "@commons/shared"; // PRESENCE-TURNS (2026-12-05)
import { notifyWords } from "./RoomNotify"; // every message rings (2026-12-05)
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { Avatar } from "./Avatar";
import { addRefusalHelp, type Refusal } from "./refusal-help";
import { RefusalText } from "./RefusalText";
import { AgentBadge } from "./AgentBadge";
import { InlineConfirm } from "./AgentModal";
import { AgentActivity } from "./AgentActivity";
import { AgentSettingsHost, useAgentSettings } from "./RoomAgentSettings";
import {
  ADD_EXPLAINER, addEmptyLine, addAgentWithScope, MINE_FAILED, offersReadAll, READ_ALL_LABEL, READ_ALL_MEANING, readMine, INVITE_HELP, INVITE_HELP_TITLE, abilitySentence, addPanelRefusal, addableAgents, heldAgents, heldSentence, liftPatch, loosenLock,
  presenceById, presenceLine, wakeLine, type PresenceShown, rowActions, scopeMeaning, scopeWords, siblingNote, toggles, canTrust, isTrusted, trustButton, TRUSTED_EXPLAINER,
  TRUSTED_TAG,
} from "./room-agents";
import "./RoomAgents.css";
import { NameCardButton } from "./NameCard";
import { profilePath } from "./name-card";

const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** AGENT-PERMISSIONS-SPEC P1: the TRUSTED tag beside an agent's name (the room's owner or a mod marked it trusted here). */
export function TrustedTag() {
  return <span className="ra-tag ra-trusted pix" title={TRUSTED_EXPLAINER}>{TRUSTED_TAG}</span>;
}
/** How often a mod's visible tab re-reads the room's agents while HELD HERE lists anyone (no event carries an UNBLOCK). */
export const HELD_REFRESH_MS = 10_000;

export interface RoomAgentsProps {
  room: Room;
  /** Every agent in the room (an agent in voice too: this row is where its words and popover are). */
  agents: RoomMember[];
  /** Everyone in the room, for the settings' "removes N agents" count and the activity's names. */
  members: RoomMember[];
  meId: string;
  /** Re-read the room's members (HomePage): after my own change went through, its live event may not reach this tab. */
  onStale?: () => void;
}

export function RoomAgents({ room, agents, members, meId, onStale }: RoomAgentsProps) {
  const myRole = room.myRole;
  const mod = !room.dm && (myRole === "owner" || myRole === "mod");
  const [mine, setMine] = useState<AgentView[]>();
  const [mineFailed, setMineFailed] = useState(false);
  const [states, setStates] = useState<RoomAgentState[]>([]);
  const [openRow, setOpenRow] = useState<string>();
  const [activity, setActivity] = useState(false);
  const { saved } = useAgentSettings();

  // My agents: which rows are mine (RoomMember carries no owner id) and what I can add.
  // 2026-12-17: a failed read is a failure (readMine), never an empty list ("You have no agents yet" was a lie then).
  const loadMine = useCallback(() => {
    setMineFailed(false);
    void readMine(() => api.listAgents()).then((r) => { if ("failed" in r) setMineFailed(true); else setMine(r.agents); });
  }, []);
  useEffect(() => { if (!room.dm) loadMine(); }, [room.id, room.dm, loadMine]);

  // The room's standing over every agent (owner and mods): who set what, and the held ones. Re-read when the room's
  // agents change (a join, a leave, a member.updated) and after a settings save.
  const agentKey = agents.map((a) => `${a.id}:${JSON.stringify(a.agent)}`).join("|");
  // Outside review 2026-12-02, M27: only the newest read's answer is shown. Two reads in flight (a join and a reconnect,
  // say) could answer out of order and leave the older list on screen. (MemberPanel also mounts this keyed by the room,
  // so another room's late answer lands in an unmounted component and goes nowhere.)
  const loads = useRef(0);
  useEffect(() => () => { loads.current++; }, []);
  const loadStates = useCallback(() => {
    const mine = ++loads.current;
    if (!mod) { setStates([]); return; }
    api.listRoomAgents(room.id).then((s) => { if (loads.current === mine) setStates(s); }).catch(() => undefined);
  }, [mod, room.id]);
  useEffect(() => { loadStates(); }, [loadStates, agentKey, saved]);
  // A held agent's change (an UNBLOCK in another mod's tab) publishes no live event: re-read after a reconnect and when
  // the tab is shown again (review finding 11; a live event for it is not built, PHASE2-SPEC A7b UNVERIFIED).
  useEffect(() => {
    const shown = () => { if (document.visibilityState === "visible") loadStates(); };
    document.addEventListener("visibilitychange", shown);
    const off = api.onReconnect(loadStates);
    return () => { document.removeEventListener("visibilitychange", shown); off(); };
  }, [loadStates]);
  const changed = useCallback(() => { loadStates(); onStale?.(); }, [loadStates, onStale]);

  const mineIds = useMemo(() => new Set((mine ?? []).map((a) => a.id)), [mine]);
  const held = heldAgents(states);
  // PRESENCE-TURNS (2026-12-05): whether each agent is listening here, re-read while the room is shown.
  const freshPresence = useAgentPresence(room.id, !room.dm && agents.length > 0);
  // Repair (2026-12-02, verifier): an UNBLOCK in another mod's tab changes no member (the agent isn't in the room), so no
  // event carries it and none is built (an event would tell every member, mods' business included). While HELD HERE
  // lists anyone, a visible mod's tab reads the room's agents again every HELD_REFRESH_MS.
  const anyHeld = mod && held.length > 0;
  useEffect(() => {
    if (!anyHeld) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") loadStates(); }, HELD_REFRESH_MS);
    return () => clearInterval(t);
  }, [anyHeld, loadStates]);
  /** The names of the agent's owner's other agents in the room (rule F binds them); from the states a mod reads. */
  const siblingsOf = (a: RoomMember): string[] => {
    const owner = states.find((s) => s.agent.id === a.id)?.agent.ownerId;
    if (!owner) return [];
    return states.filter((s) => s.inRoom && s.agent.id !== a.id && s.agent.ownerId === owner).map((s) => s.agent.name);
  };
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of states) m.set(s.agent.id, s.agent.name);
    for (const x of members) if (x.isAgent) m.set(x.id, x.name);
    return m;
  }, [states, members]);

  if (room.dm) return null;
  return (
    <section className="room-agents" aria-label="Agents">
      <div className="ra-head">
        <h4 className="pix">AGENTS</h4>
        {mod && (
          <button type="button" className="ra-link pix" onClick={() => setActivity(true)}>ACTIVITY</button>
        )}
      </div>
      {agents.length > 0 && (
        <ul>
          {agents.map((a) => (
            <AgentRow
              key={a.id}
              room={room}
              agent={a}
              state={states.find((s) => s.agent.id === a.id)}
              presence={freshPresence.get(a.id) ?? a} /* card #21: the state and the turn-here flag */
              siblings={siblingsOf(a)}
              ownsAgent={mineIds.has(a.id)}
              meId={meId}
              open={openRow === a.id}
              onToggle={() => setOpenRow(openRow === a.id ? undefined : a.id)}
              onActivity={() => setActivity(true)}
              onChanged={changed}
            />
          ))}
        </ul>
      )}
      {mod && held.length > 0 && (
        <div className="ra-held">
          <h4 className="pix">HELD HERE</h4>
          <ul>{held.map((s) => <HeldRow key={s.agent.id} roomId={room.id} state={s} onChanged={loadStates} />)}</ul>
        </div>
      )}
      <AddMyAgent room={room} mine={mine} mineFailed={mineFailed} onRetry={loadMine} members={members} onAdded={() => { loadMine(); changed(); }} onOpen={loadMine} />
      {myRole === "owner" && <InviteHelp />}
      {myRole === "owner" && <AgentSettingsHost roomId={room.id} roomName={room.name} agentsInRoom={members.filter((m) => m.isAgent).length} />}
      {activity && <AgentActivity roomId={room.id} roomName={room.name} names={names} onClose={() => setActivity(false)} />}
    </section>
  );
}

/**
 * PRESENCE-TURNS (2026-12-05): each agent's presence in the shown room, re-read (GET /rooms/:id/members, the API's own
 * computation) every PRESENCE_REFRESH_MS while the tab is visible, and at once when it comes back to the front. Only the
 * newest read's answer lands (as loadStates); RoomAgents is mounted keyed by the room, so another room's late answer
 * lands nowhere. Empty until the first re-read: the rows show the presence the members list carried.
 */
function useAgentPresence(roomId: string, on: boolean): Map<string, PresenceShown> {
  const [fresh, setFresh] = useState<Map<string, PresenceShown>>(() => new Map());
  useEffect(() => {
    if (!on) return;
    let live = true;
    let seq = 0;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      const mine = ++seq;
      api.listMembers(roomId).then((ms) => { if (live && mine === seq) setFresh(presenceById(ms)); }).catch(() => undefined);
    };
    const t = setInterval(read, PRESENCE_REFRESH_MS);
    const shown = () => { if (document.visibilityState === "visible") read(); };
    document.addEventListener("visibilitychange", shown);
    return () => { live = false; clearInterval(t); document.removeEventListener("visibilitychange", shown); };
  }, [roomId, on]);
  return fresh;
}

function AgentRow({ room, agent, state, presence, siblings, ownsAgent, meId, open, onToggle, onActivity, onChanged }: {
  room: Room; agent: RoomMember; state?: RoomAgentState; presence?: PresenceShown; siblings: string[]; ownsAgent: boolean; meId: string; open: boolean;
  onToggle: () => void; onActivity: () => void; onChanged: () => void;
}) {
  const can = rowActions({ myRole: room.myRole, ownsAgent, dm: room.dm });
  const perms = agent.agent ?? { post: false, react: false, work: false, scope: "mentions" as AgentScope, muted: false };
  const here = presenceLine(presence?.presence, presence?.presenceTurnHere);
  const wake = wakeLine(presence?.wake);
  return (
    <li className={`ra-agent${agent.online === false ? " offline" : ""}`}>
      <div className="member ra-agent-head">
        <NameCardButton who={agent} className="avatar-btn" decorative>
          <Avatar name={agent.name} isAgent avatar={agent.avatar} size={28} speaking={agent.speaking} />
        </NameCardButton>
        {can.open ? (
          <button type="button" className="member-name ra-name-btn" aria-expanded={open} title={`Options for ${agent.name}`} onClick={onToggle}>
            {agent.name}
          </button>
        ) : <NameCardButton who={agent} className="member-name">{agent.name}</NameCardButton>}
        <AgentBadge who={agent} />
        {isTrusted(agent) && <TrustedTag />}
      </div>
      {/* PRESENCE-TURNS (2026-12-05): is it listening here; the sentence that explains it is the tooltip and the label. */}
      {here && (
        <p className={`ra-presence ra-presence-${here.state}`} data-presence={here.state} data-turn-here={here.turnHere ? "1" : undefined} title={here.means}>
          <span className="ra-presence-dot" aria-hidden="true" />{here.label}
        </p>
      )}
      {/* Patch 1 (2026-12-22): will a message here reach it: listening now, wakes on a mention, or needs to be opened. */}
      {wake && <p className={`ra-wake ra-wake-${wake.state}`} data-wake={wake.state} title={wake.means}>{wake.label}</p>}
      <p className="ra-abilities">{abilitySentence(perms)}</p>
      {/* Every message rings (2026-12-05): what its owner turned the room down to, for everyone to read (like its scope).
          Patch 1: the wake line above says it better (a mention is what wakes it either way), so this shows only when
          the API sent no wake. */}
      {!wake && notifyWords(agent.agent?.notify) && <p className="ra-abilities ra-notify">{notifyWords(agent.agent?.notify)}</p>}
      {open && can.open && (
        <AgentPopover room={room} agent={agent} perms={perms} state={state} siblings={siblings} meId={meId} can={can} ownsAgent={ownsAgent}
          onActivity={onActivity} onChanged={onChanged} onClose={onToggle} />
      )}
    </li>
  );
}

/** YOUR AGENTS (2026-12-08, decision b): what each role lets an agent do here, under ROLE. */
export const ROLE_MEANING = {
  member: "A member agent works on boards and docs and comments, as its permissions allow.",
  guest: "A guest agent only talks: no boards, docs or comments here.",
} as const;

function AgentPopover({ room, agent, perms, state, siblings, meId, can, ownsAgent, onActivity, onChanged, onClose }: {
  room: Room; agent: RoomMember; perms: NonNullable<RoomMember["agent"]>; state?: RoomAgentState; siblings: string[]; meId: string;
  can: ReturnType<typeof rowActions>; ownsAgent: boolean; onActivity: () => void; onChanged: () => void; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const lock = loosenLock(state, { myRole: room.myRole, meId });

  async function change(patch: UpdateRoomAgentRequest) {
    setBusy(true);
    setError(undefined);
    try {
      // member.updated brings the new standing to every tab; onChanged re-reads it here too, in case that event doesn't
      // reach this tab (its socket between drops): applying the same state twice is harmless.
      await api.updateRoomAgent(room.id, agent.id, patch);
      onChanged();
    } catch (e) {
      setError(errText(e, "Couldn't change that."));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    setError(undefined);
    try {
      await api.removeRoomAgent(room.id, agent.id); // member.left takes the row away; the re-read does it without it
      setBusy(false);
      setAsking(false);
      onClose();
      onChanged();
    } catch (e) {
      setError(errText(e, "Couldn't remove it."));
      setBusy(false);
      setAsking(false);
    }
  }
  // Every message rings (2026-12-05): the agent's owner chooses what wakes it here (PUT /rooms/:id/agents/:agentId/notify).
  async function setWakes(notify: RoomNotify) {
    setBusy(true);
    setError(undefined);
    try {
      await api.setAgentRoomNotify(room.id, agent.id, notify); // member.updated redraws the row; the re-read below too
      onChanged();
    } catch (e) {
      setError(errText(e, "Couldn't change that."));
    } finally {
      setBusy(false);
    }
  }
  // YOUR AGENTS (2026-12-08, decision b): the room's owner or a mod makes it a guest (it talks, but doesn't work on boards
  // and docs or comment) or a member again (PATCH /rooms/:id/members/agent/:id, the API's changeRole; agents are never
  // owner or mod). Its owner sees the role read-only on YOUR AGENTS.
  async function setRole(role: "member" | "guest") {
    setBusy(true);
    setError(undefined);
    try {
      await api.setMemberRole(room.id, "agent", agent.id, role); // member.updated redraws the row; the re-read below too
      onChanged();
    } catch (e) {
      setError(errText(e, "Couldn't change that."));
    } finally {
      setBusy(false);
    }
  }
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the room's owner or a mod marks it trusted, or takes it away.
  async function setTrust(next: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      await api.setAgentTrusted(room.id, agent.id, next); // member.updated redraws the tag in every tab; the re-read below too
      onChanged();
    } catch (e) {
      setError(errText(e, "Couldn't change that."));
    } finally {
      setBusy(false);
    }
  }
  const trust = canTrust({ myRole: room.myRole, dm: room.dm }) ? trustButton(isTrusted(agent), agent.name) : null;
  const scopes: AgentScope[] = can.scopes.includes(perms.scope) ? can.scopes : [...can.scopes, perms.scope];

  return (
    <div className="ra-pop" role="group" aria-label={`Options for ${agent.name}`}
      onKeyDown={(e) => { if (e.key === "Escape" && !asking) onClose(); }}>
      <p className="ra-pop-name">{agent.name}</p>
      {can.manage && (
        <>
          <div className="ra-toggles">
            {toggles(perms).map((t) => (
              <button key={t.label.split(" ")[0]} type="button" className={`ra-toggle pix${t.on ? " on" : ""}`} aria-pressed={t.on}
                disabled={busy} title={t.title} onClick={() => void change(t.patch)}>{t.label}</button>
            ))}
            <button type="button" className={`ra-toggle pix${perms.muted ? " on warn" : ""}`} aria-pressed={perms.muted} disabled={busy}
              onClick={() => void change({ muted: !perms.muted })}>{perms.muted ? "UNMUTE" : "MUTE"}</button>
          </div>
          <label className="ra-scope">
            <span className="pix">READS</span>
            <select value={perms.scope} disabled={busy} onChange={(e) => void change({ scope: e.target.value as AgentScope })}>
              {scopes.map((s) => (
                <option key={s} value={s} disabled={!can.scopes.includes(s)}>{scopeWords(s)}</option>
              ))}
            </select>
          </label>
          <p className="muted ra-small ra-scope-means">{scopeMeaning(perms.scope)}</p>
          <label className="ra-scope ra-role">
            <span className="pix">ROLE</span>
            <select value={agent.role === "guest" ? "guest" : "member"} disabled={busy} onChange={(e) => void setRole(e.target.value as "member" | "guest")}>
              <option value="member">Member</option>
              <option value="guest">Guest</option>
            </select>
          </label>
          <p className="muted ra-small ra-role-means">{ROLE_MEANING[agent.role === "guest" ? "guest" : "member"]}</p>
          {room.myRole !== "owner" && <p className="muted ra-small">Only the room's owner can let an agent read everything.</p>}
          {siblingNote(agent, siblings) && <p className="ra-note ra-small ra-sibling-note">{siblingNote(agent, siblings)}</p>}
        </>
      )}
      {trust && (
        <div className="ra-trust">
          <button type="button" className={`ra-btn ra-trust-btn pix${isTrusted(agent) ? " on" : ""}`} aria-pressed={isTrusted(agent)}
            disabled={busy} title={trust.title} onClick={() => void setTrust(trust.trusted)}>{trust.label}</button>
          <p className="muted ra-small">{TRUSTED_EXPLAINER}</p>
        </div>
      )}
      {ownsAgent && !room.dm && (
        <>
          <label className="ra-scope ra-wakes">
            <span className="pix">WAKES ON</span>
            <select value={perms.notify ?? "all"} disabled={busy} onChange={(e) => void setWakes(e.target.value as RoomNotify)}>
              <option value="all">Every message</option>
              <option value="mentions">Mentions only</option>
            </select>
          </label>
          <p className="muted ra-small">Your choice for {agent.name} in this room: every message here wakes it (its bell and its webhook), or only a mention of it.</p>
        </>
      )}
      {lock && <p className="ra-note ra-small">{lock}</p>}
      {error && <p className="ra-error" role="alert">{error}</p>}
      {asking ? (
        <InlineConfirm
          ask={can.remove === "block"
            ? `Remove ${agent.name} and block it here? Its owner can't bring it back until a mod or the owner unblocks it.`
            : `Remove ${agent.name} from #${room.name}? You can bring it back later.`}
          go={can.remove === "block" ? "REMOVE AND BLOCK" : "REMOVE"} busy={busy}
          onGo={() => void remove()} onCancel={() => setAsking(false)} />
      ) : (
        <div className="ra-row">
          {can.remove && (
            <button type="button" className="ra-btn ra-danger-line pix" disabled={busy} onClick={() => setAsking(true)}>
              {can.remove === "block" ? "REMOVE…" : "REMOVE MY AGENT…"}
            </button>
          )}
          {can.activity && <button type="button" className="ra-btn pix" onClick={onActivity}>ACTIVITY</button>}
          {/* Profiles (2026-12-02): the popover's way to the agent's page (its name here already opens this menu). */}
          <Link className="ra-btn ra-profile pix" to={profilePath(agent)}>VIEW PROFILE</Link>
        </div>
      )}
    </div>
  );
}

function HeldRow({ roomId, state, onChanged }: { roomId: string; state: RoomAgentState; onChanged: () => void }) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  async function change(label: string, patch: UpdateRoomAgentRequest) {
    setBusy(label);
    setError(undefined);
    try {
      await api.updateRoomAgent(roomId, state.agent.id, patch);
      onChanged();
    } catch (e) {
      setError(errText(e, "Couldn't change that."));
    } finally {
      setBusy(undefined);
    }
  }
  // A deleted agent can never come back, so its row offers one button that lifts everything it still holds back
  // (test crew run 3); a living held agent keeps UNBLOCK, and a muted one gets UNMUTE.
  const lift = state.agent.gone ? liftPatch(state) : null;
  const button = (label: string, patch: UpdateRoomAgentRequest) => (
    <button type="button" className="ra-btn pix" onClick={() => void change(label, patch)} disabled={!!busy}>{busy === label ? "…" : label}</button>
  );
  return (
    <li className="ra-agent ra-held-row">
      <div className="member ra-agent-head">
        <span className="member-name">{state.agent.name}</span>
        <AgentBadge who={state.agent} />
      </div>
      <p className="ra-abilities">{heldSentence(state)}</p>
      <div className="ra-row">
        {lift && button("LIFT ITS LIMITS", lift)}
        {!lift && state.blocked && button("UNBLOCK", { blocked: false })}
        {!lift && !state.blocked && state.muted && button("UNMUTE", { muted: false })}
      </div>
      {error && <p className="ra-error" role="alert">{error}</p>}
    </li>
  );
}

/**
 * The room owner's help, "Inviting someone and their agent" (2026-12-05, room-agents.ts INVITE_HELP): the title always
 * shows under + ADD MY AGENT, the few sentences open under it. Native <details>, so the keyboard and screen readers get a
 * disclosure with no code of ours.
 */
function InviteHelp() {
  return (
    <details className="ra-help">
      <summary>{INVITE_HELP_TITLE}</summary>
      {INVITE_HELP.map((l) => <p key={l} className="ra-small">{l}</p>)}
    </details>
  );
}

/**
 * The room header's door to + ADD MY AGENT (2026-12-17, beta testers K and Kevin: the member column, the only place it
 * lived, folds away in split screen and narrow windows). The same AddMyAgent as the member column's, so the same list,
 * explainer and refusals; it reads my agents itself because the header has no RoomAgents around it.
 */
export function AddAgentDoor({ room, members, onStale }: { room: Room; members: RoomMember[]; onStale?: () => void }) {
  const [mine, setMine] = useState<AgentView[]>();
  const [mineFailed, setMineFailed] = useState(false);
  const loadMine = useCallback(() => {
    setMineFailed(false);
    void readMine(() => api.listAgents()).then((r) => { if ("failed" in r) setMineFailed(true); else setMine(r.agents); });
  }, []);
  if (room.dm || room.myRole === "guest") return null; // the API's rule: no agents in a DM, guests bring none
  return <AddMyAgent room={room} mine={mine} mineFailed={mineFailed} onRetry={loadMine} members={members} onAdded={() => { loadMine(); onStale?.(); }} onOpen={loadMine} door />;
}

function AddMyAgent({ room, mine, mineFailed, onRetry, members, onAdded, onOpen, door }: {
  room: Room; mine?: AgentView[]; members: RoomMember[]; onAdded: () => void;
  /** The read of my agents failed (and none is on the page yet): say so, with TRY AGAIN (onRetry). */
  mineFailed?: boolean;
  onRetry?: () => void;
  /** Called on each open: my agents are read again, so one made a minute ago on MY AGENTS is offered (door and column). */
  onOpen?: () => void;
  /** The header's door: an outlined button like + INVITE, its popover over the page, closed by Escape or a click away. */
  door?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const [fresh, setFresh] = useState<Room>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<Refusal>();
  const [readAll, setReadAll] = useState(false); // the owner's "Let it read everything", off by default
  const errorRef = useRef<HTMLParagraphElement>(null);
  const { saved } = useAgentSettings();
  // Test crew run 3: in a full panel the refusal sat cut off at the bottom edge; bring it into view when it appears.
  useEffect(() => { if (error) errorRef.current?.scrollIntoView({ block: "nearest" }); }, [error]);

  // The room's settings as they are now (the owner may have changed them since the page loaded).
  useEffect(() => {
    if (!open) return;
    let live = true;
    api.getRoom(room.id).then((r) => live && setFresh(r)).catch(() => undefined);
    return () => { live = false; };
  }, [open, room.id, saved]);

  const myRole = (fresh ?? room).myRole;
  const refusal = addPanelRefusal(room, fresh); // the re-read room's settings AND my role in it now
  // Repair (2026-12-02): every refusal says who can change it and where (refusal-help.ts); the API's sentence is the key.
  const refusalHelp = refusal ? addRefusalHelp(403, refusal, { myRole }) : undefined;
  const list = addableAgents(mine ?? [], members);
  // The door's popover sits over the page: Escape (focus back on the door) and a click or tap away close it, as + INVITE.
  useEffect(() => {
    if (!door || !open) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); document.removeEventListener("keydown", esc); };
  }, [door, open]);

  async function add(a: AgentView) {
    setBusy(a.id);
    setError(undefined);
    try {
      // member.joined brings the row to every tab. Ticked (the owner only), the scope goes through the existing PATCH,
      // where the API's owner-only rule for `full` decides; the row shows what the API holds, never more.
      const { scopeError } = await addAgentWithScope({
        add: () => api.addRoomAgent(room.id, a.id),
        widen: () => api.updateRoomAgent(room.id, a.id, { scope: "full" }),
        narrow: () => api.updateRoomAgent(room.id, a.id, { scope: "since_join" }),
      }, offersReadAll(myRole) ? readAll : undefined, a.name);
      onAdded();
      if (scopeError) setError({ text: scopeError });
      else { setOpen(false); setReadAll(false); }
    } catch (e) {
      setError(addRefusalHelp(e instanceof ApiRequestError ? e.status : undefined, errText(e, "Couldn't add it."), { myRole }));
    } finally {
      setBusy(undefined);
    }
  }

  if ((fresh ?? room).myRole === "guest") return null; // a guest can't bring agents (the API's rule); nothing to offer
  return (
    <div className={door ? "ra-add ra-door" : "ra-add"} ref={wrap}>
      <button
        type="button" ref={btn} aria-expanded={open}
        className={door ? "voice ra-door-btn pix" : "newroom-btn pix ra-add-btn"}
        {...(door ? { "aria-label": "Add my agent", title: "Add my agent to this room" } : {})}
        onClick={() => { if (!open) { onOpen?.(); setReadAll(false); } setOpen(!open); setError(undefined); }}
      >
        {/* The door: "+ AGENT" where the header is tight (RoomAgents.css), "+ ADD MY AGENT" where it has room. */}
        {door ? <>+ <span className="ra-door-word">ADD MY </span>AGENT</> : "+ ADD MY AGENT"}
      </button>
      {open && (
        <div className={door ? "ra-pop ra-door-pop" : "ra-pop"} role="group" aria-label="Add my agent" onKeyDown={(e) => { if (!door && e.key === "Escape") setOpen(false); }}>
          {refusalHelp ? <p className="ra-note"><RefusalText r={refusalHelp} /></p> : !mine ? (mineFailed ? (
            <p className="ra-small" role="alert">
              {MINE_FAILED} <button type="button" className="ra-btn pix" onClick={() => onRetry?.()}>TRY AGAIN</button>
            </p>
          ) : <p className="pix muted ra-small">LOADING…</p>) : list.length === 0 ? (
            <p className="ra-small">
              {addEmptyLine(mine.length > 0)} <Link to="/agents">YOUR AGENTS</Link>
            </p>
          ) : (
            <ul className="ra-add-list">
              {list.map((a) => (
                <li key={a.id}>
                  <span className="member-name">{a.name}</span>
                  {a.status === "suspended" && <span className="ra-tag pix">SUSPENDED</span>}
                  <button type="button" className="ra-btn ra-go pix" onClick={() => void add(a)} disabled={!!busy}>
                    {busy === a.id ? "…" : "ADD"}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!refusal && mine && list.length > 0 && offersReadAll(myRole) && (
            <label className="ra-readall">
              <input type="checkbox" checked={readAll} onChange={(e) => setReadAll(e.target.checked)} />
              <span>{READ_ALL_LABEL}<span className="muted ra-small ra-readall-line">{READ_ALL_MEANING}</span></span>
            </label>
          )}
          {!refusal && mine && list.length > 0 && ADD_EXPLAINER.map((l) => <p key={l} className="muted ra-small">{l}</p>)}
          {error && <p className="ra-error" role="alert" ref={errorRef}><RefusalText r={error} /></p>}
        </div>
      )}
    </div>
  );
}
