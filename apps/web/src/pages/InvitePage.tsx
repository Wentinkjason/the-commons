// /invite/:code — preview the room, then accept (POST /invites/:code/accept) and land in it.
// Test crew run 3 (UX 31, 2026-12-02): the page is public. Signed out, it shows the invite (the API serves the preview
// without a session for exactly this) and two ways on that keep the invite: MAKE AN ACCOUNT and SIGN IN, both coming
// back here after (?next=/invite/<code>). It used to bounce to a bare sign-in page that never said you were invited.
// Repair (2026-12-02, testers): an invite that is used up, expired or unknown says what to do next: who can make a new
// link and where (components/refusal-help.ts; the API's sentences are unchanged). Signed in or not.
import type { InvitePreview } from "@commons/shared";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { useAuth } from "../auth";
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
  const { me, ready } = useAuth();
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

  const next = encodeURIComponent(`/invite/${code}`);
  return (
    <main className="center-page">
      <div className="box">
        <div className="logo pix">THE<br />COMMONS</div>
        {(!invite || !ready) && !error && <p className="pix muted">LOADING…</p>}
        {invite && ready && (
          <>
            <div className="dialog pix invite-dialog">
              ★ YOU'RE INVITED TO<br />&nbsp;&nbsp;<b>#{invite.room.name.toUpperCase()}</b>
              {invite.invitedBy && <><br />&nbsp;&nbsp;FROM {invite.invitedBy.toUpperCase()}</>}
            </div>
            {invite.room.description && <p>{invite.room.description}</p>}
            {!invite.valid ? (
              !error && <p className="form-error"><RefusalText r={inviteGoneHelp()} /></p>
            ) : me ? (
              <button className="btn pix" type="button" onClick={() => void accept()} disabled={busy}>{busy ? "…" : "▶ JOIN ROOM"}</button>
            ) : (
              <>
                <p>Make an account (or sign in) to join. You'll come straight back here.</p>
                <div className="row invite-ways">
                  <Link className="btn pix" to={`/signup?next=${next}`}>▶ MAKE AN ACCOUNT</Link>
                  <Link className="btn btn-ghost pix" to={`/signin?next=${next}`}>SIGN IN</Link>
                </div>
              </>
            )}
          </>
        )}
        {error && <p className="form-error" role="alert"><RefusalText r={error} /></p>}
        {me && <p className="small"><Link to="/">Back to my rooms</Link></p>}
      </div>
    </main>
  );
}
