// What: /requests, MESSAGE REQUESTS (owner decision 2026-12-04 item 8): the people I share only a public room with who
// asked to message me (GET /dms/requests, newest first), each with their name (opening their card, where BLOCK is), when
// they asked, ACCEPT (the DM opens: /r/<it>) and DECLINE (quiet: they aren't told; the row goes). Empty: "No one is
// waiting to message you." A new request reaching my socket (notification.created of kind dm.request) reads the list
// again. Reached from the bell's row, the rail's MESSAGE REQUESTS link (DmList.tsx) and BLOCKED PEOPLE on /profile.
// Why: the slice's brief, "the DM request inbox with ACCEPT / DECLINE".
// How to tell it works: components/block-button.test.tsx "MESSAGE REQUESTS" (ACCEPT opens the DM, DECLINE empties it);
// e2e/blocks.mjs against the real API at 390 and 1440 px.
// What makes it stale: FRIENDS-SPEC's friend requests (they get their own list on home, FR1c).
import type { DmRequestView, NotificationView } from "@commons/shared";
import { DM_REQUEST_SENTENCES } from "@commons/shared";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { Avatar } from "../components/Avatar";
import { NameCardButton } from "../components/NameCard";
import { refusalWords } from "../components/block-words";
import { relativeTime } from "../components/notification-state";
import "../components/Profiles.css";

export function DmRequestsPage() {
  const nav = useNavigate();
  const [list, setList] = useState<DmRequestView[]>();
  const [busyId, setBusyId] = useState<string>();
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();

  const load = useCallback(() => {
    api.listDmRequests().then((l) => setList(l.requests)).catch(() => setError("Couldn't load your message requests."));
  }, []);
  useEffect(() => {
    load();
    return api.subscribe([], (ev) => {
      if (ev.event === "notification.created" && (ev.data as NotificationView | undefined)?.kind === "dm.request") load();
    });
  }, [load]);

  async function answer(r: DmRequestView, yes: boolean) {
    setBusyId(r.id);
    setError(undefined);
    setNote(undefined);
    try {
      if (yes) {
        const room = await api.acceptDmRequest(r.id);
        nav(`/r/${room.id}`);
        return;
      }
      await api.declineDmRequest(r.id);
      setList((prev) => (prev ?? []).filter((x) => x.id !== r.id));
      setNote(`You said no to ${r.from.name}. They aren't told.`);
    } catch (e) {
      setError(refusalWords(e));
      load(); // a request no longer open goes from the list
    } finally {
      setBusyId(undefined);
    }
  }

  return (
    <main className="center-page">
      <div className="box dm-requests">
        <div className="row">
          <Link to="/" className="pix small-link">◀ ROOMS</Link>
        </div>
        <h1 className="pix box-title">▶ MESSAGE REQUESTS</h1>
        <p className="muted small">
          Someone you share only a public room with asks before their first message. Accept to open a direct message with
          them; decline and they aren't told.
        </p>
        {!list && !error && <p className="pix muted">LOADING…</p>}
        {list && !list.length && <p className="muted dmr-none">{DM_REQUEST_SENTENCES.none}</p>}
        {!!list?.length && (
          <ul className="dmr-list">
            {list.map((r) => (
              <li key={r.id} className="dmr-row" aria-label={`${r.from.name} asked to message you`}>
                <NameCardButton who={{ type: "user", id: r.from.id, name: r.from.name, isAgent: false, ...(r.from.avatar ? { avatar: r.from.avatar } : {}) }} className="dmr-who">
                  <Avatar name={r.from.name} isAgent={false} avatar={r.from.avatar} size={32} />
                  <span className="dmr-name">{r.from.name}</span>
                </NameCardButton>
                <time className="muted small dmr-when" dateTime={r.createdAt}>asked {relativeTime(r.createdAt)}</time>
                <span className="dmr-actions">
                  <button type="button" className="btn pix" disabled={!!busyId} onClick={() => void answer(r, true)}>
                    {busyId === r.id ? "…" : "ACCEPT"}
                  </button>
                  <button type="button" className="btn btn-ghost pix" disabled={!!busyId} onClick={() => void answer(r, false)}>DECLINE</button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {note && <p className="muted" role="status">{note}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </main>
  );
}
