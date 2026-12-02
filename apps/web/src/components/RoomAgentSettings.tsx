// What: the room owner's agent settings (PHASE2-SPEC A7b item 3): who may bring their own agents (off / the owner and
// mods / every member) and the caps (agents in the room, agents per person), read from GET /rooms/:id (agentSettings)
// and saved through PATCH /rooms/:id/settings (only the fields that changed). Turning agents off asks first: the API
// removes every agent in the room at once.
// The ⚙ menu (RoomDelete.tsx, shared with other slices) gets ONE line, <AgentSettingsMenuItem>; the dialog itself is
// drawn by <AgentSettingsHost>, mounted in the member panel (RoomAgents.tsx), because the menu unmounts when it closes.
// The two meet through a tiny store here (openAgentSettings / useAgentSettings).
// Why: A2 built the settings route and nothing in the web reached it.
// How to tell it works: e2e/agents-in-rooms.mjs (the owner opens it from ⚙, sees the room's settings at five widths);
// room-agents.test.ts holds the add rule the settings feed.
// What makes it stale: the API's settings shape or bounds (apps/api/src/rooms/agents.ts AGENT_MAX_LIMIT), a real
// room settings page (move this there), or the ⚙ menu getting its own state for dialogs.
import type { AgentPolicy, RoomAgentSettings } from "@commons/shared";
import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { api } from "../api/client";
import { AgentModal, InlineConfirm } from "./AgentModal";
import { AGENT_SETTINGS_DEFAULTS } from "./room-agents";

// ---------------------------------------------------------------- the store between the ⚙ menu and the host

let openFor: string | null = null;
let saved = 0;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((fn) => fn());
export function openAgentSettings(roomId: string) { openFor = roomId; tell(); }
function closeAgentSettings() { openFor = null; tell(); }
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
/** Which room's settings are open (or null), and a counter that moves on every save (the panel re-reads the room). */
export function useAgentSettings(): { openFor: string | null; saved: number } {
  const o = useSyncExternalStore(subscribe, () => openFor);
  const s = useSyncExternalStore(subscribe, () => saved);
  return { openFor: o, saved: s };
}

/** The one line in the owner's ⚙ menu. */
export function AgentSettingsMenuItem({ roomId, onChoose }: { roomId: string; onChoose: () => void }) {
  return (
    <button type="button" role="menuitem" className="roommenu-item pix" onClick={() => { onChoose(); openAgentSettings(roomId); }}>
      AGENT SETTINGS…
    </button>
  );
}

/** Draws the dialog for `roomId` while the ⚙ menu asked for it. */
export function AgentSettingsHost({ roomId, roomName, agentsInRoom }: { roomId: string; roomName: string; agentsInRoom: number }) {
  const { openFor: open } = useAgentSettings();
  // Repair (A7b review, finding 7): the host going away (another room, another page, Back) closes the dialog it drew,
  // or the store kept the room id and the dialog came back by itself the next time that room was opened.
  useEffect(() => () => { if (openFor === roomId) closeAgentSettings(); }, [roomId]);
  if (open !== roomId) return null;
  return <AgentSettingsDialog roomId={roomId} roomName={roomName} agentsInRoom={agentsInRoom} onClose={closeAgentSettings} />;
}

const POLICY_WORDS: Record<AgentPolicy, string> = {
  off: "Nobody: no agents in this room",
  mods: "The owner and mods",
  members: "Every member (never guests)",
};
const MAX = 20;
const wholeIn = (v: string) => /^\d{1,2}$/.test(v) && Number(v) <= MAX;

function AgentSettingsDialog({ roomId, roomName, agentsInRoom, onClose }: { roomId: string; roomName: string; agentsInRoom: number; onClose: () => void }) {
  const [now, setNow] = useState<RoomAgentSettings>();
  const [policy, setPolicy] = useState<AgentPolicy>("mods");
  const [max, setMax] = useState("");
  const [per, setPer] = useState("");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    api.getRoom(roomId)
      .then((r) => {
        if (!live) return;
        const s = r.agentSettings ?? AGENT_SETTINGS_DEFAULTS;
        setNow(s);
        setPolicy(s.policy);
        setMax(String(s.max));
        setPer(String(s.maxPerOwner));
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : "Couldn't read the room's settings."));
    return () => { live = false; };
  }, [roomId]);

  const patch: Partial<RoomAgentSettings> = {};
  if (now) {
    if (policy !== now.policy) patch.policy = policy;
    if (wholeIn(max) && Number(max) !== now.max) patch.max = Number(max);
    if (wholeIn(per) && Number(per) !== now.maxPerOwner) patch.maxPerOwner = Number(per);
  }
  const bad = !wholeIn(max) || !wholeIn(per);
  const changed = Object.keys(patch).length > 0;

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      await api.updateRoomSettings(roomId, patch);
      saved++;
      onClose();
      tell();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the settings.");
      setBusy(false);
      setAsking(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !changed || bad) return;
    if (patch.policy === "off" && agentsInRoom > 0) { setAsking(true); return; }
    void save();
  }

  return (
    <AgentModal title={`▶ AGENTS IN #${roomName.toUpperCase()}`} onClose={() => { if (!busy) onClose(); }}>
      {!now && !error && <p className="pix muted ra-small">LOADING…</p>}
      {now && (
        <form className="ra-settings" onSubmit={submit}>
          <fieldset className="ra-fieldset">
            <legend className="pix">WHO MAY BRING THEIR OWN AGENTS</legend>
            {(["off", "mods", "members"] as const).map((p) => (
              <label key={p} className="ra-radio">
                <input type="radio" name="agent-policy" value={p} checked={policy === p} onChange={() => setPolicy(p)} disabled={busy} />
                <span>{POLICY_WORDS[p]}</span>
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span className="pix">AGENTS IN THE ROOM, AT MOST (0-{MAX})</span>
            <input inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value.trim())} aria-invalid={!wholeIn(max)} disabled={busy} />
          </label>
          <label className="field">
            <span className="pix">AGENTS EACH PERSON MAY BRING (0-{MAX})</span>
            <input inputMode="numeric" value={per} onChange={(e) => setPer(e.target.value.trim())} aria-invalid={!wholeIn(per)} disabled={busy} />
          </label>
          <p className="muted ra-small">
            Lowering a cap or narrowing who may bring agents removes nobody already here; it only decides the next add.
          </p>
          {bad && <p className="form-error" role="alert">Use a whole number from 0 to {MAX}.</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          {asking ? (
            <InlineConfirm
              ask={`Turning agents off removes every agent in #${roomName} now (${agentsInRoom}). Their owners can bring them back only after agents are allowed again.`}
              go="TURN AGENTS OFF" busy={busy} onGo={() => void save()} onCancel={() => setAsking(false)} />
          ) : (
            <div className="ra-row ra-end">
              <button type="button" className="ra-btn pix" onClick={onClose} disabled={busy}>CANCEL</button>
              <button type="submit" className="ra-btn ra-go pix" disabled={busy || !changed || bad}>{busy ? "SAVING…" : "SAVE"}</button>
            </div>
          )}
        </form>
      )}
      {!now && error && <button type="button" className="ra-btn pix" onClick={onClose}>CLOSE</button>}
    </AgentModal>
  );
}
