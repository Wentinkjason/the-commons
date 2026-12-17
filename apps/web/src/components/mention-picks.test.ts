// What: unit tests for the composer's mention logic (mention-picks.ts): the "@partial" query, the autocomplete list,
// inserting a picked member, following the picks through edits, and which picks go out as `mentions` ids on send.
// Why: PHASE2-SPEC "A3 mentions by id": an agent is mentioned only by id, so the web must send the id of every member
// picked from the @ list whose inserted "@Name" is still there, and nothing for text typed by hand (people still get
// those through the server's typed-mention rule). The house has no DOM test setup, so the logic is pure and tested here,
// driven like the composer drives it (Draft below: type, pick, delete).
// Rewritten 2026-12-02 (verifier finding, LOW): the picks used to be found by searching the body for "@Name", so a pick
// of "Sam" was kept alive by "@Sam Lee" typed for the unpicked Sam Lee, and a pick survived deleting its text and
// typing the name back by hand. A pick is now the exact span it inserted, followed through every edit.
// How to tell it works: `npm test -w apps/web` passes.
// Card #32 (2026-12-17): insertMany, the ticks and the MAX_MENTIONS cap of the @ list's boxes.
// What makes it stale: mention-picks.ts changes shape, or the composer stops using it.
import { describe, expect, it } from "vitest";
import { MAX_MENTIONS, type RoomMember } from "@commons/shared";
import {
  MENTION_CAP_WORDS, alreadyMentioned, insertMany, insertMention, isTicked, matchMembers, mentionQuery, mentionsToSend, remember, roomLeft,
  toggleTick, track, typedAgents, type Picked,
} from "./mention-picks";

const member = (type: "user" | "agent", id: string, name: string): RoomMember =>
  ({ type, id, name, role: "member", isAgent: type === "agent" });
const hal = member("agent", "a1", "Hal");
const sam = member("user", "u1", "Sam");
const samLee = member("user", "u2", "Sam Lee");
const halvard = member("user", "u3", "Halvard");
const room = [hal, sam, samLee, halvard];

/** The composer, without React: every change goes through track(), a pick through insertMention + remember. */
class Draft {
  text = "";
  picked: Picked[] = [];
  /** Replace the whole text (what a textarea onChange hands over), with the caret where the textarea puts it. */
  set(next: string, caret?: number) {
    this.picked = track(this.picked, this.text, next, caret);
    this.text = next;
    return this;
  }
  /** Select [from, to) and press Backspace: the caret ends at `from` (A7b repair: the composer passes it). */
  cut(from: number, to: number) {
    return this.set(this.text.slice(0, from) + this.text.slice(to), from);
  }
  /** Type at the end. */
  type(s: string) {
    return this.set(this.text + s);
  }
  /** Type "@" + `partial` at the end, then pick `m` from the list. */
  pick(m: RoomMember, partial = m.name.slice(0, 2)) {
    this.type(`@${partial}`);
    const caret = this.text.length;
    const q = mentionQuery(this.text, caret)!;
    const next = insertMention(this.text, caret, q, m);
    this.picked = remember(track(this.picked, this.text, next.text), m, q.start);
    this.text = next.text;
    return this;
  }
  /** Delete `count` characters ending at `end` (default: the end of the text), like backspace. */
  backspace(count: number, end = this.text.length) {
    return this.set(this.text.slice(0, end - count) + this.text.slice(end));
  }
  sends(members: RoomMember[] = room) {
    return mentionsToSend(this.text, this.picked, members);
  }
}

describe("mentionQuery and matchMembers", () => {
  it("finds the @partial before the caret, and lists people and agents (agents keep isAgent for the AGENT badge)", () => {
    expect(mentionQuery("hi @Ha", 6)).toEqual({ start: 3, q: "ha" });
    expect(mentionQuery("@", 1)).toEqual({ start: 0, q: "" });
    expect(mentionQuery("me@Ha", 5)).toBeNull(); // glued: an email, not a mention
    expect(mentionQuery("hi there", 8)).toBeNull();
    const list = matchMembers([sam, hal, samLee, halvard], "ha");
    expect(list.map((m) => m.id)).toEqual(["a1", "u3"]);
    expect(list[0].isAgent).toBe(true);
    expect(matchMembers([sam, hal, samLee, halvard], "").length).toBe(4);
    expect(matchMembers([sam, samLee], "lee").map((m) => m.id)).toEqual(["u2"]); // contains, after starts-with
  });
});

