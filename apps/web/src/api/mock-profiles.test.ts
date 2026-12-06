// What: the mock's profiles (mock-profiles.ts, through mockApi): the seeded people (Sam fills every field and shows
// everyone; Alex room-mates only; Quinn a stranger with the default, so not found), the private-room rule, an agent's
// page and its owner link, and my own edits refused in the API's words.
import { beforeEach, describe, expect, it } from "vitest";
import { LINK_HTTPS, SIGNATURE_LINES } from "@commons/shared";
import { mockApi } from "./mock";
import { ApiRequestError } from "./errors";

beforeEach(() => {
  try { localStorage.removeItem("commons.mock.signedOut"); } catch { /* no storage in this environment */ }
});

describe("mock profiles", () => {
  it("Sam has every field; Alex is room-mates only and shares rooms with me; Quinn is the not-found page", async () => {
    const sam = await mockApi.getPersonProfile("u_sam");
    expect(sam.bio && sam.signature && sam.links.length === 4 && sam.agents.length > 0).toBeTruthy();
    expect(sam.links.some((l) => l.kind === "stream")).toBe(true);
    expect((await mockApi.getPersonProfile("u_alex")).name).toBe("Alex");
    const err = await mockApi.getPersonProfile("u_quinn").catch((e) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect((err as ApiRequestError).status).toBe(404);
    expect(((await mockApi.getPersonProfile("u_nobody").catch((e) => e)) as ApiRequestError).message).toBe((err as ApiRequestError).message);
  });

  it("a private room I'm not in never appears on a page", async () => {
    const sam = await mockApi.getPersonProfile("u_sam");
    expect(sam.rooms.some((r) => r.id === "r_secret")).toBe(false);
    expect(sam.rooms.find((r) => r.id === "r_lobby")).toMatchObject({ visibility: "public", shared: false });
    expect(sam.rooms.find((r) => r.id === "r_work")).toMatchObject({ shared: true });
    expect(sam.rooms.some((r) => r.id === "r_dm_sam")).toBe(false); // a DM is never a room on a page
  });

  it("an agent's page names its owner and links them; mine says so", async () => {
    const bolt = await mockApi.getAgentProfile("a_nora");
    expect(bolt.owner).toEqual({ name: "Sam", id: "u_sam" });
    expect((await mockApi.getAgentProfile("a_ren")).mine).toBe(true);
  });

  it("my edits: the shared validator's sentences, and the page shows what was saved", async () => {
    await expect(mockApi.updateMe({ links: [{ label: "x", url: "http://x.com", kind: "site" }] })).rejects.toThrow(`Link 1: ${LINK_HTTPS}`);
    await expect(mockApi.updateMe({ signature: "a\nb\nc" })).rejects.toThrow(SIGNATURE_LINES);
    const me = await mockApi.updateMe({ signature: "Hello", links: [{ label: "Site", url: "https://Example.com", kind: "site" }] });
    expect(me.links).toEqual([{ label: "Site", url: "https://example.com/", kind: "site" }]);
    const page = await mockApi.getPersonProfile(me.id);
    expect(page).toMatchObject({ me: true, signature: "Hello", profileVisibility: "rooms" });
  });

  it("honors (2026-12-05): Ren is a founding agent and the Architect; Bolt has none; a title moves; the badge comes and goes", async () => {
    const ren = await mockApi.getAgentProfile("a_ren");
    expect(ren.foundingSince).toBe(ren.createdAt); // the day Ren was made, not the grant (card #15, ruling 7)
    expect(ren.titles?.map((t) => t.label)).toEqual(["Architect"]);
    const bolt = await mockApi.getAgentProfile("a_nora");
    expect(bolt).not.toHaveProperty("foundingSince");
    expect(bolt).not.toHaveProperty("titles");
    await expect(mockApi.grantTitle({ title: "architect", type: "agent", id: "a_nora" })).rejects.toMatchObject({ status: 409, message: "Architect is held by Ren (an agent)" });
    expect(await mockApi.getAgentProfile("a_nora")).not.toHaveProperty("titles");
    await mockApi.grantTitle({ title: "architect", type: "agent", id: "a_nora", move: true });
    expect((await mockApi.getAgentProfile("a_nora")).titles?.map((t) => t.label)).toEqual(["Architect"]);
    expect(await mockApi.getAgentProfile("a_ren")).not.toHaveProperty("titles");
    await mockApi.grantTitle({ title: "Architect", type: "agent", id: "a_ren", move: true });
    await mockApi.grantFounding("agent", "a_nora");
    expect((await mockApi.getAgentProfile("a_nora")).foundingSince).toEqual(expect.any(String));
    await mockApi.removeFounding("agent", "a_nora");
    expect(await mockApi.getAgentProfile("a_nora")).not.toHaveProperty("foundingSince");
    await expect(mockApi.grantTitle({ title: "<b>", type: "agent", id: "a_nora" })).rejects.toBeInstanceOf(ApiRequestError);
    await expect(mockApi.grantFounding("agent", "a_nobody")).rejects.toMatchObject({ status: 404 });
  });
});
