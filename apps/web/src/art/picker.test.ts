// What: the art registry and the picker (src/art/registry.ts, picker.ts): one pick per place per page load that never
// changes while the page is open, the shape each place accepts at phone and desktop width, forced picks (?art=), and
// that every entry is whole (its files exist in public/art, each place has a scene at 390 and at 1440), and that
// every load-screen scene's loop fits the load screen's shortest stay (LOAD_MIN_MS, read from the WebP's own frames).
// Why: a picture that swapped under the reader, or a tall picture squeezed into a wide box, would look broken; and the
// browser checks depend on the forced pick.
// How to tell it works: `npm test -w apps/web`. Stale when: a place or a shape is added (add it to the cases here).
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LOAD_MIN_MS } from "../home/load-gate";
import { createPicker, eligible, parseForced, pickScene, shapesAt } from "./picker";
import { PLACE_RULES, REACTIONS, SCENES, type Place } from "./registry";

const PLACES = Object.keys(PLACE_RULES) as Place[];
const publicFile = (p: string) => fileURLToPath(new URL(`../../public${p}`, import.meta.url));
/** A random source that walks through the given numbers, then repeats the last. */
const seq = (...xs: number[]) => { let i = 0; return () => xs[Math.min(i++, xs.length - 1)]; };

describe("the registry", () => {
  it("names files that exist, with a still for every scene and ids that are unique", () => {
    const ids = new Set<string>();
    for (const s of SCENES) {
      expect(existsSync(publicFile(s.file)), s.file).toBe(true);
      expect(existsSync(publicFile(s.still)), s.still).toBe(true);
      expect(ids.has(s.id), s.id).toBe(false);
      ids.add(s.id);
      expect(s.alt.length).toBeGreaterThan(10);
      expect(s.width).toBeGreaterThan(0);
      expect(s.height).toBeGreaterThan(0);
    }
    for (const r of Object.values(REACTIONS)) if (r) expect(existsSync(publicFile(r.sheet)), r.sheet).toBe(true);
  });

  it("gives every place at least one scene that fits at a phone's width and at a desktop's", () => {
    for (const place of PLACES) {
      expect(eligible(place, 390).length, `${place} at 390`).toBeGreaterThan(0);
      expect(eligible(place, 1440).length, `${place} at 1440`).toBeGreaterThan(0);
    }
  });

  it("describes each scene's shape truly (tall is taller than wide, wide is at least 2 to 1, and so on)", () => {
    for (const s of SCENES) {
      const r = s.width / s.height;
      const shape = r < 0.8 ? "tall" : r > 2 ? "wide" : r <= 1.05 ? "square" : "landscape";
      expect(s.shape, s.id).toBe(shape);
    }
  });

  // Review (2026-12-03): the load screen stays up at least LOAD_MIN_MS so its picture plays one whole loop. That rule
  // lived only in home/load-gate.ts, so a longer scene added to "load" would have been cut short with nothing failing.
  it("lets every load-screen scene play one whole loop before the load screen may leave (LOAD_MIN_MS)", () => {
    const loops = SCENES.filter((s) => s.places.includes("load")).map((s) => [s.id, webpLoopMs(readFileSync(publicFile(s.file)))] as const);
    expect(loops.length).toBeGreaterThan(0);
    for (const [id, ms] of loops) expect(ms, `${id} loops in ${ms} ms; raise LOAD_MIN_MS in home/load-gate.ts`).toBeLessThanOrEqual(LOAD_MIN_MS);
  });
});

/** One loop of an animated WebP in ms: the sum of its frames' durations (0 for a still or another format). */
function webpLoopMs(b: Buffer): number {
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WEBP") return 0;
  let ms = 0;
  for (let at = 12; at + 8 <= b.length;) {
    const size = b.readUInt32LE(at + 4);
    if (b.toString("ascii", at, at + 4) === "ANMF") ms += b.readUIntLE(at + 8 + 12, 3); // after X, Y, width, height (3 bytes each)
    at += 8 + size + (size % 2);
  }
  return ms;
}

describe("the frame reader the loop rule uses", () => {
  it("adds up an animated WebP's frames and reads a still as 0", () => {
    expect(webpLoopMs(readFileSync(publicFile("/art/chess-night.webp")))).toBe(2160); // 9 frames of 240 ms
    expect(webpLoopMs(readFileSync(publicFile("/art/robot-wave.webp")))).toBe(1980); // 9 frames of 220 ms
    expect(webpLoopMs(readFileSync(publicFile("/art/robot-wave-still.webp")))).toBe(0);
    expect(webpLoopMs(readFileSync(publicFile("/art/empty-room.jpg")))).toBe(0);
  });
});

