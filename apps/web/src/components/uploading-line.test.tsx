// @vitest-environment jsdom
// What: the room list's "2 pictures uploading" line (AttachTray.tsx UploadingLine) is already on screen when a room
// opens and RoomView's useAppFiles makes this person's AppFiles (attach/app-files.ts appFilesFor). React must not be
// told "Cannot update a component (UploadingLine) while rendering a different component (RoomView)": the app-level
// change is announced after the render, not inside it. Rendered in jsdom with react-dom/client, console.error spied.
// Why: e2e/dm-smoke.mjs failed on main 8f4bd21 ("MESSAGE again -> the same DM") on exactly this warning, from F1f part 2
// (c19ed83): appFilesFor ran in useAppFiles's useMemo and called the onAppFilesChange listeners synchronously.
// How to tell it works: `npm test -w apps/web`. What makes it stale: useAppFiles or UploadingLine moving off appFilesFor /
// onAppFilesChange.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AuthContext } from "../auth";
import { UploadingLine, useAppFiles } from "./AttachTray";
import { currentAppFiles, endAppFiles } from "../attach/app-files";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function signedIn(children: ReactNode) {
  const me = { id: "u-line", name: "Jason" } as never;
  const noop = async () => undefined;
  return (
    <AuthContext.Provider value={{ me, ready: true, login: noop, signup: noop, logout: noop, updateMe: noop, refreshMe: noop, recheckMe: noop } as never}>
      {children}
    </AuthContext.Provider>
  );
}

/** Stands in for RoomView: it asks for the AppFiles while it renders. */
function Room() {
  const files = useAppFiles();
  return <p>{files ? "files" : "none"}</p>;
}

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  await endAppFiles(0);
  vi.restoreAllMocks();
});

describe("the room list's uploading line and a room opening (F1f part 2)", () => {
  it("opening a room while the line is on screen never updates the line during the room's render", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    // The room list first (its line subscribed to onAppFilesChange), no room open yet.
    await act(async () => root!.render(signedIn(<UploadingLine roomId="r1" />)));
    expect(currentAppFiles()).toBeUndefined();
    // A room opens: its render makes this person's AppFiles.
    await act(async () => root!.render(signedIn(<><UploadingLine roomId="r1" /><Room /></>)));
    expect(currentAppFiles()?.userId).toBe("u-line");
    expect(host.textContent).toContain("files");
    const bad = errors.mock.calls.map((c) => c.map(String).join(" ")).filter((s) => s.includes("Cannot update a component"));
    expect(bad).toEqual([]);
  });
  // One case only: React warns once per component pair per load, so a second render case here would pass on the old
  // code too. The other person's switch (the old one's end, the listeners) is checked in attach/app-files.test.ts.
});
