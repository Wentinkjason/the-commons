// @vitest-environment jsdom
// What: where the room's files show (components/RoomFiles.tsx) after walk card #39 (2026-12-17): the owner's member
// panel holds no FILES line and no switch; a member's panel keeps today's line; ⚙'s FILES… dialog shows the usage in one
// unit and the owner's switch, and a pick saves through PATCH /rooms/:id/settings (api.setRoomFiles) and asks for the
// room again; CLOSE and Escape close it; FILES… is in the owner's ⚙ menu only while files are on.
// Why: the walk found "Who can add files" and the usage among the people in the member list; they are settings.
// How to tell it works: `npx vitest run src/components/room-files.test.tsx` in apps/web; e2e/files.mjs in a browser.
// What makes it stale: the menu's or the dialog's words, or RoomFiles' places changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { Room } from "@commons/shared";
import { api } from "../api/client";
import { RoomFiles, RoomFilesDialog } from "./RoomFiles";
import { RoomMenu } from "./RoomDelete";

let filesOn = true;
vi.mock("./AttachTray", () => ({ useAppFiles: () => ({ enabled: () => filesOn }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  filesOn = true;
  vi.restoreAllMocks();
});
const MiB = 1024 * 1024;
async function mount(ui: React.ReactElement) {
  vi.spyOn(api, "roomFileUsage").mockResolvedValue({ usedBytes: 0, maxBytes: 1024 * MiB, mine: { bytes: 0, maxBytes: 1024 * MiB } } as never);
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<MemoryRouter>{ui}</MemoryRouter>); });
}
const text = () => document.body.textContent ?? "";
const room = (myRole: Room["myRole"]): Room =>
  ({ id: "r1", name: "porch", myRole, visibility: "private", unread: 0, kind: "workspace", createdAt: "2026-12-05T00:00:00Z", fileSettings: { who: "members" } }) as Room;

describe("the room's files after walk card #39", () => {
  it("the owner's member panel holds neither the usage nor the switch; a member's keeps today's line", async () => {
    await mount(<RoomFiles room={room("owner")} />);
    expect(document.querySelector(".room-files")).toBeNull();
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await mount(<RoomFiles room={room("member")} />);
    expect(document.querySelector(".room-files-line")?.textContent).toBe("FILES 0 MB of 1 GB · yours 0 of 1024 MB");
    expect(document.querySelector(".room-files-who")).toBeNull();
  });

  it("⚙'s FILES… dialog: the usage in one unit, the switch, a pick saved; CLOSE and Escape close it", async () => {
    const set = vi.spyOn(api, "setRoomFiles").mockResolvedValue({ files: { who: "mods" } } as never);
    const stale = vi.fn();
    const close = vi.fn();
    await mount(<RoomFilesDialog room={room("owner")} onStale={stale} onClose={close} />);
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("FILES IN #PORCH");
    expect(document.querySelector(".room-files-line")?.textContent).toBe("0 MB of 1 GB used in this room. Yours: 0 MB of 1 GB.");
    expect([...document.querySelectorAll(".room-files-choice")].map((c) => c.textContent)).toEqual(["Members", "Owner and mods", "Nobody"]);
    await act(async () => { (document.querySelectorAll<HTMLInputElement>(".room-files-choice input")[1]).click(); });
    expect(set).toHaveBeenCalledWith("r1", "mods");
    expect(stale).toHaveBeenCalled();
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent === "CLOSE")!.click(); });
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("FILES… is in the owner's ⚙ menu while files are on, and opens the dialog; with files off it isn't there", async () => {
    vi.spyOn(api, "listInvites").mockResolvedValue([] as never);
    await mount(<RoomMenu roomId="r1" roomName="porch" onDeleted={() => undefined} room={room("owner")} />);
    await act(async () => { document.querySelector<HTMLButtonElement>(".roommenu-btn")!.click(); });
    const item = [...document.querySelectorAll("[role=menuitem]")].find((b) => b.textContent === "FILES…") as HTMLButtonElement;
    expect(item).toBeTruthy();
    await act(async () => { item.click(); });
    expect(text()).toContain("Who can add files");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    filesOn = false;
    await mount(<RoomMenu roomId="r1" roomName="porch" onDeleted={() => undefined} room={room("owner")} />);
    await act(async () => { document.querySelector<HTMLButtonElement>(".roommenu-btn")!.click(); });
    expect([...document.querySelectorAll("[role=menuitem]")].some((b) => b.textContent === "FILES…")).toBe(false);
  });
});
