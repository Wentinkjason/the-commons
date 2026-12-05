// What: AGENT ACTIVITY (PHASE2-SPEC A7b item 5): the room's audit (GET /rooms/:id/audit, the room's owner and mods) as
// plain sentences, newest first, paged with the API's cursor (OLDER), counts on the ten-minute summary rows, never an
// address. Opened from the member panel (the AGENTS heading, and each agent's popover).
// Why: the people who answer for a room need to see what agents did there and what was done to them.
// How to tell it works: agent-activity.test.ts (the sentences); e2e/agents-in-rooms.mjs (the owner opens it, rows show).
// What makes it stale: the API's room audit filter or AuditEntry changing (agent-activity.ts says what to update).
import type { AuditEntry } from "@commons/shared";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { AgentModal } from "./AgentModal";
import { auditSentence, mergeAuditPages } from "./agent-activity";
import { formatWhen } from "./when"; // outside review 2026-12-02, M24

const PAGE = 30;
const when = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** `names`: agent id to name, from the member list and the room's held agents (audit rows hold ids only). */
export function AgentActivity({ roomId, roomName, names, onClose }: {
  roomId: string; roomName: string; names: Map<string, string>; onClose: () => void;
}) {
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();

  const load = useCallback(async (before?: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const page = await api.roomAudit(roomId, { before, limit: PAGE });
      setRows((prev) => (before ? mergeAuditPages(prev, page.entries) : page.entries));
      setMore(page.hasMore);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read the activity.");
    } finally {
      setBusy(false);
    }
  }, [roomId]);
  useEffect(() => { void load(); }, [load]);

  return (
    <AgentModal title={`▶ AGENT ACTIVITY · #${roomName.toUpperCase()}`} onClose={onClose}>
      <p className="muted ra-small">What agents did here, what was done to them, and who joined or changed the room, newest first. Reads, refusals and limits hit are counted in ten-minute blocks.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <ol className="ra-activity" aria-label="Agent activity">
        {rows.map((e) => (
          <li key={e.id} className="ra-activity-row">
            <time className="ra-rev-when pix" dateTime={e.at}>{formatWhen(when, e.at).toUpperCase()}</time>
            <span>{auditSentence(e, (id) => names.get(id))}</span>
            {e.count !== undefined && <span className="ra-count pix" aria-label={`${e.count} times`}>×{e.count}</span>}
          </li>
        ))}
        {!busy && !rows.length && !error && <li className="muted ra-small">Nothing yet.</li>}
      </ol>
      {busy && <p className="pix muted ra-small">LOADING…</p>}
      {more && !busy && (
        <button type="button" className="ra-btn pix" onClick={() => void load(rows[rows.length - 1]?.id)}>▼ OLDER</button>
      )}
    </AgentModal>
  );
}
