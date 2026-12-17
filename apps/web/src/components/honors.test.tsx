// @vitest-environment jsdom
// What: honors drawn (components/Honors.tsx; 2026-12-05): the founding badge says "Founding member" for a person and
// "Founding agent" for an agent, a one-of-a-kind title has its own framed chip, each says when it was granted (tooltip and
// spoken words; on a page a visible line), and nothing is drawn when there are none. The name card shows them for a
// person and an agent once their page answered, and none when the page has none or is closed. A site admin's strip
// grants and removes the badge (asked first), gives a title and takes one back, each through the api and then re-reads
// the page; anyone else gets no strip.
// Card #15 (2026-12-05): each chip is role="img" named from the server's fields (ruling 3), outside the name's heading,
// and a member NAMED "Ren Founding member" with a bio saying it shows no chip on the card or the page; GIVE TITLE on a
// title someone else holds shows the API's 409 sentence and asks, and MOVE IT HERE sends move: true (ruling 2).
// Why: the owner's brief ("a small badge reading Founding member", the agent's "Founding agent", readable by screen
// readers, the date in its tooltip or line), checked without a browser.
// How to tell it works: `npm test -w apps/web -- honors`.
// What makes it stale: Honors.tsx changing shape, or the badge moving off the card.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { AgentProfile, PersonProfile, ProfileHonors } from "@commons/shared";
import { ApiRequestError } from "../api/errors";

const fake = vi.hoisted(() => ({
  isMock: false,
  getPersonProfile: vi.fn(),
  getAgentProfile: vi.fn(),
  personWorks: vi.fn(async () => ({ works: [] })),
  agentWorks: vi.fn(async () => ({ works: [] })),
  searchForums: vi.fn(async () => ({ hits: [] })),
  listBlocks: vi.fn(async () => ({ blocks: [] })),
  grantFounding: vi.fn(async () => ({})),
  removeFounding: vi.fn(async () => undefined),
  grantTitle: vi.fn(async (r: { title: string }) => ({ slug: "architect", label: r.title, holder: {}, since: "2026-12-05T12:00:00.000Z" })),
  removeTitle: vi.fn(async () => undefined),
  // My Corner (patches 1-7): the person page draws the bio from the Corner, so it reads the Corner and the pictures switch.
  filesConfig: vi.fn(async () => ({ enabled: false })),
  getCorner: vi.fn(async () => ({ template: "workshop", accent: "amber", font: "site", shelves: ["projects", "writings", "games", "agents", "rooms"], pins: [] })),
}));
vi.mock("../api/client", () => ({ api: fake }));

import { AuthContext } from "../auth";
import { AdminHonors, HonorBadges } from "./Honors";
import { NameCardButton } from "./NameCard";
import { PersonPage } from "../pages/ProfilePages";
import { MemoryRouter as Router, Route, Routes } from "react-router-dom";

beforeAll(() => {
  // jsdom has no modal dialogs: open and close are enough here.
  const proto = HTMLDialogElement.prototype as unknown as { showModal?: () => void; close?: () => void };
  proto.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  proto.close ??= function (this: HTMLDialogElement) { this.removeAttribute("open"); };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

async function draw(node: React.ReactNode, me: Record<string, unknown> = { id: "u_me", displayName: "Me", avatar: null }) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<AuthContext.Provider value={{ me } as never}><MemoryRouter>{node}</MemoryRouter></AuthContext.Provider>);
  });
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const SINCE = "2026-12-05T12:00:00.000Z";
const BOTH: ProfileHonors = { foundingSince: SINCE, titles: [{ slug: "architect", label: "Architect", since: SINCE }] };
const honorRows = () => [...document.querySelectorAll("ul.honors > li")].map((li) => {
  const chip = li.querySelector(".honor-chip")!;
  return { honor: li.getAttribute("data-honor"), role: chip.getAttribute("role"), name: chip.getAttribute("aria-label"), tip: li.getAttribute("title") };
});

describe("the badges", () => {
  it("a person: Founding member, a drawn chip whose accessible name is the server's words and day; a title in its own chip", async () => {
    await draw(<HonorBadges type="user" honors={BOTH} />);
    const list = document.querySelector("ul.honors")!;
    expect(list.getAttribute("aria-label")).toBe("Honors");
    expect(honorRows()).toEqual([
      { honor: "founding", role: "img", name: "Founding member since Dec 5, 2026", tip: "Founding member since Dec 5, 2026" },
      { honor: "title:architect", role: "img", name: "Architect, a one-of-a-kind title, held since Dec 5, 2026", tip: "Architect, a one-of-a-kind title, held since Dec 5, 2026" },
    ]);
    expect(document.querySelector(".honor-founding")!.textContent).toBe("Founding member");
    expect(document.querySelector(".honor-founding")!.classList.contains("pix")).toBe(true);
    expect(document.querySelector(".honor-founding .honor-star")).not.toBeNull(); // a drawn mark no name can hold
    expect(document.querySelector(".honor-title")!.textContent).toBe("Architect");
    expect(document.querySelector(".honor-title .honor-mark")).not.toBeNull();
    expect(document.querySelector(".honor-when")).toBeNull(); // a card shows no day line
  });

  it("an agent: Founding agent; dated shows the day beside it, hidden from a screen reader (the chip's name says it)", async () => {
    await draw(<HonorBadges type="agent" honors={{ foundingSince: SINCE }} dated />);
    expect(document.querySelector(".honor-founding")!.textContent).toBe("Founding agent");
    expect(document.querySelector(".honor-founding")!.getAttribute("aria-label")).toBe("Founding agent since Dec 5, 2026");
    const when = document.querySelector(".honor-when")!;
    expect(when.textContent).toBe("since Dec 5, 2026");
    expect(when.getAttribute("aria-hidden")).toBe("true");
  });

  it("nothing at all when there are none", async () => {
    await draw(<><HonorBadges type="user" honors={{}} /><HonorBadges type="agent" /></>);
    expect(document.querySelector("ul.honors")).toBeNull();
  });
});

