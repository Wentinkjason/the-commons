// What: MOD-CONTROLS-SPEC (MC) MC-B1 and MC-B2's controls in the browser. ModProvider (around the shell's centre and right
// rail) holds the open room's open sanctions for its owner and mods (re-read on `moderation.changed` and after each
// action), the dialog, the lift dialog, and the mod's short notice; ModButtons draws MUTE / LIFT MUTE / CHANGE MUTE /
// SUSPEND / BAN in the member menu and on the name card opened from a message (mod-rules.ts modOffer decides which);
// ModList is the MUTED AND BANNED section under PEOPLE, with LIFT, CHANGE, BAN on a suspended row, and HISTORY; MuteNotice
// takes the composer's place for a muted person and comes back by itself when the time is up.
// Why: Jason's ask (MC "Ends with"): an owner or mod clicks a person's name, picks MUTE, SUSPEND or BAN, how long and why.
// Words: mod-rules.ts (the owner's decisions of 2026-12-04: only the owner bans; the person reads "a mod", never the name).
// Every button is at least 40 px tall on a phone (Mod.css).
// How to tell it works: mod-rules.test.ts (the rules and words), mod-controls.test.tsx (the dialog), e2e/mod-controls.mjs.
// What makes it stale: appeals (M4), the member menu or name card changing shape, a new kind of sanction.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Room, RoomMember, Sanction, SanctionKind } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { RefusalText } from "./RefusalText";
import type { Refusal } from "./refusal-help";
import {
  QUICK_REASONS, REASON_MAX, banCodesLine, dialogLine, dialogTitle, doneNotice, lengthChoices, modOffer, modRefusalHelp, muteNotice,
  reasonFrom, reasonReady, rowWhat, seesLine, whenWords, type ModContext as Rules, type ModTarget,
} from "./mod-rules";
import "./Mod.css";

/** What the dialog is about: issue (or change) `kind` on `target`, or lift `lift`. */
type Asking =
  | { mode: "issue"; kind: SanctionKind; target: ModTarget; change?: Sanction }
  | { mode: "lift"; sanction: Sanction };

interface ModState {
  rules: Rules;
  /** Open the dialog (the pop-up that asked closes itself first). */
  ask: (a: Asking) => void;
  /** The room's sanctions, read again. */
  refresh: () => void;
  /** The open room read again (my own mute began, changed, ended or was lifted). */
  roomStale: () => void;
}
const Ctx = createContext<ModState | null>(null);
export const useMod = () => useContext(Ctx);

const errOf = (e: unknown, fallback: string): Refusal =>
  modRefusalHelp(e instanceof ApiRequestError ? e.status : undefined, e instanceof Error && e.message ? e.message : fallback);

/** Around the shell: the open room's sanctions for its owner and mods, the dialogs, the short notice. */
export function ModProvider({ room, meId, onRoomStale, children }: { room?: Room; meId?: string; onRoomStale: () => void; children: ReactNode }) {
  const [open, setOpen] = useState<Sanction[]>([]);
  const [asking, setAsking] = useState<Asking>();
  const [toast, setToast] = useState<string>();
  const staff = !!room && !room.dm && (room.myRole === "owner" || room.myRole === "mod") && !api.isMock;
  const roomId = room?.id;
  const reads = useRef(0);
  const refresh = useCallback(() => {
    if (!staff || !roomId) { setOpen([]); return; }
    const mine = ++reads.current;
    api.listSanctions(roomId, { state: "open", limit: 100 })
      .then((p) => { if (mine === reads.current) setOpen(p.sanctions); })
      .catch(() => undefined);
  }, [staff, roomId]);
  useEffect(() => { refresh(); }, [refresh]);
  // moderation.changed (ids only) reaches the owner and mods on the member channel: read the list again. A moderation
  // notice to me about the open room (my mute began, changed or was lifted): read the room again (its myStanding).
  // One subscription from mount to unmount (read through refs), as the shell's other empty ones (HomePage.test.ts).
  const stale = useRef(onRoomStale);
  stale.current = onRoomStale;
  const latest = useRef({ roomId, refresh });
  latest.current = { roomId, refresh };
  useEffect(() => api.subscribe([], (ev) => {
    const { roomId: open, refresh: again } = latest.current;
    if (ev.event === "moderation.changed" && (ev.data as { roomId?: string }).roomId === open) again();
    const n = ev.data as { kind?: string; roomId?: string } | undefined;
    if (ev.event === "notification.created" && n?.kind === "moderation" && n.roomId === open) stale.current();
  }), []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(undefined), 6000); return () => clearTimeout(t); }, [toast]);
  const rules: Rules = useMemo(() => ({
    room: room ? { id: room.id, name: room.name, dm: room.dm, myRole: room.myRole } : undefined, meId, isMock: api.isMock, open,
  }), [room, meId, open]);
  const value = useMemo(() => ({ rules, ask: setAsking, refresh, roomStale: () => stale.current() }), [rules, refresh]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {asking && room && createPortal(
        asking.mode === "issue"
          ? <IssueDialog room={room} asking={asking} onClose={() => setAsking(undefined)} onDone={(text) => { setAsking(undefined); setToast(text); refresh(); }} />
          : <LiftDialog room={room} sanction={asking.sanction} onClose={() => setAsking(undefined)} onDone={(text) => { setAsking(undefined); setToast(text); refresh(); }} />,
        document.body,
      )}
      {toast && createPortal(<div className="mod-toast" role="status">{toast}</div>, document.body)}
    </Ctx.Provider>
  );
}

