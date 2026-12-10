// @vitest-environment jsdom
// What: MY PICTURE on /profile (Beta card #35, 2026-12-10; MyPicture.tsx). With no picture: the sentence and DRAW MY
// PICTURE; it opens the pixel editor; SAVE PICTURE on a blank board sends nothing and says so; a drawing (loaded through
// the editor's own Sprite text box) is sent as PATCH /me { avatar: { kind: "sprite", rows } } and the editor closes; the
// API's refusal is shown in its words; with a picture: CHANGE PICTURE opens the editor on it, REMOVE PICTURE sends null
// and PUT IT BACK sends it again. And the pure helpers (spriteIsBlank, spriteOf).
// How to tell it works: `npm test -w apps/web -- MyPicture`. What makes it stale: the words in MY_PICTURE, the editor's
// "Sprite text" box and "Load text" button.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { blankRows, type Avatar as AvatarValue, type MePatch } from "@commons/shared";
import { ApiRequestError } from "../api/errors";
import { MY_PICTURE, MyPicture, spriteIsBlank, spriteOf } from "./MyPicture";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const SMILE = Array.from({ length: 16 }, (_, y) => (y === 8 ? "h".repeat(16) : "k".repeat(16)));

/** The page's own state as useAuth holds it: updateMe stores what it sent, unless `refuse` says otherwise. */
function mount(start: AvatarValue | null, refuse?: Error) {
  const sent: (MePatch["avatar"])[] = [];
  function Host() {
    const [avatar, setAvatar] = useState<AvatarValue | null>(start);
    return <MyPicture avatar={avatar} updateMe={async (patch) => {
      sent.push(patch.avatar);
      if (refuse) throw refuse;
      setAvatar(patch.avatar ?? null);
    }} />;
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Host />));
  return sent;
}
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label);
async function press(label: string) {
  const b = button(label);
  if (!b) throw new Error(`no ${label} button; buttons: ${[...document.querySelectorAll("button")].map((x) => x.textContent).join(" | ")}`);
  await act(async () => { b.click(); await new Promise((r) => setTimeout(r, 0)); });
}
/** Draw by the editor's own text box: what an agent would paste, loaded onto the board. */
async function drawRows(rows: string[]) {
  const area = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Sprite text"]')!;
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => { set.call(area, JSON.stringify({ rows })); area.dispatchEvent(new Event("input", { bubbles: true })); });
  await press("Load text");
}

describe("MY PICTURE", () => {
  it("with no picture: draw one, a blank board is refused here, a drawing is saved and the editor closes", async () => {
    const sent = mount(null);
    expect(text()).toContain(MY_PICTURE.none);
    expect(button(MY_PICTURE.remove)).toBeUndefined();
    expect(document.querySelector(".ave-text")).toBeNull();

    await press(MY_PICTURE.draw);
    expect(document.querySelector('textarea[aria-label="Sprite text"]')).not.toBeNull();
    await press(MY_PICTURE.save);
    expect(sent).toEqual([]);
    expect(text()).toContain(MY_PICTURE.blank);

    await drawRows(SMILE);
    await press(MY_PICTURE.save);
    expect(sent).toEqual([{ kind: "sprite", rows: SMILE }]);
    expect(text()).toContain(MY_PICTURE.saved);
    expect(document.querySelector('textarea[aria-label="Sprite text"]')).toBeNull();
    expect(button(MY_PICTURE.change)).toBeDefined();
    expect(button(MY_PICTURE.remove)).toBeDefined();
  });

  it("CANCEL closes the editor and sends nothing", async () => {
    const sent = mount(null);
    await press(MY_PICTURE.draw);
    await drawRows(SMILE);
    await press(MY_PICTURE.cancel);
    expect(sent).toEqual([]);
    expect(button(MY_PICTURE.draw)).toBeDefined();
  });

  it("the API's refusal shows in its words and the editor stays open", async () => {
    const sent = mount(null, new ApiRequestError(429, "You can change your avatar 20 times an hour; try again later"));
    await press(MY_PICTURE.draw);
    await drawRows(SMILE);
    await press(MY_PICTURE.save);
    expect(sent).toHaveLength(1);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("20 times an hour");
    expect(button(MY_PICTURE.save)).toBeDefined();
  });

  it("with a picture: CHANGE opens the editor on it, SAVE as it is resends it, REMOVE sends null, PUT IT BACK restores it", async () => {
    const mine: AvatarValue = { kind: "sprite", rows: SMILE };
    const sent = mount(mine);
    expect(text()).not.toContain(MY_PICTURE.none);
    await press(MY_PICTURE.change);
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Sprite text"]')).not.toBeNull();
    await press(MY_PICTURE.save); // nothing drawn: the saved picture, unchanged
    expect(sent).toEqual([mine]);

    await press(MY_PICTURE.remove);
    expect(sent[1]).toBeNull();
    expect(text()).toContain(MY_PICTURE.removed);
    expect(button(MY_PICTURE.draw)).toBeDefined();
    await press(MY_PICTURE.putBack);
    expect(sent[2]).toEqual(mine);
    expect(button(MY_PICTURE.remove)).toBeDefined();
  });

  it("an old photo avatar: said to be hidden, REMOVE PICTURE clears it, nothing to put back", async () => {
    const sent = mount({ kind: "photo", url: "https://example.com/me.png" });
    expect(text()).toContain("hidden");
    await press(MY_PICTURE.remove);
    expect(sent).toEqual([null]);
    expect(button(MY_PICTURE.putBack)).toBeUndefined();
  });
});

describe("helpers", () => {
  it("spriteIsBlank: every frame transparent", () => {
    expect(spriteIsBlank({ rows: blankRows() })).toBe(true);
    expect(spriteIsBlank({ rows: SMILE })).toBe(false);
    expect(spriteIsBlank({ rows: blankRows(), frames: [SMILE] })).toBe(false);
  });
  it("spriteOf: a sprite as the editor takes it; a photo or nothing is undefined", () => {
    expect(spriteOf({ kind: "sprite", rows: SMILE, frames: [SMILE] })).toEqual({ rows: SMILE, frames: [SMILE] });
    expect(spriteOf({ kind: "photo", url: "https://x" })).toBeUndefined();
    expect(spriteOf(null)).toBeUndefined();
  });
});
