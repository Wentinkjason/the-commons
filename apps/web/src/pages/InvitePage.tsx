// /invite/:code — preview the room, then accept (POST /invites/:code/accept) and land in it.
// Test crew run 3 (UX 31, 2026-12-02): the page is public. Signed out, it shows the invite (the API serves the preview
// without a session for exactly this) and two ways on that keep the invite: MAKE AN ACCOUNT and SIGN IN, both coming
// back here after (?next=/invite/<code>). It used to bounce to a bare sign-in page that never said you were invited.
// Repair (2026-12-02, testers): an invite that is used up, expired or unknown says what to do next: who can make a new
// link and where (components/refusal-help.ts; the API's sentences are unchanged). Signed in or not.
// Beta checklist item 7 (2026-12-23): while this page is open the document says referrer "no-referrer"
// (useNoReferrer), so no request it makes carries its address, and so the code, in a Referer header
// (invite-referrer.test.tsx; e2e/invites.mjs checks the requests in Chrome).
import { MOD_SENTENCES, type InvitePreview, type MySanction } from "@commons/shared";
import { useEffect, useLayoutEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { useAuth } from "../auth";
import { inviteGoneHelp, inviteMissingHelp, type Refusal } from "../components/refusal-help";
import { RefusalText } from "../components/RefusalText";
import { modRefusalHelp } from "../components/mod-rules";
import { usePageLoadCount } from "../admin/page-loads"; // d-20261205-082529: a signed-out load, counted (no who)

/**
 * MOD-CONTROLS (2026-12-05, from the merge's screenshots): my own suspension or ban in force for this invite's room, as
 * the refusal an accept would get (its words and next line), or undefined. Read from GET /me/sanctions, my own record,
 * so the page shows it with no JOIN ROOM above it instead of offering a button the API refuses.
 */
export function outOfInviteRoom(roomId: string, mine: readonly MySanction[], now: Date): Refusal | undefined {
  const s = mine.find((x) => x.room.id === roomId && !x.endedAt && (x.kind === "ban"
    || (x.kind === "suspend" && (!x.expiresAt || Date.parse(x.expiresAt) > now.getTime()))));
  if (!s) return undefined;
  return modRefusalHelp(403, s.kind === "ban" ? MOD_SENTENCES.banned : MOD_SENTENCES.suspendedUntil(s.expiresAt ?? ""));
}

/**
 * <meta name="referrer" content="no-referrer"> in the document's head while the calling page is mounted, put back as it
 * was when it unmounts. A layout effect, so it is in place before any of the page's own effects send a request. Why: the
 * page's address holds a room invite code (beta checklist item 7); Caddy's strict-origin-when-cross-origin already keeps
 * the path from other sites, but only where Caddy serves the page, and not from same-origin requests.
 */
export function useNoReferrer() {
  useLayoutEffect(() => {
    const tag = document.createElement("meta");
    tag.name = "referrer";
    tag.content = "no-referrer";
    document.head.appendChild(tag);
    return () => tag.remove();
  }, []);
}

/** A refused preview or accept, in words that say what to do next; anything else as the API words it. */
function inviteRefusal(e: unknown, fallback: string): Refusal {
  if (e instanceof ApiRequestError && e.status === 410) return inviteGoneHelp();
  if (e instanceof ApiRequestError && e.status === 404) return inviteMissingHelp(e.message);
  // MOD-CONTROLS-SPEC (2026-12-04): a suspended or banned person's accept: the API's words and the next line.
  if (e instanceof ApiRequestError && e.status === 403) return modRefusalHelp(403, e.message);
  return { text: e instanceof Error && e.message ? e.message : fallback };
}

export function InvitePage() {
  const { code = "" } = useParams();
  useNoReferrer();
  const { me, ready } = useAuth();
  usePageLoadCount("invite");
  const nav = useNavigate();
  const [invite, setInvite] = useState<InvitePreview>();
  const [error, setError] = useState<Refusal>();
  const [busy, setBusy] = useState(false);
  // MOD-CONTROLS: I'm out of this room (a ban, or a suspension still running): its words, and no JOIN ROOM.
  const [out, setOut] = useState<Refusal>();

  useEffect(() => {
    api.previewInvite(code).then(setInvite).catch((e) => setError(inviteRefusal(e, "Couldn't load that invite.")));
  }, [code]);
  useEffect(() => {
    if (!me || !invite?.valid) return; // the mock answers [] (nobody is sanctioned there)
    let live = true;
    api.mySanctions().then((mine) => { if (live) setOut(outOfInviteRoom(invite.room.id, mine, new Date())); }).catch(() => undefined);
    return () => { live = false; };
  }, [me, invite]);

  async function accept() {
    setBusy(true);
    setError(undefined);
    try {
      const room = await api.acceptInvite(code);
      nav(`/r/${room.id}`, { replace: true });
    } catch (e) {
      // A suspension or ban the page didn't know of (made while it was open): the refusal takes JOIN ROOM's place.
      if (e instanceof ApiRequestError && e.status === 403) { setOut(inviteRefusal(e, "Couldn't join.")); setBusy(false); return; }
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
            ) : me && out ? (
              <p className="form-error invite-out" role="alert"><RefusalText r={out} /></p>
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
