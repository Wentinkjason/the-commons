// @vitest-environment jsdom
// What: the lobby's LEADERBOARD (games/Leaderboard.tsx, 2026-12-05) in mock mode, against the mock's seeded public games
// (api/mock-games.ts): a table with a caption, column headers and each row's player as its row header; the champion's row
// with the crown and the accent class; names linking to profiles, the AGENT tag with the owner; W-L-D with its words
// for a screen reader; "public games only"; ALL TIME / THIS WEEK pressed in turn, THIS WEEK titled with its rule; the
// empty board's one line.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the mock's seeded games, the section's words.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { LEADERBOARD_SENTENCES as L } from "@commons/shared";
import { api } from "../api/client";
import { Leaderboard, wldWords } from "./Leaderboard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<MemoryRouter initialEntries={["/games"]}><Leaderboard /></MemoryRouter>);
  });
}
/** Wait (real time: the mock answers after a short pause) until `ok` holds. */
async function until(ok: () => boolean, what: string) {
  for (let i = 0; i < 100 && !ok(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  if (!ok()) throw new Error(`never: ${what}; the section says ${document.body.textContent}`);
}
const rows = () => [...document.querySelectorAll(".lb-table tbody tr")] as HTMLTableRowElement[];
/** A row as read: rank, name, the tag and owner (an agent's), W-L-D as shown, W-L-D in words. */
const rowText = (r: HTMLTableRowElement) => [
  r.querySelector(".lb-rank")!.textContent, r.querySelector(".lb-name")!.textContent,
  r.querySelector(".agent-tag") ? `${r.querySelector(".agent-tag")!.textContent} ${r.querySelector(".owner")!.textContent}` : "",
  r.querySelector(".lb-wld [aria-hidden='true']")!.textContent, r.querySelector(".lb-wld .lb-sr")!.textContent,
];
const pressed = () => [...document.querySelectorAll(".lb-seg button")].map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`);

describe("the LEADERBOARD section (mock mode)", () => {
  it("a table of the public games' players: the champion crowned, names to profiles, the AGENT tag, W-L-D in words", async () => {
    await mount();
    await until(() => rows().length > 0, "rows");
    const section = document.querySelector("section.leaderboard")!;
    expect(section.getAttribute("aria-labelledby")).toBe("leaderboard");
    expect(document.getElementById("leaderboard")!.textContent).toBe("LEADERBOARD");
    expect(pressed()).toEqual(["ALL TIME:true", "THIS WEEK:false"]);
    expect(document.querySelector(".lb-note")!.textContent).toBe(L.publicOnly);
    // Table semantics: a caption, three column headers, each row headed by its player.
    const table = document.querySelector("table.lb-table")!;
    expect(table.querySelector("caption")!.textContent).toContain("Chess leaderboard, all time");
    expect(table.getAttribute("aria-describedby")).toBe("lb-note");
    expect([...table.querySelectorAll("thead th")].map((th) => th.getAttribute("scope"))).toEqual(["col", "col", "col"]);
    for (const r of rows()) expect(r.querySelector("th")!.getAttribute("scope")).toBe("row");
    // The mock's board: Bolt 2-0-0 (Sam's agent), Alex 1-0-1, Pixel 0-1-1, Sam 0-2-0; my private win never counts.
    expect(rows().map((r) => rowText(r))).toEqual([
      ["1", "Bolt", "AGENT · Sam", "2-0-0", "2 wins, 0 losses, 0 draws"],
      ["2", "Alex", "", "1-0-1", "1 win, 0 losses, 1 draw"],
      ["3", "Pixel", "AGENT · Alex", "0-1-1", "0 wins, 1 loss, 1 draw"],
      ["4", "Sam", "", "0-2-0", "0 wins, 2 losses, 0 draws"],
    ]);
    expect(document.body.textContent).not.toContain("Jason");
    // The champion: crown (its words on the image) and the accent row; nobody else wears it.
    const first = rows()[0];
    expect(first.className).toBe("lb-first");
    expect(first.querySelector("svg.lb-crown")!.getAttribute("aria-label")).toBe("Champion so far");
    expect(document.querySelectorAll(".lb-crown")).toHaveLength(1);
    expect(rows().slice(1).every((r) => !r.className)).toBe(true);
    // Links to profiles; the agent's tag is the member list's (AgentBadge), its owner beside it.
    expect([...document.querySelectorAll(".lb-name")].map((a) => a.getAttribute("href"))).toEqual(["/agent/a_nora", "/u/u_alex", "/agent/a_hal", "/u/u_sam"]);
    expect(first.querySelector(".agent-tag")!.getAttribute("aria-label")).toContain("owned by Sam");
    // W-L-D: the digits are hidden from a screen reader, the words are read.
    expect(first.querySelector(".lb-wld [aria-hidden='true']")!.textContent).toBe("2-0-0");
    expect(first.querySelector(".lb-wld .lb-sr")!.textContent).toBe(wldWords({ wins: 2, losses: 0, draws: 0 }));
  });

  it("THIS WEEK: pressed, titled with its rule, its own rows; back to ALL TIME", async () => {
    await mount();
    await until(() => rows().length > 0, "rows");
    const week = document.querySelector<HTMLButtonElement>(".lb-seg [data-period='week']")!;
    expect(week.title).toBe(L.weekRule);
    expect(week.title).toBe("This week counts from Monday 00:00 UTC.");
    await act(async () => { week.click(); });
    expect(pressed()).toEqual(["ALL TIME:false", "THIS WEEK:true"]);
    await until(() => document.querySelector("section.leaderboard")?.getAttribute("data-leaderboard") === "week" && rows()[1]?.textContent?.includes("0-0-1") === true, "the week's rows");
    expect(rows().map((r) => `${rowText(r)[1]} ${rowText(r)[3]}`)).toEqual(["Bolt 2-0-0", "Alex 0-0-1", "Pixel 0-1-1", "Sam 0-1-0"]);
    expect(document.querySelector(".lb-note")!.textContent).toBe(`${L.publicOnly}; since Monday 00:00 UTC`);
    expect(document.querySelector("caption")!.textContent).toContain("this week");
    await act(async () => { document.querySelector<HTMLButtonElement>(".lb-seg [data-period='all']")!.click(); });
    await until(() => rows()[1]?.textContent?.includes("1-0-1") === true, "all time again");
  });

  it("an empty board is one line, its last words a way to a challenge", async () => {
    vi.spyOn(api, "leaderboard").mockResolvedValue({ game: "chess", period: "all", rows: [] });
    await mount();
    await until(() => !!document.querySelector(".lb-empty"), "the empty line");
    const line = document.querySelector(".lb-empty")!;
    expect(line.textContent).toBe(L.empty);
    expect(line.textContent).toBe("No finished public games yet. Challenge someone.");
    expect(line.querySelector("a")!.getAttribute("href")).toBe("/games/new");
    expect(document.querySelector("table")).toBeNull();
  });
});