describe("insertMention and remember", () => {
  it("replaces the @partial with \"@Name \" and puts the caret after it; remembering keeps one entry per member", () => {
    const q = mentionQuery("ask @Ha about it", 7)!;
    expect(insertMention("ask @Ha about it", 7, q, hal)).toEqual({ text: "ask @Hal  about it", caret: 9 });
    expect(insertMention("@Sa", 3, mentionQuery("@Sa", 3)!, samLee)).toEqual({ text: "@Sam Lee ", caret: 9 });
    const picked = remember(remember([], hal, 0), hal, 10);
    expect(picked).toEqual([{ type: "agent", id: "a1", spans: [{ at: 0, name: "Hal" }, { at: 10, name: "Hal" }] }]);
  });
});

describe("mentionsToSend", () => {
  it("sends the id of every picked member whose inserted @Name is still there, agents and people alike", () => {
    expect(new Draft().pick(hal).type("can you check?").sends()).toEqual([{ type: "agent", id: "a1" }]);
    expect(new Draft().pick(hal).type("and ").pick(sam).type(", both").sends())
      .toEqual([{ type: "agent", id: "a1" }, { type: "user", id: "u1" }]);
    expect(new Draft().type("first ").pick(hal).type("then more").set("PREFIX first @Hal then more").sends())
      .toEqual([{ type: "agent", id: "a1" }]); // text typed before the pick moves it, doesn't kill it
  });

  it("drops a pick whose @Name was deleted or changed; sends nothing for names typed by hand", () => {
    const gone = new Draft().pick(hal).type("hi");
    expect(gone.set("never mind").sends()).toEqual([]);
    const lower = new Draft().pick(hal).type("x");
    expect(lower.set(lower.text.replace("@Hal", "@hal")).sends()).toEqual([]);
    expect(new Draft().type("@Hal typed by hand").sends()).toEqual([]);
  });

  it("\"Hal\" without the at-sign sends no mention, even with a pick for Hal remembered (case lost in the rewrite)", () => {
    // The "@" deleted from a pick: the pick ends, "Hal" is plain text.
    const noAt = new Draft().pick(hal).type("hi");
    noAt.backspace(1, 1); // "Hal hi"
    expect(noAt.text).toBe("Hal hi");
    expect(noAt.sends()).toEqual([]);
    // A pick still remembered at an offset where the text now reads "Hal" with no "@" in front: not a mention.
    const remembered: Picked[] = [{ type: "agent", id: "a1", spans: [{ at: 0, name: "Hal" }] }];
    expect(mentionsToSend("Hal", remembered, room)).toEqual([]);
    expect(mentionsToSend("Hal can you check", remembered, room)).toEqual([]);
    expect(mentionsToSend("xHal", [{ type: "agent", id: "a1", spans: [{ at: 0, name: "Hal" }] }], room)).toEqual([]);
  });

  it("a deleted pick stays dead when its name is typed back by hand (verifier finding)", () => {
    const d = new Draft().pick(hal).type("look");
    d.backspace(d.text.length); // everything gone, back to ""
    expect(d.picked).toEqual([]);
    d.type("@Hal look");
    expect(d.sends()).toEqual([]);
    const one = new Draft().pick(hal).type("x");
    one.backspace(1, one.text.indexOf("l") + 1); // "@Ha x": one letter of the pick
    one.set(one.text.replace("@Ha ", "@Hal ")); // typed back
    expect(one.sends()).toEqual([]);
  });

  it("a pick doesn't count as the start of a longer member's name typed after it (verifier finding)", () => {
    // Sam picked; " Lee" typed by hand makes "@Sam Lee": that is Sam Lee (unpicked), not Sam.
    expect(new Draft().pick(sam, "Sa").type("Lee can you").sends()).toEqual([]);
    // Without a member called "Sam Lee" in the room, "Lee" is just the next word: Sam counts.
    expect(new Draft().pick(sam, "Sa").type("Lee can you").sends([hal, sam])).toEqual([{ type: "user", id: "u1" }]);
    // Both picked, in either order: each counts by its own span.
    expect(new Draft().pick(samLee).type("and ").pick(sam).type("!").sends())
      .toEqual([{ type: "user", id: "u2" }, { type: "user", id: "u1" }]);
    expect(new Draft().pick(samLee).type("only").sends()).toEqual([{ type: "user", id: "u2" }]);
  });

  it("matches whole names only: a pick glued to a letter, digit or _ on either side doesn't count", () => {
    const glued = new Draft().pick(hal).type("x");
    expect(glued.set(`x${glued.text}`).sends()).toEqual([]); // "x@Hal x"
    const tail = new Draft().pick(hal);
    expect(tail.set(tail.text.trimEnd() + "_9").sends()).toEqual([]); // "@Hal_9"
    expect(new Draft().pick(halvard).type("hi").sends()).toEqual([{ type: "user", id: "u3" }]);
    expect(new Draft().pick(hal).type(", ").pick(hal).type("again").sends()).toEqual([{ type: "agent", id: "a1" }]); // once
  });
});