/** A native modal <dialog>, opened on mount, closed by Escape and the backdrop (as the name card). */
function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => { if (d?.open) d.close(); };
  }, []);
  return {
    ref,
    onCancel: (e: React.SyntheticEvent) => { e.preventDefault(); onClose(); },
    onClick: (e: React.MouseEvent) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); },
    onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation(),
  };
}

function IssueDialog({ room, asking, onClose, onDone }: {
  room: Room; asking: Extract<Asking, { mode: "issue" }>; onClose: () => void; onDone: (text: string) => void;
}) {
  const { kind, target, change } = asking;
  const choices = lengthChoices(kind, room.myRole);
  const [length, setLength] = useState<number | null | undefined>(choices.find((c) => c.preselected)?.seconds);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal>();
  const modal = useModal(onClose);
  const titleId = `mod-dialog-${kind}`;
  async function send() {
    setBusy(true);
    setError(undefined);
    try {
      const made = await api.createSanction(room.id, {
        target: { type: "user", id: target.id }, kind, reason: reason.trim(), ...(kind !== "ban" && length != null ? { duration: length } : {}),
      }) as Sanction;
      onDone(doneNotice(kind, target.name, made.expiresAt, new Date()));
    } catch (e) {
      setError(errOf(e, "Couldn't do that."));
      setBusy(false);
    }
  }
  return (
    <dialog ref={modal.ref} className="mod-dialog" aria-labelledby={titleId} onClose={onClose} onCancel={modal.onCancel} onClick={modal.onClick} onKeyDown={modal.onKeyDown}>
      <form className="mod-dialog-inner" onSubmit={(e) => { e.preventDefault(); if (reasonReady(reason) && !busy) void send(); }}>
        <h2 id={titleId} className="pix mod-title">{dialogTitle(kind, target.name, room.name, !!change)}</h2>
        <p className="mod-line">{dialogLine(kind, target.name)}</p>
        {choices.length > 0 && (
          <fieldset className="mod-lengths">
            <legend className="pix">HOW LONG</legend>
            {choices.map((c) => (
              <label key={c.label} className={`mod-pill${length === c.seconds ? " on" : ""}`}>
                <input type="radio" name="mod-length" checked={length === c.seconds} onChange={() => setLength(c.seconds)} />
                {c.label}
              </label>
            ))}
          </fieldset>
        )}
        <div className="mod-quick" role="group" aria-label="Quick reasons">
          {QUICK_REASONS.map((r) => <button key={r} type="button" className="mod-pill" onClick={() => setReason(r)}>{r}</button>)}
        </div>
        <label className="mod-reason">
          <span className="pix">REASON</span>
          <textarea value={reason} maxLength={REASON_MAX} rows={3} onChange={(e) => setReason(e.target.value)} placeholder="Why (3 to 500 characters)" />
          <span className="mod-count muted">{reason.trim().length} / {REASON_MAX}</span>
        </label>
        <p className="mod-line muted">{seesLine(target.name, room.myRole)}</p>
        {kind === "ban" && <p className="mod-line muted">{banCodesLine(target.name)}</p>}
        {error && <p className="compose-error" role="alert"><RefusalText r={error} /></p>}
        <div className="row mod-actions">
          <button type="button" className="btn btn-ghost pix" onClick={onClose}>CANCEL</button>
          <button type="submit" className="btn pix mod-go" disabled={!reasonReady(reason) || busy}>
            {busy ? "…" : change ? `CHANGE ${kind === "mute" ? "MUTE" : "SUSPENSION"}` : kind.toUpperCase()}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function LiftDialog({ room, sanction, onClose, onDone }: { room: Room; sanction: Sanction; onClose: () => void; onDone: (text: string) => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal>();
  const modal = useModal(onClose);
  const noun = sanction.kind === "suspend" ? "suspension" : sanction.kind;
  async function lift() {
    setBusy(true);
    setError(undefined);
    try {
      await api.liftSanction(room.id, sanction.id, note.trim() || undefined);
      onDone(`${sanction.target.name}'s ${noun} is lifted.`);
    } catch (e) {
      setError(errOf(e, "Couldn't lift it."));
      setBusy(false);
    }
  }
  return (
    <dialog ref={modal.ref} className="mod-dialog" aria-labelledby="mod-lift-title" onClose={onClose} onCancel={modal.onCancel} onClick={modal.onClick} onKeyDown={modal.onKeyDown}>
      <form className="mod-dialog-inner" onSubmit={(e) => { e.preventDefault(); if (!busy) void lift(); }}>
        <h2 id="mod-lift-title" className="pix mod-title">{`LIFT ${sanction.target.name.toUpperCase()}'S ${noun.toUpperCase()}?`}</h2>
        <label className="mod-reason">
          <span className="pix">A NOTE FOR THEM (OPTIONAL)</span>
          <textarea value={note} maxLength={REASON_MAX} rows={2} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && <p className="compose-error" role="alert"><RefusalText r={error} /></p>}
        <div className="row mod-actions">
          <button type="button" className="btn btn-ghost pix" onClick={onClose}>CANCEL</button>
          <button type="submit" className="btn pix mod-go" disabled={busy}>{busy ? "…" : "LIFT"}</button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * The mod buttons for one person, in a pop-up (the member menu, or the name card opened from a message). `onPick` closes
 * the pop-up before the dialog opens. Nothing is drawn where the server would refuse (mod-rules.ts modOffer).
 */
export function ModButtons({ target, onPick }: { target: ModTarget; onPick: () => void }) {
  const mod = useMod();
  if (!mod) return null;
  const offer = modOffer(mod.rules, target);
  if (!offer) return null;
  const go = (a: Asking) => { onPick(); mod.ask(a); };
  return (
    <span className="mod-buttons" role="group" aria-label={`Mod actions for ${target.name}`}>
      {offer.mute && <button type="button" className="send pix mod-btn" onClick={() => go({ mode: "issue", kind: "mute", target })}>MUTE</button>}
      {offer.muted && <button type="button" className="send pix mod-btn" onClick={() => go({ mode: "lift", sanction: offer.muted! })}>LIFT MUTE</button>}
      {offer.muted && offer.changeMute && (
        <button type="button" className="send pix mod-btn" onClick={() => go({ mode: "issue", kind: "mute", target, change: offer.muted })}>CHANGE MUTE</button>
      )}
      {offer.suspend && <button type="button" className="send pix mod-btn" onClick={() => go({ mode: "issue", kind: "suspend", target })}>SUSPEND</button>}
      {offer.ban && <button type="button" className="send pix mod-btn mod-ban" onClick={() => go({ mode: "issue", kind: "ban", target })}>BAN</button>}
    </span>
  );
}

/** The MUTED tag on a person's row in PEOPLE (owner and mods only: the list is theirs). */
export function MutedTag({ id }: { id: string }) {
  const mod = useMod();
  if (!mod?.rules.open.some((s) => s.kind === "mute" && s.target.id === id)) return null;
  return <span className="role pix mod-muted-tag" title="Muted here">MUTED</span>;
}

/** MUTED AND BANNED under PEOPLE, for the room's owner and mods: who, what, until when, the reason, who did it, the buttons; HISTORY. */
export function ModList({ members }: { members: RoomMember[] }) {
  const mod = useMod();
  const [history, setHistory] = useState<Sanction[]>();
  const room = mod?.rules.room;
  if (!mod || !room || room.dm || (room.myRole !== "owner" && room.myRole !== "mod") || mod.rules.isMock) return null;
  const now = new Date();
  const owner = room.myRole === "owner";
  const mayTouch = (s: Sanction) => owner || (s.byRole === "mod" && s.kind !== "ban");
  const showHistory = async () => {
    if (history) { setHistory(undefined); return; }
    try { setHistory((await api.listSanctions(room.id, { state: "all", limit: 50 })).sanctions.filter((s) => s.endedHow)); } catch { setHistory([]); }
  };
  const row = (s: Sanction, ended: boolean) => {
    const inRoom = members.some((m) => m.type === "user" && m.id === s.target.id);
    const target: ModTarget = { type: "user", id: s.target.id, name: s.target.name, inRoom, role: members.find((m) => m.id === s.target.id)?.role };
    return (
      <li key={s.id} className="mod-row">
        <span className="mod-row-head"><b>{s.target.name}</b> <span className="muted">{rowWhat(s, now)}</span></span>
        {/* The room's staff read who did it, by name ("Reason from Dana (mod): ..."); the reason is plain text, never a link. */}
        <span className="mod-row-reason">{s.by ? `Reason from ${s.by.name} (${s.byRole === "owner" ? "owner" : "mod"}): ${s.reason}` : reasonFrom(s.byRole, s.reason)}</span>
        {s.endedHow === "lifted" && s.endReason && <span className="mod-row-reason muted">Lift note: {s.endReason}</span>}
        {!ended && mayTouch(s) && (
          <span className="row mod-row-btns">
            <button type="button" className="send pix mod-btn" onClick={() => mod.ask({ mode: "lift", sanction: s })}>LIFT</button>
            {s.kind !== "ban" && (
              <button type="button" className="send pix mod-btn" onClick={() => mod.ask({ mode: "issue", kind: s.kind, target, change: s })}>CHANGE</button>
            )}
            {s.kind === "suspend" && owner && (
              <button type="button" className="send pix mod-btn mod-ban" onClick={() => mod.ask({ mode: "issue", kind: "ban", target })}>BAN</button>
            )}
          </span>
        )}
      </li>
    );
  };
  return (
    <section className="mod-list" aria-label="Muted and banned">
      <h4 className="pix">MUTED AND BANNED</h4>
      {mod.rules.open.length === 0 && <p className="muted small mod-none">Nobody here is muted, suspended or banned.</p>}
      <ul>{mod.rules.open.map((s) => row(s, false))}</ul>
      <button type="button" className="older pix mod-history-btn" aria-expanded={!!history} onClick={() => void showHistory()}>{history ? "▲ HIDE HISTORY" : "▼ HISTORY"}</button>
      {history && (history.length ? <ul className="mod-history">{history.map((s) => row(s, true))}</ul> : <p className="muted small">Nothing has ended here yet.</p>)}
    </section>
  );
}

/**
 * MC section 3: a muted person's box, in place of the composer: "You are muted in #shop until Tue 9:15 PM. Reason from a
 * mod: ...". When the time is up, `onOver` re-reads the room (the box comes back by itself).
 */
export function MuteNotice({ room }: { room: Room }) {
  const s = room.myStanding;
  const mod = useMod();
  const over = useRef(mod?.roomStale);
  over.current = mod?.roomStale;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!s?.until) return;
    // Never longer than an hour (then it checks again); a little past the end, so the server agrees it is over.
    const left = new Date(s.until).getTime() - Date.now();
    const t = setTimeout(() => { if (left > 3_600_000) tick((x) => x + 1); else over.current?.(); }, Math.max(500, Math.min(left + 500, 3_600_000)));
    return () => clearTimeout(t);
  });
  if (!s) return null;
  return (
    <div className="mod-muted" role="status">
      <p>{muteNotice(room.name, { until: s.until, byRole: s.byRole, reason: s.reason }, new Date())}</p>
      <p className="muted small">You can still read. The owner or a mod can lift it.</p>
    </div>
  );
}

export { whenWords };
