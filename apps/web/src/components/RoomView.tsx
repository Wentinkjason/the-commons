// RoomView: a room's chat page: its header (the name, CHAT | BOARD | DOCS, INVITE, the room's menu, members, the bell,
// and ⧉ to pop the chat out), a drop of files over the room, and the room's chat itself (RoomChat.tsx: the feed, the
// typing line and the composer).
// The INVITE button makes a link (POST /rooms/:id/invites) for anyone but guests; without it the real API had no way to
// invite. Room delete (2026-12-02): the owner's ⚙ menu in the header holds DELETE ROOM (components/RoomDelete.tsx).
// Public rooms (2026-12-02): a PUBLIC / PRIVATE tag after the room's name, and MAKE PUBLIC… / MAKE PRIVATE in that menu.
// Test crew run 3 (2026-12-02): LEAVE ROOM for everyone but the owner (LeaveRoom.tsx).
// UPLOADS-SPEC F1f part 2 (2026-12-03): from 768 px a drag of files over the room shows "DROP TO ADD TO #room" and adds
// them through the composer.
// Floating chat (2026-12-04, PLAN.md "Added 2026-12-04 (Jason, TG 36999)"): the feed and composer moved to RoomChat.tsx
// so the floating chat (FloatingChat.tsx) draws the same ones. ⧉ in the header (from 761 px) pops this room's chat out;
// while it is out, this page keeps its header and shows a note (PoppedOut) in place of a second copy of the chat.
// Everything the chat's own notes said (feed, pictures, edits, mentions, dice at a table) is in RoomChat.tsx now.
// Start here (2026-12-04): the description moved from the header to a strip under it (RoomAboutStrip), the welcome is
// pinned under that once (WelcomeNote), and the owner's ⚙ and a mod's ⋯ menus edit both (RoomAboutDialog).
// The first-time tour (2026-12-05): the room's name and INVITE carry the room tour's marks, and the view tells the tour
// when this room is drawn (tour/tour-store.ts roomReady).
// HEX-ARENA-SPEC (2026-12-05): a table's page adds ARENA | STORY under the header (TableSplit): the hex arena
// (arena/ArenaPanel.tsx) and this chat, side by side from 1280 px while an arena plays, the turn strip on the STORY.
import type { Invite, Room, RoomMember } from "@commons/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { DmTitle } from "./DmList";
import { NotificationBell } from "./NotificationBell";
import { RoomMenu } from "./RoomDelete";
import { VisibilityTag } from "./RoomVisibility";
import { useCompactTag } from "./compact-tag";
import { RoomOptions } from "./LeaveRoom";
import { DropOverlay, useAppFiles, useRoomDrop } from "./AttachTray";
import { RoomTabs } from "./RoomTabs";
import { MenuButton } from "./Spine"; // SPACES-SPEC S1: the ☰ carries a dot when another space has unread
// SPACES-SPEC TT1 (2026-12-04): a table room's STORY is this same view; dice are passed (in RoomChat) only when the
// room's kind is `table` (diceShown), and a table never shows the workspace's CHAT | BOARD | DOCS switch.
import { diceShown } from "./tabletop-rules";
import { RoomChat } from "./RoomChat";
import { PopOutButton, PoppedOut, useFloatChat } from "./FloatingChat";
import { RoomAboutStrip, WelcomeNote } from "./RoomAbout"; // start here (2026-12-04)
import { slowDownOr } from "./block-words"; // refusals ticket (2026-12-05)
import { tourStore } from "../tour/tour-store"; // the first-time tour (2026-12-05)
// HEX-ARENA-SPEC (2026-12-05): the arena on a table's page.
import { ArenaPanel, playerNames } from "../arena/ArenaPanel";
import { ArenaContext } from "../arena/ArenaLine";
import { turnStrip } from "../arena/arena-model";
import { useTable } from "../arena/use-table";

