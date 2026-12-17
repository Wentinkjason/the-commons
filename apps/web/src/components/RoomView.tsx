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
// PHASE3-SPEC M1 (2026-12-05): + INVITE moved to InviteButton.tsx and says what a new link will be (7 days, 25 uses)
// before MAKE LINK makes it; the ⚙ / ⋯ menus hold INVITES… (RoomInvites.tsx: the room's links with REVOKE).
// The + ADD MY AGENT door (2026-12-17, beta testers K and Kevin): beside + INVITE, at every width, in a room and at a
// table (RoomAgents.tsx AddAgentDoor, the member column's own popover); the column folds away below 1101 px.
import type { Room, RoomMember } from "@commons/shared";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DropOverlay, useAppFiles, useRoomDrop } from "./AttachTray";
// SPACES-SPEC TT1 (2026-12-04): a table room's STORY is this same view; dice are passed (in RoomChat) only when the
// room's kind is `table` (diceShown), and a table never shows the workspace's CHAT | BOARD | DOCS switch.
import { diceShown } from "./tabletop-rules";
import { RoomChat } from "./RoomChat";
import { RoomHead } from "./RoomHead"; // walk card #39: one header on every tab
import { PoppedOut, useFloatChat } from "./FloatingChat";
import { RoomAboutStrip, WelcomeNote } from "./RoomAbout"; // start here (2026-12-04)
import { tourStore } from "../tour/tour-store"; // the first-time tour (2026-12-05)
// HEX-ARENA-SPEC (2026-12-05): the arena on a table's page.
import { ArenaPanel, playerNames } from "../arena/ArenaPanel";
import { ArenaContext } from "../arena/ArenaLine";
import { turnStrip } from "../arena/arena-model";
import { useTable } from "../arena/use-table";
import { rememberArena, remembersArena } from "../arena/table-memory"; // ticket d-20261205-164250
import { useArenaWide } from "../arena/arena-wide"; // EXPAND (2026-12-09): the STORY column put away while an arena plays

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
  /** Every message rings (2026-12-05): my NOTIFY ME choice answered this Room (the page takes its `myNotify`). */
  onNotify?: (room: Room) => void;
  /** The + ADD MY AGENT door (2026-12-17): re-read the room's members after my ADD went through. */
  onStale?: () => void;
}

export function RoomView({ room, members, meId, onOpenRooms, onOpenMembers, onRead, onDeleted, onVisibility, onLeft, onAbout, onNotify, onStale }: RoomViewProps) {
  const files = useAppFiles();
  const addPictures = useRef<((list: ArrayLike<File>) => void) | undefined>();
  // Floating chat: while this room's chat is in the floating chat, the page shows a note in its place (no composer here,
  // so no drop either).
  const popped = useFloatChat()?.heldRoomId === room.id;
  const drop = useRoomDrop(files?.enabled() && !popped ? (list) => addPictures.current?.(list) : undefined);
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
      {/* Walk card #39 (2026-12-17): one header on every tab (RoomHead.tsx); BOARD, DOCS and POLLS draw the same. */}
      <RoomHead room={room} members={members} meId={meId} current="chat" onOpenRooms={onOpenRooms} onOpenMembers={onOpenMembers}
        actions={{ onDeleted, onVisibility, onLeft, onAbout, onNotify, onStale }} />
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
 * While the table's view is loading (2026-12-05) the bar holds its place with an unseen switch of the same size, the
 * STORY showing meanwhile (e2e/arena.mjs: the bar is there from the first look and doesn't move when a slow view lands).
 * A table this browser has seen with an arena (arena/table-memory.ts; ticket d-20261205-164250, 2026-12-06) loads in
 * the side-by-side layout from 1280, so the STORY's box doesn't move when the view lands (arena.mjs step 2d at 1440).
 * EXPAND (2026-12-09, the owner: the board "scaled for a phone"): the board's EXPAND (arena/arena-wide.ts, remembered per
 * browser) adds .arena-wide while an arena plays, and from 1280 the STORY column is put away so the ARENA takes the
 * table's width (Arena.css); once the arena ends the STORY is back for its summary and tally (e2e/arena-fullscreen.mjs).
 */
function TableSplit({ room, members, meId, t, children }: {
  room: Room; members: RoomMember[]; meId: string; t: ReturnType<typeof useTable>; children: ReactNode;
}) {
  const playing = t.table?.arena?.status === "playing";
  // Once a table has had an arena, the ARENA is its first view (the game, or its summary and PLAY AGAIN) and sits beside
  // the STORY from 1280 px; a table that never had one opens on its STORY, as before.
  const hasArena = !!t.table?.arena;
  // The table's view is on its way (2026-12-05, polish ticket: the switch popped in ~1.5 s late at 1440): the bar holds
  // its place with an unseen switch of the same size, so nothing under it moves when the view lands; the STORY shows and
  // takes messages meanwhile, as before (holding it back too hid the composer from a person, and from tabletop.mjs).
  const loading = !t.table && !t.error;
  // Ticket d-20261205-164250 (2026-12-06): a table this browser has seen with an arena is drawn in that layout while its
  // view loads (from 1280: no bar, the ARENA's pane loading beside the STORY), so the STORY doesn't jump to its column
  // when the view lands. The STORY is still the one view shown below 1280 meanwhile.
  const remembered = useMemo(() => remembersArena(room.tableId), [room.tableId]);
  useEffect(() => { if (hasArena && room.tableId) rememberArena(room.tableId); }, [hasArena, room.tableId]);
  const arenaLive = hasArena || (loading && remembered);
  const [chosen, setChosen] = useState<"arena" | "story">();
  const view = chosen ?? (hasArena ? "arena" : "story");
  const player = playerNames(members);
  const [wide] = useArenaWide();
  return (
    <ArenaContext.Provider value={t.table?.arena}>
      <div className={`table-bar${arenaLive ? " arena-live" : ""}${loading ? " is-loading" : ""}`}>
        {loading ? (
          <div className="table-switch is-loading" aria-hidden="true" data-switch="loading"><span /><span /></div>
        ) : (
          <div className="table-switch" role="group" aria-label="Show">
            <button type="button" className="pix" aria-pressed={view === "arena"} onClick={() => setChosen("arena")} data-view="arena">ARENA</button>
            <button type="button" className="pix" aria-pressed={view === "story"} onClick={() => setChosen("story")} data-view="story">STORY</button>
          </div>
        )}
        {playing && t.table?.arena && (
          <button type="button" className={`bar-strip${view === "arena" ? " in-arena" : ""}`} onClick={() => setChosen("arena")} data-strip="story" aria-label={`The arena: ${turnStrip(t.table.arena, player)}. Open the arena.`}>
            <span className="strip-wide">{turnStrip(t.table.arena, player)}</span>
            <span className="strip-narrow">{turnStrip(t.table.arena, player, true)}</span>
          </button>
        )}
      </div>
      <div className={`table-split show-${view}${arenaLive ? " arena-live" : ""}${arenaLive && playing && wide ? " arena-wide" : ""}`}>
        <div className="arena-pane" aria-label="The arena">
          <ArenaPanel room={room} table={t.table} take={t.take} reload={t.reload} meId={meId} members={members} loadError={t.error} />
        </div>
        <div className="story-pane" aria-label="The story">{children}</div>
      </div>
    </ArenaContext.Provider>
  );
}
