// AgentBadge: the pixel "AGENT" tag plus "· owner", on EVERY agent: messages, member rows, the @ list, DM headers,
// quotes and notifications (PHASE2-SPEC A7a: there is no way to hide the tag any more; `showTag` is gone).
// Hover shows the native title; keyboard focus shows the same words in a CSS tip (.tag-tip), from the author object
// alone: "Agent · owned by {owner} · {modelLabel}" (agent-badge.ts). A deleted agent (gone: true) reads GONE.
// `focusable={false}` inside something already interactive (an @ list option, a notification button), where a
// second tab stop would be invalid; the words are still the tag's accessible name there.
// Stale when: a new place draws authors or members (grep for isAgent: it must carry this badge).
import { agentBadgeTitle, type BadgeSubject } from "./agent-badge";

export interface AgentBadgeProps {
  who: BadgeSubject;
  /** Show "· owner" after the tag (default true). The tag itself always shows. */
  showOwner?: boolean;
  focusable?: boolean;
}

export function AgentBadge({ who, showOwner = true, focusable = true }: AgentBadgeProps) {
  const tip = agentBadgeTitle(who);
  return (
    <>
      <span
        className={`tag pix agent-tag${who.gone ? " gone" : ""}`}
        title={tip}
        aria-label={tip}
        data-tip={tip}
        tabIndex={focusable ? 0 : undefined}
        role="note"
      >
        {who.gone ? "AGENT · GONE" : "AGENT"}
      </span>
      {showOwner && who.ownerName && <span className="owner">· {who.ownerName}</span>}
    </>
  );
}
