// / and /r/:roomId — the three-column shell: RoomList | RoomView | MemberPanel.
// Below 1100px the member panel becomes a right drawer; below 760px the room list becomes a left
// drawer and the room view takes the whole screen (phone layout).
// Live: message.created bumps unread on rooms you're not looking at; member.joined/left keep the open
// room's member panel current (the real API sends a RoomMember as the event data).
// S7: member.updated (name/avatar change) replaces that member; my own entry takes my newest profile (live/members.ts).
// Repair: the room list re-reads GET /rooms (with retries) when any event arrives for a room it doesn't have (a DM
// someone just opened with me) and after the socket reconnects (anything opened or posted during the gap).
// Review round 2: the room id from the URL is canonicalised once here (api/ids.ts), so a hand-typed uppercase
// /r/<ID> still matches the lowercase ids in events and in the room list.
// Room delete (2026-12-02): room.deleted (or my own delete) drops the room from the list on every open tab, and the
// open room is left with a notice; a restore arrives as member.joined for a room the list lacks, so it reloads.
// Repair (2026-12-02): a tab that missed room.deleted leaves the open room when a re-read list (after a reconnect, or
// after the hub refused a subscribe for a listed room, api.onRefused) no longer has it.
import { ROOM_RESTORE_DAYS, type RoomMember, type Room, type RoomSummary } from "@commons/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { applyRoomDeleted, nextRoomPath } from "../live/room-delete";
import "../components/RoomDelete.css";
import { api } from "../api/client";
import { canonId } from "../api/ids";
import { useAuth } from "../auth";
import { MemberPanel } from "../components/MemberPanel";
import { RoomList } from "../components/RoomList";
import { RoomView } from "../components/RoomView";
import { applyMemberUpdate, applyMemberUpdateToRoom, applyMemberUpdateToRooms, useMyProfileSync } from "../live/members";
import { roomListLiveDeps, subscribeRoomList } from "../live/room-list-live";