/** Header button: make an invite link and show it with a copy button. One link per click (default: no expiry, no use cap). */
function InviteButton({ roomId }: { roomId: string }) {
  const [invite, setInvite] = useState<Invite>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const link = invite ? `${location.origin}/invite/${invite.code}` : "";
  const wrap = useRef<HTMLSpanElement>(null);
  // Test crew run 3 (UX 51): Escape and a click or tap outside close it, as the bell and the ⚙ menu do.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  async function make() {
    setOpen(true);
    if (invite) return;
    setBusy(true);
    setError(undefined);
    try {
      setInvite(await api.createInvite(roomId));
    } catch (e) {
      setError(slowDownOr(e, "Couldn't make an invite.")); // refusals ticket (2026-12-05): a bare "Slow down" says how long
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: the link is selectable */ }
  }

  return (
    <span className="invite-wrap" ref={wrap}>
      {/* Repair (2026-12-02): on a narrow phone the word goes (the button reads "+", its name stays), so the room's name
          keeps at least 12 characters of the header (PublicRooms.css). */}
      <button type="button" className="voice invite-btn pix" onClick={() => (open ? setOpen(false) : void make())} aria-expanded={open} aria-label="Invite people" title="Invite people"
        data-tour="room.invite">
        + <span className="invite-word">INVITE</span>
      </button>
      {open && (
        <div className="invite-pop" role="dialog" aria-label="Invite link">
          {busy && <span className="pix muted">MAKING LINK…</span>}
          {error && <span className="compose-error" role="alert">{error}</span>}
          {invite && (
            <>
              <span className="pix muted">SEND THIS LINK</span>
              <input className="invite-link" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
              <div className="row">
                <button type="button" className="send pix" onClick={() => void copy()}>{copied ? "COPIED" : "COPY"}</button>
                <button type="button" className="iconbtn" onClick={() => setOpen(false)} aria-label="Close">✕</button>
              </div>
            </>
          )}
        </div>
      )}
    </span>
  );
}

export interface RoomViewProps {
  room: Room;
  members: RoomMember[];
  meId: string;
  meName: string;
  onOpenRooms: () => void;
  onOpenMembers: () => void;
  onRead: (roomId: string, messageId: string) => void;
  /** Room delete (2026-12-02): my DELETE ROOM went through (204); the page leaves the room. Owner's ⚙ menu only. */
  onDeleted?: (roomId: string) => void;
  /** Public rooms (2026-12-02): the owner's switch answered with this Room (HomePage updates the tag at once). */
  onVisibility?: (room: Room) => void;
  /** Test crew run 3: my LEAVE ROOM went through (204); the page drops the room. Everyone but the owner, never a DM. */
  onLeft?: (roomId: string) => void;
  /** Start here (2026-12-04): the owner's or a mod's ABOUT & WELCOME save answered this Room (the page takes its text). */
  onAbout?: (room: Room) => void;
}

export function RoomView({ room, members, meId, onOpenRooms, onOpenMembers, onRead, onDeleted, onVisibility, onLeft, onAbout }: RoomViewProps) {
  const files = useAppFiles();
  const addPictures = useRef<((list: ArrayLike<File>) => void) | undefined>();
  // Floating chat: while this room's chat is in the floating chat, the page shows a note in its place (no composer here,
  // so no drop either).
  const popped = useFloatChat()?.heldRoomId === room.id;
  const drop = useRoomDrop(files?.enabled() && !popped ? (list) => addPictures.current?.(list) : undefined);
  const inVoice = members.filter((m) => m.inVoice).length;
  const headRef = useRef<HTMLElement>(null);
  const compactTag = useCompactTag(headRef, room.name, room.visibility);
  // The first-time tour (2026-12-05, tour/TourHost.tsx): this room's header and composer are drawn.
  useEffect(() => {
    tourStore.roomReady({ id: room.id, dm: !!room.dm });
    return () => tourStore.roomReady(null);
  }, [room.id, room.dm]);
  // HEX-ARENA-SPEC: a table room's table, live (GET /tables/:tid, then `game.state`); nothing for any other room.
  const tableRoom = diceShown(room) && !!room.tableId;
  const t = useTable(tableRoom ? room.tableId : undefined, room.id);
  const table = tableRoom ? t : undefined;

  return (
    <section className={`roomview${drop.over ? " is-dropping" : ""}`} aria-label={`#${room.name}`} {...drop.handlers}>
      {drop.over && <DropOverlay roomName={room.name} />}
      <header className="roomhead with-tabs" ref={headRef}>
        <MenuButton onClick={onOpenRooms} />
        {room.dm && room.dmWith ? <DmTitle member={room.dmWith} /> : (
          // Public rooms: the name and its PUBLIC / PRIVATE tag share one box, stacked on a narrow phone so the tag
          // never squeezes the name out of the header (PublicRooms.css); beside the name, the tag shrinks to an icon
          // before the name would show fewer than 12 characters (compact-tag.ts, repair 2026-12-02).
          // The first-time tour (2026-12-05): the room tour's first step, and where focus goes when it ends (tabIndex -1).
          <span className="head-title" data-tour="room.title" data-tour-name={`#${room.name}, ${room.visibility === "public" ? "PUBLIC" : "PRIVATE"}`} tabIndex={-1}>
            <span className="name pix" title={diceShown(room) ? room.name : `#${room.name}`}>{room.dm ? "@" : diceShown(room) ? "" : "#"}{room.name.toUpperCase()}</span>
            <VisibilityTag room={room} compact={compactTag} />
          </span>
        )}
        {/* PHASE3-SPEC B2b: CHAT | BOARD (hidden in a DM and in mock mode; on a phone it takes its own row). SPACES-SPEC
            TT1: never at a table (a table's page is its STORY; boards and docs are the workspace's). */}
        {!diceShown(room) && <RoomTabs room={room} current="chat" />}
        {diceShown(room) && <span className="table-tag pix" aria-label="A TABLETOP table">STORY</span>}
        <span className="head-spacer" />
        {inVoice > 0 && (
          <button type="button" className="voice pix" title="Voice arrives in a later phase">▶ VOICE · {inVoice} IN</button>
        )}
        {!room.dm && room.myRole !== "guest" && <InviteButton roomId={room.id} />}
        {!room.dm && room.myRole === "owner" && onDeleted && (
          <RoomMenu roomId={room.id} roomName={room.name} onDeleted={onDeleted} visibility={room.visibility} onVisibility={onVisibility} onAbout={onAbout} />
        )}
        {!room.dm && room.myRole !== "owner" && onLeft && <RoomOptions room={room} onLeft={onLeft} onAbout={onAbout} />}
        <PopOutButton roomId={room.id} />
        <button type="button" className="iconbtn only-narrow members-btn" onClick={onOpenMembers} aria-label="Show members">
          <span className="pix">{members.length}</span> ☺
        </button>
        <NotificationBell meId={meId} />
      </header>
      {/* Start here (2026-12-04, RoomAbout.tsx): what the room is for, in full (it was one cut line in the header, hidden
          on a phone), and the welcome the first time a new member opens the room. */}
      {!room.dm && <RoomAboutStrip description={room.description} />}
      <WelcomeNote room={room} />

      {table ? (
        // HEX-ARENA-SPEC (2026-12-05): a table's page holds the ARENA beside its STORY (TableSplit).
        <TableSplit room={room} members={members} meId={meId} t={table}>
          {popped ? <PoppedOut roomName={room.name} /> : <RoomChat room={room} members={members} meId={meId} onRead={onRead} addPictures={addPictures} />}
        </TableSplit>
      ) : popped ? <PoppedOut roomName={room.dm ? room.dmWith?.name ?? room.name : room.name} dm={room.dm} /> : (
        <RoomChat room={room} members={members} meId={meId} onRead={onRead} addPictures={addPictures} />
      )}
    </section>
  );
}

