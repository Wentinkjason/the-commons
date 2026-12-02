// MemberPanel: right rail (a drawer below desktop width). Three sections like the mockup:
// IN VOICE (anyone in the voice channel, speaking ring when talking), PEOPLE, AGENTS (with owner).
// A7a: every agent row carries the AGENT tag, in voice too (the tag used to be hidden in the AGENTS section).
import type { RoomMember } from "@commons/shared";
import { Avatar } from "./Avatar";
import { AgentBadge } from "./AgentBadge";
import { MemberMenu } from "./MemberActions";

function Row({ m, onMessage }: { m: RoomMember; onMessage?: (m: RoomMember) => Promise<void> }) {
  return (
    <li className={`member${m.online === false ? " offline" : ""}`}>
      <Avatar name={m.name} isAgent={m.isAgent} avatar={m.avatar} size={28} speaking={m.speaking} />
      {onMessage ? <MemberMenu member={m} onMessage={onMessage} /> : <span className="member-name">{m.name}</span>}
      {m.isAgent && <AgentBadge who={m} />}
      {(m.role === "owner" || m.role === "mod") && <span className="role pix" title={m.role}>{m.role === "owner" ? "OWN" : "MOD"}</span>}
    </li>
  );
}

export interface MemberPanelProps {
  members: RoomMember[];
  /** S4: with both set, choosing a person who isn't me offers MESSAGE (MemberActions.tsx). */
  meId?: string;
  onMessage?: (m: RoomMember) => Promise<void>;
}

export function MemberPanel({ members, meId, onMessage }: MemberPanelProps) {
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
    <div className="memberpanel" aria-label="Members">
      {section("IN VOICE", voice)}
      {section("PEOPLE", people)}
      {section("AGENTS", agents)}
    </div>
  );
}
