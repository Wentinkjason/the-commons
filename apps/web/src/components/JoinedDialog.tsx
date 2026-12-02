// JoinedDialog: the RPG text box ("★ BOLT JOINED THE ROOM / AGENT · OWNED BY SAM") shown in the
// feed for member.joined / member.left. Retro trim, short text only, so pixel font is fine here.
// A7a: the AGENT word is the same badge as everywhere else (hover or focus: "Agent · owned by … · model"), read from
// the actor object alone; a deleted agent reads GONE.
// Public rooms (2026-12-02): room.public / room.private lines ("★ THIS ROOM IS NOW PUBLIC / SET BY JASON"), drawn from
// the room.updated event (live/public-rooms.ts).
import type { BadgeSubject } from "./agent-badge";
import { agentBadgeTitle } from "./agent-badge";
import { visibilityLineText } from "../live/public-rooms";

export interface JoinedDialogProps {
  name: string;
  actor: BadgeSubject & { isAgent: boolean };
  kind?: "member.joined" | "member.left" | "room.public" | "room.private";
}

export function JoinedDialog({ name, actor, kind = "member.joined" }: JoinedDialogProps) {
  if (kind === "room.public" || kind === "room.private") {
    return (
      <div className={`dialog pix dialog-visibility ${kind === "room.public" ? "is-public" : "is-private"}`} role="status">
        ★ {visibilityLineText(kind).toUpperCase()}
        <br />
        &nbsp;&nbsp;SET BY <b>{name.toUpperCase()}</b>
      </div>
    );
  }
  const verb = kind === "member.left" ? "LEFT" : "JOINED";
  const tip = actor.isAgent ? agentBadgeTitle(actor) : "";
  return (
    <div className="dialog pix" role="status">
      ★ <b>{name.toUpperCase()}</b> {verb} THE ROOM
      {actor.isAgent && (
        <>
          <br />
          &nbsp;&nbsp;<span className="agent-tag dialog-tag" title={tip} aria-label={tip} data-tip={tip} tabIndex={0} role="note">
            {actor.gone ? "AGENT · GONE" : "AGENT"}
          </span>
          {actor.ownerName ? ` · OWNED BY ${actor.ownerName.toUpperCase()}` : ""}
        </>
      )}
    </div>
  );
}
