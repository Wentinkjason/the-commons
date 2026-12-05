// What: BLOCK / UNBLOCK for a person (owner decision 2026-12-04 item 7), on the name card (NameCard.tsx) and a person's
// page (pages/ProfilePages.tsx). Never for myself or an agent (a block is between two people; blocking a person covers
// their agents). BLOCK asks first, in place ("Block Sam? ..." with BLOCK and CANCEL); once blocked it says so with UNBLOCK.
// Whether I blocked them is read from my list (GET /blocks: mine only, so nothing about them is learned). A refusal shows
// the API's sentence (block-words.ts blockRefusal: the 404 for someone I share nothing with, the 409 at 500).
// Why: decision 7, "block/unblock on the name card or profile" (the slice's brief), and BLOCKED PEOPLE in settings.
// How to tell it works: components/block-button.test.tsx; e2e/blocks.mjs clicks it on a card and on a page.
// What makes it stale: FRIENDS-SPEC's friend button joining it (the spec puts BLOCK in a ⋯ menu then).
import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { BLOCK_CONFIRM, blockRefusal, blockedLine } from "./block-words";

export function BlockButton({ who, className }: { who: { type: string; id: string; name: string }; className?: string }) {
  const { me } = useAuth();
  const person = who.type === "user" && !!me && me.id !== who.id;
  const [blocked, setBlocked] = useState<boolean>();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!person) return;
    let live = true;
    api.listBlocks()
      .then((l) => { if (live) setBlocked(l.blocks.some((b) => b.user.id === who.id)); })
      .catch(() => { if (live) setBlocked(false); });
    return () => { live = false; };
  }, [person, who.id]);

  if (!person || blocked === undefined) return null;

  async function run(block: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      if (block) await api.blockPerson(who.id);
      else await api.unblockPerson(who.id);
      setBlocked(block);
      setAsking(false);
    } catch (e) {
      setError(blockRefusal(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`block-ctl${className ? ` ${className}` : ""}`} data-blocked={blocked ? "yes" : "no"}>
      {blocked ? (
        <>
          <p className="block-line" role="status">{blockedLine(who.name)}</p>
          <button type="button" className="btn btn-ghost pix block-btn" disabled={busy} onClick={() => void run(false)}>
            {busy ? "…" : "UNBLOCK"}
          </button>
        </>
      ) : asking ? (
        <>
          <p className="block-line">{BLOCK_CONFIRM(who.name)}</p>
          <span className="block-row">
            <button type="button" className="btn pix block-btn block-yes" disabled={busy} onClick={() => void run(true)} autoFocus>
              {busy ? "…" : "BLOCK"}
            </button>
            <button type="button" className="btn btn-ghost pix block-btn" disabled={busy} onClick={() => setAsking(false)}>CANCEL</button>
          </span>
        </>
      ) : (
        <button type="button" className="btn btn-ghost pix block-btn" onClick={() => setAsking(true)}>BLOCK</button>
      )}
      {error && <p className="form-error block-error" role="alert">{error}</p>}
    </div>
  );
}
