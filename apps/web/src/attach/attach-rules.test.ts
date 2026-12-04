// What: attach-rules.ts word for word: every fixed sentence, the tile words in each state, the who-sees line (a room with
// and without agents, one person, a DM), the day line at and past 80%, SEND's live and wait states, the room-list line,
// the pick checks, and the attach 400 turned into the expiry sentence.
// Why: the spec's words are the acceptance list for the tray (F1f "Tests": "every sentence").
// How to tell it works: `npm test -w apps/web`. What makes it stale: a sentence changing in the spec.
import { describe, expect, it } from "vitest";
import { FILES_SENTENCES, attachmentNotYours, type LiveFileView } from "@commons/shared";
import {
  ADD_PICTURES, CANT_OPEN, EXPIRED, GIF_SENTENCE, SHRINK_NOTE, TOO_SLOW, WAITING, attachRefusal, clockTime, dayLine,
  dropToAdd, fromEarlierLine, pageClosedLine, pickProblem, preparedProblem, removeTileName, roomListLine, sendState, tileWords,
  trayCount, whoSeesLine, type TileState,
} from "./attach-rules";

const MiB = 1024 * 1024;
const person = { isAgent: false };
const agent = { isAgent: true };

describe("attach-rules: fixed words", () => {
  it("say what the spec says", () => {
    expect(ADD_PICTURES).toBe("Add pictures");
    expect(EXPIRED).toBe("This picture waited too long and was cleared. Add it again.");
    expect(WAITING).toBe("Waiting for connection. Will carry on by itself.");
    expect(TOO_SLOW).toBe("Your connection is too slow to add pictures right now.");
    expect(CANT_OPEN).toBe("This browser can't open that picture. Save it as a JPEG or PNG and add it again.");
    expect(SHRINK_NOTE).toBe("Big pictures are shrunk to fit a screen and their location data is removed before anyone sees them.");
    expect(GIF_SENTENCE).toBe("Animated pictures are coming soon. Add a still picture or share a link.");
    expect(removeTileName(2)).toBe("Remove picture 2");
    expect(dropToAdd("hand-build")).toBe("DROP TO ADD TO #hand-build");
    expect(trayCount(3)).toBe("3 of 10");
  });
});

describe("attach-rules: a tile's words", () => {
  it("each state in words, the size really sent, the clock time of expiresAt", () => {
    expect(tileWords({ kind: "resizing" })).toBe("RESIZING…");
    expect(tileWords({ kind: "sending", sent: 0.3 * MiB, total: 0.7 * MiB })).toBe("SENDING 42% · 0.3 of 0.7 MB");
    expect(tileWords({ kind: "checking" })).toBe("CHECKING…");
    const at = new Date(2026, 11, 3, 15, 14);
    const file = { id: "f", roomId: "r", kind: "image", size: 1, uploader: { type: "user", id: "u" }, createdAt: "", pending: true, expiresAt: at.toISOString() } as LiveFileView;
    expect(tileWords({ kind: "ready", file })).toBe("READY · kept until 3:14 PM");
    expect(tileWords({ kind: "waiting", sent: 1, total: 2 })).toBe(WAITING);
    expect(tileWords({ kind: "failed", sentence: TOO_SLOW, retry: true })).toBe(`DIDN'T GO ${TOO_SLOW}`);
    expect(tileWords({ kind: "expired" })).toBe(EXPIRED);
  });
  it("clockTime: midnight, noon, morning", () => {
    expect(clockTime(new Date(2026, 0, 1, 0, 5))).toBe("12:05 AM");
    expect(clockTime(new Date(2026, 0, 1, 12, 0))).toBe("12:00 PM");
    expect(clockTime(new Date(2026, 0, 1, 9, 30))).toBe("9:30 AM");
  });
});

