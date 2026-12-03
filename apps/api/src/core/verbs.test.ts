// What: PHASE3-SPEC C0b's verb matrix for core/access.ts assertCan: every role x every verb for people, and for agents
// every verb against its role (member, guest) and its room permissions (post, react, work, muted), junk included.
// Phase 2's verbs (post, edit, react, typing) keep their answers; the six Phase 3 verbs (work, comment, upvote, invite,
// bring_agent, moderate) are new here and called by no route yet (each later slice calls the one it needs).
// Why: "Still two enforcement points" (PHASE3-SPEC): every Phase 3 write asks assertCan; a wrong cell here is a hole in
// every slice that trusts it.
// How to tell it works: `npm test -w apps/api` (no database: assertCan reads none until M2b).
// What makes it stale: M2b (a muted PERSON fails every verb: its rows join this table), a new verb, a new role.
import { describe, expect, it } from "vitest";
import type { RoomRole } from "@commons/shared";
import type { Db } from "../db/index.js";
import {
  ALL_VERBS, DEFAULT_AGENT_PERMISSIONS, MUTED, agentPerms, assertCan, toPermissionsJson, type AssertCanMember, type Verb,
} from "./access.js";
import { HttpError } from "../errors.js";

const db = {} as Db; // assertCan reads nothing yet (M2b will)
const NOW = new Date(Date.UTC(2031, 0, 1));
const ROOM = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

async function can(member: AssertCanMember, verb: Verb): Promise<boolean | string> {
  try {
    await assertCan(db, member, verb, NOW);
    return true;
  } catch (e) {
    if (e instanceof HttpError && e.status === 403) return false;
    throw e;
  }
}

const person = (role?: RoomRole): AssertCanMember => ({ roomId: ROOM, memberType: "user", memberId: ID, permissions: {}, ...(role ? { role } : {}) });
const agent = (role: RoomRole | undefined, permissions: unknown): AssertCanMember =>
  ({ roomId: ROOM, memberType: "agent", memberId: ID, permissions: permissions as AssertCanMember["permissions"], ...(role ? { role } : {}) });

describe("assertCan: the verb matrix (PHASE3-SPEC C0b)", () => {
  it("knows exactly ten verbs", () => {
    expect([...ALL_VERBS].sort()).toEqual(
      ["bring_agent", "comment", "edit", "invite", "moderate", "post", "react", "typing", "upvote", "work"],
    );
  });

  it("people: roles x verbs", async () => {
    const expected: Record<RoomRole, Verb[]> = {
      owner: [...ALL_VERBS],
      mod: [...ALL_VERBS],
      member: ["post", "edit", "react", "typing", "work", "comment", "upvote", "invite", "bring_agent"],
      guest: ["post", "edit", "react", "typing", "comment"],
    };
    for (const role of Object.keys(expected) as RoomRole[]) {
      for (const verb of ALL_VERBS) {
        expect(await can(person(role), verb), `${role} ${verb}`).toBe(expected[role].includes(verb));
      }
    }
  });

  it("a person whose role isn't given reads as a guest (the narrowest)", async () => {
    for (const verb of ALL_VERBS) {
      expect(await can(person(), verb), verb).toBe(await can(person("guest"), verb));
    }
  });

  it("agents: member with every permission; invite, bring_agent and moderate are always false", async () => {
    const all = { post: true, react: true, work: true, scope: "full", muted: false };
    const yes: Verb[] = ["post", "edit", "react", "typing", "work", "comment", "upvote"];
    for (const verb of ALL_VERBS) expect(await can(agent("member", all), verb), verb).toBe(yes.includes(verb));
  });

  it("agents: work needs a role other than guest AND permissions.work; comment needs work and post; upvote needs react", async () => {
    const all = { post: true, react: true, work: true, scope: "full", muted: false };
    // A guest agent with work:true fails work (and so comment); Phase 2's verbs don't look at an agent's role.
    expect(await can(agent("guest", all), "work")).toBe(false);
    expect(await can(agent("guest", all), "comment")).toBe(false);
    expect(await can(agent("guest", all), "post")).toBe(true);
    expect(await can(agent("guest", all), "upvote")).toBe(true);
    // An agent whose role isn't given reads as a guest.
    expect(await can(agent(undefined, all), "work")).toBe(false);
    // work false: no work, no comment; post and react untouched.
    expect(await can(agent("member", { ...all, work: false }), "work")).toBe(false);
    expect(await can(agent("member", { ...all, work: false }), "comment")).toBe(false);
    expect(await can(agent("member", { ...all, work: false }), "post")).toBe(true);
    // post false: no comment (and Phase 2's post, edit, typing), work still fine.
    expect(await can(agent("member", { ...all, post: false }), "comment")).toBe(false);
    expect(await can(agent("member", { ...all, post: false }), "work")).toBe(true);
    for (const v of ["post", "edit", "typing"] as Verb[]) expect(await can(agent("member", { ...all, post: false }), v)).toBe(false);
    // react false: no react, no upvote.
    expect(await can(agent("member", { ...all, react: false }), "react")).toBe(false);
    expect(await can(agent("member", { ...all, react: false }), "upvote")).toBe(false);
    expect(await can(agent("member", { ...all, react: false }), "work")).toBe(true);
  });

  it("agents: a missing permission key is false, junk is false", async () => {
    const noWork = { post: true, react: true, scope: "full", muted: false }; // a Phase 2 row before the backfill
    expect(await can(agent("member", noWork), "work")).toBe(false);
    expect(await can(agent("member", noWork), "comment")).toBe(false);
    for (const junk of [{}, null, "work", [true], 7, { work: "true", post: 1, react: "yes" }]) {
      for (const verb of ALL_VERBS) expect(await can(agent("member", junk), verb), `${JSON.stringify(junk)} ${verb}`).toBe(false);
    }
  });

  it("a muted agent fails every verb, with Phase 2's words", async () => {
    const muted = { post: true, react: true, work: true, scope: "full", muted: true };
    for (const verb of ALL_VERBS) {
      await expect(assertCan(db, agent("member", muted), verb, NOW), verb).rejects.toMatchObject({ status: 403, message: MUTED });
    }
  });

  it("agentPerms reads work (only exactly true); the stored shape and the defaults carry it", () => {
    expect(agentPerms({ permissions: { work: true } }).work).toBe(true);
    expect(agentPerms({ permissions: { work: "true" } }).work).toBe(false);
    expect(agentPerms({ permissions: { post: true } }).work).toBe(false);
    expect(DEFAULT_AGENT_PERMISSIONS.work).toBe(true); // new agents get work beside post and react
    expect(toPermissionsJson({ post: true, react: false, work: true, scope: "mentions", muted: false }))
      .toEqual({ post: true, react: false, work: true, scope: "mentions", muted: false });
  });
});
