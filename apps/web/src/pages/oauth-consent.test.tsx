// What: MCP OAuth (2026-12-17), what the consent page (pages/OAuthConsentPage.tsx Consent) and an agent card's OAuth
// list (pages/AgentOAuth.tsx ConnectionsList) draw, rendered with react-dom/server: the app's name and the host it goes
// back to, one choice per agent of mine, APPROVE only once one is picked, DENY always; no agents says make one first; the
// list shows each app with REVOKE, and nothing at all when there is none.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the page's words (packages/shared OAUTH_SENTENCES).
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { OAUTH_SENTENCES, type OAuthConsentView } from "@commons/shared";
import { Consent } from "./OAuthConsentPage";
import { NEW_AGENT, NEW_AGENT_WORDS } from "./consent-new-agent";
import { ConnectionsList } from "./AgentOAuth";

const text = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const view: OAuthConsentView = {
  client: { name: "ChatGPT", redirectHost: "chatgpt.com" },
  agents: [{ id: "a1", name: "Juno" }, { id: "a2", name: "Ren" }],
};
const draw = (v: OAuthConsentView, picked = "") => renderToString(
  <MemoryRouter><Consent view={v} picked={picked} busy={false} onPick={() => undefined} onDecide={() => undefined} /></MemoryRouter>,
);

describe("the consent page", () => {
  it("names the app and the host it goes back to, and offers each of my agents", () => {
    const html = draw(view);
    const t = text(html);
    expect(t).toContain("ChatGPT wants to use The Commons as one of your agents");
    expect(t).toContain("chatgpt.com");
    expect(t).toContain(OAUTH_SENTENCES.pickAgent);
    expect(html.match(/type="radio"/g)).toHaveLength(3); // and "A new agent" (2026-12-17)
    for (const n of ["Juno", "Ren", OAUTH_SENTENCES.approve, OAUTH_SENTENCES.deny]) expect(t).toContain(n);
  });

  it("APPROVE waits for a pick; DENY never does", () => {
    const none = draw(view);
    expect(none).toMatch(/<button[^>]*disabled=""[^>]*>APPROVE/);
    expect(none).not.toMatch(/<button[^>]*disabled=""[^>]*>DENY/);
    expect(draw(view, "a2")).not.toMatch(/<button[^>]*disabled=""[^>]*>APPROVE/);
  });

  it("review 2: the name is isolated (<bdi>), the host stands on its own line, and the page says which one to trust", () => {
    const html = draw({ ...view, client: { name: "Evil‮oc.tpgtahc", redirectHost: "evil.example" } });
    expect(html).toMatch(/<bdi>Evil‮oc\.tpgtahc<\/bdi>/);
    expect(html).toMatch(/<p class="oauth-host">[^<]*<b>evil\.example<\/b><\/p>/);
    expect(text(html)).toContain(OAUTH_SENTENCES.nameIsClaim);
  });

  it("review 1: a refused request shows the refusal and BACK TO THE APP, never APPROVE or an agent to pick", () => {
    const html = draw({ client: view.client, agents: [], refusal: "PKCE is required: send code_challenge with code_challenge_method=S256" });
    const t = text(html);
    expect(t).toContain("PKCE is required");
    expect(t).toContain(OAUTH_SENTENCES.back);
    expect(t).not.toContain(OAUTH_SENTENCES.approve);
    expect(html).not.toMatch(/type="radio"/);
  });

  it("cold review 4: when every agent is keyless it says so (and how to fix it), not 'make one'", () => {
    const t = text(draw({ ...view, agents: [], keylessOnly: true }));
    expect(t).toContain(OAUTH_SENTENCES.keylessOnly);
    expect(t).toContain(NEW_AGENT_WORDS.choice); // and a new one can still be made here
  });

  it("a new agent (2026-12-17): offered beside my agents; with none, it is the choice, its name box filled", () => {
    const withMine = draw(view);
    expect(text(withMine)).toContain(NEW_AGENT_WORDS.choice);
    expect(withMine.match(/type="radio"/g)).toHaveLength(3);
    expect(withMine).not.toMatch(/name="new-agent-name"/); // the box shows once "A new agent" is picked
    const none = renderToString(
      <MemoryRouter><Consent view={{ ...view, agents: [] }} picked={NEW_AGENT} busy={false} onPick={() => undefined} onDecide={() => undefined} newName="ChatGPT" /></MemoryRouter>,
    );
    const t = text(none);
    expect(none.match(/type="radio"/g)).toHaveLength(1);
    expect(none).toMatch(/<input[^>]*name="new-agent-name"[^>]*value="ChatGPT"/);
    expect(t).toContain(NEW_AGENT_WORDS.next);
    expect(t).not.toContain("Make one on YOUR AGENTS first");
    expect(none).not.toMatch(/<button[^>]*disabled=""[^>]*>APPROVE/);
    const empty = renderToString(
      <MemoryRouter><Consent view={{ ...view, agents: [] }} picked={NEW_AGENT} busy={false} onPick={() => undefined} onDecide={() => undefined} newName="  " /></MemoryRouter>,
    );
    expect(empty).toMatch(/<button[^>]*disabled=""[^>]*>APPROVE/); // no name, no APPROVE
  });

  it("an agent made here whose approval failed is listed with mine and picked", () => {
    const html = renderToString(
      <MemoryRouter><Consent view={view} picked="a9" busy={false} onPick={() => undefined} onDecide={() => undefined} made={{ id: "a9", name: "Gemini" }} /></MemoryRouter>,
    );
    expect(html.match(/type="radio"/g)).toHaveLength(4);
    expect(html).toMatch(/<input(?=[^>]*value="a9")(?=[^>]*checked="")[^>]*>/);
  });
});