describe("attach-rules: who will see it", () => {
  it("a room with agents, without agents, one person; a DM", () => {
    const six = [person, person, person, person, person, person];
    expect(whoSeesLine({ name: "hand-build" }, [...six, agent, agent]))
      .toBe("Everyone in #hand-build will see this: 6 people and 2 agents. Agents see that a picture was added, not the picture.");
    expect(whoSeesLine({ name: "hand-build" }, [...six, agent]))
      .toBe("Everyone in #hand-build will see this: 6 people and 1 agent. Agents see that a picture was added, not the picture.");
    expect(whoSeesLine({ name: "work" }, six)).toBe("Everyone in #work will see this: 6 people.");
    expect(whoSeesLine({ name: "me" }, [person])).toBe("Everyone in #me will see this: 1 person.");
    expect(whoSeesLine({ name: "Sam", dm: true, dmWithName: "Sam" }, [person, person])).toBe("Only you and Sam will see this.");
  });
});

describe("attach-rules: lines", () => {
  it("the day line only past 80%", () => {
    expect(dayLine({ bytes: 80 * MiB, maxBytes: 100 * MiB })).toBeNull();
    expect(dayLine({ bytes: 84 * MiB, maxBytes: 100 * MiB })).toBe("You've used 84 of 100 MB today.");
  });
  it("the room list, the from-earlier and page-closed lines", () => {
    expect(roomListLine(0)).toBeNull();
    expect(roomListLine(1)).toBe("1 picture uploading");
    expect(roomListLine(2)).toBe("2 pictures uploading");
    expect(fromEarlierLine(1)).toBe("1 picture from earlier wasn't sent.");
    expect(fromEarlierLine(3)).toBe("3 pictures from earlier weren't sent.");
    expect(pageClosedLine(1)).toBe("1 picture didn't finish before the page closed. Add it again.");
    expect(pageClosedLine(2)).toBe("2 pictures didn't finish before the page closed. Add them again.");
  });
});

describe("attach-rules: SEND", () => {
  const ready = { kind: "ready", file: {} as LiveFileView } as TileState;
  it("live with text or a READY picture and nothing going", () => {
    expect(sendState("", [])).toEqual({ live: false });
    expect(sendState("  ", [])).toEqual({ live: false });
    expect(sendState("hi", [])).toEqual({ live: true });
    expect(sendState("", [ready])).toEqual({ live: true });
    expect(sendState("", [ready, { kind: "expired" }, { kind: "failed", sentence: "x", retry: true }])).toEqual({ live: true });
  });
  it("waits for anything still going, with the share sent", () => {
    expect(sendState("hi", [ready, { kind: "sending", sent: 62, total: 100 }])).toEqual({ live: false, wait: "SEND waits for 1 upload (62%)" });
    expect(sendState("hi", [{ kind: "resizing" }, { kind: "waiting", sent: 50, total: 100 }])).toEqual({ live: false, wait: "SEND waits for 2 uploads (50%)" });
    expect(sendState("", [{ kind: "checking" }]).live).toBe(false);
  });
});

describe("attach-rules: picks and the attach 400", () => {
  it("the eleventh pick gets the API's sentence; a GIF its own; a prepared file over 10 MB the API's", () => {
    expect(pickProblem(9, "other")).toBeNull();
    expect(pickProblem(10, "other")).toBe(FILES_SENTENCES.attachmentsMax);
    expect(pickProblem(0, "gif")).toBe(GIF_SENTENCE);
    expect(preparedProblem(10 * MiB)).toBeNull();
    expect(preparedProblem(12 * MiB)).toBe("Files can be up to 10 MB each; this one is 12 MB. Make it smaller, or share a link to it instead.");
  });
  it("the attach 400 becomes the expiry sentence for that picture; nothing else does", () => {
    expect(attachRefusal(attachmentNotYours(0))).toEqual({ index: 0, sentence: EXPIRED });
    expect(attachRefusal(attachmentNotYours(7))).toEqual({ index: 7, sentence: EXPIRED });
    expect(attachRefusal(FILES_SENTENCES.attachmentsMax)).toBeNull();
    expect(attachRefusal("Message is empty")).toBeNull();
  });
});