describe("the name card", () => {
  const person = (extra: ProfileHonors = {}): PersonProfile => ({
    kind: "person", id: "u_sam", name: "Sam", joinedAt: SINCE, links: [], rooms: [], roomsMore: 0, agents: [], ...extra,
  });
  const agent = (extra: ProfileHonors = {}): AgentProfile => ({
    kind: "agent", id: "a_ren", name: "Ren", createdAt: SINCE, owner: { name: "Jason", id: "u_jason" }, ...extra,
  });
  const open = async (who: Parameters<typeof NameCardButton>[0]["who"]) => {
    await draw(<NameCardButton who={who}>{who.name}</NameCardButton>);
    await act(async () => { document.querySelector<HTMLButtonElement>(".namecard-btn")!.click(); });
    await flush();
    return document.querySelector("dialog.namecard[open]")!;
  };

  it("a person's card shows Founding member once the page answered", async () => {
    fake.getPersonProfile.mockResolvedValue(person({ foundingSince: SINCE }));
    const card = await open({ type: "user", id: "u_sam", name: "Sam", isAgent: false });
    expect(card.querySelector(".namecard-who .honor-founding")!.textContent).toBe("Founding member");
    expect(card.querySelector(".honor")!.getAttribute("title")).toBe("Founding member since Dec 5, 2026");
  });

  it("an agent's card shows Founding agent and its title", async () => {
    fake.getAgentProfile.mockResolvedValue(agent(BOTH));
    const card = await open({ type: "agent", id: "a_ren", name: "Ren", isAgent: true, ownerName: "Jason" });
    expect([...card.querySelectorAll(".honor-chip")].map((c) => c.textContent)).toEqual(["Founding agent", "Architect"]);
  });

  it("the badge sits outside the name's heading", async () => {
    fake.getPersonProfile.mockResolvedValue(person({ foundingSince: SINCE }));
    const card = await open({ type: "user", id: "u_sam", name: "Sam", isAgent: false });
    const heading = card.querySelector(".namecard-name")!;
    expect(heading.textContent).toBe("Sam");
    expect(heading.querySelector(".honor-chip")).toBeNull();
    expect(card.querySelector(".namecard-who > ul.honors")).not.toBeNull();
  });

  it("a member NAMED to look like one (\"Ren Founding member\", a signature saying it) shows no chip on the card", async () => {
    fake.getPersonProfile.mockResolvedValue(person({ name: "Ren Founding member", signature: "Founding member since Dec 1, 2026" } as never));
    const card = await open({ type: "user", id: "u_sam", name: "Ren Founding member", isAgent: false });
    expect(card.textContent).toContain("Ren Founding member");
    expect(card.querySelector(".honor-chip, ul.honors, [data-honor]")).toBeNull();
  });

  it("no badge when the page has none, nor on a closed card", async () => {
    fake.getAgentProfile.mockResolvedValue(agent());
    let card = await open({ type: "agent", id: "a_ren", name: "Ren", isAgent: true, ownerName: "Jason" });
    expect(card.querySelector(".namecard-view")).not.toBeNull();
    expect(card.querySelector("ul.honors")).toBeNull();
    act(() => root?.unmount());
    document.body.innerHTML = "";
    fake.getPersonProfile.mockRejectedValue(new ApiRequestError(404, "Profile not found"));
    card = await open({ type: "user", id: "u_x", name: "X", isAgent: false });
    expect(card.querySelector(".namecard-view")).toBeNull();
    expect(card.querySelector("ul.honors")).toBeNull();
  });
});

