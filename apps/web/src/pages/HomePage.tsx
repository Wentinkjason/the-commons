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
// Public rooms (2026-12-02): /browse shows the public rooms in the centre (BrowseRooms; JOIN adds the room here and
// opens it); room.updated changes a room's PUBLIC / PRIVATE tag on every open tab (live/public-rooms.ts), and the
// owner's switch answer does the same at once on theirs.
// Public rooms repair (2026-12-02, verifier): the re-read list after a reconnect also corrects the open room's tag (a
// missed room.updated), a room of mine going public that isn't open (or that this tab missed) gets a notice bar, and
// /browse empties the right rail instead of keeping the last room's members.
// Home page (2026-12-02, PHASE1-SPEC "Home page"): "/" no longer redirects to the first room: the centre shows the home
// page (home/HomeView.tsx) with this shell's room list, socket and drawers around it; /r/:roomId and /browse are as
// before. The shell holds an empty subscription (home/keep-live.ts) so the socket survives home <-> room; the first
// GET /rooms ends the load screen (home/load-gate.ts), and its failure shows the error page.
// PHASE3-SPEC B2b (2026-12-02): /r/:roomId/board[/:boardId] (`board`) shows the room's board (components/BoardView.tsx)
// in the centre instead of its chat, with the same room list, members and socket around it. B3b (2026-12-03):
// /r/:roomId/card/:cardId is the same board view with that card open in a dialog (`cardId`).
// D3 (2026-12-03): /r/:roomId/docs[/:docId] (`docs`) shows the room's documents, or one document edited live
// (components/DocsView.tsx), in the centre the same way.
// SPACES-SPEC S1 (2026-12-03): the left column is the spine (components/Spine.tsx: the site mark, the live spaces with
// their unread marks, the me menu) beside the current space's list (WORK: RoomList); on a phone both sit in the ☰
// drawer, which Escape and the scrim close. /workspace (`workspace`) is WORK's landing (components/WorkspaceView.tsx).
// The spine's WORK opens the last room this tab had open (components/spine-state.ts), remembered from an effect.
import { ROOM_RESTORE_DAYS, otherSpacesUnread, spaceMarks, spaceOfPath, type SpaceId, type MessageView, type RoomMember, type Room, type RoomSummary, type RoomUpdatedEvent } from "@commons/shared";
// A7b repair (2026-12-02): the open room's members and room are re-read after a reconnect and after my own agent change
// (refreshOpenRoom), so agent rows and the @ list don't keep what a dropped socket missed.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { applyRoomDeleted, nextRoomPath } from "../live/room-delete";
import "../components/RoomDelete.css";
import { api } from "../api/client";
import { canonId } from "../api/ids";
import { useAuth } from "../auth";
import { MemberPanel } from "../components/MemberPanel";
import { RoomList } from "../components/RoomList";
import { RoomView } from "../components/RoomView";
import { BoardView } from "../components/BoardView";
import { DocsView } from "../components/DocsView";
import { applyMemberUpdate, applyMemberUpdateToRoom, applyMemberUpdateToRooms, applyMyRole, useMyProfileSync } from "../live/members";
import { bumpUnread, roomListLiveDeps, subscribeRoomList } from "../live/room-list-live";
import { applyRoomUpdated, applyRoomUpdatedToRoom, visibilityNotice, wentPublic } from "../live/public-rooms";
import { browserStore, missedPublic, readSeen, writeSeen } from "../live/seen-visibility";
import { BrowseRooms } from "../components/BrowseRooms";
import { HomeView } from "../home/HomeView";
import { ErrorPage } from "../home/ErrorPage";
import { bootGate } from "../home/load-gate";
import { keepLive } from "../home/keep-live";
import { useRoomActivity } from "../home/room-activity";
import { MenuButton, Spine, SpineContext } from "../components/Spine";
import { WorkspaceView } from "../components/WorkspaceView";
import { rememberRoom, tabStore, workHref } from "../components/spine-state";
import { useFilesOn } from "../components/RoomFiles"; // UPLOADS-SPEC F1g: the public notice says files too while they are on

