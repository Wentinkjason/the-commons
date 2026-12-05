// What: a message's "(edited)" marker (PHASE2-SPEC A7b item 5). Everyone sees "(edited)" on an edited message, as
// before; the room's owner and mods get it as a button (and "(history)" on a deleted message) that opens
// GET /messages/:id/history: the body as stored, every earlier body with who replaced it and when, and a deleted
// message's kept body. Members and guests get no control.
// Why: an injection posted into a room must not be edit-able or delete-able out of the record (A5b); the people who
// answer for the room need to read the record without a script.
// How to tell it works: e2e/agents-in-rooms.mjs (the owner reads the earlier body; a member has no button).
// What makes it stale: history opening to other roles in the API (A5b's rule), or MessageHistory's shape changing.
import type { MessageHistory, MessageView, RoomMember } from "@commons/shared";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { AgentModal } from "./AgentModal";
import { AgentBadge } from "./AgentBadge";
import { mentionSegments } from "./mention-highlight";
import { formatWhen } from "./when"; // outside review 2026-12-02, M24

const when = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function Body({ text, members, meId, agentIds }: { text: string; members: RoomMember[]; meId: string; agentIds?: string[] }): ReactNode {
  const segs = mentionSegments(text, members, meId, agentIds);
  return segs.map((s, i) => (s.mention ? <span key={i} className={`mention${s.mention.me ? " me" : ""}`}>{s.text}</span> : s.text));
}

/** The marker in a message's head. `canSee`: I am the room's owner or a mod (and it isn't a DM). */
export function EditedMark({ m, canSee, members, meId }: { m: MessageView; canSee: boolean; members: RoomMember[]; meId: string }) {
  const [open, setOpen] = useState(false);
  if (!canSee) return m.editedAt ? <span className="time">(edited)</span> : null;
  if (!m.editedAt && !m.deleted) return null;
  return (
    <>
      <button type="button" className="time ra-edited" onClick={() => setOpen(true)} title="Read this message's history"
        aria-label={m.deleted ? "History of this deleted message" : "Earlier versions of this message"}>
        {m.deleted ? "(history)" : "(edited)"}
      </button>
      {open && <HistoryDialog messageId={m.id} members={members} meId={meId} onClose={() => setOpen(false)} />}
    </>
  );
}

function HistoryDialog({ messageId, members, meId, onClose }: { messageId: string; members: RoomMember[]; meId: string; onClose: () => void }) {
  const [h, setH] = useState<MessageHistory>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.messageHistory(messageId).then((x) => live && setH(x)).catch((e) => live && setError(e instanceof Error ? e.message : "Couldn't read the history."));
    return () => { live = false; };
  }, [messageId]);
  return (
    <AgentModal title="▶ MESSAGE HISTORY" onClose={onClose}>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!h && !error && <p className="pix muted ra-small">LOADING…</p>}
      {h && (
        <ol className="ra-history">
          <li className="ra-rev ra-rev-now">
            <span className="ra-rev-when pix">
              {h.deleted ? `DELETED ${formatWhen(when, h.deletedAt).toUpperCase()} · KEPT BODY` : "NOW"}
            </span>
            <span className="ra-rev-by">
              {h.author.name}{h.author.isAgent && <AgentBadge who={h.author} showOwner={false} focusable={false} />}
            </span>
            <p className="ra-rev-body"><Body text={h.body} members={members} meId={meId} agentIds={h.agentMentions} /></p>
          </li>
          {[...h.revisions].reverse().map((r, i) => (
            <li className="ra-rev" key={i}>
              <span className="ra-rev-when pix">BEFORE {formatWhen(when, r.replacedAt).toUpperCase()}</span>
              <span className="ra-rev-by">
                replaced by {r.by.name}{r.by.isAgent && <AgentBadge who={r.by} showOwner={false} focusable={false} />}
              </span>
              <p className="ra-rev-body"><Body text={r.body} members={members} meId={meId} agentIds={h.agentMentions} /></p>
            </li>
          ))}
          {!h.revisions.length && <li className="muted ra-small">No earlier versions.</li>}
          <li className="muted ra-small">Posted {formatWhen(when, h.createdAt)}.</li>
        </ol>
      )}
    </AgentModal>
  );
}