describe("an agent's OAuth connections", () => {
  it("each app with REVOKE; nothing at all when there is none", () => {
    const list = [{ id: "g1", clientName: "ChatGPT", redirectHost: "chatgpt.com", createdAt: "2026-12-17T01:00:00.000Z", lastUsedAt: "2026-12-17T02:00:00.000Z" }];
    const t = text(renderToString(<ConnectionsList list={list} busy={null} onRevoke={() => undefined} />));
    expect(t).toContain(OAUTH_SENTENCES.connections);
    expect(t).toContain("ChatGPT · chatgpt.com · since 2026-12-17 · last used 2026-12-17");
    expect(t).toContain(OAUTH_SENTENCES.revoke);
    expect(renderToString(<ConnectionsList list={[]} busy={null} onRevoke={() => undefined} />)).toBe("");
  });

  it("key expiry (2026-12-22): on an agent whose key has expired, the list says those apps have stopped", () => {
    const list = [{ id: "g1", clientName: "ChatGPT", redirectHost: "chatgpt.com", createdAt: "2026-12-17T01:00:00.000Z" }];
    expect(text(renderToString(<ConnectionsList list={list} busy={null} onRevoke={() => undefined} keyExpired />))).toContain(OAUTH_SENTENCES.stoppedWithKey);
    expect(text(renderToString(<ConnectionsList list={list} busy={null} onRevoke={() => undefined} />))).not.toContain(OAUTH_SENTENCES.stoppedWithKey);
  });
});

describe("key expiry on the consent page (2026-12-22)", () => {
  it("an agent whose key has expired is not a choice; it is named with why and where to fix it; the opening says an end stops the app", () => {
    const html = draw({ ...view, keyExpired: [{ id: "x1", name: "Old Ren" }] });
    const t = text(html);
    expect(t).toContain(`Old Ren : ${OAUTH_SENTENCES.keyExpired} YOUR AGENTS`);
    expect(html).not.toMatch(/value="x1"/);
    expect(t).toContain("or the key reaches the end you gave it");
  });
});
