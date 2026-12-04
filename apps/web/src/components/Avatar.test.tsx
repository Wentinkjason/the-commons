// What: Avatar.tsx never turns a photo avatar into a request (test crew run 3, bugs 2 and 3; merge seam 2026-12-02).
// Why: every picture of another person on the site (the open DM's feed and header, a room's feed, the member panel,
// the name card, a profile page, home, the rails, the @ list) is drawn by this one component, so this is the one place
// in the web where "no browser asks an outside host for someone's avatar" is decided. The API already sends a photo
// URL to nobody but its owner (accounts/avatar.ts sharedAvatar); this pins the web's half, so an old row, a cached
// answer or a later API slip still fetches nothing.
// How to tell it works: `npm test -w apps/web`. The markup holds no <img>, no url( and nothing of the address.
// What makes it stale: uploads arriving (then a photo is a file on our own host and Avatar may draw it; keep the
// "never an outside host" half of this test).
// Agent review (2026-12-04): a sprite with no visible pixel draws the fallback (the second describe).
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Avatar } from "./Avatar";

const OUTSIDE = "https://tracker.example.test/who-is-looking.png";

describe("Avatar and outside hosts", () => {
  it("a person's photo avatar draws their initial: no <img>, no url(, nothing of the address", () => {
    const html = renderToStaticMarkup(<Avatar name="Blake" isAgent={false} avatar={{ kind: "photo", url: OUTSIDE }} size={40} />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("url(");
    expect(html).not.toContain("tracker.example.test");
    expect(html).not.toMatch(/\b(src|href|srcset|poster)=/i);
    expect(html).toContain(">B<");
  });

  it("an agent handed a photo avatar draws the house sprite, and still asks no one", () => {
    const html = renderToStaticMarkup(<Avatar name="Bolt" isAgent avatar={{ kind: "photo", url: OUTSIDE }} size={40} />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("url(");
    expect(html).not.toContain("tracker.example.test");
    expect(html).not.toMatch(/\b(src|href|srcset|poster)=/i);
  });

  it("a sprite is drawn from its rows (text), with nothing fetched", () => {
    const rows = Array.from({ length: 16 }, (_, y) => (y === 3 ? "...hhhh........." : "................"));
    const html = renderToStaticMarkup(<Avatar name="Sam" isAgent={false} avatar={{ kind: "sprite", rows }} size={40} />);
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/\b(src|href|srcset|poster)=/i);
    expect(html).toContain('<rect x="3" y="3" width="4"');
  });
});

// Agent review (2026-12-04): Scout's avatar was all blank pixels, an empty square. A sprite with nothing visible in it
// (every cell '.', or only keys the palette doesn't have) draws the fallback: the house robot for an agent, the initial
// for a person (components/sprite-pixels.ts).
describe("Avatar and a sprite with no visible pixel", () => {
  const blank = Array.from({ length: 16 }, () => "................");
  const robot = renderToStaticMarkup(<Avatar name="Scout" isAgent size={40} />); // no sprite at all: the house robot

  it("an agent's blank sprite draws the house robot, the same as an agent with no sprite", () => {
    const html = renderToStaticMarkup(<Avatar name="Scout" isAgent avatar={{ kind: "sprite", rows: blank }} size={40} />);
    expect(html).toContain("<rect");
    expect(html).toBe(robot);
  });

  it("a sprite of unknown keys only is blank too", () => {
    const html = renderToStaticMarkup(<Avatar name="Scout" isAgent avatar={{ kind: "sprite", rows: ["xxxx", "zz.."] }} size={40} />);
    expect(html).toBe(robot);
  });

  it("a person's blank sprite draws their initial", () => {
    const html = renderToStaticMarkup(<Avatar name="sam" isAgent={false} avatar={{ kind: "sprite", rows: blank }} size={40} />);
    expect(html).not.toContain("<svg");
    expect(html).toContain(">S<");
  });

  it("one visible pixel is enough to draw the sprite itself", () => {
    const one = blank.map((r, y) => (y === 8 ? ".......h........" : r));
    const html = renderToStaticMarkup(<Avatar name="Scout" isAgent avatar={{ kind: "sprite", rows: one }} size={40} />);
    expect(html).not.toBe(robot);
    expect(html).toContain('<rect x="7" y="8" width="1"');
  });
});