export function HomePage({ browse = false, board = false, docs = false, workspace = false }: { browse?: boolean; board?: boolean; docs?: boolean; workspace?: boolean } = {}) {
  const { me, refreshMe } = useAuth();
  const params = useParams();
  const roomId = canonId(params.roomId); // the URL is the edge: every compare below sees the API's spelling
  const boardId = canonId(params.boardId); // PHASE3-SPEC B2b: /r/:roomId/board/:boardId
  const cardId = canonId(params.cardId); // PHASE3-SPEC B3b: /r/:roomId/card/:cardId (the board view with the card open)
  const docId = canonId(params.docId); // PHASE3-SPEC D3: /r/:roomId/docs/:docId
  const loc = useLocation();
  const nav = useNavigate();
  const filesOn = useRef(false);
  filesOn.current = useFilesOn();
  const [rooms, setRooms] = useState<RoomSummary[]>();
  const [room, setRoom] = useState<Room>();
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [drawer, setDrawer] = useState<"rooms" | "members" | null>(null);
  const [error, setError] = useState<string>();
  // Home page (2026-12-02): the first GET /rooms is the load screen's "first data" (home/load-gate.ts); if it fails the
  // shell shows the error page with TRY AGAIN (`tries` re-runs the read) instead of a frozen picture.
  const [loadFailed, setLoadFailed] = useState(false);
  const [tries, setTries] = useState(0);
  // Home page: counts member.joined / member.left in my rooms; WHO'S ONLINE re-reads on it (a new roommate may be online).
  const [memberTick, setMemberTick] = useState(0);
  // Home page repair (2026-12-02, verifier): counts visibility changes of my rooms (room.updated, my own switch, or a
  // re-read list that differs); WHAT'S HOT and NEW ROOMS read again on it (a room joins or leaves the public lists).
  const [visibilityTick, setVisibilityTick] = useState(0);
  // Home page repair (2026-12-02): YOUR ROOMS' activity order is kept here, not in HomeView (gone while a room is open).
  const activity = useRoomActivity(rooms);

  // Home page: one subscription with no rooms for as long as the shell is mounted, so going between home and a room
  // never leaves the live socket without a handler (it would close and dial again). Before the room list's effect.
  useEffect(() => keepLive(api), []);

  useEffect(() => {
    api.listRooms()
      .then((list) => {
        // Public rooms repair (2026-12-02, verifier): rooms of mine that went public while this browser had no tab open
        // (signed out, or closed) get the same notice the live path gives; compared with what this browser last saw
        // (live/seen-visibility.ts; a new device has nothing to compare and says nothing).
        const missed = me ? missedPublic(readSeen(browserStore(), me.id), list) : [];
        if (missed.length) setVisNotice(visibilityNotice(missed.map((r) => r.name), "public", filesOn.current));
        setRooms(list); setLoadFailed(false); bootGate.dataReady();
      })
      .catch((e) => { setError(e instanceof Error ? e.message : "Couldn't load rooms."); setLoadFailed(true); bootGate.failed(); });
  }, [tries]);

  // Public rooms: on /browse no room is open (the centre shows the public list). Home page (2026-12-02): "/" opens no
  // room either: the centre shows the home page (it used to redirect to the first room).
  const home = !browse && !workspace && !roomId;
  const activeId = browse || home || workspace ? undefined : roomId;
  const onMemberUpdated = useMyProfileSync(me, setMembers, refreshMe); // S7: my own entry = my newest profile

  // Room delete (2026-12-02): a room.deleted event (any member's tab, any device) or my own DELETE ROOM's 204 drops the
  // room from the list; if it is the open room, the page leaves it with a notice. Read through refs so the socket
  // handler and RoomView's callback always see the current list and room (live/room-delete.ts holds the rules).
  const [notice, setNotice] = useState<{ text: string; mine: boolean; roomId?: string }>();
  // Public rooms repair (2026-12-02, verifier): a room of mine changed visibility and no feed line showed it (it wasn't
  // the open room, or this tab's socket was down). Its own bar, so it never hides a room-delete notice.
  const [visNotice, setVisNotice] = useState<string>();
  // What this browser has seen of my rooms' visibility, saved whenever the list changes (live/seen-visibility.ts).
  useEffect(() => { if (rooms && me) writeSeen(browserStore(), me.id, rooms); }, [rooms, me?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Test crew run 3 (UX 50): the room a notice is about came back (restored, or I joined again): the notice goes.
  useEffect(() => {
    if (notice?.roomId && rooms?.some((r) => r.id === notice.roomId)) setNotice(undefined);
  }, [rooms, notice]);
  const latestMe = useRef(me?.id);
  latestMe.current = me?.id;
  const latest = useRef({ rooms, activeId, room });
  latest.current = { rooms, activeId, room };
  // `after`: the room was found missing from a re-read list (GET /rooms), not announced by room.deleted, so the page
  // can't tell a delete from a removal: the notice says either, and the next room comes from that list.
  const roomGone = useCallback((id: string, mine: boolean, name?: string, after?: RoomSummary[]) => {
    const out = applyRoomDeleted(latest.current.rooms, id, latest.current.activeId);
    setRooms((prev) => applyRoomDeleted(prev, id, undefined).rooms);
    const shown = name ?? out.name;
    // My own 204 may land after the event (the API publishes before it answers): its notice wins either way.
    if (mine) {
      setNotice({ text: `You deleted #${shown ?? "that room"}. You can restore it from your profile for ${ROOM_RESTORE_DAYS} days.`, mine: true, roomId: id });
    } else if (out.leave && after) {
      setNotice({ text: `#${shown ?? "This room"} is gone: it was deleted, or you're no longer in it.`, mine: false, roomId: id });
    } else if (out.leave) {
      setNotice({ text: `#${shown ?? "This room"} was deleted.`, mine: false, roomId: id });
    }
    if (out.leave) {
      setRoom(undefined);
      setMembers([]);
      nav(nextRoomPath(after ?? out.rooms), { replace: true });
    }
  }, [nav]);

  // Test crew run 3 (UX 2, bug 17): I left a room, by LEAVE ROOM here (its 204) or anywhere else (my own member.left on
  // the socket, which the hub sends before it drops the room). The list loses it at once; the public lists read again
  // (OPEN becomes JOIN); if it is the open room the page goes home with "You left #name.". `name`: my own click knows it.
  const roomLeft = useCallback((id: string, name?: string) => {
    const { rooms: list, activeId: open, room: shown } = latest.current;
    const was = list?.find((r) => r.id === id);
    const shownName = name ?? was?.name ?? (shown?.id === id ? shown.name : undefined);
    if (!was && !name && open !== id) return; // already gone (my click's 204 and the event both land)
    setRooms((prev) => prev?.filter((r) => r.id !== id));
    setVisibilityTick((t) => t + 1);
    setMemberTick((t) => t + 1);
    if (open === id || name) setNotice({ text: `You left #${shownName ?? "that room"}.`, mine: false, roomId: id });
    if (open === id) {
      setRoom(undefined);
      setMembers([]);
      nav("/", { replace: true });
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
      const since = activity.sent();
      api.listRooms()
        .then((list) => {
          activity.reloaded(since); // the fresh order holds everything older (home/room-activity.ts)
          // Room delete repair (2026-12-02, verifier): a tab that missed room.deleted (socket down at the time, or the
          // event fell between the list's unsubscribe and re-subscribe) learns it here: the open room was listed and
          // the fresh list lacks it, so leave it the way room.deleted does instead of keeping a dead room on screen.
          const { rooms: before, activeId: open, room: shown } = latest.current;
          if (open && before?.some((r) => r.id === open) && !list.some((r) => r.id === open)) roomGone(open, false, undefined, list);
          // Public rooms repair (2026-12-02, verifier): a tab that missed room.updated (socket down) kept the old PUBLIC /
          // PRIVATE tag on the open room and heard nothing about other rooms. The fresh list is the truth: the open
          // room takes its visibility, and the notice says what changed (the feed's line was never drawn).
          const fresh = shown && list.find((r) => r.id === shown.id);
          const openChanged = fresh && fresh.visibility !== shown.visibility ? fresh : undefined;
          if (openChanged) setRoom((prev) => applyRoomUpdatedToRoom(prev, { roomId: openChanged.id, visibility: openChanged.visibility }));
          const others = wentPublic(before, list).filter((r) => r.id !== openChanged?.id);
          if (openChanged?.visibility === "public") others.unshift(openChanged);
          if (others.length) setVisNotice(visibilityNotice(others.map((r) => r.name), "public", filesOn.current));
          else if (openChanged) setVisNotice(visibilityNotice([openChanged.name], openChanged.visibility, filesOn.current));
          if (list.some((r) => before?.some((b) => b.id === r.id && b.visibility !== r.visibility))) setVisibilityTick((t) => t + 1);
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
  }, [roomGone]); // eslint-disable-line react-hooks/exhaustive-deps -- activity's callbacks are stable
  // A7b review (findings 3 and 5): the open room's members and the room itself (my role, its agent settings) re-read
  // after anything this tab may have missed: the socket came back after a drop (a member.* event in the gap is lost for
  // good otherwise), or my own agent change went through (RoomAgents calls it after a 2xx; its live event may not reach
  // this tab). Agent rows, the composer's @ list and the permission lines all hang on this list.
  const refreshOpenRoom = useCallback(() => {
    const id = latest.current.activeId;
    if (!id) return;
    Promise.all([api.getRoom(id), api.listMembers(id)])
      .then(([r, m]) => { if (latest.current.activeId === id) { setRoom(r); setMembers(m); } })
      .catch(() => undefined); // gone or removed: the room list's re-read above leaves it
  }, []);
  // One listener for both (HomePage.test.ts drives the page's reconnect through its one registration).
  useEffect(() => api.onReconnect(() => { reloadRooms(); refreshOpenRoom(); }), [reloadRooms, refreshOpenRoom]);
  // The hub refused a subscribe for good for a room this list has (deleted or removed while this tab didn't hear it):
  // re-read, which leaves it if it is the open room (above).
  useEffect(() => api.onRefused((ids) => {
    if (ids.some((id) => latest.current.rooms?.some((r) => r.id === id))) reloadRooms();
  }), [reloadRooms]);

  useEffect(() => {
    if (!activeId) {
      // Repair (verifier): /browse (or no room yet) opens no room, so the right rail mustn't keep the last room's
      // members (with their MESSAGE action) beside the public list.
      setRoom(undefined);
      setMembers((prev) => (prev.length ? [] : prev));
      return;
    }
    let live = true;
    setRoom(undefined);
    Promise.all([api.getRoom(activeId), api.listMembers(activeId)])
      .then(([r, m]) => { if (live) { setRoom(r); setMembers(m); setError(undefined); } })
      .catch(() => live && setError("That room doesn't exist or you're not in it."));
    return () => { live = false; };
  }, [activeId]);

  useEffect(() => { setDrawer(null); }, [loc.pathname]);

  // SPACES-SPEC S1: the space whose list the rail shows: the page's own space (Home shows WORK's). In the phone's drawer
  // a tap on another space's entry switches it (Spine.tsx); closing the drawer puts it back.
  const pageSpace: SpaceId = spaceOfPath(loc.pathname) ?? "work";
  const [listSpace, setListSpace] = useState<SpaceId>(pageSpace);
  useEffect(() => { if (drawer !== "rooms") setListSpace(pageSpace); }, [drawer, pageSpace]);
  // The spine's marks, from the room list's own unread counts. (Notification kinds of other spaces join here when such a
  // space is live; every kind today is WORK's, whose number is its rooms', so S1 passes none.)
  const marks = useMemo(() => spaceMarks({ roomUnread: (rooms ?? []).map((r) => r.unread) }), [rooms]);
  const spine = useMemo(() => ({ menuDot: otherSpacesUnread(marks, listSpace) }), [marks, listSpace]);
  // The spine's WORK goes back to the last room this tab had open (its exact view), once that room has loaded.
  useEffect(() => {
    if (room && room.id === activeId) rememberRoom(tabStore(), loc.pathname.replace(/^\/r\/[^/]+/, `/r/${activeId}`));
  }, [room?.id, activeId, loc.pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  // Escape closes the phone's drawer (the me menu takes the first Escape when it is open: MeMenu.tsx).
  useEffect(() => {
    if (drawer !== "rooms") return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) setDrawer(null); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [drawer]);

  // Unread counts for rooms you're not looking at; member list for the one you are. The subscription and the deps it
  // re-runs on live in live/room-list-live.ts, so the random-walk gate drives the same re-subscribe on every room click.
  useEffect(() => {
    return subscribeRoomList(api, rooms, (ev) => {
      if (!rooms) return;
      // Home page: someone joined or left one of my rooms, so who shares a room with me may have changed.
      if (ev.event === "member.joined" || ev.event === "member.left") setMemberTick((t) => t + 1);
      if (ev.event === "message.created") activity.message(ev.roomId); // any room, the open one and my own posts too
      if (ev.event === "room.deleted") {
        roomGone(ev.roomId, false); // a room the list doesn't have is already gone: nothing to reload
      } else if (ev.event === "member.left" && (ev.data as RoomMember).type === "user" && (ev.data as RoomMember).id === latestMe.current) {
        roomLeft(ev.roomId); // run 3: I left it, here or on another tab or device
      } else if (ev.event !== "notification.created" && !rooms.some((r) => r.id === ev.roomId)) {
        // S4: an event for a room this list doesn't have: I was just added to it (someone opened a DM with me, and
        // maybe already wrote). Reload, which re-subscribes and brings the room's unread count with it.
        reloadRooms();
      } else if (ev.event === "room.updated") {
        // Public rooms: the room went public or private (the owner's switch, on any tab or device).
        const d = ev.data as RoomUpdatedEvent;
        // Repair (verifier): a room that isn't open has no feed to draw "This room is now public" in, so going public
        // (everything already said there is now readable by anyone signed in) gets the page's notice instead.
        // Repair (2026-12-02, verifier): the list as it is now (latest), not as it was when this subscription was made:
        // the subscription re-runs only when the list's length or the open room changes, so after public -> private ->
        // public with no navigation the captured list still said "public" and the notice never came.
        const was = latest.current.rooms?.find((r) => r.id === d.roomId);
        if (d.roomId !== latest.current.activeId && d.visibility === "public" && was && was.visibility !== "public") {
          setVisNotice(visibilityNotice([was.name], "public", filesOn.current));
        }
        setRooms((prev) => applyRoomUpdated(prev, d));
        setRoom((prev) => applyRoomUpdatedToRoom(prev, d));
        setVisibilityTick((t) => t + 1);
      } else if (ev.event === "message.created" && ev.roomId !== activeId) {
        // PHASE3-SPEC B1: chat only (a stored system line is never unread); live/room-list-live.ts bumpUnread.
        setRooms((prev) => bumpUnread(prev, ev.roomId, ev.data as MessageView | undefined, activeId));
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
        // Repair (2026-12-02, verifier): my role changed in the open room (a role change is live now): the room's
        // myRole follows, so a new mod's tab gains its controls without a reload.
        setRoom((prev) => applyMyRole(prev, ev.roomId, m, latestMe.current));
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

  // Public rooms: JOIN on the browse page (the API answered the Room): list it and open it.
  const onJoined = useCallback((r: Room) => {
    setRooms((prev) => (prev?.some((x) => x.id === r.id) ? prev : [r, ...(prev ?? [])]));
    nav(`/r/${r.id}`);
  }, [nav]);
  // The owner's switch answered: the tag changes at once here (room.updated tells every other tab).
  const onVisibility = useCallback((r: Room) => {
    const d = { roomId: r.id, visibility: r.visibility };
    setRooms((prev) => applyRoomUpdated(prev, d));
    setRoom((prev) => applyRoomUpdatedToRoom(prev, d));
    setVisibilityTick((t) => t + 1);
  }, []);

  if (loadFailed && !rooms) {
    return <ErrorPage kind="load" detail={error} onRetry={() => { setLoadFailed(false); setError(undefined); setTries((t) => t + 1); }} />;
  }

  return (
    <SpineContext.Provider value={spine}>
    <div className={`app${drawer ? ` drawer-${drawer}` : ""}`}>
      <aside className="rail-left">
        <Spine
          me={me ?? undefined}
          pathname={loc.pathname}
          marks={marks}
          workHref={workHref(tabStore(), rooms)}
          inDrawer={drawer === "rooms"}
          listSpace={listSpace}
          onSwitch={setListSpace}
          onNavigate={() => setDrawer(null)}
        />
        <div className="rail-list">
          {listSpace === "work" && (
            <RoomList rooms={rooms ?? []} activeId={activeId} me={me} onNavigate={() => setDrawer(null)} onCreateRoom={onCreateRoom} browsing={browse} />
          )}
        </div>
      </aside>
      <main className="center">
        {notice && (
          <div className="room-notice" role="status">
            <span>{notice.text}</span>
            {notice.mine && <Link to="/profile">PROFILE</Link>}
            <button type="button" className="iconbtn" aria-label="Dismiss" onClick={() => setNotice(undefined)}>✕</button>
          </div>
        )}
        {visNotice && (
          <div className="room-notice vis-notice" role="status">
            <span>{visNotice}</span>
            <button type="button" className="iconbtn" aria-label="Dismiss" onClick={() => setVisNotice(undefined)}>✕</button>
          </div>
        )}
        {workspace ? (
          // SPACES-SPEC S1: WORK's landing, my rooms as a list.
          <WorkspaceView rooms={rooms} me={me ?? undefined} onOpenRooms={() => setDrawer("rooms")} onCreateRoom={onCreateRoom} />
        ) : browse ? (
          // Keyed on the navigation: clicking BROWSE ROOMS again (already on /browse) reads the list afresh.
          <BrowseRooms key={loc.key} onJoined={onJoined} onOpen={(id) => nav(`/r/${id}`)} onOpenRooms={() => setDrawer("rooms")} />
        ) : home ? (
          // Home page (2026-12-02): your rooms (this list, so the unread counts are the room list's), what's hot, new,
          // who's online. Keyed on the navigation so clicking HOME again reads the public lists afresh.
          <HomeView key={loc.key} rooms={rooms} activity={activity.stamps} me={me} memberTick={memberTick} visibilityTick={visibilityTick} onOpenRooms={() => setDrawer("rooms")} onJoined={onJoined} onCreateRoom={onCreateRoom} />
        ) : room && me && docs ? (
          // PHASE3-SPEC D3: the room's documents, or one of them, in place of its chat (CHAT | BOARD | DOCS).
          <DocsView
            key={room.id}
            room={room}
            docId={docId}
            members={members}
            meId={me.id}
            onOpenRooms={() => setDrawer("rooms")}
            onOpenMembers={() => setDrawer("members")}
          />
        ) : room && me && board ? (
          // PHASE3-SPEC B2b: the room's board in place of its chat (the CHAT | BOARD switch in either header).
          <BoardView
            key={room.id}
            room={room}
            boardId={boardId}
            cardId={cardId}
            members={members}
            meId={me.id}
            onOpenRooms={() => setDrawer("rooms")}
            onOpenMembers={() => setDrawer("members")}
          />
        ) : room && me ? (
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
            onVisibility={onVisibility}
            onLeft={(id) => roomLeft(id, room.name)}
          />
        ) : (
          <div className="empty">
            <MenuButton onClick={() => setDrawer("rooms")} />
            <p className="pix muted">{error ?? (rooms && rooms.length === 0 ? "NO ROOMS YET. MAKE ONE (+ NEW ROOM) OR OPEN AN INVITE LINK." : "LOADING…")}</p>
            {/* Test crew run 3 (UX 58): a way on from "doesn't exist or you're not in it" (which never says which). */}
            {error && activeId && (
              <div className="empty-next">
                <p className="muted small">If someone sent you this address, ask them for an invite link.</p>
                <div className="row">
                  <Link className="btn pix" to="/">GO HOME</Link>
                  <Link className="btn btn-ghost pix" to="/browse">BROWSE ROOMS</Link>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
      <aside className="rail-right">
        <MemberPanel members={members} meId={me?.id} onMessage={room?.dm ? undefined : onMessage} room={room} onStale={refreshOpenRoom} />
      </aside>
      {drawer && <div className="scrim" onClick={() => setDrawer(null)} aria-hidden="true" />}
    </div>
    </SpineContext.Provider>
  );
}
