// What: MOD-CONTROLS-SPEC (MC) MC-B2 on the shell's side: the suspended or banned person's words when their page goes
// home (in place of "You left #shop."), the ROOMS YOU ARE OUT OF list on the home page, and coming back by itself when a
// suspension ends or is lifted (POST /rooms/:id/return for each GET /me/sanctions row with canReturn).
// Why: the server sends the person's notice before its "left" event; the page keeps the latest such notice per room, and
// when it holds none and I didn't click LEAVE it reads GET /me/sanctions once before choosing the words (MC section 3).
// GET /me/sanctions is read on load, on reconnect, after any moderation notice, and on a timer that never waits more than
// an hour (a browser timer can't pass ~24.8 days); a return answered 403 with a time (this phone's clock ran ahead) is
// tried again 2 seconds after that time (mod-rules.ts nextCheckMs, retryAfterRefusal).
// How to tell it works: mod-rules.test.ts (the words and the timer rule), e2e/mod-controls.mjs (steps 4 to 6).
// What makes it stale: appeals (M4: an APPEAL button on the list), or the home page's notice bar moving.
import { useCallback, useEffect, useRef, useState } from "react";
import type { MySanction, NotificationView } from "@commons/shared";
import { api } from "../api/client";
import { nextCheckMs, outNotice, outOf, reasonFrom, retryAfterRefusal, whenWords } from "./mod-rules";

/** The shell's half of MC-B2. `onBack(roomId)`: a return seated me again (the room list reads again). */
export function useModHome(meId: string | undefined, onBack: (roomId: string) => void) {
  const [rows, setRows] = useState<MySanction[]>([]);
  const notices = useRef(new Map<string, NotificationView>());
  const back = useRef(onBack);
  back.current = onBack;
  const retry = useRef<ReturnType<typeof setTimeout>>();
  const reads = useRef(0);

  const read = useCallback(async () => {
    if (!meId) return;
    const mine = ++reads.current;
    let list: MySanction[];
    try { list = await api.mySanctions(); } catch { return; }
    if (mine !== reads.current) return;
    setRows(list);
    for (const r of list) {
      if (!r.canReturn || !r.room.id) continue;
      try {
        await api.returnToRoom(r.room.id);
        back.current(r.room.id);
      } catch (e) {
        const wait = e instanceof Error ? retryAfterRefusal(e.message, new Date()) : undefined;
        if (wait !== undefined) {
          clearTimeout(retry.current);
          retry.current = setTimeout(() => void read(), wait);
        }
      }
    }
  }, [meId]);

  useEffect(() => { void read(); }, [read]);
  // On reconnect: the shell's one reconnect handler calls `read` (HomePage.tsx; its tests drive that one registration).
  // One subscription from mount to unmount (read through a ref), as the shell's other empty ones (HomePage.test.ts).
  const readNow = useRef(read);
  readNow.current = read;
  useEffect(() => api.subscribe([], (ev) => {
    if (ev.event !== "notification.created") return;
    const n = ev.data as NotificationView;
    if (n.kind !== "moderation" || n.subject) return; // a row about someone else (the owner's) changes nothing of mine
    if (n.roomId && (n.sanctionKind === "suspend" || n.sanctionKind === "ban") && n.sanctionWhat !== "lifted") notices.current.set(n.roomId, n);
    void readNow.current();
  }), []);
  useEffect(() => {
    const t = setTimeout(() => void read(), nextCheckMs(rows, new Date()));
    return () => clearTimeout(t);
  }, [rows, read]);
  useEffect(() => () => clearTimeout(retry.current), []);

  /** The words for my "left" event of `roomId`, when it was a suspension or a ban; undefined: a plain leave. */
  const wordsFor = useCallback(async (roomId: string, name: string): Promise<string | undefined> => {
    const now = new Date();
    const n = notices.current.get(roomId);
    if (n && (n.sanctionKind === "suspend" || n.sanctionKind === "ban")) {
      return outNotice(n.sanctionKind, name, { until: n.until, byRole: n.byRole, reason: n.reason }, now);
    }
    try {
      const list = await api.mySanctions();
      setRows(list);
      const r = list.find((x) => x.room.id === roomId && (x.kind === "suspend" || x.kind === "ban") && !x.endedAt);
      if (r && (r.kind === "suspend" || r.kind === "ban")) return outNotice(r.kind, name, { until: r.expiresAt, byRole: r.byRole, reason: r.reason }, now);
    } catch { /* the plain words, then */ }
    return undefined;
  }, []);

  return { out: outOf(rows), wordsFor, read };
}

/** ROOMS YOU ARE OUT OF, on the home page: the room, suspended until or banned, the reason and who (by role). */
export function OutOfList({ rows }: { rows: MySanction[] }) {
  if (!rows.length) return null;
  const now = new Date();
  return (
    <section className="mod-outof room-notice" aria-label="Rooms you are out of">
      <div>
        <h3 className="pix">ROOMS YOU ARE OUT OF</h3>
        <ul>
          {rows.map((r) => (
            <li key={r.id}>
              <b>#{r.room.name}</b>{" "}
              {r.kind === "suspend" ? `suspended until ${r.expiresAt ? whenWords(r.expiresAt, now) : "it is lifted"}` : "banned"}
              <br />
              <span className="small">{reasonFrom(r.byRole, r.reason)}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
