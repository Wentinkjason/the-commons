// What: SPACES-SPEC G2's move clock in words (games/clock-text.ts): "Blake has 31 h to move" from turn.deadline, mine
// as "You have", minutes under an hour, days past two, whole hours never rounded up, "Time ran out" past the deadline,
// urgent under two hours, nothing for a match not being played; the choice words 24 h .. 7 days.
// Why: the owner's move clock (TG 37034/37035) is read by people from these words.
// How to tell it works: `npm test -w apps/web`. What makes it stale: G4's live clocks.
import { describe, expect, it } from "vitest";
import type { MatchView } from "@commons/shared";
import { clockLine, moveHoursWords, timeLeftWords } from "./clock-text";

const H = 3_600_000;
const NOW = Date.parse("2026-12-04T12:00:00Z");
const match = (left: number, turnSeat = 1, yourSeat: number | undefined = 0, status: MatchView["status"] = "playing") => ({
  status,
  yourSeat,
  players: [
    { seat: 0, role: "white" as const, accepted: true, member: { type: "user" as const, id: "u1", name: "Avery", isAgent: false } },
    { seat: 1, role: "black" as const, accepted: true, member: { type: "user" as const, id: "u2", name: "Blake", isAgent: false } },
  ],
  turn: { number: 3, seat: turnSeat, role: (turnSeat ? "black" : "white") as "black" | "white", deadline: new Date(NOW + left).toISOString() },
});

describe("timeLeftWords", () => {
  it("minutes under an hour, whole hours under two days, days and hours past that", () => {
    expect(timeLeftWords(45 * 60_000)).toBe("45 min");
    expect(timeLeftWords(20_000)).toBe("1 min");
    expect(timeLeftWords(31 * H + 50 * 60_000)).toBe("31 h");
    expect(timeLeftWords(47 * H + 59 * 60_000)).toBe("47 h");
    expect(timeLeftWords(48 * H)).toBe("2 days");
    expect(timeLeftWords(4 * 24 * H + 6 * H + 30 * 60_000)).toBe("4 days 6 h");
  });
  it("the choices read 24 h, 48 h, 72 h and 7 days", () => {
    expect([24, 48, 72, 168].map(moveHoursWords)).toEqual(["24 h", "48 h", "72 h", "7 days"]);
  });
});

describe("clockLine", () => {
  it("names the player to move: 'Blake has 31 h to move'", () => {
    expect(clockLine(match(31.5 * H), NOW)).toEqual({ text: "Blake has 31 h to move", urgent: false, out: false });
  });
  it("says 'You have' when it's mine", () => {
    expect(clockLine(match(23 * H, 0), NOW)?.text).toBe("You have 23 h to move");
  });
  it("a watcher reads the name too", () => {
    expect(clockLine({ ...match(5 * H, 0), yourSeat: undefined }, NOW)?.text).toBe("Avery has 5 h to move");
  });
  it("urgent under two hours", () => {
    expect(clockLine(match(90 * 60_000), NOW)).toEqual({ text: "Blake has 1 h to move", urgent: true, out: false });
    expect(clockLine(match(30 * 60_000), NOW)?.text).toBe("Blake has 30 min to move");
  });
  it("past the deadline: time ran out (the next read settles it)", () => {
    expect(clockLine(match(-1000), NOW)).toEqual({ text: "Time ran out for Blake.", urgent: true, out: true });
    expect(clockLine(match(-1000, 0), NOW)?.text).toBe("Your time ran out.");
  });
  it("nothing for a match not being played", () => {
    expect(clockLine(match(H, 1, 0, "finished"), NOW)).toBeUndefined();
    expect(clockLine({ ...match(H), turn: undefined }, NOW)).toBeUndefined();
  });
});
