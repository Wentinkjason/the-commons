// What: TABLETOP-SPEC T1b's roll line (dice-line.ts, DiceLine.tsx through SystemLine.tsx): every body form (one die, a
// constant, several kinds, a taken-away term, advantage, disadvantage, a total of 0 or below), NAT 20 and NAT 1 only on
// a lone d20 (the kept die with advantage), the dropped die struck, the AGENT tag on an agent's roll, the sentence screen
// readers hear, the provenance words, and chat text that reads like a roll staying text.
// Why: rule 2, a roll is drawn only from a stored line's fields; the words beside the faces must never be colour alone.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: T3's check word or T2's table on the line; the shared body words changing.
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import type { MessageView, RoomMember, StoredSystemLine } from "@commons/shared";
import { SystemLine } from "./SystemLine";
import { diceLineModel, diceSentence } from "./dice-line";
import { provenanceWords } from "./DiceLine";
import { storedLineWords, isStoredLine } from "../live/system-lines";
import { rollLine } from "../api/mock-dice";

const blake: RoomMember = { type: "user", id: "u-b", name: "Blake", role: "member", isAgent: false };
const ren: RoomMember = {
  type: "agent", id: "a-ren", name: "Ren", role: "member", isAgent: true, ownerName: "Jason",
  agent: { post: true, react: true, work: true, scope: "full", muted: false },
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const line = (dice: string, rolls: number[][], who: RoomMember = blake): MessageView => {
  const l = rollLine(dice, rolls);
  return {
    id: "m1", roomId: "r1", createdAt: "2026-12-03T21:14:00.000Z", body: l.body, system: l.system,
    author: { type: who.type, id: who.id, name: who.name, isAgent: who.isAgent, ...(who.ownerName ? { ownerName: who.ownerName } : {}) },
  };
};
const model = (dice: string, rolls: number[][]) => diceLineModel(line(dice, rolls).system as StoredSystemLine)!;

describe("the roll line's model", () => {
  it("each body form reads as the API's body", () => {
    const cases: [string, number[][], string][] = [
      ["1d20+3", [[14]], "Blake rolled 1d20+3: 14 + 3 = 17."],
      ["2d6+1d4-1", [[4, 5], [2]], "Blake rolled 2d6+1d4-1: [4, 5] + [2] - 1 = 10."],
      ["1d20+5 adv", [[14, 6]], "Blake rolled 1d20+5 adv: 14, 6 (keeps 14) + 5 = 19, with advantage."],
      ["1d20 dis", [[14, 6]], "Blake rolled 1d20 dis: 14, 6 (keeps 6) = 6, with disadvantage."],
      ["1d4-5", [[3]], "Blake rolled 1d4-5: 3 - 5 = -2."],
      ["1d6-1d6", [[2], [2]], "Blake rolled 1d6-1d6: [2] - [2] = 0."],
    ];
    for (const [dice, rolls, said] of cases) expect(diceSentence("Blake", model(dice, rolls)), dice).toBe(said);
  });

  it("NAT 20 and NAT 1 on a lone d20 only (the kept one with advantage or disadvantage)", () => {
    expect(model("1d20+3", [[20]]).nat).toBe("NAT 20");
    expect(model("1d20-2", [[1]]).nat).toBe("NAT 1");
    expect(model("1d20", [[19]]).nat).toBeUndefined();
    expect(model("1d20 adv", [[1, 20]]).nat).toBe("NAT 20");
    expect(model("1d20 dis", [[1, 20]]).nat).toBe("NAT 1");
    expect(model("1d20 adv", [[1, 7]]).nat).toBeUndefined(); // the dropped die doesn't count
    expect(model("2d20", [[20, 20]]).nat).toBeUndefined(); // a sum has no natural roll
    expect(model("1d6", [[1]]).nat).toBeUndefined();
    expect(model("1d100", [[20]]).nat).toBeUndefined();
    expect(model("1d20+1d4", [[20], [1]]).nat).toBeUndefined();
  });

  it("the dropped die is the one not kept (one of two equal faces)", () => {
    expect(model("1d20 adv", [[6, 14]]).groups[0].faces).toEqual([{ value: 6, dropped: true }, { value: 14, dropped: false }]);
    expect(model("1d20 dis", [[6, 14]]).groups[0].faces).toEqual([{ value: 6, dropped: false }, { value: 14, dropped: true }]);
    expect(model("1d20 adv", [[9, 9]]).groups[0].faces.filter((f) => f.dropped)).toHaveLength(1);
  });

  it("refuses what isn't a roll line", () => {
    expect(diceLineModel(undefined)).toBeNull();
    expect(diceLineModel({ kind: "doc.created", docId: "d" })).toBeNull();
    expect(diceLineModel({ kind: "dice.rolled", dice: "1d20", rolls: [[3], [4]], total: 7 })).toBeNull();
  });
});

describe("the roll line drawn (SystemLine)", () => {
  it("draws the faces, the bold total and the words, as a button", () => {
    const html = renderToString(<SystemLine m={line("1d20+5 adv", [[17, 4]])} members={[blake]} />);
    expect(html).toContain("system-line dice-line");
    expect(html).toContain('<button type="button" class="dice-roll"');
    expect(html).toMatch(/<s class="dice-face dropped"[^>]*>4<\/s>/);
    expect(html).toMatch(/<span class="dice-face"[^>]*>17<\/span>/);
    expect(html).toContain('<b class="dice-total">= <!-- -->22</b>');
    const t = text(html);
    expect(t).toContain("Blake rolled 1d20+5 adv");
    expect(t).toContain("with advantage");
  });

  it("NAT 20 is a word on the line", () => {
    expect(text(renderToString(<SystemLine m={line("1d20", [[20]])} members={[blake]} />))).toContain("NAT 20");
  });

  it("an agent's roll carries AGENT and is read as an agent's", () => {
    const t = text(renderToString(<SystemLine m={line("2d6", [[3, 4]], ren)} members={[ren]} />));
    expect(t).toContain("AGENT");
    expect(t).toContain("Ren, agent, rolled 2d6: 3, 4 = 7.");
  });

  it("the words a non-drawing reader gets come from the fields", () => {
    expect(storedLineWords(line("1d20+3", [[14]]))).toBe("rolled 1d20+3: 14 + 3 = 17");
  });

  it("the provenance dialog's words", () => {
    expect(provenanceWords("2026-12-03T21:14:00.000Z")).toMatch(/^Rolled by the server at .+\. Nobody can change this result\.$/);
  });

  it("chat that reads like a roll is chat: no system line, never drawn as one", () => {
    const chat: MessageView = { id: "c1", roomId: "r1", createdAt: "2026-12-03T21:15:00.000Z", body: "rolled 1d20: 20", author: { type: "user", id: "u-b", name: "Blake", isAgent: false } };
    expect(isStoredLine(chat)).toBe(false);
    expect(diceLineModel(chat.system as StoredSystemLine | undefined)).toBeNull();
  });
});
