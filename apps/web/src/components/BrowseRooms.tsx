// What: BROWSE ROOMS (PHASE1-SPEC S2 "Public rooms", 2026-12-02): the public rooms anyone signed in may join, most
// recently active first, each with JOIN (not in it yet) or OPEN (already in), and MORE ROOMS for the next page. Shown
// in the centre column at /browse (HomePage), with the room list beside it as usual.
// Why: Jason asked for public rooms (2026-12-02); before this the only way into a room was an invite code.
// How to tell it works: e2e/public-rooms.mjs (a second person finds the owner's room here and joins it; after MAKE
// PRIVATE a third person doesn't see it); the row text is live/public-rooms.ts (unit-tested).
// What makes it stale: the API's page shape (PublicRoomsPage) or join answers changing (apps/api/src/rooms/public.ts).
// Wide pages (2026-12-09, docs/UX-WALK.md: one line of text, then 650 px of bare navy): with no public rooms the page
// shows the empty-rooms picture and + NEW ROOM in a framed panel across the column (.empty-frame, Home.css).
import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "../home/EmptyState";
import { NewRoomForm } from "../home/HomeView";
import type { PublicRoom, Room } from "@commons/shared";
import { api } from "../api/client";
import { browseSubtitle, mergePublicPages, publicRoomMeta } from "../live/public-rooms";
import { useFilesOn } from "./RoomFiles"; // UPLOADS-SPEC F1g: the subtitle says files too while they are on
import { joinPublicRoom } from "../live/join-room";
import type { Refusal } from "./refusal-help";
import { RefusalText } from "./RefusalText";
import "./PublicRooms.css";
import { MenuButton } from "./Spine"; // SPACES-SPEC S1: the ☰ carries a dot when another space has unread
import { roomAction } from "../home/home-state";

const PAGE = 30;
const NONE: ReadonlySet<string> = new Set(); // BROWSE reads `joined` from the API itself

export function BrowseRooms({ onJoined, onOpen, onOpenRooms, out, onCreateRoom }: {
  /** + NEW ROOM in the empty state (the shell's create: it opens the new room). */
  onCreateRoom?: (name: string) => Promise<void>;
  /** JOIN answered: the parent adds the room to the list and opens it. */
  onJoined: (room: Room) => void;
  /** OPEN on a room I'm in already. */
  onOpen: (roomId: string) => void;
  onOpenRooms: () => void;
  /** MOD-CONTROLS (2026-12-05): the rooms I'm suspended or banned from: they say so instead of offering JOIN. */
  out?: ReadonlyMap<string, "suspend" | "ban">;
}) {
  const filesOn = useFilesOn();
  const [rooms, setRooms] = useState<PublicRoom[]>();
  const [next, setNext] = useState<string>();
  const [error, setError] = useState<Refusal>();
  const [busy, setBusy] = useState<string>(); // the room id a JOIN is in flight for, or "more"
  const [making, setMaking] = useState(false); // the empty state's + NEW ROOM form is open

  // `keepError`: the re-read after a refused JOIN keeps its sentence on screen (repair 2026-12-02, verifier: the re-read
  // cleared "#name isn't open to join any more." the moment it was shown).
  const load = useCallback(async (before?: string, keepError = false) => {
    if (!keepError) setError(undefined);
    try {
      const page = await api.listPublicRooms({ before, limit: PAGE });
      setRooms((prev) => (before && prev ? mergePublicPages(prev, page.rooms) : page.rooms));
      setNext(page.hasMore ? page.next : undefined);
    } catch (err) {
      setError({ text: err instanceof Error ? err.message : "Couldn't load public rooms." });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function join(r: PublicRoom) {
    if (busy) return;
    setBusy(r.id);
    setError(undefined);
    // Home page (2026-12-02): the rule lives in live/join-room.ts, shared with the home page's JOIN.
    const out = await joinPublicRoom(api, r);
    if (out.ok) { onJoined(out.room); return; }
    // A 404 here: the room went private or was deleted since the list was read. Say so and re-read the list.
    setError({ text: out.message, next: out.next }); // a 404 says what to do next (refusal-help.ts)
    if (out.gone) void load(undefined, true);
    setBusy(undefined);
  }

  async function more() {
    if (!next || busy) return;
    setBusy("more");
    await load(next);
    setBusy(undefined);
  }

  return (
    <section className="browse" aria-label="Browse public rooms">
      <header className="roomhead">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix">BROWSE ROOMS</span>
        <span className="desc">{browseSubtitle(filesOn)}</span>
      </header>
      <div className="browse-body">
        {error && <p className="form-error" role="alert"><RefusalText r={error} /></p>}
        {!rooms ? <p className="pix muted">LOADING…</p> : rooms.length === 0 ? (
          <div className="empty-frame">
            <EmptyState place="empty-home" titleClass="browse-empty"
              title="No public rooms yet. An owner can make a room public from its ⚙ menu: make your own, then open it to everyone.">
              {onCreateRoom && (making ? <NewRoomForm onCreate={onCreateRoom} onCancel={() => setMaking(false)} /> : (
                <button type="button" className="btn pix" onClick={() => setMaking(true)}>+ NEW ROOM</button>
              ))}
            </EmptyState>
          </div>
        ) : (
          <ul className="browse-list">
            {rooms.map((r) => {
              const action = roomAction({ id: r.id, joined: r.joined }, NONE, out);
              return (
              <li key={r.id} className="browse-room">
                <div className="browse-room-text">
                  <span className="browse-room-name">#{r.name}</span>
                  {r.description && <span className="browse-room-desc">{r.description}</span>}
                  <span className="browse-room-meta pix">{publicRoomMeta(r).toUpperCase()}</span>
                </div>
                {action === "OPEN" ? (
                  <button type="button" className="btn btn-ghost pix" onClick={() => onOpen(r.id)} aria-label={`Open #${r.name}`}>OPEN</button>
                ) : action === "SUSPENDED" || action === "BANNED" ? (
                  <span className="pix home-out-tag" aria-label={`You are ${action === "BANNED" ? "banned from" : "suspended from"} #${r.name}`}>{action}</span>
                ) : (
                  <button type="button" className="btn pix" onClick={() => void join(r)} disabled={!!busy} aria-label={`Join #${r.name}`}>
                    {busy === r.id ? "…" : "JOIN"}
                  </button>
                )}
              </li>
              );
            })}
          </ul>
        )}
        {next && (
          <button type="button" className="btn btn-ghost pix browse-more" onClick={() => void more()} disabled={!!busy}>
            {busy === "more" ? "LOADING…" : "MORE ROOMS"}
          </button>
        )}
      </div>
    </section>
  );
}
