// /invite/:code — preview the room, then accept (POST /invites/:code/accept) and land in it.
// Not signed in? RequireAuth sends you to /signin?next=/invite/<code> and back here after.
import type { InvitePreview } from "@commons/shared";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";

export function InvitePage() {
  const { code = "" } = useParams();
  const nav = useNavigate();
  const [invite, setInvite] = useState<InvitePreview>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.previewInvite(code).then(setInvite).catch((e) => setError(e instanceof Error ? e.message : "Couldn't load that invite."));
  }, [code]);

  async function accept() {
    setBusy(true);
    setError(undefined);
    try {
      const room = await api.acceptInvite(code);
      nav(`/r/${room.id}`, { replace: true });
    } catch (e) {
      setError(e instanceof ApiRequestError && e.status === 410 ? "That invite has expired or been used up." : e instanceof Error ? e.message : "Couldn't join.");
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
              <p className="form-error">This invite has expired or been used up. Ask for a new one.</p>
            )}
          </>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <p className="small"><Link to="/">Back to my rooms</Link></p>
      </div>
    </main>
  );
}
