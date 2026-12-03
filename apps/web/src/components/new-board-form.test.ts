// What: TEMPLATES-SPEC T1's name-fill rule (components/new-board-form.ts): picks fill an empty or still-template name;
// Plan a build then Blank leaves the box empty; a typed name stays through any pick.
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import { siteTemplate } from "@commons/shared";
import { nameAfterPick, nameAfterTyping, type NameState } from "./new-board-form";

const blank = siteTemplate("blank")!;
const build = siteTemplate("plan-a-build")!;
const campaign = siteTemplate("run-a-campaign")!;
const print = siteTemplate("plan-a-print")!;

describe("NewBoardForm's name-fill rule", () => {
  it("a pick fills an empty box, and a later pick replaces a name the picker filled", () => {
    let s: NameState = { name: "" };
    s = nameAfterPick(s, build);
    expect(s).toEqual({ name: "Plan a build", filled: "Plan a build" });
    s = nameAfterPick(s, campaign);
    expect(s.name).toBe("Run a campaign");
    s = nameAfterPick(s, print);
    expect(s.name).toBe("Plan a print");
  });

  it("Plan a build then Blank leaves the box empty; Blank on an empty box leaves it empty", () => {
    expect(nameAfterPick(nameAfterPick({ name: "" }, build), blank)).toEqual({ name: "" });
    expect(nameAfterPick({ name: "" }, blank)).toEqual({ name: "" });
  });

  it("a typed name stays through any pick, Blank included", () => {
    let s = nameAfterTyping("Garage shelves");
    for (const t of [build, campaign, blank, print]) {
      s = nameAfterPick(s, t);
      expect(s.name).toBe("Garage shelves");
    }
  });

  it("a filled name the person then edits is theirs", () => {
    const s = nameAfterPick({ name: "" }, build);
    const edited = nameAfterTyping(`${s.name} 2`);
    expect(nameAfterPick(edited, campaign).name).toBe("Plan a build 2");
    // Typing the box empty hands it back to the picker.
    expect(nameAfterPick(nameAfterTyping(""), campaign).name).toBe("Run a campaign");
  });
});