export function HomePage() {
  const { me, refreshMe } = useAuth();
  const roomId = canonId(useParams().roomId); // the URL is the edge: every compare below sees the API's spelling
  const loc = useLocation();
  const nav = useNavigate();
  const [rooms, setRooms] = useState<RoomSummary[]>();
  const [room, setRoom] = useState<Room>();
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [drawer, setDrawer] = useState<"rooms" | "members" | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.listRooms().then(setRooms).catch((e) => setError(e instanceof Error ? e.message : "Couldn't load rooms."));
  }, []);

  const activeId = roomId ?? rooms?.find((r) => !r.dm)?.id ?? rooms?.[0]?.id;
  const onMemberUpdated = useMyProfileSync(me, setMembers, refreshMe); // S7: my own entry = my newest profile

  // Room delete (2026-12-02): a room.deleted event (any member's tab, any device) or my own DELETE ROOM's 204 drops the
  // room from the list; if it is the open room, the page leaves it with a notice. Read through refs so the socket
  // handler and RoomView's callback always see the current list and room (live/room-delete.ts holds the rules).
  const [notice, setNotice] = useState<{ text: string; mine: boolean }>();
  const latest = useRef({ rooms, activeId });
  latest.current = { rooms, activeId };
  // `after`: the room was found missing from a re-read list (GET /rooms), not announced by room.deleted, so the page
  // can't tell a delete from a removal: the notice says either, and the next room comes from that list.
  const roomGone = useCallback((id: string, mine: boolean, name?: string, after?: RoomSummary[]) => {
    const out = applyRoomDeleted(latest.current.rooms, id, latest.current.activeId);
    setRooms((prev) => applyRoomDeleted(prev, id, undefined).rooms);
    const shown = name ?? out.name;
    // My own 204 may land after the event (the API publishes before it answers): its notice wins either way.
    if (mine) {
      setNotice({ text: `You deleted #${shown ?? "that room"}. You can restore it from your profile for ${ROOM_RESTORE_DAYS} days.`, mine: true });
    } else if (out.leave && after) {
      setNotice({ text: `#${shown ?? "This room"} is gone: it was deleted, or you're no longer in it.`, mine: false });
    } else if (out.leave) {
      setNotice({ text: `#${shown ?? "This room"} was deleted.`, mine: false });
    }
    if (out.leave) {
      setRoom(undefined);
      setMembers([]);
      nav(nextRoomPath(after ?? out.rooms), { replace: true });
    }
  }, [nav]);

  // Re-read the list after something this tab missed. One request at a time (a burst of events asks once more at
  // the end, not once each); a failure retries after 1 s, 2 s, 4 s instead of being dropped.
  const reloadState = useRef({ busy: false, again: false });
  const reloadRooms = useCallback(function reload() {
    const st = reloadState.current;
    if (st.busy) { st.again = true; return; }
    st.busy = true;
    let tries = 0;
    const attempt = () => {
      api.listRooms()
        .then((list) => {
          // Room delete repair (2026-12-02, verifier): a tab that missed room.deleted (socket down at the time, or the
          // event fell between the list's unsubscribe and re-subscribe) learns it here: the open room was listed and
          // the fresh list lacks it, so leave it the way room.deleted does instead of keeping a dead room on screen.
          const { rooms: before, activeId: open } = latest.current;
          if (open && before?.some((r) => r.id === open) && !list.some((r) => r.id === open)) roomGone(open, false, undefined, list);
          setRooms(list);
          st.busy = false;
          if (st.again) { st.again = false; reload(); }
        })
        .catch(() => {
          if (tries < 3) setTimeout(attempt, 1000 * 2 ** tries++);
          else { st.busy = false; st.again = false; }
        });
    };
    attempt();
  }, [roomGone]);
  useEffect(() => api.onReconnect(reloadRooms), [reloadRooms]);
  // The hub refused a subscribe for good for a room this list has (deleted or removed while this tab didn't hear it):
  // re-read, which leaves it if it is the open room (above).
  useEffect(() => api.onRefused((ids) => {
    if (ids.some((id) => latest.current.rooms?.some((r) => r.id === id))) reloadRooms();
  }), [reloadRooms]);

  useEffect(() => {
    if (!activeId) return;
    let live = true;
    setRoom(undefined);
    Promise.all([api.getRoom(activeId), api.listMembers(activeId)])
      .then(([r, m]) => { if (live) { setRoom(r); setMembers(m); setError(undefined); } })
      .catch(() => live && setError("That room doesn't exist or you're not in it."));
    return () => { live = false; };
  }, [activeId]);

  useEffect(() => { setDrawer(null); }, [loc.pathname]);

  // Unread counts for rooms you're not looking at; member list for the one you are. The subscription and the deps it
  // re-runs on live in live/room-list-live.ts, so the random-walk gate drives the same re-subscribe on every room click.
  useEffect(() => {
    return subscribeRoomList(api, rooms, (ev) => {
      if (!rooms) return;
      if (ev.event === "room.deleted") {
        roomGone(ev.roomId, false); // a room the list doesn't have is already gone: nothing to reload
      } else if (ev.event !== "notification.created" && !rooms.some((r) => r.id === ev.roomId)) {
        // S4: an event for a room this list doesn't have: I was just added to it (someone opened a DM with me, and
        // maybe already wrote). Reload, which re-subscribes and brings the room's unread count with it.
        reloadRooms();
      } else if (ev.event === "message.created" && ev.roomId !== activeId) {
        setRooms((prev) => prev?.map((r) => (r.id === ev.roomId ? { ...r, unread: r.unread + 1 } : r)));
      } else if ((ev.event === "member.joined" || ev.event === "member.left") && ev.roomId === activeId) {
        const m = ev.data as RoomMember;
        setMembers((prev) => {
          const rest = prev.filter((x) => !(x.type === m.type && x.id === m.id));
          return ev.event === "member.joined" ? [...rest, m] : rest;
        });
      } else if (ev.event === "member.updated") {
        // S7: someone changed name/avatar. Open room's members + any DM row showing them (live/members.ts).
        const m = ev.data as RoomMember;
        if (ev.roomId === activeId) setMembers((prev) => applyMemberUpdate(prev, m));
        setRooms((prev) => applyMemberUpdateToRooms(prev, m));
        setRoom((prev) => prev && applyMemberUpdateToRoom(prev, m)); // the open DM's header + composer label
        onMemberUpdated(m);
      }
    });
  }, roomListLiveDeps(rooms, activeId)); // eslint-disable-line react-hooks/exhaustive-deps

  const onRead = useCallback((id: string, messageId: string) => {
    setRooms((prev) => prev?.map((r) => (r.id === id ? { ...r, unread: 0, lastReadMessageId: messageId } : r)));
    void api.markRead(id, messageId).catch(() => undefined);
  }, []);

  const onCreateRoom = useCallback(async (name: string) => {
    const r = await api.createRoom({ name, visibility: "private" });
    setRooms((prev) => [r, ...(prev ?? []).filter((x) => x.id !== r.id)]);
    nav(`/r/${r.id}`);
  }, [nav]);

  // S4: MESSAGE in the member panel opens (or reopens) the DM with that person and goes there.
  const onMessage = useCallback(async (m: RoomMember) => {
    const r = await api.openDm(m.id);
    setRooms((prev) => (prev?.some((x) => x.id === r.id) ? prev : [r, ...(prev ?? [])]));
    nav(`/r/${r.id}`);
  }, [nav]);

  if (rooms && rooms.length > 0 && !roomId && activeId) return <Navigate to={`/r/${activeId}`} replace />;

  return (
    <div className={`app${drawer ? ` drawer-${drawer}` : ""}`}>
      <aside className="rail-left">
        <RoomList rooms={rooms ?? []} activeId={activeId} me={me} onNavigate={() => setDrawer(null)} onCreateRoom={onCreateRoom} />
      </aside>
      <main className="center">
        {notice && (
          <div className="room-notice" role="status">
            <span>{notice.text}</span>
            {notice.mine && <Link to="/profile">PROFILE</Link>}
            <button type="button" className="iconbtn" aria-label="Dismiss" onClick={() => setNotice(undefined)}>✕</button>
          </div>
        )}
        {room && me ? (
          <RoomView
            key={room.id}
            room={room}
            members={members}
            meId={me.id}
            meName={me.displayName}
            onOpenRooms={() => setDrawer("rooms")}
            onOpenMembers={() => setDrawer("members")}
            onRead={onRead}
            onDeleted={(id) => roomGone(id, true, room.name)}
          />
        ) : (
          <div className="empty">
            <button type="button" className="iconbtn only-phone" onClick={() => setDrawer("rooms")} aria-label="Open rooms">☰</button>
            <p className="pix muted">{error ?? (rooms && rooms.length === 0 ? "NO ROOMS YET. MAKE ONE (+ NEW ROOM) OR OPEN AN INVITE LINK." : "LOADING…")}</p>
          </div>
        )}
      </main>
      <aside className="rail-right">
        <MemberPanel members={members} meId={me?.id} onMessage={room?.dm ? undefined : onMessage} />
      </aside>
      {drawer && <div className="scrim" onClick={() => setDrawer(null)} aria-hidden="true" />}
    </div>
  );
}