// A7b review (finding 4): the picked "@Name " deleted right before an identical "@Name" typed by hand. Read from the
// text alone the deletion looks like the SECOND token going and the pick lived on over hand-typed text, so the agent
// was mentioned by id for a name nobody picked. The composer now hands track() the caret: the edit ends there.
describe("A7b review: a deleted pick before an identical hand-typed name", () => {
  it("drops the pick when its own token is deleted, and keeps it when the hand-typed twin is deleted", () => {
    const twin = new Draft().pick(hal).type("@Hal twin"); // "@Hal @Hal twin": the first is picked, the second typed
    expect(twin.text).toBe("@Hal @Hal twin");
    expect(twin.sends()).toEqual([{ type: "agent", id: "a1" }]);
    twin.cut(0, 5); // the picked "@Hal " selected and deleted: "@Hal twin", all of it typed by hand
    expect(twin.text).toBe("@Hal twin");
    expect(twin.picked).toEqual([]);
    expect(twin.sends()).toEqual([]);
    // The other way round: the hand-typed one deleted, the pick stays where it was.
    const keep = new Draft().pick(hal).type("@Hal twin");
    keep.cut(5, 10); // "@Hal twin" with the picked span at 0 untouched
    expect(keep.text).toBe("@Hal twin");
    expect(keep.sends()).toEqual([{ type: "agent", id: "a1" }]);
    // Typing right after the pick, caret known: the pick stays.
    const after = new Draft().pick(hal);
    after.set("@Hal x", 6);
    expect(after.sends()).toEqual([{ type: "agent", id: "a1" }]);
    // A caret that doesn't fit the change (its tail isn't the old text's tail) falls back to the text diff.
    const odd = new Draft().pick(hal).type("hi");
    odd.set("@Hal hi!", 2);
    expect(odd.sends()).toEqual([{ type: "agent", id: "a1" }]);
  });
});

// A7b (2026-12-02): a member who left the room (or an agent removed) between the pick and the send is never sent: the
// API would refuse the whole post 400 "Not in this room: <id>". The text stays; the server's typed rule may still
// reach a person by name, never an agent.
describe("A7b: picks for members no longer in the room", () => {
  it("drops a pick whose member left, keeps the others, and keeps a pick that is still there", () => {
    const d = new Draft().pick(hal).type("and ").pick(sam).type("look");
    expect(d.sends()).toEqual([{ type: "agent", id: "a1" }, { type: "user", id: "u1" }]);
    expect(d.sends([sam, samLee, halvard])).toEqual([{ type: "user", id: "u1" }]); // Hal removed
    expect(d.sends([hal, samLee, halvard])).toEqual([{ type: "agent", id: "a1" }]); // Sam left
    // Same id string but another member type is someone else: not sent.
    expect(d.sends([member("user", "a1", "Hal"), sam])).toEqual([{ type: "user", id: "u1" }]);
  });
});

// Test crew run 3 (UX 4, 2026-12-02): the @ list closed at the space of a two-word name, so Enter sent half a message;
// a hand-typed agent name reached nobody and nothing said so.
describe("run 3: two-word names and agents typed by hand", () => {
  it("keeps the query open across a space while a member's name starts with it", () => {
    expect(mentionQuery("hi @Sam L", 9, room)).toEqual({ start: 3, q: "sam l" });
    expect(matchMembers(room, "sam l").map((m) => m.name)).toEqual(["Sam Lee"]);
    expect(mentionQuery("hi @Sam Lee", 11, room)).toEqual({ start: 3, q: "sam lee" });
    // No member's name goes on like that: closed, as before.
    expect(mentionQuery("hi @Sam X", 9, room)).toBeNull();
    expect(mentionQuery("hi @Sam L", 9)).toBeNull(); // without members, the old one-word rule
    // A picked "@Sam Lee " followed by more words is not a query any more.
    expect(mentionQuery("@Sam Lee hello", 14, room)).toBeNull();
    // Picking from the open list replaces the whole partial.
    const q = mentionQuery("hi @Sam L", 9, room)!;
    expect(insertMention("hi @Sam L", 9, q, samLee)).toEqual({ text: "hi @Sam Lee ", caret: 12 });
  });

  it("names an agent typed by hand, not one picked, and never a person", () => {
    expect(typedAgents("hey @Hal look", [], room)).toEqual(["Hal"]);
    const d = new Draft().type("hey ").pick(hal).type("look");
    expect(typedAgents(d.text, d.picked, room)).toEqual([]);
    expect(typedAgents("hey @Sam look", [], room)).toEqual([]); // a person: the server's typed rule reaches them
    expect(typedAgents("hey @Halvard look", [], room)).toEqual([]); // a longer name, not Hal
  });
});