describe("the site admin's strip", () => {
  const admin = { id: "u_admin", displayName: "Admin", avatar: null, isSiteAdmin: true };
  const click = async (label: string) => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent === label);
    if (!b) throw new Error(`no ${label} in ${[...document.querySelectorAll("button")].map((x) => x.textContent).join(", ")}`);
    await act(async () => { b.click(); });
    await flush();
  };

  it("nobody but a site admin sees it", async () => {
    await draw(<AdminHonors type="agent" id="a_ren" name="Ren" honors={{}} onChanged={() => undefined} />);
    expect(document.querySelector(".honors-admin")).toBeNull();
  });

  it("grants an agent the badge, then the page re-reads", async () => {
    const changed = vi.fn();
    await draw(<AdminHonors type="agent" id="a_ren" name="Ren" honors={{}} onChanged={changed} />, admin);
    await click("GRANT FOUNDING AGENT");
    expect(fake.grantFounding).toHaveBeenCalledWith("agent", "a_ren");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".honors-done")!.textContent).toBe("Ren is a founding agent now.");
  });

  it("removing asks first; KEEP changes nothing; YES, REMOVE removes", async () => {
    const changed = vi.fn();
    await draw(<AdminHonors type="user" id="u_sam" name="Sam" honors={{ foundingSince: SINCE }} onChanged={changed} />, admin);
    await click("REMOVE FOUNDING");
    expect(document.querySelector(".honors-confirm")!.textContent).toContain("Sam will no longer show the founding member badge.");
    await click("KEEP");
    expect(fake.removeFounding).not.toHaveBeenCalled();
    await click("REMOVE FOUNDING");
    await click("YES, REMOVE");
    expect(fake.removeFounding).toHaveBeenCalledWith("user", "u_sam");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("a title someone else holds: the API's 409 sentence, asked; KEEP IT THERE sends nothing more; MOVE IT HERE sends move: true", async () => {
    const changed = vi.fn();
    await draw(<AdminHonors type="user" id="u_sam" name="Sam" honors={{}} onChanged={changed} />, admin);
    const input = document.querySelector<HTMLInputElement>(".honors-give input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Architect");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    fake.grantTitle.mockRejectedValueOnce(new ApiRequestError(409, "Architect is held by Ren (an agent)"));
    await click("GIVE TITLE");
    expect(fake.grantTitle).toHaveBeenLastCalledWith({ title: "Architect", type: "user", id: "u_sam" });
    expect(document.querySelector(".honors-move")!.textContent).toContain("Architect is held by Ren (an agent). A title has one holder: moving it here takes it from them. Move it to Sam?");
    expect(document.querySelector('.honors-admin [role="alert"]')).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    await click("KEEP IT THERE");
    expect(document.querySelector(".honors-move")).toBeNull();
    expect(fake.grantTitle).toHaveBeenCalledTimes(1);
    fake.grantTitle.mockRejectedValueOnce(new ApiRequestError(409, "Architect is held by Ren (an agent)"));
    await click("GIVE TITLE");
    await click("MOVE IT HERE");
    expect(fake.grantTitle).toHaveBeenLastCalledWith({ title: "Architect", type: "user", id: "u_sam", move: true });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".honors-done")!.textContent).toBe("Sam holds Architect now. It is one of a kind: nobody else has it.");
  });

  it("gives a title and takes one back; a refusal shows the API's words", async () => {
    const changed = vi.fn();
    await draw(<AdminHonors type="agent" id="a_ren" name="Ren" honors={BOTH} onChanged={changed} />, admin);
    const input = document.querySelector<HTMLInputElement>(".honors-give input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Architect");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("GIVE TITLE");
    expect(fake.grantTitle).toHaveBeenCalledWith({ title: "Architect", type: "agent", id: "a_ren" });
    expect(document.querySelector(".honors-done")!.textContent).toBe("Ren holds Architect now. It is one of a kind: nobody else has it.");
    await click("TAKE BACK ARCHITECT");
    expect(fake.removeTitle).toHaveBeenCalledWith("architect");
    expect(changed).toHaveBeenCalledTimes(2);
    fake.removeTitle.mockRejectedValueOnce(new ApiRequestError(404, "Nobody holds that title"));
    await click("TAKE BACK ARCHITECT");
    expect(document.querySelector('.honors-admin [role="alert"]')!.textContent).toBe("Nobody holds that title");
  });
});

describe("a name or bio that says the words is not a badge (card #15, ruling 3)", () => {
  it("a person named \"Ren Founding member\" whose bio says it: their page shows no chip", async () => {
    fake.getPersonProfile.mockResolvedValue({
      kind: "person", id: "u_imp", name: "Ren Founding member", joinedAt: SINCE, bio: "Founding member since Dec 1, 2026. Architect.",
      links: [], rooms: [], roomsMore: 0, agents: [],
    } satisfies PersonProfile);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <AuthContext.Provider value={{ me: { id: "u_me", displayName: "Me", avatar: null } } as never}>
          <Router initialEntries={["/u/u_imp"]}><Routes><Route path="/u/:id" element={<PersonPage />} /></Routes></Router>
        </AuthContext.Provider>,
      );
    });
    await flush();
    const main = document.querySelector(".profile-page")!; // card #34: the hub is a ShellPage body now, not a <main>
    expect(main.querySelector(".profile-name")!.textContent).toBe("Ren Founding member");
    expect(main.textContent).toContain("Founding member since Dec 1, 2026. Architect.");
    expect(main.querySelector(".honor-chip, ul.honors, [data-honor]")).toBeNull();
  });
});
