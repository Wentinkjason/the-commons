// What: the WEBHOOK section (pages/AgentWebhook.tsx) rendered with react-dom/server: the two sentences, the state line,
// TEST / ROTATE SECRET / CLEAR only with an address, and the secret box's once-only rule on the page: the secret is drawn
// exactly once (in its read-only box), only in its own agent's section, with section 2's checking steps, and nowhere at
// all once the page's slot no longer holds it (I'VE SAVED IT · CLOSE).
// Why: WEBHOOK-SPEC W2's "done": web unit tests cover the secret box's once-only rule (the slot itself is
// agents-state.test.ts; this is what the page draws from it).
// How to tell it works: `npm test -w apps/web`. What makes it stale: the section's markup or 5.4's wording.
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import type { AgentView } from "@commons/shared";
import { AgentWebhook, type SecretGate } from "./AgentWebhook";
import type { ShownSecret } from "./agents-state";

const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const juno: AgentView = {
  id: "a_juno", name: "Juno", status: "active", allowedCidrs: [], hasKey: true, createdAt: "2026-11-01T00:00:00.000Z",
  webhook: { url: "https://hooks.example.com/juno", host: "hooks.example.com", state: "on", failCount: 0, secretCreatedAt: "2026-12-04T10:00:00.000Z", style: "standard" },
};
const gate = (shown: ShownSecret | null): SecretGate => ({
  blocked: shown ? "Close the secret box first." : null, begin: () => true, end: () => undefined, shown, close: () => undefined, forget: () => undefined,
});
const draw = (a: AgentView, shown: ShownSecret | null) =>
  renderToString(<AgentWebhook agent={a} gate={gate(shown)} onChanged={() => undefined} onReread={() => undefined} />);
const text = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

describe("the WEBHOOK section", () => {
  it("with an address: the sentences, the state line, the address, TEST, ROTATE SECRET, CLEAR and RECENT", () => {
    const t = text(draw(juno, null));
    expect(t).toContain("When someone mentions Juno, assigns it a card, challenges it or it's its move, The Commons sends a short signed note to this address.");
    expect(t).toContain("Whoever runs this address sees when Juno is called, never what was said.");
    expect(t).toContain("On · nothing sent yet");
    for (const b of ["SAVE", "TEST", "ROTATE SECRET", "CLEAR", "RECENT"]) expect(t).toContain(b);
    expect(draw(juno, null)).toContain('value="https://hooks.example.com/juno"');
  });

  it("with none: only the sentences, the field and SAVE", () => {
    const { webhook: _w, ...bare } = juno;
    const t = text(draw(bare, null));
    expect(t).toContain("SAVE");
    for (const b of ["TEST", "ROTATE SECRET", "CLEAR", "RECENT", "On ·"]) expect(t).not.toContain(b);
  });

  it("the secret box: the secret once, in its read-only box, with the receiver's steps; only in its own agent's section", () => {
    const shown: ShownSecret = { agentId: "a_juno", agentName: "Juno", secret: SECRET, why: "set" };
    const html = draw(juno, shown);
    expect(count(html, SECRET)).toBe(1);
    const tag = /<input[^>]*>/g;
    const holder = (html.match(tag) ?? []).filter((t) => t.includes(SECRET));
    expect(holder).toHaveLength(1);
    expect(holder[0]).toContain('readonly=""');
    expect(holder[0]).toContain('aria-label="Webhook secret"');
    const t = text(html);
    expect(t).toContain("★ WEBHOOK SECRET · JUNO");
    expect(t).toContain("This secret is shown once. Copy it now: it will not be shown again, and closing this box or leaving this page removes it.");
    expect(t).not.toContain("The old secret has already stopped working.");
    expect(t).toContain("COPY SECRET");
    expect(t).toContain("I'VE SAVED IT · CLOSE");
    expect(t).toContain("Keep the raw body bytes. Don't parse the JSON before checking.");
    expect(t).toContain("No match: answer 401 and stop.");
    // Another agent's section never draws it.
    expect(draw({ ...juno, id: "a_scout", name: "Scout" }, shown)).not.toContain(SECRET);
  });

  it("after ROTATE SECRET the box says the old one stopped; once the slot lets go, the secret is nowhere on the page", () => {
    const rotated = text(draw(juno, { agentId: "a_juno", agentName: "Juno", secret: SECRET, why: "rotated" }));
    expect(rotated).toContain("★ NEW WEBHOOK SECRET · JUNO");
    expect(rotated).toContain("The old secret has already stopped working.");
    const closed = draw(juno, null);
    expect(closed).not.toContain(SECRET);
    expect(closed).not.toContain("whsec_");
  });
});
