// What: "Invite a member" in a room's + INVITE (PEOPLE, 2026-12-06): a search box over the same directory as /people
// (GET /rooms/:id/person-invites?q=), each person with INVITE -> INVITED ✓, ALREADY IN for members. Their bell then
// says "{me} invited you to #{room}" with JOIN / NO THANKS. The link (MAKE LINK, SEND THIS LINK) stays below it.
// Why: the owner: "a directory or something where you can send an invite to a chat room"; the room's owner picks a
// person instead of pasting a link somewhere.
// How to tell it works: people/people-view.test.tsx ("+ INVITE's member search"); e2e/people.mjs.
// What makes it stale: the API's search changing (apps/api people/invites.ts roomInviteCandidates).
import { PEOPLE_SENTENCES, type RoomInviteCandidate } from "@commons/shared";
import { useEffect, useId, useState } from "react";
import { api } from "../api/client";
import { Avatar } from "../components/Avatar";
import { slowDownOr } from "../components/block-words";
import { inviteStateWords } from "./people-rules";
import "./People.css";

export function InviteMembers({ roomId, roomName }: { roomId: string; roomName: string }) {
  const id = useId();
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<RoomInviteCandidate[]>();
  const [error, setError] = useState<string>();
  const [line, setLine] = useState<string>();
  const [busy, setBusy] = useState<string>();
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      Promise.resolve().then(() => api.roomInviteCandidates(roomId, q.trim() || undefined))
        .then((r) => { if (live) { setPeople(r.people); setError(undefined); } })
        .catch((e) => { if (live) setError(slowDownOr(e, "Couldn't search.")); });
    }, q ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [roomId, q]);

  async function invite(p: RoomInviteCandidate) {
    if (busy) return;
    setBusy(p.id); setError(undefined); setLine(undefined);
    try {
      await api.invitePerson(roomId, p.id);
      setPeople((prev) => prev?.map((x) => (x.id === p.id ? { ...x, state: "invited" } : x)));
      setLine(PEOPLE_SENTENCES.invited(p.name, roomName));
    } catch (e) {
      setError(slowDownOr(e, "Couldn't send the invite."));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="invite-members">
      <label htmlFor={id} className="pix muted">INVITE A MEMBER</label>
      <input id={id} type="search" className="invite-members-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people by name" autoComplete="off" />
      {error && <span className="compose-error" role="alert">{error}</span>}
      {line && <span className="invite-members-line" role="status">{line}</span>}
      {!people ? <p className="pix muted">LOADING…</p> : people.length === 0 ? (
        // Walk card #39 (2026-12-17): "by that name" only once a name is typed; before that, what the box is for.
        <p className="muted small">{q.trim() ? PEOPLE_SENTENCES.noOne : PEOPLE_SENTENCES.noOneYet}</p>
      ) : (
        <ul className="invite-members-list">
          {people.map((p) => {
            const w = inviteStateWords(p.state);
            return (
              <li key={p.id}>
                <Avatar name={p.name} isAgent={false} avatar={p.avatar} size={24} />
                <span className="invite-members-name" title={p.name}>{p.name}</span>
                {p.sharesRoom && p.online && <span className="person-dot on inline" title="Online now"><span className="sr-only">online now</span></span>}
                <button type="button" className={`btn pix${w.can ? "" : " btn-ghost"}`} disabled={!w.can || !!busy} onClick={() => void invite(p)}
                  aria-label={w.can ? `Invite ${p.name}` : `${p.name}: ${w.label.toLowerCase()}`}>
                  {busy === p.id ? "…" : w.label}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
