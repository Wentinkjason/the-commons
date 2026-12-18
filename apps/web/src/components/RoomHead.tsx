// What: a room's header, one for every tab (CHAT, BOARD, DOCS, POLLS) and for a table's STORY: the ☰, the room's name
// with its PUBLIC / PRIVATE tag, the tab switch, VOICE, + INVITE, + ADD MY AGENT, the owner's ⚙ (or everyone else's
// menu), the pop-out, the members button on a narrow screen and the bell.
// Why: walk card #39 (the fresh-eyes walk, 12/08): CHAT showed #NAME, PRIVATE, + INVITE and ⚙, but BOARD, DOCS and
// POLLS each drew their own shorter header, so switching tabs dropped PRIVATE, + INVITE and ⚙ and the header shifted.
// It was RoomView's header; BoardView, DocsView and PollsView now draw this same one with their tab marked.
// How to tell it works: components/room-head.test.tsx (the same controls on all four tabs); in the browser, a room at
// 344, 390, 768 and 1440 px on CHAT, BOARD, DOCS and POLLS keeps PRIVATE, + INVITE, + ADD MY AGENT and ⚙ with no
// sideways scroll.
// What makes it stale: a control added to one tab's header and not here, or a tab that draws its own header again.
import type { Room, RoomMember } from "@commons/shared";
import { useRef } from "react";
import { DmTitle } from "./DmList";
import { NotificationBell } from "./NotificationBell";
import { RoomMenu } from "./RoomDelete";
import { VisibilityTag } from "./RoomVisibility";
import { useCompactTag } from "./compact-tag";
import { RoomOptions } from "./LeaveRoom";
import { RoomTabs, type RoomTab } from "./RoomTabs";
import { MenuButton } from "./Spine"; // SPACES-SPEC S1: the ☰ carries a dot when another space has unread
import { diceShown } from "./tabletop-rules";
import { PopOutButton } from "./FloatingChat";
import { InviteButton } from "./InviteButton"; // PHASE3-SPEC M1 (2026-12-05): its own file
import { AddAgentDoor } from "./RoomAgents"; // the + ADD MY AGENT door (2026-12-17)

/** What the header's menus and doors report back to the page (HomePage); each optional, as RoomView's were. */
export interface RoomHeadActions {
  /** Room delete (2026-12-02): my DELETE ROOM went through (204); the page leaves the room. Owner's ⚙ menu only. */
  onDeleted?: (roomId: string) => void;
  /** Public rooms (2026-12-02): the owner's switch answered with this Room (HomePage updates the tag at once). */
  onVisibility?: (room: Room) => void;
  /** Test crew run 3: my LEAVE ROOM went through (204); the page drops the room. Everyone but the owner, never a DM. */
  onLeft?: (roomId: string) => void;
  /** Start here (2026-12-04): the owner's or a mod's ABOUT & WELCOME save answered this Room. */
  onAbout?: (room: Room) => void;
  /** Every message rings (2026-12-05): my NOTIFY ME choice answered this Room. */
  onNotify?: (room: Room) => void;
  /** The + ADD MY AGENT door (2026-12-17): re-read the room's members after my ADD went through. */
  onStale?: () => void;
}

export function RoomHead({ room, members, meId, current, onOpenRooms, onOpenMembers, actions = {} }: {
  room: Room; members: RoomMember[]; meId: string; current: RoomTab;
  onOpenRooms: () => void; onOpenMembers: () => void; actions?: RoomHeadActions;
}) {
  const { onDeleted, onVisibility, onLeft, onAbout, onNotify, onStale } = actions;
  const headRef = useRef<HTMLElement>(null);
  const compactTag = useCompactTag(headRef, room.name, room.visibility);
  const inVoice = members.filter((m) => m.inVoice).length;
  return (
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
      {!diceShown(room) && <RoomTabs room={room} current={current} />}
      {diceShown(room) && <span className="table-tag pix" aria-label="A TABLETOP table">STORY</span>}
      <span className="head-spacer" />
      {inVoice > 0 && (
        <button type="button" className="voice pix" title="Voice arrives in a later phase">▶ VOICE · {inVoice} IN</button>
      )}
      {!room.dm && room.myRole !== "guest" && <InviteButton roomId={room.id} roomName={room.name} />}
      {!room.dm && room.myRole !== "guest" && <AddAgentDoor room={room} members={members} onStale={onStale} />}
      {!room.dm && room.myRole === "owner" && onDeleted && (
        <RoomMenu roomId={room.id} roomName={room.name} onDeleted={onDeleted} visibility={room.visibility} onVisibility={onVisibility} onAbout={onAbout} meId={meId}
          notify={room.myNotify ?? "all"} onNotify={onNotify} room={room} onFilesSaved={onStale} />
      )}
      {!room.dm && room.myRole !== "owner" && onLeft && <RoomOptions room={room} onLeft={onLeft} onAbout={onAbout} meId={meId} onNotify={onNotify} />}
      <PopOutButton roomId={room.id} />
      {/* Header tidy (2026-12-17): it read "6 ☺" and nobody could tell what it was; now "6 MEMBERS" (up to 900 px on the
          doors' row, Board.css), and its title says what it opens. Its name stays "Show members" (the e2e checks find it so). */}
      <button type="button" className="iconbtn only-narrow members-btn" onClick={onOpenMembers} aria-label="Show members"
        title={`${membersWord(members.length)} in this room, people and agents: show the list`}>
        <span className="pix">{members.length}</span> <span className="pix members-word">{members.length === 1 ? "MEMBER" : "MEMBERS"}</span>
      </button>
      <NotificationBell meId={meId} />
    </header>
  );
}

/** "1 member", "6 members": the members button's title (header tidy, 2026-12-17). */
export const membersWord = (n: number) => `${n} ${n === 1 ? "member" : "members"}`;
