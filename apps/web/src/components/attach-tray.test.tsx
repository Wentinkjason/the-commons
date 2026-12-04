// What: the composer with pictures (Composer.tsx + AttachTray.tsx, UPLOADS-SPEC F1f part 2), rendered to HTML against a
// fake app-level queue: the + ("Add pictures") is ABSENT while the config says files are off (so F0's sentence is what a
// person gets) and present when on; SEND waits while any picture is still going ("SEND waits for 1 upload (42%)") even
// with text in the box, and is live with a READY picture and no text; a tile's words (never colour alone), its X's name,
// + ALT, the who-sees line; the long sentences of a waiting, failed or cleared tile; the draft comes back from
// attach/draft.ts (the move off composer-draft.ts).
// Why: the two rules a person could be hurt by (a + that leads nowhere; a SEND that goes before its pictures are in) are
// checked here without a browser, and again in e2e/files.mjs.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the composer's or the tray's markup or words.
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import type { LiveFileView } from "@commons/shared";
import { Composer } from "./Composer";
import { tileCaption, tileLine } from "./AttachTray";
import type { AppFiles, AppFilesApi } from "../attach/app-files";
import { createDraftBook, type DraftStorage } from "../attach/draft";
import { EXPIRED, WAITING, type TileState } from "../attach/attach-rules";
import type { Tile, UploadQueue } from "../attach/upload-queue";

function memoryStorage(): DraftStorage {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); }, key: (i) => [...map.keys()][i] ?? null, get length() { return map.size; } };
}

const file = (id: string): LiveFileView => ({
  id, roomId: "r1", kind: "image", size: 1000, width: 10, height: 10, uploader: { type: "user", id: "u1" },
  createdAt: new Date().toISOString(), pending: true, expiresAt: new Date(Date.UTC(2026, 11, 4, 20, 14)).toISOString(),
});

function fakeFiles(enabled: boolean, states: TileState[] = [], text?: string): AppFiles {
  const book = createDraftBook({ store: memoryStorage(), userId: "u1" });
  if (text) { book.setText("r1", { text, picked: [] }); book.flush(); }
  const tiles: Tile[] = states.map((state, i) => ({ localId: `t${i}`, roomId: "r1", uploadId: `f${i}`, state }));
  const queue = {
    tiles: () => tiles, subscribe: () => () => undefined, takeNotice: () => undefined, uploadingCount: () => 0,
    restore: async () => ({ fromEarlier: [], closed: 0 }), sendIds: () => tiles.filter((t) => t.state.kind === "ready").map((t) => t.uploadId!),
  } as unknown as UploadQueue;
  return {
    userId: "u1", api: {} as AppFilesApi, book, queue, config: () => ({ enabled }), enabled: () => enabled,
    loadConfig: async () => ({ enabled }), onConfig: () => () => undefined, end: async () => undefined,
  };
}

const people = [
  { type: "user", id: "u1", name: "Jason", isAgent: false, role: "owner" },
  { type: "user", id: "u2", name: "Sam", isAgent: false, role: "member" },
  { type: "agent", id: "a1", name: "Pixel", isAgent: true, role: "member" },
] as never[];

function render(files: AppFiles | undefined) {
  return renderToString(
    <Composer roomName="bench" members={people} onCancelReply={() => undefined} onSend={async () => undefined} onTyping={() => undefined}
      roomId="r1" files={files} whoSees={{ name: "bench" }} everyone={people} />,
  );
}
const sendButton = (html: string) => /<button type="button" class="send pix"( disabled="")?>SEND<\/button>/.exec(html);
const textOf = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

describe("the composer's + button (F1f part 2)", () => {
  it("is absent while files are off (F0's sentence is what a paste gets), and without an app-level queue", () => {
    for (const html of [render(fakeFiles(false)), render(undefined)]) {
      expect(html).not.toContain('aria-label="Add pictures"');
      expect(html).not.toContain("attach-");
      expect(sendButton(html)?.[1]).toBe(' disabled=""'); // empty box: SEND off, as before
    }
  });

  it("is there, 'Add pictures', with one input for the library (several at once) and one for the camera, when files are on", () => {
    const html = render(fakeFiles(true));
    expect(html).toContain('aria-label="Add pictures"');
    expect(html).toMatch(/<input[^>]*type="file"[^>]*accept="image\/\*"[^>]*multiple=""[^>]*data-attach="library"/);
    expect(html).toMatch(/<input[^>]*type="file"[^>]*accept="image\/\*"[^>]*capture="environment"[^>]*data-attach="camera"/);
  });
});

