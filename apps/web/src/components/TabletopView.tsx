// What: SPACES-SPEC TT1 (1.3 `/tabletop`, 2.2 "The TABLETOP list"), TABLETOP's landing in the centre column: START A
// TABLE (a name and a PUBLIC choice; private unless ticked), YOUR TABLES (the table rooms I'm in, each to its
// `/tabletop/<tid>`), and PUBLIC TABLES (public table rooms, GET /rooms/public?kind=table, with JOIN, or OPEN for one I'm
// in). YOUR TURN joins above YOUR TABLES with T2a's turns.
// Why: TABLES is a space with an address of its own (spec 1.3); a phone gets a full-width list without opening the
// drawer, and public tables have somewhere to be found that is never BROWSE ROOMS (which lists workspace rooms only).
// How to tell it works: e2e/tabletop.mjs (start a table here at 390 and 1440, it lists under YOUR TABLES; mock mode).
// What makes it stale: T2a/T2b (YOUR TURN, the table panel), a public table's join rules changing (rooms/public.ts).
// Art (2026-12-04): with no tables, YOUR TABLES shows the owner's Tabletop picture (src/art/registry.ts "empty-tables").
// With tables (2026-12-05, the art sheet), the ruins adventure at the landing's foot instead ("tables-foot").
import { useCallback, useEffect, useState } from "react";
import { badgeText, roomsOfKind, tableHref, type Me, type PublicRoom, type Room, type RoomSummary } from "@commons/shared";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { joinPublicRoom } from "../live/join-room";
import { publicRoomMeta } from "../live/public-rooms";
import type { Refusal } from "./refusal-help";
import { RefusalText } from "./RefusalText";
import { NotificationBell } from "./NotificationBell";
import { MenuButton } from "./Spine";
import { StartTable } from "./TablesList";
import { EmptyState } from "../home/EmptyState"; // the owner's Tabletop art when there are no tables (2026-12-04)
import { Scene } from "../art/Scene"; // the landing's foot for a person with tables (2026-12-05, the art sheet)
import "./PublicRooms.css";
import "./Tabletop.css";

export function TabletopView({ rooms, me, onOpenRooms, onStart, onJoined }: {
  rooms?: RoomSummary[];
  me?: Me;
  onOpenRooms: () => void;
  onStart: (name: string, visibility: "private" | "public") => Promise<void>;
  /** JOIN answered: the parent lists the table and opens it. */
  onJoined: (room: Room) => void;
}) {
  const tables = rooms ? roomsOfKind(rooms, "table") : undefined;
  const [open, setOpen] = useState<PublicRoom[]>();
  const [error, setError] = useState<Refusal>();
  const [busy, setBusy] = useState<string>();
  const load = useCallback(async (keepError = false) => {
    if (!keepError) setError(undefined);
    try {
      setOpen((await api.listPublicRooms({ kind: "table", limit: 30 })).rooms);
    } catch (err) {
      setError({ text: err instanceof Error ? err.message : "Couldn't load public tables." });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function join(r: PublicRoom) {
    if (busy) return;
    setBusy(r.id);
    const out = await joinPublicRoom(api, r);
    if (out.ok) { onJoined(out.room); return; }
    setError({ text: out.message, next: out.next });
    if (out.gone) void load(true);
    setBusy(undefined);
  }

  return (
    <section className="workspace tabletop" aria-label="Tabletop">
      <header className="roomhead">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix">TABLETOP</span>
        <span className="desc">Story games with a game master: the story, and dice the server rolls.</span>
        <span className="head-spacer" />
        {me && <NotificationBell meId={me.id} />}
      </header>
      <div className="ws-body">
        <h2 className="pix ws-h">START A TABLE</h2>
        <StartTable onStart={onStart} withVisibility startOpen />
        <h2 className="pix ws-h">YOUR TABLES</h2>
        {!tables ? <p className="pix muted">LOADING…</p> : tables.length === 0 ? (
          // The owner's Tabletop art (2026-12-04, the registry's "empty-tables"): the party over the map and the
          // crystal; on a phone the caped robot at its pedestal.
          <EmptyState place="empty-tables" title="You're not at any tables yet. Start one, or join a public one." titleClass="muted ws-empty" />
        ) : (
          <div className="ws-list" data-list="your-tables">
            {tables.map((r) => (
              <Link
                key={r.id}
                to={tableHref(r) ?? "/tabletop"}
                className={`ws-room${r.unread ? " unread" : ""}`}
                aria-label={`${r.name}${r.visibility === "public" ? ", public" : ""}${r.unread ? `, ${r.unread} unread` : ""}`}
              >
                <span className="tt-die" aria-hidden="true">◆</span>
                <span className="ws-room-name">{r.name}</span>
                {r.visibility === "public" && <span className="vis-tag is-public pix" aria-hidden="true">PUBLIC</span>}
                {r.unread > 0 && <span className="badge pix" aria-hidden="true">{badgeText(r.unread)}</span>}
              </Link>
            ))}
          </div>
        )}
        <h2 className="pix ws-h" id="public-tables">PUBLIC TABLES</h2>
        {error && <p className="form-error" role="alert"><RefusalText r={error} /></p>}
        {!open ? <p className="pix muted">LOADING…</p> : open.length === 0 ? (
          <p className="muted ws-empty">No public tables yet. Tick PUBLIC when you start one.</p>
        ) : (
          <ul className="browse-list" data-list="public-tables">
            {open.map((r) => (
              <li key={r.id} className="browse-room">
                <div className="browse-room-text">
                  <span className="browse-room-name">{r.name}</span>
                  {r.description && <span className="browse-room-desc">{r.description}</span>}
                  <span className="browse-room-meta pix">{publicRoomMeta(r).toUpperCase()}</span>
                </div>
                {r.joined && r.tableId ? (
                  <Link className="btn btn-ghost pix" to={`/tabletop/${r.tableId}`} aria-label={`Open ${r.name}`}>OPEN</Link>
                ) : (
                  <button type="button" className="btn pix" onClick={() => void join(r)} disabled={!!busy} aria-label={`Join ${r.name}`}>
                    {busy === r.id ? "…" : "JOIN"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {/* The art sheet (2026-12-05, "Do these first" 4): the owner's ruins adventure at the landing's foot, only for a
            person with tables (with none, YOUR TABLES already shows its picture: one per page), once PUBLIC TABLES is
            in, so it never jumps down under the list. Decoration. */}
        {!!tables?.length && (open || error) && <div className="art-foot tables-foot"><Scene place="tables-foot" className="tables-foot-art" lazy /></div>}
      </div>
    </section>
  );
}
