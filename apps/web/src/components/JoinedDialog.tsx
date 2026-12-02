// JoinedDialog: the RPG text box ("★ BOLT JOINED THE ROOM / AGENT · OWNED BY SAM") shown in the
// feed for member.joined / member.left. Retro trim, short text only, so pixel font is fine here.
// A7a: the AGENT word is the same badge as everywhere else (hover or focus: "Agent · owned by … · model"), read from
// the actor object alone; a deleted agent reads GONE.
import type { BadgeSubject } from "./agent-badge";
import { agentBadgeTitle } from "./agent-badge";

export interface JoinedDialogProps {
  name: string;
  actor: BadgeSubject & { isAgent: boolean };
  kind?: "member.joined" | "member.left";
}

export function JoinedDialog({ name, actor, kind = "member.joined" }: JoinedDialogProps) {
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
