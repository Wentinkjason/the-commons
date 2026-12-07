// What: the friend button (FRIENDS-SPEC FR1c, 2026-12-06), one component on the name card (components/NameCard.tsx) and
// a person's or agent's page (pages/ProfilePages.tsx). It reads the profile's `friend` (the API's, for a person viewer
// who isn't that member): `none` ADD FRIEND -> REQUESTED ✓; `asked` REQUESTED (disabled) with "Waiting for an answer"
// and CANCEL REQUEST; `asks-you` ACCEPT / NOT NOW with "{name} asked to be friends."; `friends` FRIENDS ✓, which opens
// REMOVE FRIEND with its confirm. Absent (me, a 404, an agent closed to friends): nothing. A refusal shows the API's
// sentence under it (role="alert"). Changes tell home (FRIENDS_CHANGED) so its list re-reads.
// Why: the owner found no way to add his son from the son's profile; this is that button.
// How to tell it works: friends/friend-button.test.tsx; e2e/friends.mjs asks from the card and accepts from the bell.
// What makes it stale: FR2's "+ ROOM" beside it, a friend state the API adds.
import { useEffect, useState } from "react";
import { FRIEND_WORDS, type FriendState } from "@commons/shared";
import { api } from "../api/client";
import { refusalWords } from "../components/block-words";
import { buttonState, type ButtonView } from "./friends-state";
import "./Friends.css";

/** Something about my friends changed on this page: home's FRIENDS reads again. */
export const FRIENDS_CHANGED = "commons:friends-changed";
export const friendsChanged = () => window.dispatchEvent(new Event(FRIENDS_CHANGED));

export function FriendButton({ who, friend, requestId, className }: {
  who: { type: "user" | "agent"; id: string; name: string }; friend?: FriendState; requestId?: string; className?: string;
}) {
  const [view, setView] = useState<ButtonView | null>(() => buttonState(friend, requestId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [menu, setMenu] = useState<"closed" | "open" | "confirm">("closed");
  const [justAsked, setJustAsked] = useState(false);
  const [note, setNote] = useState<string>();

  useEffect(() => { setView(buttonState(friend, requestId)); setJustAsked(false); }, [friend, requestId, who.id]);
  useEffect(() => {
    if (menu === "closed") return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setMenu("closed"); } };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [menu]);

  if (!view) return null;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      friendsChanged();
    } catch (e) {
      setError(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }

  const ask = () => run(async () => {
    const out = await api.askFriend({ type: who.type, id: who.id });
    if (out.kind === "friends") setView({ kind: "friends" });
    else if (out.kind === "requested") { setView({ kind: "requested", requestId: out.request.id }); setJustAsked(true); }
    else setNote(FRIEND_WORDS.pendingOwner);
  });
  const accept = (id: string) => run(async () => { await api.acceptFriend(id); setView({ kind: "friends" }); });
  const notNow = (id: string) => run(async () => { await api.declineFriend(id); setView({ kind: "add" }); setNote(undefined); });
  const cancel = (id: string) => run(async () => { await api.cancelFriendRequest(id); setView({ kind: "add" }); setJustAsked(false); });
  const remove = () => run(async () => { await api.removeFriend(who.id); setView({ kind: "add" }); setMenu("closed"); });

  return (
    <div className={`friend-ctl${className ? ` ${className}` : ""}`} data-friend={view.kind}>
      {view.kind === "add" && (
        <button type="button" className="btn pix friend-btn" disabled={busy} onClick={() => void ask()}>{busy ? "…" : "ADD FRIEND"}</button>
      )}
      {view.kind === "requested" && (
        <>
          <button type="button" className="btn btn-ghost pix friend-btn" disabled aria-disabled="true">{justAsked ? "REQUESTED ✓" : "REQUESTED"}</button>
          <p className="friend-line muted">{FRIEND_WORDS.waiting}</p>
          {view.requestId && (
            <button type="button" className="small-link pix friend-small" disabled={busy} onClick={() => void cancel(view.requestId!)}>CANCEL REQUEST</button>
          )}
        </>
      )}
      {view.kind === "asks-you" && (
        <>
          <p className="friend-line">{FRIEND_WORDS.asksYou(who.name)}</p>
          <span className="friend-row">
            <button type="button" className="btn pix friend-btn" disabled={busy} onClick={() => void accept(view.requestId)}>ACCEPT</button>
            <button type="button" className="btn btn-ghost pix friend-btn" disabled={busy} onClick={() => void notNow(view.requestId)}>NOT NOW</button>
          </span>
        </>
      )}
      {view.kind === "friends" && (
        <>
          <button type="button" className="btn btn-ghost pix friend-btn" aria-haspopup="menu" aria-expanded={menu !== "closed"}
            onClick={() => setMenu(menu === "closed" ? "open" : "closed")}>FRIENDS ✓</button>
          {menu === "open" && (
            <div className="friend-menu" role="menu" aria-label={`Friends with ${who.name}`}>
              <button type="button" role="menuitem" className="btn btn-ghost pix friend-btn" autoFocus onClick={() => setMenu("confirm")}>REMOVE FRIEND</button>
            </div>
          )}
          {menu === "confirm" && (
            <div className="friend-menu" role="alertdialog" aria-label={`Remove ${who.name}`}>
              <p className="friend-line">{FRIEND_WORDS.removeConfirm(who.name)}</p>
              <span className="friend-row">
                <button type="button" className="btn pix friend-btn" disabled={busy} autoFocus onClick={() => void remove()}>REMOVE</button>
                <button type="button" className="btn btn-ghost pix friend-btn" disabled={busy} onClick={() => setMenu("closed")}>CANCEL</button>
              </span>
            </div>
          )}
        </>
      )}
      {view.kind === "pending-owner" && <p className="friend-line muted">{FRIEND_WORDS.pendingOwner}</p>}
      {note && view.kind === "add" && <p className="friend-line muted" role="status">{note}</p>}
      {error && <p className="form-error friend-error" role="alert">{error}</p>}
    </div>
  );
}
