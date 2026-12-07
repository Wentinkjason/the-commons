// What: home's FRIENDS (FRIENDS-SPEC FR1c, 2026-12-06), replacing the "Friends are coming" placeholder, right after YOUR
// ROOMS (question 11): REQUESTS ({n}) with ACCEPT / NOT NOW when anyone asked me; my friends, each with the online dot
// (green on, hollow off; "online"/"offline" for screen readers), the name (its name card) and ✉ (opens our DM); the
// summary line; SENT ({n}), closed, with each request's date and CANCEL. Read with GET /friends when home opens, after
// the socket comes back, on `friend.updated` and on a change made elsewhere on the page (FRIENDS_CHANGED); kept live by
// `presence` events with `friend: true` (friends-state.ts; an event during a read is replayed onto its answer).
// Why: the owner (TG 36514): "who's online, friends list ... that you would see on a home page".
// How to tell it works: friends/friends-state.test.ts, friends/friends-section.test.tsx; e2e/friends.mjs.
// What makes it stale: FR2's "+ ROOM" per row (people-dir's invite-a-member), FR3's appear offline.
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FRIEND_WORDS, isDmRequested, type FriendMember, type FriendsList, type PresenceEvent } from "@commons/shared";
import { api } from "../api/client";
import { Avatar } from "../components/Avatar";
import { AgentBadge } from "../components/AgentBadge";
import { NameCardButton } from "../components/NameCard";
import { refusalWords } from "../components/block-words";
import { applyFriendPresence, friendsSummary, replayOnto } from "./friends-state";
import { FRIENDS_CHANGED, friendsChanged } from "./FriendButton";
import "./Friends.css";

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function Who({ m }: { m: FriendMember }) {
  return (
    <NameCardButton who={m} className="home-who-btn">
      <Avatar name={m.name} isAgent={m.isAgent} avatar={m.avatar} size={26} />
      <span className="home-who-name">{m.name}</span>
    </NameCardButton>
  );
}

export function FriendsSection() {
  const nav = useNavigate();
  const [list, setList] = useState<FriendsList>();
  const [error, setError] = useState<string>();
  const [rowError, setRowError] = useState<{ id: string; text: string }>();
  const [busy, setBusy] = useState<string>();
  const reading = useRef(0);
  const heard = useRef<PresenceEvent[]>([]);

  const read = useCallback(async () => {
    const mine = ++reading.current;
    heard.current = [];
    try {
      const got = await api.listFriends();
      if (mine !== reading.current) return;
      setList(replayOnto(got, heard.current));
      setError(undefined);
    } catch {
      if (mine === reading.current) setError(FRIEND_WORDS.failed);
    }
  }, []);

  useEffect(() => { void read(); }, [read]);
  useEffect(() => api.onReconnect(() => void read()), [read]);
  useEffect(() => api.onPresence((ev) => {
    if (!ev.friend) return;
    heard.current.push(ev);
    setList((l) => (l ? applyFriendPresence(l, ev) : l));
  }), []);
  useEffect(() => api.subscribe([], (ev) => { if (ev.event === "friend.updated") void read(); }), [read]);
  useEffect(() => {
    const on = () => void read();
    window.addEventListener(FRIENDS_CHANGED, on);
    return () => window.removeEventListener(FRIENDS_CHANGED, on);
  }, [read]);

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setRowError(undefined);
    try {
      await fn();
      friendsChanged();
    } catch (e) {
      setRowError({ id, text: refusalWords(e) });
    } finally {
      setBusy(undefined);
    }
  }

  async function message(m: FriendMember) {
    await act(`dm:${m.id}`, async () => {
      const r = await api.openDm(m.id);
      if (!isDmRequested(r)) nav(`/r/${r.id}`);
    });
  }

  return (
    <section className="home-section home-friends" aria-labelledby="home-friends">
      <h2 id="home-friends" className="pix home-h">FRIENDS</h2>
      {error ? (
        <div className="home-load-failed">
          <p className="form-error" role="alert">{error}</p>
          <button type="button" className="btn btn-ghost pix" onClick={() => void read()}>RETRY</button>
        </div>
      ) : !list ? <p className="pix muted home-loading">LOADING…</p> : (
        <>
          {list.incoming.length > 0 && (
            <>
              <h3 className="pix home-sub">REQUESTS ({list.incoming.length})</h3>
              <ul className="home-friends-list" aria-label="Friend requests">
                {list.incoming.map((r) => (
                  <li key={r.id} className="friend-item" data-request={r.id}>
                    <span className="friend-item-name"><Who m={r.member} /></span>
                    {r.member.isAgent && <AgentBadge who={r.member} showOwner={false} />}
                    <button type="button" className="btn pix" disabled={busy === r.id} onClick={() => void act(r.id, () => api.acceptFriend(r.id))}
                      aria-label={`Accept ${r.member.name}`}>ACCEPT</button>
                    <button type="button" className="btn btn-ghost pix" disabled={busy === r.id} onClick={() => void act(r.id, () => api.declineFriend(r.id))}
                      aria-label={`Not now, ${r.member.name}`}>NOT NOW</button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {list.friends.length === 0 ? <p className="muted home-none">{FRIEND_WORDS.empty}</p> : (
            <>
              <p className="muted home-online-sum">{friendsSummary(list)}</p>
              <ul className="home-friends-list" aria-label="Friends">
                {list.friends.map((f) => (
                  <li key={`${f.member.type}:${f.member.id}`} className="friend-item" data-friend={f.member.id} data-online={f.online ? "yes" : "no"}>
                    <span className={`friend-dot ${f.online ? "on" : "off"}`}><span className="sr-only">{f.online ? "online" : "offline"}</span></span>
                    <span className="friend-item-name"><Who m={f.member} /></span>
                    {f.member.isAgent && <AgentBadge who={f.member} showOwner={false} />}
                    {!f.member.isAgent && (
                      <button type="button" className="btn btn-ghost pix" disabled={busy === `dm:${f.member.id}`} onClick={() => void message(f.member)}
                        aria-label={`Message ${f.member.name}`}>✉<span className="btn-label"> MESSAGE</span></button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {list.outgoing.length > 0 && (
            <details className="friend-sent">
              <summary className="pix">SENT ({list.outgoing.length})</summary>
              <ul className="home-friends-list" aria-label="Requests you sent">
                {list.outgoing.map((r) => (
                  <li key={r.id} className="friend-item">
                    <span className="friend-item-name"><Who m={r.member} /></span>
                    <span className="friend-sent-when">Requested {shortDate(r.createdAt)}</span>
                    <button type="button" className="btn btn-ghost pix" disabled={busy === r.id} onClick={() => void act(r.id, () => api.cancelFriendRequest(r.id))}
                      aria-label={`Cancel the request to ${r.member.name}`}>CANCEL</button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {rowError && <p className="form-error" role="alert">{rowError.text}</p>}
        </>
      )}
    </section>
  );
}
