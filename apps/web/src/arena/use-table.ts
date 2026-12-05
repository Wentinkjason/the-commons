// What: HEX-ARENA-SPEC on the web, the table page's live table: GET /tables/:tid once, then every `game.state` for the
// table's room (the API sends the whole TableView, arena included, after every change), keeping the newest by `rev`, and
// a fresh read after the socket reconnects. Writes hand their answer to `take`, which keeps it the same way.
// Why: everyone at the table sees every move without a reload; a late or repeated event never rolls the page back.
// How to tell it works: arena/use-table.test.ts (newest by rev); e2e/arena.mjs (two people see each other's moves live).
// What makes it stale: T2b's own table panel (it can share this hook), a `game.` event that isn't the whole view.
import { useCallback, useEffect, useRef, useState } from "react";
import type { TableView } from "@commons/shared";
import { api } from "../api/client";

/** The newer of two views of one table (by `rev`; a tie keeps the one held). */
export function newerTable(held: TableView | undefined, next: TableView): TableView {
  if (!held || held.id !== next.id) return next;
  return next.rev > held.rev ? next : held;
}

export function useTable(tid: string | undefined, roomId: string) {
  const [table, setTable] = useState<TableView>();
  const [error, setError] = useState<string>();
  const held = useRef<TableView>();
  const take = useCallback((v: TableView) => {
    const n = newerTable(held.current, v);
    held.current = n;
    setTable(n);
  }, []);
  const reload = useCallback(async () => {
    if (!tid) return;
    try {
      const v = await api.getTable(tid);
      held.current = undefined; // a read is the truth now
      take(v);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the table.");
    }
  }, [tid, take]);
  useEffect(() => { held.current = undefined; setTable(undefined); void reload(); }, [reload]);
  useEffect(() => (tid ? api.subscribe([roomId], (ev) => {
    if (ev.event === "game.state" && ev.roomId === roomId) take(ev.data as TableView);
  }) : undefined), [tid, roomId, take]);
  useEffect(() => (tid ? api.onReconnect(() => void reload()) : undefined), [tid, reload]);
  return { table, error, take, reload };
}
