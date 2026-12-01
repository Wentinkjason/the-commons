// MemberPanel: right rail (a drawer below desktop width). Three sections like the mockup:
// IN VOICE (anyone in the voice channel, speaking ring when talking), PEOPLE, AGENTS (with owner).
import type { RoomMember } from "@commons/shared";
import { Avatar } from "./Avatar";
import { AgentBadge } from "./AgentBadge";

function Row({ m }: { m: RoomMember }) {
  return (
    <li className={`member${m.online === false ? " offline" : ""}`}>
      <Avatar name={m.name} isAgent={m.isAgent} avatar={m.avatar} size={28} speaking={m.speaking} />
      <span className="member-name">{m.name}</span>
      {m.isAgent && !m.inVoice && <AgentBadge ownerName={m.ownerName} showTag={false} />}
      {(m.role === "owner" || m.role === "mod") && <span className="role pix" title={m.role}>{m.role === "owner" ? "OWN" : "MOD"}</span>}
    </li>
  );
}

export function MemberPanel({ members }: { members: RoomMember[] }) {
  const voice = members.filter((m) => m.inVoice);
  const people = members.filter((m) => !m.inVoice && !m.isAgent);
  const agents = members.filter((m) => !m.inVoice && m.isAgent);
  const section = (title: string, list: RoomMember[]) =>
    list.length > 0 && (
      <section>
        <h4 className="pix">{title}</h4>
        <ul>{list.map((m) => <Row key={`${m.type}:${m.id}`} m={m} />)}</ul>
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
