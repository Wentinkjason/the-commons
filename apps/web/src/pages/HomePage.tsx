// / and /r/:roomId — the three-column shell: RoomList | RoomView | MemberPanel.
// Below 1100px the member panel becomes a right drawer; below 760px the room list becomes a left
// drawer and the room view takes the whole screen (phone layout).
import type { Room, RoomMember, RoomSummary } from "@commons/shared";
import { useCallback, useEffect, useState } from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { MemberPanel } from "../components/MemberPanel";
import { RoomList } from "../components/RoomList";
import { RoomView } from "../components/RoomView";

export function HomePage() {
  const { me } = useAuth();
  const { roomId } = useParams();
  const loc = useLocation();
  const [rooms, setRooms] = useState<RoomSummary[]>();
  const [room, setRoom] = useState<Room>();
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [drawer, setDrawer] = useState<"rooms" | "members" | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.listRooms().then(setRooms).catch((e) => setError(e instanceof Error ? e.message : "Couldn't load rooms."));
  }, []);

  const activeId = roomId ?? rooms?.find((r) => !r.dm)?.id ?? rooms?.[0]?.id;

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

  // Unread counts for rooms you're not looking at.
  useEffect(() => {
    if (!rooms?.length) return;
    return api.subscribe(rooms.map((r) => r.id), (ev) => {
      if (ev.event !== "message.created" || ev.roomId === activeId) return;
      setRooms((prev) => prev?.map((r) => (r.id === ev.roomId ? { ...r, unread: r.unread + 1 } : r)));
    });
  }, [rooms?.length, activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const onRead = useCallback((id: string, messageId: string) => {
    setRooms((prev) => prev?.map((r) => (r.id === id ? { ...r, unread: 0, lastReadMessageId: messageId } : r)));
    void api.markRead(id, messageId).catch(() => undefined);
  }, []);

  if (rooms && rooms.length > 0 && !roomId && activeId) return <Navigate to={`/r/${activeId}`} replace />;

  return (
    <div className={`app${drawer ? ` drawer-${drawer}` : ""}`}>
      <aside className="rail-left">
        <RoomList rooms={rooms ?? []} activeId={activeId} me={me} onNavigate={() => setDrawer(null)} />
      </aside>
      <main className="center">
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
          />
        ) : (
          <div className="empty">
            <button type="button" className="iconbtn only-phone" onClick={() => setDrawer("rooms")} aria-label="Open rooms">☰</button>
            <p className="pix muted">{error ?? (rooms && rooms.length === 0 ? "NO ROOMS YET. ASK FOR AN INVITE." : "LOADING…")}</p>
          </div>
        )}
      </main>
      <aside className="rail-right">
        <MemberPanel members={members} />
      </aside>
      {drawer && <div className="scrim" onClick={() => setDrawer(null)} aria-hidden="true" />}
    </div>
  );
}
