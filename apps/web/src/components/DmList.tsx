// S4 direct messages, the two read-side pieces: DmList (the DIRECT group under the rooms in the left rail) and
// DmTitle (a DM's header shows the person, not a room name).
// WHY its own file: RoomList/RoomView are shared with the other Phase 1 slices; keeping DM rendering here leaves
// those files with one line of wiring each.
// Works when: a DM (RoomSummary with dm: true + dmWith from GET /rooms) shows under DIRECT with that person's avatar,
// name and unread badge, and opening it shows them in the header; at phone width the list lives in the rooms drawer.
// Stale when: DMs get more than two people (one dmWith no longer describes the room) or agents become DM-able
// (then the agent badge here is the first thing to check).
// Names are user text: always rendered as React text children, never as HTML.
import type { RoomMember, RoomSummary } from "@commons/shared";
import { Link } from "react-router-dom";
import { AgentBadge } from "./AgentBadge";
import { Avatar } from "./Avatar";
import { NameCardButton } from "./NameCard";
import { UploadingLine } from "./AttachTray";
import "./Dm.css";

/**
 * Test crew run 3 (bug 3): a DM partner's photo, left out of every DIRECT row (rail and home). A photo is hot-linked
 * from any https address, and these rows are drawn on every page, so the partner's server learned when this page was
 * open, even with no room shared. Their sprite (drawn here, nothing fetched) or their initial instead.
 */
export function noPhoto(avatar: RoomMember["avatar"]): RoomMember["avatar"] {
  return avatar?.kind === "photo" ? undefined : avatar;
}

export interface DmListProps {
  dms: RoomSummary[];
  activeId?: string;
  onNavigate?: () => void;
}

export function DmList({ dms, activeId, onNavigate }: DmListProps) {
  if (dms.length === 0) return null;
  return (
    <>
      <h4 className="pix">DIRECT</h4>
      <div className="roomgroup">
        {dms.map((r) => {
          const who = r.dmWith;
          const name = who?.name ?? r.name;
          return (
            <Link
              key={r.id}
              to={`/r/${r.id}`}
              className={`roomlink dmlink${r.id === activeId ? " on" : ""}${r.unread ? " unread" : ""}`}
              aria-current={r.id === activeId ? "page" : undefined}
              aria-label={`Direct message with ${name}${r.unread ? `, ${r.unread} unread` : ""}`}
              onClick={onNavigate}
            >
              {/* Test crew run 3 (bug 3): the DIRECT row never loads a partner's photo (a hot-linked address learns when
                  this page is open, on every page); their sprite or initial instead. The open DM still shows it. */}
              <Avatar name={name} isAgent={who?.isAgent ?? false} avatar={noPhoto(who?.avatar)} size={22} />
              <span className="roomname">{name}</span>
              {who?.isAgent && <AgentBadge who={who} showOwner={false} focusable={false} />}
              {r.unread > 0 && <span className="badge pix" aria-hidden="true">{r.unread > 99 ? "99+" : r.unread}</span>}
              <UploadingLine roomId={r.id} />{/* UPLOADS-SPEC F1f part 2: "2 pictures uploading" */}
            </Link>
          );
        })}
      </div>
    </>
  );
}

/** Header for a DM: the other person's avatar and name in place of "#ROOM". */
export function DmTitle({ member }: { member: RoomMember }) {
  // Profiles (2026-12-02): the person in the header opens the name card. A DM alone shares no room, so when we share no
  // group room any more and they show their page to room-mates only, the card keeps to what the header shows.
  return (
    <span className="dm-title">
      <NameCardButton who={member} className="dm-title">
        <Avatar name={member.name} isAgent={member.isAgent} avatar={member.avatar} size={28} />
        <span className="dm-title-name">{member.name}</span>
      </NameCardButton>
      {member.isAgent && <AgentBadge who={member} />}
    </span>
  );
}
