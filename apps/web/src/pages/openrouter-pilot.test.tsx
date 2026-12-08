// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { OpenRouterPilotView } from "@commons/shared";

const fake = vi.hoisted(() => ({
  getOpenRouterPilot: vi.fn<() => Promise<OpenRouterPilotView>>(),
  startOpenRouterPilot: vi.fn(),
  disconnectOpenRouter: vi.fn(),
  createOpenRouterAgent: vi.fn(),
}));
vi.mock("../api/client", () => ({ api: fake }));
import { OpenRouterPilot } from "./OpenRouterPilot";

let root: Root | undefined;
const on = { enabled: true, connected: false, roomId: "test", roomName: "Test room", models: ["owner/reviewed"], isolatedRequired: true } as const;
const view = (): Extract<OpenRouterPilotView, { enabled: true }> => ({ ...on, models: [...on.models] });
beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.textContent = ""; vi.clearAllMocks(); });
async function render(path = "/agents") {
  const node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  await act(async () => { root!.render(<MemoryRouter initialEntries={[path]}><OpenRouterPilot onCreated={() => undefined} /></MemoryRouter>); });
  return node;
}
it("is absent when the site or room does not allow the pilot", async () => {
  fake.getOpenRouterPilot.mockResolvedValue({ enabled: false, connected: false });
  expect((await render()).querySelector(".openrouter-pilot")).toBeNull();
});
it("requires both confirmations and points only to the OpenRouter key page after an unsuitable key", async () => {
  fake.getOpenRouterPilot.mockResolvedValue(view());
  const node = await render("/agents?openrouter=unsuitable");
  expect(node.textContent).toContain("Revoke the unsuitable key");
  expect([...node.querySelectorAll("a")].find((a) => a.textContent === "Manage keys at OpenRouter")?.href).toBe("https://openrouter.ai/keys");
  const button = [...node.querySelectorAll("button")].find((b) => b.textContent === "Connect OpenRouter")!;
  const checks = [...node.querySelectorAll<HTMLInputElement>("input[type='checkbox']")];
  expect(button.disabled).toBe(true);
  act(() => checks[0].click());
  expect(button.disabled).toBe(true);
  act(() => checks[1].click());
  expect(button.disabled).toBe(false);
  expect(fake.startOpenRouterPilot).not.toHaveBeenCalled();
});
it("safely drops a non-OpenRouter manage link and disconnects without touching an external account", async () => {
  fake.getOpenRouterPilot.mockResolvedValueOnce({ ...view(), connected: true, manageUrl: "https://example.test/keys/trap",
    expiresAt: "2026-12-07T20:00:00Z", limit: 1, agent: { id: "house", name: "Pilot worker", model: "owner/reviewed" } })
    .mockResolvedValueOnce(view());
  const node = await render();
  expect([...node.querySelectorAll("a")].find((a) => a.textContent?.includes("revoke the key"))?.href).toBe("https://openrouter.ai/keys");
  expect(node.querySelector("form")).toBeNull(); // only one house agent
  const disconnect = [...node.querySelectorAll("button")].find((b) => b.textContent === "Disconnect")!;
  await act(async () => disconnect.click());
  expect(fake.disconnectOpenRouter).toHaveBeenCalledTimes(1);
  expect(node.textContent).toContain("Revoke it separately at OpenRouter");
});
it("explains a charged model mismatch without exposing the provider response", async () => {
  fake.getOpenRouterPilot.mockResolvedValue({ ...view(), connected: true,
    spend: { state: "model_mismatch", spentUsd: 0.00042, reservedUsd: 0 } });
  const node = await render();
  expect(node.textContent).toContain("OpenRouter returned a different model");
  expect(node.textContent).toContain("wasn’t posted or retried");
  expect(node.textContent).toContain("$0.000420");
});