describe("card #32: ticking several names in the @ list and adding them at once", () => {
  const ivo = member("agent", "a2", "Ivo Mar");
  const big = [...room, ivo];
  const add = (d: Draft, partial: string, names: RoomMember[]) => {
    d.type(`@${partial}`);
    const caret = d.text.length;
    const r = insertMany(d.text, caret, mentionQuery(d.text, caret)!, names, d.picked, big);
    d.text = r.text;
    d.picked = r.picked;
    return r;
  };

  it("three ticked, agents included, go in as three picks by id, in tick order, the caret after them", () => {
    const d = new Draft().type("hi ");
    const r = add(d, "h", [hal, sam, ivo]);
    expect(d.text).toBe("hi @Hal @Sam @Ivo Mar ");
    expect(r.caret).toBe(d.text.length);
    expect(d.sends(big)).toEqual([{ type: "agent", id: "a1" }, { type: "user", id: "u1" }, { type: "agent", id: "a2" }]);
    // The picks follow later edits like single picks: typing after keeps all three; cutting into "@Sam" drops Sam only.
    d.type("look");
    expect(d.sends(big)).toHaveLength(3);
    d.cut(9, 10);
    expect(d.sends(big)).toEqual([{ type: "agent", id: "a1" }, { type: "agent", id: "a2" }]);
  });

  it("replaces the rest of the half-typed word, and text after the caret stays", () => {
    const text = "@saend of line";
    const r = insertMany(text, 3, { start: 0 }, [sam, hal], [], big);
    expect(r.text).toBe("@Sam @Hal  of line");
    expect(r.caret).toBe(10);
    expect(mentionsToSend(r.text, r.picked, big)).toEqual([{ type: "user", id: "u1" }, { type: "agent", id: "a1" }]);
  });

  it("a name already mentioned, or ticked twice, is added once", () => {
    const d = new Draft().pick(hal);
    expect(alreadyMentioned(d.text, d.picked, big)).toEqual(new Set(["agent:a1"]));
    const r = add(d, "s", [hal, sam, sam]);
    expect(r.added.map((m) => m.id)).toEqual(["u1"]);
    expect(d.text).toBe("@Hal @Sam ");
    expect(d.sends(big)).toEqual([{ type: "agent", id: "a1" }, { type: "user", id: "u1" }]);
  });

  it("nothing new to add: the @partial goes, nothing else changes", () => {
    const d = new Draft().pick(hal);
    const r = add(d, "ha", [hal]);
    expect(r.added).toEqual([]);
    expect(d.text).toBe("@Hal ");
    expect(d.sends(big)).toEqual([{ type: "agent", id: "a1" }]);
  });

  it("the cap: never more than MAX_MENTIONS by id; the rest are counted as cut", () => {
    const many = Array.from({ length: MAX_MENTIONS + 3 }, (_, i) => member("user", `m${i}`, `Mem${i}`));
    const r = insertMany("@m", 2, { start: 0 }, many, [], many);
    expect(r.added).toHaveLength(MAX_MENTIONS);
    expect(r.cut).toBe(3);
    expect(mentionsToSend(r.text, r.picked, many)).toHaveLength(MAX_MENTIONS);
    expect(roomLeft(18, 2)).toBe(0);
    expect(roomLeft(18, 5)).toBe(0);
    expect(roomLeft(3, 2)).toBe(MAX_MENTIONS - 5);
    expect(MENTION_CAP_WORDS).toBe(`A message can mention ${MAX_MENTIONS} people and agents at most.`);
  });

  it("toggleTick ticks, unticks and keeps the order", () => {
    let t = toggleTick([], hal);
    t = toggleTick(t, sam);
    t = toggleTick(t, ivo);
    t = toggleTick(t, sam);
    expect(t.map((x) => x.id)).toEqual(["a1", "a2"]);
    expect(isTicked(t, ivo)).toBe(true);
    expect(isTicked(t, sam)).toBe(false);
  });
});
