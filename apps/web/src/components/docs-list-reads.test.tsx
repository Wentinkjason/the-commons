// @vitest-environment jsdom
// What: the DOCS list (components/DocsView.tsx) when its reads of GET /rooms/:id/docs and the room's live doc events
// race, in jsdom: api.listDocs, api.subscribe and api.onReconnect are spied so each test decides when an answer or an
// event lands.
// Why: the list reads again on every reconnect, exactly when events are flowing. A rename that arrives while that read
// is on its way must survive the read's answer (taken before the rename), and when two reads are in flight only the
// newest one's answer may be shown, whatever order they come back in.
// How to tell it works: `npm test -w apps/web` (this file). Each test failed before the list kept the events that
// arrive during a read and numbered its reads.
// What makes it stale: DocsView's list markup (`.docs-title`), the api methods it calls to read and listen.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { DocSummary, Room } from "@commons/shared";
import { api, type LiveEvent } from "../api/client";
import { DocsView } from "./DocsView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOM = "r_docs_reads";
const by = { type: "user" as const, id: "u1", name: "Avery", isAgent: false };
const doc = (id: string, title: string, version: number, at = "2026-12-04T09:00:00Z", metaRev = 0): DocSummary => ({
  id, roomId: ROOM, kind: "markdown", title, version, createdBy: by, updatedBy: by, updatedAt: at, metaRev,
});
const room = { id: ROOM, name: "planning", myRole: "member", createdAt: "2026-12-01T00:00:00Z" } as unknown as Room;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const titles = () => [...document.querySelectorAll(".docs-title")].map((e) => e.textContent);

/** The list mounted with its reads held: `answer(i, docs)` answers the i-th read; `send` is the room's socket. */
async function mountList() {
  const answers: ((docs: DocSummary[]) => void)[] = [];
  vi.spyOn(api, "listDocs").mockImplementation(() => new Promise((resolve) => {
    answers.push((docs) => resolve({ docs }));
  }));
  let onRoom: ((ev: LiveEvent) => void) | undefined;
  vi.spyOn(api, "subscribe").mockImplementation((ids, fn) => {
    if (ids.includes(ROOM)) onRoom = fn;
    return () => undefined;
  });
  let reconnect: (() => void) | undefined;
  vi.spyOn(api, "onReconnect").mockImplementation((fn) => { reconnect = fn; return () => undefined; });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <DocsView room={room} members={[]} meId="u1" onOpenRooms={() => undefined} onOpenMembers={() => undefined} />
      </MemoryRouter>,
    );
  });
  return {
    reads: () => answers.length,
    answer: async (i: number, docs: DocSummary[]) => { await act(async () => { answers[i](docs); }); },
    send: async (event: string, data: object) => {
      await act(async () => { onRoom!({ event, roomId: ROOM, at: "", data } as LiveEvent); });
    },
    reconnect: async () => { await act(async () => { reconnect!(); }); },
  };
}

describe("the docs list: reads against live events", () => {
  it("a rename that lands while a reconnect's re-read is in flight stays after that read's older answer", async () => {
    const list = await mountList();
    await list.answer(0, [doc("d1", "Plan", 1)]);
    expect(titles()).toEqual(["Plan"]);

    await list.reconnect(); // the list reads again; the server takes its rows now, before the rename below
    expect(list.reads()).toBe(2);
    await list.send("doc.updated", { ...doc("d1", "Plan v2", 1, undefined, 1), updatedBy: by }); // renamed, live
    expect(titles()).toEqual(["Plan v2"]);

    await list.answer(1, [doc("d1", "Plan", 1)]); // the re-read's answer, taken before the rename
    expect(titles()).toEqual(["Plan v2"]);
  });

  it("two reads in flight: only the newest one's answer is shown, whichever comes back last", async () => {
    const list = await mountList();
    await list.answer(0, [doc("d1", "One", 1)]);
    await list.reconnect();
    await list.reconnect();
    expect(list.reads()).toBe(3);
    // The newest read (taken after a second doc was made) answers first; the older read's answer comes after it.
    await list.answer(2, [doc("d2", "Two", 1, "2026-12-04T09:05:00Z"), doc("d1", "One", 1)]);
    expect(titles()).toEqual(["Two", "One"]);
    await list.answer(1, [doc("d1", "One", 1)]);
    expect(titles()).toEqual(["Two", "One"]);
  });

  it("a doc made while a read is in flight that the answer lacks asks once more, after the answer", async () => {
    const list = await mountList();
    await list.answer(0, [doc("d1", "One", 1)]);
    await list.reconnect();
    await list.send("doc.created", { ...doc("d3", "Three", 1, "2026-12-04T09:10:00Z"), updatedBy: by });
    expect(list.reads()).toBe(2); // not yet: the read in flight may already hold it
    await list.answer(1, [doc("d1", "One", 1)]);
    expect(list.reads()).toBe(3); // it didn't: read again
    await list.answer(2, [doc("d3", "Three", 1, "2026-12-04T09:10:00Z"), doc("d1", "One", 1)]);
    expect(titles()).toEqual(["Three", "One"]);
  });
});
