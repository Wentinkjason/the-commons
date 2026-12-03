// What: TEMPLATES-SPEC T1, the site templates and checkTemplate: every site template passes the rules, the list is the
// spec's (Blank, Plan a build, Run a campaign, Plan a print, in that order, Blank first), and checkTemplate refuses
// each rule it names.
// Why: a site template is laid down as a real board in one transaction; a template that broke a board's own rule would
// make that create fail for everyone, so the rules are checked here, where the words are edited.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: the owner changing the words (the shape checks stay; the key list changes only by retiring).
import { describe, expect, it } from "vitest";
import {
  BLANK_TEMPLATE, SITE_TEMPLATES, TEMPLATE_BODY_MAX, TEMPLATE_CARDS_MAX, UNKNOWN_TEMPLATE, checkTemplate, pickableTemplates,
  siteTemplate, templateOptionLabel, templatePreview, type BoardTemplate,
} from "../src/index.js";

describe("TEMPLATES-SPEC T1: site templates", () => {
  it("every site template passes checkTemplate", () => {
    for (const t of SITE_TEMPLATES) expect(checkTemplate(t), t.key).toBeNull();
  });

  it("the list, in picker order, Blank first; keys unique; frozen", () => {
    expect(pickableTemplates().map((t) => t.key)).toEqual(["blank", "plan-a-build", "run-a-campaign", "plan-a-print"]);
    expect(new Set(SITE_TEMPLATES.map((t) => t.key)).size).toBe(SITE_TEMPLATES.length);
    expect(Object.isFrozen(SITE_TEMPLATES)).toBe(true);
    expect(Object.isFrozen(SITE_TEMPLATES[1].cards[0])).toBe(true);
    expect(UNKNOWN_TEMPLATE).toBe("Unknown template. Pick one from the list.");
  });

  it("Blank is the old default columns and no cards", () => {
    const b = siteTemplate(BLANK_TEMPLATE)!;
    expect(b.columns.map((c) => [c.name, c.done === true])).toEqual([["To do", false], ["Doing", false], ["Done", true]]);
    expect(b.cards).toEqual([]);
    expect(templateOptionLabel(b)).toBe("Blank: To do, Doing, Done");
    expect(templatePreview(b)).toEqual(["To do, Doing and Done, and nothing on it yet.", "Columns: To do, Doing, Done.", "Starts with no cards."]);
  });

  it("Plan a build: five columns, Done last, six cards (five in Planned, then one in Ideas)", () => {
    const t = siteTemplate("plan-a-build")!;
    expect(t.columns.map((c) => c.name)).toEqual(["Ideas", "Planned", "Building", "Testing", "Done"]);
    expect(t.columns.map((c) => c.done === true)).toEqual([false, false, false, false, true]);
    expect(t.cards.map((k) => k.column)).toEqual([1, 1, 1, 1, 1, 0]);
    expect(templateOptionLabel(t)).toBe("Plan a build");
    expect(templatePreview(t).slice(1)).toEqual([
      "Columns: Ideas, Planned, Building, Testing, Done.", "Starts with 6 cards. You can change or archive any of them.",
    ]);
  });

  it("siteTemplate: exact keys only; a retired one is unknown", () => {
    for (const k of ["nope", "", "Plan-A-Build", " plan-a-build"]) expect(siteTemplate(k), k).toBeUndefined();
    expect(siteTemplate("run-a-campaign")?.name).toBe("Run a campaign");
    const withRetired: BoardTemplate[] = [...SITE_TEMPLATES, { ...SITE_TEMPLATES[1], key: "old-build", retired: true }];
    expect(siteTemplate("old-build", withRetired)).toBeUndefined();
    expect(pickableTemplates(withRetired).map((x) => x.key)).not.toContain("old-build");
    expect(siteTemplate("plan-a-build", withRetired)?.key).toBe("plan-a-build");
  });
});

describe("TEMPLATES-SPEC T1: checkTemplate refuses each rule", () => {
  const base: BoardTemplate = { key: "ok", name: "Ok", description: "", columns: [{ name: "A" }], cards: [] };
  const bad = (t: Partial<BoardTemplate>) => checkTemplate({ ...base, ...t });
  it("refusals", () => {
    expect(checkTemplate(base)).toBeNull();
    expect(bad({ key: "Bad Key" })).toMatch(/key/);
    expect(bad({ name: "" })).toMatch(/name/);
    expect(bad({ name: "x".repeat(81) })).toMatch(/80/);
    expect(bad({ name: "two\nlines" })).toMatch(/line breaks/);
    expect(bad({ description: "d".repeat(141) })).toMatch(/140/);
    expect(bad({ columns: [] })).toMatch(/1 to 12/);
    expect(bad({ columns: Array.from({ length: 13 }, (_, i) => ({ name: `C${i}` })) })).toMatch(/1 to 12/);
    expect(bad({ columns: [{ name: "x".repeat(41) }] })).toMatch(/40/);
    expect(bad({ cards: Array.from({ length: TEMPLATE_CARDS_MAX + 1 }, () => ({ title: "t", column: 0 })) })).toMatch(/30/);
    expect(bad({ cards: [{ title: "x".repeat(201), column: 0 }] })).toMatch(/200/);
    expect(bad({ cards: [{ title: "a\nb", column: 0 }] })).toMatch(/line breaks/);
    expect(bad({ cards: [{ title: "t", body: "b".repeat(TEMPLATE_BODY_MAX + 1), column: 0 }] })).toMatch(/2000/);
    expect(bad({ cards: [{ title: "t", column: 1 }] })).toMatch(/column/);
    expect(bad({ cards: [{ title: "t", column: 0.5 }] })).toMatch(/column/);
  });
  it("any number of done columns, none included, passes", () => {
    expect(bad({ columns: [{ name: "A" }, { name: "B" }] })).toBeNull();
    expect(bad({ columns: [{ name: "A", done: true }, { name: "B", done: true }] })).toBeNull();
  });
});
