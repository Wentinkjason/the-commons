// What: the three tours as data (tours.ts): every title within TITLE_MAX and every text one sentence within TEXT_MAX;
// at most MAX_STEPS steps; every mark a step names is placed on some component (the source is searched for it); every
// live space on the spine has its home step; no other company's or game's name in the words; SKIP_ENDS as decided.
// Why: a mark nobody places would leave a step out on every page without anyone noticing; a space going live without a
// step would leave it unexplained. A sentence that sounds right and is wrong can't be caught here: the step list was read
// against each component (the README Status line says so).
// How to tell it works: `npm test -w apps/web -- tour/tours`.
// What makes it stale: a component's mark moving to a file this search doesn't read (it reads apps/web/src).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TOUR_IDS, liveSpaces } from "@commons/shared";
import { MAX_STEPS, SKIP_ENDS, TEXT_MAX, TITLE_MAX, TOURS, TOUR_WORDS } from "./tours";

const SRC = fileURLToPath(new URL("..", import.meta.url));
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f) ? [p] : [];
  });
}
const allSource = sources(SRC).map((p) => readFileSync(p, "utf8")).join("\n");
const variants = TOUR_IDS.flatMap((id) => TOURS[id].steps.flatMap((s) => s.variants.map((v) => ({ tour: id, step: s.id, ...v }))));

describe("the tours as data", () => {
  it("three tours, each at most MAX_STEPS steps, ids unique within a tour", () => {
    expect(Object.keys(TOURS).sort()).toEqual([...TOUR_IDS].sort());
    for (const id of TOUR_IDS) {
      const steps = TOURS[id].steps;
      expect(steps.length, id).toBeGreaterThan(0);
      expect(steps.length, id).toBeLessThanOrEqual(MAX_STEPS);
      expect(new Set(steps.map((s) => s.id)).size, id).toBe(steps.length);
      expect(TOURS[id].id).toBe(id);
    }
  });

  it("every title fits and every text is one sentence that fits", () => {
    for (const v of variants) {
      const where = `${v.tour}.${v.step}`;
      expect(v.title.length, where).toBeLessThanOrEqual(TITLE_MAX);
      expect(v.title, where).toBe(v.title.toUpperCase());
      expect(v.text.length, where).toBeLessThanOrEqual(TEXT_MAX);
      expect(v.text.endsWith("."), where).toBe(true);
      expect(v.text.slice(0, -1), `${where}: one sentence`).not.toMatch(/[.!?]\s/);
    }
  });

  it("every mark is placed on some component", () => {
    for (const v of variants.filter((x) => x.mark)) {
      const mark = v.mark!;
      const space = /^spine\.(.+)$/.exec(mark)?.[1];
      const placed = allSource.includes(`data-tour="${mark}"`)
        || (space && liveSpaces().some((s) => s.id === space) && allSource.includes("data-tour={`spine.${s.id}`}"))
        || (mark === "home.rooms" && allSource.includes('"home.rooms.empty" : "home.rooms"'))
        || (mark === "home.rooms.empty" && allSource.includes('"home.rooms.empty" : "home.rooms"'));
      expect(placed, `${v.tour}.${v.step}: ${mark}`).toBeTruthy();
    }
  });

  it("every live space on the spine has its step on the home tour, in the spine's order", () => {
    const home = TOURS.home.steps.map((s) => s.variants[0].mark).filter((m): m is string => !!m && m.startsWith("spine.") && m !== "spine.chat" && m !== "spine.me" && m !== "spine.corner");
    expect(home).toEqual(liveSpaces().map((s) => `spine.${s.id}`));
  });

  it("where focus goes when each tour ends is a real place", () => {
    expect(allSource).toContain('id="home-yours" className="pix home-h" tabIndex={-1}');
    expect(allSource).toContain('data-tour="room.title"');
    expect(allSource).toContain('data-tour-end="agents"');
  });

  it("plain words: no other company's or game's name", () => {
    const words = [...variants.flatMap((v) => [v.title, v.text]), ...(Object.values(TOUR_WORDS) as unknown[]).filter((w): w is string => typeof w === "string")].join(" ");
    for (const name of ["Discord", "Slack", "Claude", "ChatGPT", "OpenAI", "Anthropic", "Google", "Microsoft", "Apple", "Reddit", "GitHub", "Trello", "Notion", "Dungeons", "D&D", "Lichess", "Chess.com", "Twitch", "YouTube"]) {
      expect(words.toLowerCase(), name).not.toContain(name.toLowerCase());
    }
  });

  it("one SKIP ends all three tours (PLAN.md, decided 2026-12-03, item 4)", () => {
    expect([...SKIP_ENDS]).toEqual(["home", "room", "agents"]);
  });
});
