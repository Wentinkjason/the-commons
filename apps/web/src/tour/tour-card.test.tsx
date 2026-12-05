// What: the tour's card (TourCard.tsx) as markup: a labelled modal dialog (named by its title, described by its sentence,
// its step line and, when something is lit, "Pointing at: <the control's own name>."), the step line, SKIP named "Skip
// the tour", BACK disabled on the first step, the main button's word; and nameOf / findControl (TourHost.tsx) on a page
// (jsdom): the name a screen reader would read, the control a mark names.
// How to tell it works: `npm test -w apps/web -- tour-card`.
// What makes it stale: the card's words (tours.ts TOUR_WORDS) or roles.
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TourCard } from "./TourCard";
import { findControl, nameOf } from "./TourHost";

const ids = { title: "t-title", text: "t-text", step: "t-step", lit: "t-lit" };
const noop = () => undefined;
const card = (over: Partial<Parameters<typeof TourCard>[0]> = {}) => renderToStaticMarkup(
  <TourCard ids={ids} title="BROWSE ROOMS" text="BROWSE ROOMS lists the public rooms." index={0} count={12} primary="NEXT"
    onNext={noop} onBack={noop} onSkip={noop} {...over} />,
);

describe("TourCard", () => {
  it("a labelled modal dialog: named by its title, described by its sentence, its step line and what is lit", () => {
    const html = card({ litName: "Browse rooms" });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="t-title"');
    expect(html).toContain('aria-describedby="t-text t-step t-lit"');
    expect(html).toMatch(/<h2 id="t-title"[^>]*>BROWSE ROOMS<\/h2>/);
    expect(html).toMatch(/<p id="t-text"[^>]*>BROWSE ROOMS lists the public rooms.<\/p>/);
    expect(html).toMatch(/<p id="t-step"[^>]*>Step 1 of 12<\/p>/);
    expect(html).toMatch(/<p id="t-lit" class="sr-only">Pointing at: Browse rooms.<\/p>/);
  });

  it("a centred step lights nothing and says nothing about it", () => {
    const html = card();
    expect(html).toContain('aria-describedby="t-text t-step"');
    expect(html).not.toContain("Pointing at");
  });

  it("SKIP (named Skip the tour), BACK (disabled on the first step), then the main button, in that order", () => {
    const first = card({ primary: "SHOW ME" });
    expect(first).toMatch(/aria-label="Skip the tour"[^>]*>SKIP<\/button>.*tour-back"[^>]*disabled=""[^>]*>BACK<\/button>.*tour-next"[^>]*>SHOW ME<\/button>/);
    const later = card({ index: 4, count: 6, primary: "NEXT" });
    expect(later).toContain("Step 5 of 6");
    expect(later).not.toMatch(/tour-back"[^>]*disabled/);
    expect(card({ index: 5, count: 6, primary: "DONE" })).toMatch(/tour-next"[^>]*>DONE<\/button>/);
  });
});

describe("nameOf and findControl (the page)", () => {
  it("the name: data-tour-name, then aria-label, then aria-labelledby, then the text", () => {
    document.body.innerHTML = `
      <h2 id="h">YOUR ROOMS</h2>
      <section data-tour="a" aria-labelledby="h"><p>lots of text</p></section>
      <button data-tour="b" aria-label="Me menu, Avery">ME</button>
      <div data-tour="c" data-tour-name="Message #general" aria-label="ignored"><textarea></textarea></div>
      <a data-tour="d">  + NEW
        ROOM </a>`;
    const el = (m: string) => document.querySelector<HTMLElement>(`[data-tour="${m}"]`)!;
    expect(nameOf(el("a"))).toBe("YOUR ROOMS");
    expect(nameOf(el("b"))).toBe("Me menu, Avery");
    expect(nameOf(el("c"))).toBe("Message #general");
    expect(nameOf(el("d"))).toBe("+ NEW ROOM");
  });

  it("a mark with no drawn element is no control", () => {
    document.body.innerHTML = `<button data-tour="x" style="display:none">X</button>`;
    expect(findControl("x")).toBeNull();
    expect(findControl("missing")).toBeNull();
  });
});
