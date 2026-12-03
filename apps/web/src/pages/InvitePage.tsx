// /invite/:code — preview the room, then accept (POST /invites/:code/accept) and land in it.
// Not signed in? RequireAuth sends you to /signin?next=/invite/<code> and back here after.
// Repair (2026-12-02, testers): an invite that is used up, expired or unknown says what to do next: who can make a new
// link and where (components/refusal-help.ts; the API's sentences are unchanged).
import type { InvitePreview } from "@commons/shared";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { inviteGoneHelp, inviteMissingHelp, type Refusal } from "../components/refusal-help";
import { RefusalText } from "../components/RefusalText";

/** A refused preview or accept, in words that say what to do next; anything else as the API words it. */
function inviteRefusal(e: unknown, fallback: string): Refusal {
  if (e instanceof ApiRequestError && e.status === 410) return inviteGoneHelp();
  if (e instanceof ApiRequestError && e.status === 404) return inviteMissingHelp(e.message);
  return { text: e instanceof Error && e.message ? e.message : fallback };
}

export function InvitePage() {
  const { code = "" } = useParams();
  const nav = useNavigate();
  const [invite, setInvite] = useState<InvitePreview>();
  const [error, setError] = useState<Refusal>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.previewInvite(code).then(setInvite).catch((e) => setError(inviteRefusal(e, "Couldn't load that invite.")));
  }, [code]);

  async function accept() {
    setBusy(true);
    setError(undefined);
    try {
      const room = await api.acceptInvite(code);
      nav(`/r/${room.id}`, { replace: true });
    } catch (e) {
      setError(inviteRefusal(e, "Couldn't join."));
      setBusy(false);
    }
  }

  return (
    <main className="center-page">
      <div className="box">
        <div className="logo pix">THE<br />COMMONS</div>
        {!invite && !error && <p className="pix muted">LOADING…</p>}
        {invite && (
          <>
            <div className="dialog pix invite-dialog">
              ★ YOU'RE INVITED TO<br />&nbsp;&nbsp;<b>#{invite.room.name.toUpperCase()}</b>
              {invite.invitedBy && <><br />&nbsp;&nbsp;FROM {invite.invitedBy.toUpperCase()}</>}
            </div>
            {invite.room.description && <p>{invite.room.description}</p>}
            {invite.valid ? (
              <button className="btn pix" type="button" onClick={() => void accept()} disabled={busy}>{busy ? "…" : "▶ JOIN ROOM"}</button>
            ) : (
              !error && <p className="form-error"><RefusalText r={inviteGoneHelp()} /></p>
            )}
          </>
        )}
        {error && <p className="form-error" role="alert"><RefusalText r={error} /></p>}
        <p className="small"><Link to="/">Back to my rooms</Link></p>
      </div>
    </main>
  );
}
