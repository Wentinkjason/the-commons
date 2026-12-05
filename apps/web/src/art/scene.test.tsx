// What: the markup of a place's picture (src/art/Scene.tsx) for the dead-space places (2026-12-05, the art sheet's "Do
// these first"): <Scene> is decoration by default (alt="" and aria-hidden on the <picture>), a still place draws the
// still frame with no <source> to swap in the animation, every picture carries its width and height (the box is held
// before the file arrives) and loading="lazy" where asked; ScenePicture as the load screen, the sign-in page and the
// empty states use it draws what it drew before (the animation, the reduced-motion <source>, no aria-hidden); and a
// fight in a table's story (EmptyState "empty-fight") is the troll's still with its words, not the campfire.
// Why: a screen reader must hear nothing that lives only in a decorative picture; where people read or play nothing
// moves; and nothing may jump while a picture loads (the art sheet's rules, and the brief's).
// How to tell it works: `npm test -w apps/web` (rendered on the server: the page's picker takes 1440 px there).
// What makes it stale: Scene.tsx's markup (the <picture> and its classes), the registry's STILL_PLACES.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EmptyState } from "../home/EmptyState";
import { SCENES } from "./registry";
import { Scene, ScenePicture } from "./Scene";

const troll = SCENES.find((s) => s.id === "tabletop-troll-battle")!;

describe("<Scene> for the dead-space places", () => {
  it("is decoration: alt is empty and the <picture> is hidden from screen readers", () => {
    const html = renderToStaticMarkup(<Scene place="library-foot" className="lib-foot-art" lazy />);
    expect(html).toContain('data-scene="cover-library"');
    expect(html).toMatch(/<picture[^>]*aria-hidden="true"/);
    expect(html).toContain('alt=""');
    expect(html).toContain('width="1280"');
    expect(html).toContain('height="548"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('src="/art/cover-library.jpg"');
  });

  it("can carry its words where they should be heard (decorative={false})", () => {
    const html = renderToStaticMarkup(<Scene place="games-foot" className="x" decorative={false} />);
    expect(html).not.toContain("aria-hidden");
    expect(html).toContain('alt="A small robot and a kid reaching for the same gold king over a chess board."');
    expect(html).not.toContain("loading=");
  });

  it("with media, is not in the page at all while the query does not match (the Flooded Hall's cover under 1024 px)", () => {
    const real = (globalThis as { matchMedia?: unknown }).matchMedia;
    try {
      const at = (wide: boolean) => { (globalThis as { matchMedia?: unknown }).matchMedia = (q: string) => ({ matches: wide && q === "(min-width: 1024px)", addEventListener() {}, removeEventListener() {} }); };
      at(false);
      expect(renderToStaticMarkup(<Scene place="arena-cover" className="arena-cover" media="(min-width: 1024px)" />)).toBe("");
      at(true);
      const html = renderToStaticMarkup(<Scene place="arena-cover" className="arena-cover" media="(min-width: 1024px)" />);
      expect(html).toContain('data-scene="tabletop-ogre-battle"');
      expect(html).toContain('width="960"');
    } finally {
      (globalThis as { matchMedia?: unknown }).matchMedia = real;
    }
  });

  it("draws nothing that moves in a still place: the still frame, and no <source> to swap the animation in", () => {
    const html = renderToStaticMarkup(<ScenePicture scene={troll} className="x" still />);
    expect(html).toContain('src="/art/tabletop-troll-battle-still.webp"');
    expect(html).not.toContain("tabletop-troll-battle.webp");
    expect(html).not.toContain("<source");
  });

  it("draws as before where it was already used: the animation, the reduced-motion still as a <source>, no aria-hidden", () => {
    const html = renderToStaticMarkup(<ScenePicture scene={troll} className="x" decorative />);
    expect(html).toContain('src="/art/tabletop-troll-battle.webp"');
    expect(html).toContain('<source media="(prefers-reduced-motion: reduce)" srcSet="/art/tabletop-troll-battle-still.webp"');
    expect(html).not.toContain("aria-hidden");
    expect(html).toContain('alt=""');
  });
});

describe("a fight in a table's story (EmptyState place=\"empty-fight\")", () => {
  it("is the troll fight's still at 1440 with its words and the sentence, never the campfire", () => {
    const html = renderToStaticMarkup(<EmptyState place="empty-fight" title="Nothing said here yet. Say hi!" />);
    expect(html).toContain('data-place="empty-fight"');
    expect(html).toContain('data-scene="tabletop-troll-battle"');
    expect(html).toContain('src="/art/tabletop-troll-battle-still.webp"');
    expect(html).not.toContain("<source");
    expect(html).not.toContain("campfire");
    expect(html).toContain("empty-art-fight");
    expect(html).toContain(`alt="${troll.alt}"`);
    expect(html).toContain("Nothing said here yet. Say hi!");
  });
});