describe("the shape rules", () => {
  it("the load screen takes tall or square on a phone, landscape or square wider", () => {
    expect(shapesAt("load", 390)).toEqual(["tall", "square"]);
    expect(shapesAt("load", 600)).toEqual(["tall", "square"]);
    expect(shapesAt("load", 601)).toEqual(["landscape", "square"]);
    expect(shapesAt("load", 1440)).toEqual(["landscape", "square"]);
  });

  it("never shows a landscape picture on a phone's load screen, nor a tall one on a desktop's", () => {
    for (let i = 0; i < 50; i++) {
      const r = i / 50;
      expect(pickScene("load", 390, () => r)!.shape).not.toBe("landscape");
      expect(pickScene("load", 1440, () => r)!.shape).not.toBe("tall");
    }
  });

  it("a place only ever shows scenes that list it", () => {
    for (const place of PLACES) {
      for (const w of [344, 390, 768, 1024, 1440]) {
        for (const r of [0, 0.3, 0.6, 0.99]) expect(pickScene(place, w, () => r)!.places).toContain(place);
      }
    }
  });

  it("the sign-in page never gets a tall picture, the empty home only square ones", () => {
    for (const r of [0, 0.5, 0.99]) {
      expect(pickScene("signin", 390, () => r)!.shape).not.toBe("tall");
      expect(pickScene("empty-home", 1440, () => r)!.shape).toBe("square");
    }
  });

  it("can reach every scene a place lists at some width", () => {
    for (const place of PLACES) {
      const seen = new Set<string>();
      for (const w of [390, 1440]) for (let i = 0; i < 20; i++) seen.add(pickScene(place, w, () => i / 20)!.id);
      const listed = SCENES.filter((s) => s.places.includes(place)).map((s) => s.id);
      expect([...seen].sort()).toEqual([...listed].sort());
    }
  });
});

describe("one pick per page load", () => {
  it("keeps a place's scene for the life of the picker, whatever the random source and the width do next", () => {
    let width = 1440;
    const p = createPicker({ width: () => width, random: seq(0, 0.99, 0.5, 0.2), forced: () => ({}) });
    const first = p.scene("load");
    width = 390; // a resize, or a phone turned upright
    for (let i = 0; i < 10; i++) expect(p.scene("load")).toBe(first);
  });

  it("chooses each place on its own, at the width of its first use", () => {
    let width = 390;
    const p = createPicker({ width: () => width, random: () => 0, forced: () => ({}) });
    expect(p.scene("load")!.shape).not.toBe("landscape");
    width = 1440;
    expect(p.scene("signin")).toBeDefined();
    expect(p.scene("load")!.shape).not.toBe("landscape"); // still the phone's pick
  });

  it("a new page load (a new picker) may pick another scene: that is the rotation", () => {
    const a = createPicker({ width: () => 1440, random: () => 0, forced: () => ({}) }).scene("load");
    const b = createPicker({ width: () => 1440, random: () => 0.99, forced: () => ({}) }).scene("load");
    expect(a!.id).not.toBe(b!.id);
  });

  it("reads the forced flag once, at the first pick", () => {
    let reads = 0;
    const p = createPicker({ width: () => 1440, random: () => 0, forced: () => { reads++; return {}; } });
    p.scene("load"); p.scene("signin"); p.scene("load");
    expect(reads).toBe(1);
  });
});

describe("forced picks (?art=)", () => {
  it("reads a bare id, per-place pairs, and random", () => {
    expect(parseForced("robot-wave")).toEqual({ "*": "robot-wave" });
    expect(parseForced("load:chess-night,signin:friends-laughing")).toEqual({ load: "chess-night", signin: "friends-laughing" });
    expect(parseForced("random")).toEqual({});
    expect(parseForced("")).toEqual({});
    expect(parseForced(null)).toEqual({});
    expect(parseForced("nowhere:robot-wave")).toEqual({}); // not a place
  });

  it("forces a scene the place lists, at any width (the shape rule does not apply)", () => {
    expect(pickScene("load", 390, () => 0, { load: "chess-night" })!.id).toBe("chess-night");
    expect(pickScene("load", 1440, () => 0, { load: "robot-chess-alone" })!.id).toBe("robot-chess-alone");
    expect(pickScene("empty-home", 390, () => 0.99, { "*": "robot-wave" })!.id).toBe("robot-wave");
  });

  it("a bare id forces only the places that list it; the others pick as usual", () => {
    const forced = parseForced("robot-wave");
    expect(pickScene("load", 1440, () => 0, forced)!.id).toBe("robot-wave");
    expect(pickScene("empty-home", 1440, () => 0, forced)!.id).toBe("robot-wave");
    expect(pickScene("signin", 1440, () => 0, forced)!.places).toContain("signin");
  });

  it("ignores a forced id the place does not list, or that does not exist", () => {
    expect(pickScene("signin", 1440, () => 0, { signin: "robot-wave" })!.places).toContain("signin");
    expect(pickScene("load", 1440, () => 0, { load: "no-such-scene" })!.places).toContain("load");
  });

  it("a per-place force beats a bare one", () => {
    expect(pickScene("load", 1440, () => 0, { "*": "robot-wave", load: "chess-night" })!.id).toBe("chess-night");
  });

  it("a forced picker keeps the forced scene for the page load", () => {
    const p = createPicker({ width: () => 390, random: Math.random, forced: () => parseForced("load:chess-night") });
    for (let i = 0; i < 5; i++) expect(p.scene("load")!.id).toBe("chess-night");
  });
});
