// What: WEBHOOK-SPEC section 8's sign.test.ts: section 2's test vector exactly; the illustrative verify() accepts it; one
// changed byte of body, id or timestamp fails; a second `v1,` entry beside a wrong one still passes. And the body: these
// four keys in this order, nothing else, under 512 bytes; the secret's and the event id's shapes.
import { describe, expect, it } from "vitest";
import { noticeBody, noticeHeaders, newEventId, newSecret, signature, stripeHeaders, stripeSignature, STRIPE_SIGNATURE_HEADER } from "./sign.js";
import { verifyNotice } from "../testing/hooks.js";

// The spec's text (2026-12-04) prints this secret with one "BwcH" group missing (46 characters, 29 bytes); its own words
// ("32 bytes of 0x07", "50 characters") and its expected signature are this one's. Found by this test; the spec's
// W1 Status says so.
const SECRET = "whsec_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=";
const SPEC_AS_PRINTED = "whsec_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=";
const ID = "evt_x8Jq2Lr0TzW5mC1vN9bA4g";
const TS = 1796418191;
const BODY =
  '{"type":"mention","timestamp":"2026-12-04T21:03:11.402Z","data":{"eventId":"evt_x8Jq2Lr0TzW5mC1vN9bA4g","agentId":"5b0e9f62-3c1d-4a8e-9b7f-2d6c0a1e4f83","kinds":["mention"],"count":1}}';
const WANT = "v1,mjqQBXZFjHs3xWwKo6KWPbVS06DzawUDUvf8+acakZE=";

describe("the notice's signature (WEBHOOK-SPEC 2)", () => {
  it("the spec's test vector, exactly: 32 bytes of 0x07, 184-byte body", () => {
    expect(Buffer.from(SECRET.slice(6), "base64")).toEqual(Buffer.alloc(32, 7));
    expect(SECRET).toHaveLength(50);
    expect(Buffer.byteLength(BODY)).toBe(184);
    expect(signature(SECRET, ID, TS, BODY)).toBe(WANT);
    expect(Buffer.from(SPEC_AS_PRINTED.slice(6), "base64")).toHaveLength(29); // the misprint, for the record
    expect(signature(SPEC_AS_PRINTED, ID, TS, BODY)).not.toBe(WANT);
    // The body the sender builds for that notice is byte for byte the spec's example.
    expect(noticeBody({
      type: "mention", timestamp: "2026-12-04T21:03:11.402Z", eventId: ID, agentId: "5b0e9f62-3c1d-4a8e-9b7f-2d6c0a1e4f83", kinds: ["mention"], count: 1,
    })).toBe(BODY);
  });

  it("the illustrative verify() accepts it; one changed byte of body, id or timestamp fails; a second entry beside a wrong one passes", () => {
    const now = TS + 10;
    const h = { "webhook-id": ID, "webhook-timestamp": String(TS), "webhook-signature": WANT };
    expect(verifyNotice(SECRET, h, BODY, now)).toBe(true);
    expect(verifyNotice(SECRET, h, BODY.replace('"count":1', '"count":2'), now)).toBe(false);
    expect(verifyNotice(SECRET, { ...h, "webhook-id": ID.slice(0, -1) + "h" }, BODY, now)).toBe(false);
    expect(verifyNotice(SECRET, { ...h, "webhook-timestamp": String(TS + 1) }, BODY, now)).toBe(false);
    expect(verifyNotice(SECRET, { ...h, "webhook-signature": `v1,${Buffer.alloc(32).toString("base64")} ${WANT}` }, BODY, now)).toBe(true);
    expect(verifyNotice(SECRET, { ...h, "webhook-signature": `v2,${WANT.slice(3)}` }, BODY, now)).toBe(false);
    expect(verifyNotice(SECRET, h, BODY, TS + 301)).toBe(false); // more than 5 minutes off
  });

  it("the headers: exactly the six, the signature over this attempt's timestamp", () => {
    const h = noticeHeaders(SECRET, ID, TS, BODY);
    expect(Object.keys(h).sort()).toEqual(["content-length", "content-type", "user-agent", "webhook-id", "webhook-signature", "webhook-timestamp"]);
    expect(h).toMatchObject({ "content-type": "application/json", "user-agent": "TheCommons-Webhook/1", "webhook-id": ID, "webhook-timestamp": String(TS), "webhook-signature": WANT, "content-length": "184" });
  });

  it("a body never carries any key but type, timestamp and data {eventId, agentId, kinds, count}; the largest fits in 512 bytes", () => {
    const body = noticeBody({
      type: "card.assigned", timestamp: new Date().toISOString(), eventId: newEventId(), agentId: "5b0e9f62-3c1d-4a8e-9b7f-2d6c0a1e4f83",
      kinds: ["card.assigned", "mention", "card.mention", "match.challenge", "match.turn", "table.turn"], count: 2_147_483_647,
    });
    const parsed = JSON.parse(body);
    expect(Object.keys(parsed)).toEqual(["type", "timestamp", "data"]);
    expect(Object.keys(parsed.data)).toEqual(["eventId", "agentId", "kinds", "count"]);
    expect(Buffer.byteLength(body)).toBeLessThan(512);
  });

  it("a secret is whsec_ + base64 of 32 bytes (50 characters); an event id is evt_ + 22 base64url", () => {
    const s = newSecret();
    expect(s).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(s).toHaveLength(50);
    expect(Buffer.from(s.slice(6), "base64")).toHaveLength(32);
    expect(newEventId()).toMatch(/^evt_[A-Za-z0-9_-]{22}$/);
    expect(newSecret()).not.toBe(s);
  });
});

// Ticket d-20261206-113454 (Grok walk, Sunny's door checks Stripe-style signatures): the `stripe` style's header,
// Commons-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">, keyed by the whole whsec_ string as
// UTF-8 bytes (what Stripe's own libraries do with their whsec_ secrets). The vector below was worked out with Python's
// hmac module, not this code.
describe("the Stripe-style signature (style `stripe`)", () => {
  const S2 = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw/BwQUiNgTPk=";
  it("a fixed t and body give the known hex, keyed by the whole whsec_ string", () => {
    expect(stripeSignature(S2, 1700000000, '{"type":"ping"}')).toBe("t=1700000000,v1=ea068ad26dba2bff5a77e16ea132410bddc92edcf1d9627c9360d16a29d2a21e");
    expect(STRIPE_SIGNATURE_HEADER).toBe("Commons-Signature");
  });
  it("one changed byte of body or time changes it; a non-whsec_ secret is refused", () => {
    const good = stripeSignature(S2, 1700000000, '{"type":"ping"}');
    expect(stripeSignature(S2, 1700000001, '{"type":"ping"}')).not.toBe(good);
    expect(stripeSignature(S2, 1700000000, '{"type":"pinG"}')).not.toBe(good);
    expect(() => stripeSignature("sk_live_x", 1, "{}")).toThrow();
  });
  it("its headers: the Stripe-style signature and the event id; the Standard Webhooks pair is off (one scheme per address)", () => {
    const h = stripeHeaders(S2, ID, 1700000000, '{"type":"ping"}');
    expect(h["commons-signature"]).toBe(stripeSignature(S2, 1700000000, '{"type":"ping"}'));
    expect(h["webhook-id"]).toBe(ID);
    expect(h).not.toHaveProperty("webhook-signature");
    expect(h).not.toHaveProperty("webhook-timestamp");
    expect(h["content-type"]).toBe("application/json");
    expect(h["content-length"]).toBe("15");
  });
});
