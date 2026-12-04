// What: SPACES-SPEC G2's shared match lists (games/match-store.ts): both lists read together, a burst of refreshes
// reading once more at the end (not once each), a fresh view replacing its row or joining my list, a failed read kept as
// a sentence beside the last good lists, and match.* notices told apart from the rest.
// Why: the rail and the lobby read one copy; the match page writes into it.
// How to tell it works: `npm test -w apps/web`. What makes it stale: G4's live match events.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchView } from "@commons/shared";

const fake = vi.hoisted(() => ({ listMatches: vi.fn() }));
vi.mock("../api/client", () => ({ api: fake }));
const { changesLists, isMatchNotice, matchesNow, refreshMatches, resetMatches, upsertMatch } = await import("./match-store");

const m = (id: string, extra: Partial<MatchView> = {}) => ({ id, rev: 1, yourSeat: 0, ...extra }) as MatchView;

beforeEach(() => { resetMatches(); fake.listMatches.mockReset(); });

describe("the match store", () => {
  it("reads mine and the public ones together", async () => {
    fake.listMatches.mockImplementation(async (q: { mine?: boolean }) => ({ matches: q.mine ? [m("A")] : [m("W", { yourSeat: undefined })] }));
    await refreshMatches();
    expect(matchesNow().mine?.map((x) => x.id)).toEqual(["A"]);
    expect(matchesNow().watch?.map((x) => x.id)).toEqual(["W"]);
    expect(fake.listMatches.mock.calls.map((c) => c[0])).toEqual([{ mine: true, limit: 50 }, { public: true, limit: 30 }]);
  });

  it("a burst reads once more at the end, not once each", async () => {
    fake.listMatches.mockResolvedValue({ matches: [] });
    await Promise.all([refreshMatches(), refreshMatches(), refreshMatches()]);
    expect(fake.listMatches).toHaveBeenCalledTimes(4); // two reads of both lists
  });

  it("a fresh view replaces its row, and a new match of mine joins my list", async () => {
    fake.listMatches.mockImplementation(async (q: { mine?: boolean }) => ({ matches: q.mine ? [m("A")] : [] }));
    await refreshMatches();
    upsertMatch(m("A", { rev: 2 }));
    expect(matchesNow().mine?.[0].rev).toBe(2);
    upsertMatch(m("B"));
    expect(matchesNow().mine?.map((x) => x.id)).toEqual(["B", "A"]);
    upsertMatch(m("W", { yourSeat: undefined }));
    expect(matchesNow().mine?.map((x) => x.id)).toEqual(["B", "A"]);
  });

  it("a failed read keeps the last lists and says why", async () => {
    fake.listMatches.mockResolvedValueOnce({ matches: [m("A")] }).mockResolvedValueOnce({ matches: [] });
    await refreshMatches();
    fake.listMatches.mockRejectedValue(new Error("offline"));
    await refreshMatches();
    expect(matchesNow().mine?.map((x) => x.id)).toEqual(["A"]);
    expect(matchesNow().error).toBe("offline");
  });

  it("reads the lists again after a GAMES notice or a match.visibility event (TG 37158), and nothing else", () => {
    expect(changesLists({ event: "match.visibility", data: { matchId: "W", visibility: "players", rev: 3 } })).toBe(true);
    expect(changesLists({ event: "notification.created", data: { kind: "match.agent_sent" } })).toBe(true);
    expect(changesLists({ event: "notification.created", data: { kind: "mention" } })).toBe(false);
    expect(changesLists({ event: "typing", data: {} })).toBe(false);
  });

  it("knows a GAMES notice", () => {
    expect(isMatchNotice({ kind: "match.turn" })).toBe(true);
    expect(isMatchNotice({ kind: "mention" })).toBe(false);
    expect(isMatchNotice(undefined)).toBe(false);
  });
});
