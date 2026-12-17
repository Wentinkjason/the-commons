// MemberPanel: right rail (a drawer below desktop width). Three sections like the mockup:
// IN VOICE (anyone in the voice channel, speaking ring when talking), PEOPLE, AGENTS (with owner).
// A7a: every agent row carries the AGENT tag, in voice too (the tag used to be hidden in the AGENTS section).
// A7b (2026-12-02): with the open room passed in, the AGENTS section is RoomAgents.tsx (each row says what the agent
// may do; owner and mods get a popover; held agents; + ADD MY AGENT; AGENT ACTIVITY; the owner's settings dialog),
// and it lists every agent, an agent in voice too (IN VOICE still shows it there as well).
// Without a room (or in a DM) the plain rows are drawn as before.
// UPLOADS-SPEC F1g (2026-12-03): with files on, under the agents "Agents can see that a picture was added, not the
// picture.", then the room's FILES line (RoomFiles.tsx). Walk card #39 (2026-12-17): not for the owner, whose usage
// and who-can-add-files switch moved to the header's ⚙ menu, FILES… (RoomFiles.tsx RoomFilesDialog).
import type { Room, RoomMember } from "@commons/shared";
import { Avatar } from "./Avatar";
import { AgentBadge } from "./AgentBadge";
import { MemberMenu } from "./MemberActions";
import { RoomAgents, TrustedTag } from "./RoomAgents";
import { isTrusted } from "./room-agents"; // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the TRUSTED tag on the plain rows too
import { NameCardButton } from "./NameCard";
import { AgentsSeeLine, RoomFiles, useFilesOn } from "./RoomFiles";
// MOD-CONTROLS-SPEC (2026-12-04): MUTED AND BANNED under PEOPLE, and a MUTED tag on a person's row (owner and mods only).
import { ModList, MutedTag } from "./ModControls";

function Row({ m, onMessage }: { m: RoomMember; onMessage?: (m: RoomMember) => Promise<string | void> }) {
  return (
    <li className={`member${m.online === false ? " offline" : ""}`}>
      {/* Profiles (2026-12-02): the avatar opens the name card; so does a name with no menu (my own row, an agent here). */}
      <NameCardButton who={m} className="avatar-btn" decorative>
        <Avatar name={m.name} isAgent={m.isAgent} avatar={m.avatar} size={28} speaking={m.speaking} />
      </NameCardButton>
      {onMessage ? <MemberMenu member={m} onMessage={onMessage} /> : <NameCardButton who={m} className="member-name">{m.name}</NameCardButton>}
      {m.isAgent && <AgentBadge who={m} />}
      {isTrusted(m) && <TrustedTag />}
      {(m.role === "owner" || m.role === "mod") && <span className="role pix" title={m.role}>{m.role === "owner" ? "OWN" : "MOD"}</span>}
      {m.type === "user" && <MutedTag id={m.id} />}
    </li>
  );
}

export interface MemberPanelProps {
  members: RoomMember[];
  /** S4: with both set, choosing a person who isn't me offers MESSAGE (MemberActions.tsx). */
  meId?: string;
  /** Decision 8 (2026-12-04): a string back is the line to show instead (the DM became a request). */
  onMessage?: (m: RoomMember) => Promise<string | void>;
  /** A7b: the open room (my role, its agent settings): the AGENTS section becomes RoomAgents. */
  room?: Room;
  /** A7b repair: re-read the open room's members (after my own agent change went through). */
  onStale?: () => void;
}

export function MemberPanel({ members, meId, onMessage, room, onStale }: MemberPanelProps) {
  const filesOn = useFilesOn();
  const dmable = (m: RoomMember) => (onMessage && meId && m.type === "user" && m.id !== meId ? onMessage : undefined);
  const voice = members.filter((m) => m.inVoice);
  const people = members.filter((m) => !m.inVoice && !m.isAgent);
  const agents = members.filter((m) => !m.inVoice && m.isAgent);
  const section = (title: string, list: RoomMember[]) =>
    list.length > 0 && (
      <section>
        <h4 className="pix">{title}</h4>
        <ul>{list.map((m) => <Row key={`${m.type}:${m.id}`} m={m} onMessage={dmable(m)} />)}</ul>
      </section>
    );
  return (
    <div className="memberpanel" aria-label="Members" data-tour="room.members" /* the first-time tour (2026-12-05) */>
      {section("IN VOICE", voice)}
      {section("PEOPLE", people)}
      {/* MOD-CONTROLS-SPEC (2026-12-04): the room's owner and mods only (ModControls.tsx decides; nothing in a DM). */}
      {room && !room.dm && <ModList members={members} />}
      {/* A7b: every agent is listed here, in voice or not: the row is where it says what it may do and where its
          popover lives (IN VOICE above still shows who is in the channel). */}
      {/* Outside review 2026-12-02, M27: keyed by the room, so moving to another room starts it fresh (no open popover,
          activity or agent list of the room before; that room's late answers land nowhere). */}
      {room && !room.dm && meId
        ? <RoomAgents key={room.id} room={room} agents={members.filter((m) => m.isAgent)} members={members} meId={meId} onStale={onStale} />
        : section("AGENTS", agents)}
      {filesOn && room && !room.dm && <AgentsSeeLine />}
      {room && <RoomFiles room={room} onStale={onStale} />}
    </div>
  );
}