describe("SEND's wait rule (F1f part 2)", () => {
  it("waits while a picture is still going, even with text in the box, and says for how many and how far", () => {
    const html = render(fakeFiles(true, [{ kind: "sending", sent: 42, total: 100 }, { kind: "ready", file: file("f1") }], "look at these"));
    expect(sendButton(html)?.[1]).toBe(' disabled=""');
    expect(textOf(html)).toContain("SEND waits for 1 upload (42%)");
  });

  it("resizing, waiting and checking hold it too; a failed or cleared picture doesn't", () => {
    for (const s of [{ kind: "resizing" }, { kind: "waiting", sent: 0, total: 10 }, { kind: "checking" }] as TileState[]) {
      expect(sendButton(render(fakeFiles(true, [s], "hi")))?.[1], s.kind).toBe(' disabled=""');
    }
    for (const s of [{ kind: "failed", sentence: "no", retry: false }, { kind: "expired" }] as TileState[]) {
      expect(sendButton(render(fakeFiles(true, [s], "hi")))?.[1], s.kind).toBeUndefined();
    }
  });

  it("is live with one READY picture and no text", () => {
    const html = render(fakeFiles(true, [{ kind: "ready", file: file("f0") }]));
    expect(sendButton(html)?.[1]).toBeUndefined();
    expect(html).not.toContain("SEND waits");
  });
});

describe("the tray (F1f part 2)", () => {
  it("a tile says its state in words, has its X by number and + ALT when READY; the who-sees line counts me", () => {
    const html = render(fakeFiles(true, [{ kind: "sending", sent: 300 * 1024, total: 700 * 1024 }, { kind: "ready", file: file("f1") }]));
    const t = textOf(html);
    expect(html).toContain('data-words="SENDING 42% · 0.3 of 0.7 MB"');
    expect(html).toMatch(/data-words="READY · kept until \d{1,2}:\d\d (AM|PM)"/);
    expect(html).toContain('aria-label="Remove picture 1"');
    expect(html).toContain('aria-label="Remove picture 2"');
    expect(html).toContain('aria-label="Describe picture 2"');
    expect(t).toContain("+ ALT");
    expect(t).toContain("2 of 10");
    expect(t).toContain("Everyone in #bench will see this: 2 people and 1 agent. Agents see that a picture was added, not the picture.");
  });

  it("a waiting, failed or cleared tile keeps a short word on the tile and its sentence on a line under the tray", () => {
    expect(tileCaption({ kind: "waiting", sent: 1, total: 2 })).toBe("WAITING…");
    expect(tileLine({ kind: "waiting", sent: 1, total: 2 }, 1)).toBe(`Picture 1: ${WAITING}`);
    expect(tileCaption({ kind: "failed", sentence: "That picture couldn't be read.", retry: true })).toBe("DIDN'T GO");
    expect(tileLine({ kind: "failed", sentence: "That picture couldn't be read.", retry: true }, 2)).toBe("Picture 2: DIDN'T GO. That picture couldn't be read.");
    expect(tileCaption({ kind: "expired" })).toBe("CLEARED");
    expect(tileLine({ kind: "expired" }, 3)).toBe(`Picture 3: ${EXPIRED}`);
    expect(tileLine({ kind: "checking" }, 1)).toBeNull();
    const html = render(fakeFiles(true, [{ kind: "failed", sentence: "Slow down", retry: true }]));
    expect(textOf(html)).toContain("Picture 1: DIDN'T GO. Slow down RETRY");
  });
});

describe("the draft moved onto attach/draft.ts", () => {
  it("the box opens with this person's draft for this room", () => {
    expect(render(fakeFiles(false, [], "kept from before"))).toContain(">kept from before</textarea>");
  });
});