/**
 * HEX-ARENA-SPEC (2026-12-05): a table's page below its header. ARENA | STORY: the arena (arena/ArenaPanel.tsx) and the
 * room's chat with the rolls. Once the table has had an arena they sit side by side from 1280 px; otherwise (and below 1280) one
 * at a time, the switch choosing, ARENA first while one plays. The STORY carries the turn strip; tapping it opens ARENA.
 */
function TableSplit({ room, members, meId, t, children }: {
  room: Room; members: RoomMember[]; meId: string; t: ReturnType<typeof useTable>; children: ReactNode;
}) {
  const playing = t.table?.arena?.status === "playing";
  // Once a table has had an arena, the ARENA is its first view (the game, or its summary and PLAY AGAIN) and sits beside
  // the STORY from 1280 px; a table that never had one opens on its STORY, as before.
  const hasArena = !!t.table?.arena;
  const [chosen, setChosen] = useState<"arena" | "story">();
  const view = chosen ?? (hasArena ? "arena" : "story");
  const player = playerNames(members);
  return (
    <ArenaContext.Provider value={t.table?.arena}>
      <div className={`table-bar${hasArena ? " arena-live" : ""}`}>
        <div className="table-switch" role="group" aria-label="Show">
          <button type="button" className="pix" aria-pressed={view === "arena"} onClick={() => setChosen("arena")} data-view="arena">ARENA</button>
          <button type="button" className="pix" aria-pressed={view === "story"} onClick={() => setChosen("story")} data-view="story">STORY</button>
        </div>
        {playing && t.table?.arena && (
          <button type="button" className={`bar-strip${view === "arena" ? " in-arena" : ""}`} onClick={() => setChosen("arena")} data-strip="story" aria-label={`The arena: ${turnStrip(t.table.arena, player)}. Open the arena.`}>
            <span className="strip-wide">{turnStrip(t.table.arena, player)}</span>
            <span className="strip-narrow">{turnStrip(t.table.arena, player, true)}</span>
          </button>
        )}
      </div>
      <div className={`table-split show-${view}${hasArena ? " arena-live" : ""}`}>
        <div className="arena-pane" aria-label="The arena">
          <ArenaPanel room={room} table={t.table} take={t.take} reload={t.reload} meId={meId} members={members} loadError={t.error} />
        </div>
        <div className="story-pane" aria-label="The story">{children}</div>
      </div>
    </ArenaContext.Provider>
  );
}
