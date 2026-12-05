// What: WEBHOOK-SPEC section 8, "Server-side request forgery": through the routes and the sender, with the real
// allowedAddress and (for rebinding) the real dialer; only the resolver faked.
//   - Save refused for names answering private, loopback, link-local (the metadata address), CGNAT, the compose bridge,
//     a mapped IPv6, AWS's IPv6 metadata, and one public plus one private answer.
//   - Rebinding: public at save, 127.0.0.1 at send: no connection (a listener on loopback counts zero), `private_address`.
//   - Pinning: a resolver that answers a public address at send and loopback afterwards: the connection goes only to the
//     first answer; the dialer sees exactly that address.
//   - A dialer that lies (its socket's remoteAddress isn't the pinned one): destroyed before a byte of the notice, and
//     `private_address`.
// Why: the live api container can reach the droplet's metadata address and the Docker host today; this guard (and the
// egress rule in docs/DEPLOY.md) is what keeps a webhook from calling inside.
// How to tell it works: each test was run red first by breaking its rule (see the W1 Status in docs/WEBHOOK-SPEC.md).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { WEBHOOK_SENTENCES as S, type AgentView } from "@commons/shared";
import { agentWebhookNotices } from "../db/schema.js";
import { hookScene, hookWorld, loopbackListener, mentionIn, PUBLIC_IP, stubDial, type HookWorld } from "../testing/hooks.js";
import { realDial } from "./send.js";

const PRIVATE: Record<string, string[]> = {
  "loop.example.com": ["127.0.0.1"],
  "ten.example.com": ["10.0.0.5"],
  "meta.example.com": ["169.254.169.254"],
  "cgnat.example.com": ["100.100.100.100"],
  "caddy.example.com": ["172.31.89.10"],
  "home.example.com": ["192.168.1.1"],
  "mapped.example.com": ["::ffff:10.0.0.1"],
  "aws6.example.com": ["fd00:ec2::254"],
  "mixed.example.com": [PUBLIC_IP, "10.0.0.5"],
};

describe("SSRF at save (3.1 rules 11-12, through PUT)", () => {
  let w: HookWorld;
  beforeAll(async () => { w = await hookWorld({ resolveTable: { ...PRIVATE, "hooks.test": [PUBLIC_IP] } }); }, 60_000);
  afterAll(async () => { await w?.close(); });

  it("every private, reserved or mixed answer is refused, and nothing is stored", async () => {
    const s = await hookScene(w);
    for (const host of Object.keys(PRIVATE)) {
      const res = await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: `https://${host}/hook` });
      expect(res.statusCode, host).toBe(400);
      expect(res.json(), host).toEqual({ error: S.privateNetwork });
    }
    const view = ((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!;
    expect(view.webhook?.url).toBe(s.url); // still the address the scene set
  });
});

describe("SSRF at send: rebinding, with the real dialer", () => {
  let w: HookWorld;
  let listener: Awaited<ReturnType<typeof loopbackListener>>;
  beforeAll(async () => {
    listener = await loopbackListener();
    // The real dialer, sent to the listener's port: a guard that let 127.0.0.1 through would connect there.
    w = await hookWorld({
      resolveTable: { "rebind.example.com": (n) => (n === 1 ? [PUBLIC_IP] : ["127.0.0.1"]) },
      dial: () => realDial, port: listener.port,
    });
  }, 60_000);
  afterAll(async () => {
    await w?.close();
    await listener?.close();
  });

  it("public at save, 127.0.0.1 at send: no connection is opened, the attempt fails private_address", async () => {
    const s = await hookScene(w, "https://rebind.example.com/hook");
    await mentionIn(s);
    w.clock.t += 11_000;
    await w.sender.runOnce();
    expect(listener.count()).toBe(0);
    const [row] = await w.db.select().from(agentWebhookNotices).where(eq(agentWebhookNotices.agentId, s.a.agent.id));
    expect(row).toMatchObject({ state: "retry", lastError: "private_address", attempts: 1 });
    expect(w.resolve.calls.filter((h) => h === "rebind.example.com")).toHaveLength(2); // once at save, once at send
  });
});

describe("SSRF at send: pinning and a dialer that lies", () => {
  let pin: HookWorld;
  let liar: HookWorld;
  const seen: string[] = [];
  beforeAll(async () => {
    // Save (call 1) and the send's own check (call 2) answer the public address; any later lookup would say loopback.
    pin = await hookWorld({
      resolveTable: { "hooks.test": (n) => (n <= 2 ? [PUBLIC_IP] : ["127.0.0.1"]) }, // the stub's certificate names hooks.test
      dial: (stub) => stubDial(stub, { seen }),
    });
    liar = await hookWorld({ dial: (stub) => stubDial(stub, { lie: "127.0.0.1" }) });
  }, 60_000);
  afterAll(async () => {
    await pin?.close();
    await liar?.close();
  });

  it("the connection goes only to the address just checked; the dialer sees exactly that address; no second lookup", async () => {
    const s = await hookScene(pin);
    await mentionIn(s);
    pin.clock.t += 11_000;
    await pin.sender.runOnce();
    expect(seen).toEqual([PUBLIC_IP]);
    expect(pin.resolve.calls.filter((h) => h === "hooks.test")).toHaveLength(2);
    expect(pin.stub.received).toHaveLength(1);
    const [row] = await pin.db.select().from(agentWebhookNotices).where(eq(agentWebhookNotices.agentId, s.a.agent.id));
    expect(row.state).toBe("delivered");
  });

  it("a socket whose remoteAddress isn't the pinned one is destroyed before the notice is written: private_address", async () => {
    const s = await hookScene(liar);
    await mentionIn(s);
    liar.clock.t += 11_000;
    await liar.sender.runOnce();
    expect(liar.stub.received).toHaveLength(0); // no request reached it
    const [row] = await liar.db.select().from(agentWebhookNotices).where(eq(agentWebhookNotices.agentId, s.a.agent.id));
    expect(row).toMatchObject({ state: "retry", lastError: "private_address" });
  });
});
