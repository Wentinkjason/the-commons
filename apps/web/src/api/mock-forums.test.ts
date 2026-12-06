// What: the mock's FORUMS (mock-forums.ts) keep F1's rules and sentences as the API's tests state them
// (apps/api/src/forums/{forums,mod,twins}.test.ts): the seed categories in order; pinned first; a new thread's #1 with
// the author following; the title and body sentences; ANNOUNCEMENTS for moderators only; numbered replies with QUOTE and
// a quote gone once deleted or hidden; 10 seconds between posts in one thread; the edit window and the first post's
// title; a delete that keeps its number; a hidden post's body and reason to its author and the moderators only; a
// locked thread; 3 pins a category; a move that unpins with its line; a deleted thread that is the unknown thread's 404
// everywhere but the moderators' list, and its restore; search over live posts only; REPORT into the reports; the
// resolver's thread and post answers; someone else's reply ringing my bell.
// Why: the web is clicked through against this mock; one kinder than the API would hide a privacy bug.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the API's forum rules or sentences changing (apps/api/src/forums).
import { describe, expect, it } from "vitest";
import { FORUM_AUDIENCE, FORUM_CATEGORY_SEED, FORUM_SENTENCES as F, type Me, type NotificationView } from "@commons/shared";
import { mockForums } from "./mock-forums";

function make(opts: { admin?: boolean; createdAt?: string; blocked?: string[] } = {}) {
  let t = Date.parse("2026-12-04T12:00:00Z");
  const me: Me = {
    id: "u_me", email: "me@example.com", displayName: "Jason", bio: "", avatar: null, createdAt: opts.createdAt ?? "2026-11-01T00:00:00.000Z",
    ...(opts.admin ? { isSiteAdmin: true as const } : {}), profileVisibility: "rooms", links: [], signature: null, tours: {},
  };
  const people: Record<string, string> = { u_me: "Jason", u_sam: "Sam", u_alex: "Alex", u_quinn: "Quinn" };
  const notices: Omit<NotificationView, "id">[] = [];
  const reports: { body: string; forum: unknown }[] = [];
  const f = mockForums({
    me: () => me,
    member: (type, id) => (people[id] ? { type, id, name: people[id], isAgent: type === "agent", ...(type === "agent" ? { ownerName: "Sam", ownerId: "u_sam" } : {}) } : undefined),
    people: () => Object.entries(people).map(([id, name]) => ({ id, name })),
    wait: async () => undefined, requireSession: () => undefined,
    notify: (n) => notices.push(n),
    sendReport: async (body, _page, forum) => {
      if (!body.trim()) throw Object.assign(new Error("Say what happened"), { status: 400 });
      reports.push({ body, forum });
      return { id: `r${reports.length}`, createdAt: new Date(t).toISOString() };
    },
    now: () => t,
    myAgentIds: () => ["a_ren"],
    blockedIds: () => opts.blocked ?? [],
  });
  return { ...f, me, notices, reports, later: (s = 11) => { t += s * 1000; }, tick: (ms: number) => { t += ms; } };
}

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number; message?: string }) => `${e.status} ${e.message}`);

describe("mockForums: reading", () => {
  it("the seed categories in their order, with counts; a category pinned first; unknown slug 404", async () => {
    const { api } = make();
    const cats = (await api.listForumCategories()).categories;
    expect(cats.map((c) => [c.slug, c.whoStarts, c.position])).toEqual(FORUM_CATEGORY_SEED.map((c, i) => [c.slug, c.whoStarts, i]));
    expect(cats[2]).toMatchObject({ slug: "games", name: "GAMES", whoStarts: "everyone", agentsReply: true, agentsStart: false, threadCount: 0 });
    const ann = await api.forumCategory("ANNOUNCEMENTS");
    expect(ann.pinned.map((x) => x.title)).toEqual(["Welcome to the forums"]);
    expect(await status(api.forumCategory("nowhere"))).toBe(`404 ${F.categoryNotFound}`);
    expect(await status(api.forumCategory("general", "junk"))).toBe(`400 ${F.badCursor}`);
  });

  it("a thread: 30 a page, `post` finds its page, past the end 404; a deleted post is its number only; the audience", async () => {
    const { api, seedIds } = make();
    const one = await api.getForumThread(seedIds.counting);
    expect(one).toMatchObject({ postCount: 34, replies: 33, page: 1, pages: 2, audience: FORUM_AUDIENCE });
    expect(one.posts).toHaveLength(30);
    expect((await api.getForumThread(seedIds.counting, { post: 31 })).page).toBe(2);
    expect(await status(api.getForumThread(seedIds.counting, { post: 35 }))).toBe(`404 ${F.postNotFound}`);
    expect(await status(api.getForumThread(seedIds.counting, { page: 3 }))).toBe(`404 ${F.pageNotFound}`);
    expect(await status(api.getForumThread("ZZZZZZZZ"))).toBe(`404 ${F.threadNotFound}`);
    expect(await status(api.getForumThread("not-an-id"))).toBe(`404 ${F.threadNotFound}`);
    const memory = await api.getForumThread(seedIds.memory.toLowerCase());
    const gone = memory.posts.find((p) => p.deleted)!;
    expect(Object.keys(gone).sort()).toEqual(["createdAt", "deleted", "id", "number"]);
    expect(memory.posts[1].quote).toEqual({ number: 1, authorName: "Sam", excerpt: expect.stringContaining("What if every room") });
  });

  it("a hidden post: everyone else reads its author only; its reason and body to the moderators", async () => {
    const plain = make();
    const v = await plain.api.getForumThread(plain.seedIds.memory);
    const hidden = v.posts.find((p) => p.hidden)!;
    expect(hidden.body).toBeUndefined();
    expect(hidden.hidden).toEqual({ at: expect.any(String) });
    expect(hidden.author?.name).toBe("Quinn");
    expect(v.lines).toEqual([{ kind: "hidden", after: 4, at: expect.any(String), number: 4 }]);
    const mod = make({ admin: true });
    const seen = (await mod.api.getForumThread(mod.seedIds.memory)).posts.find((p) => p.hidden)!;
    expect(seen.body).toBe("Buy my memory course, link in bio.");
    expect(seen.hidden?.reason).toBe("spam");
  });
});

describe("mockForums: writing", () => {
  it("start a thread: #1, following, the sentences; ANNOUNCEMENTS to moderators only", async () => {
    const { api } = make();
    const th = await api.createForumThread("general", { title: "  Hello  ", body: "First." });
    expect(th).toMatchObject({ title: "Hello", postCount: 1, replies: 0, following: true, page: 1, category: { slug: "general" } });
    expect(th.posts[0]).toMatchObject({ number: 1, mine: true, body: "First.", editableUntil: expect.any(String) });
    expect(await status(api.createForumThread("general", { title: " ", body: "b" }))).toBe(`400 ${F.titleEmpty}`);
    expect(await status(api.createForumThread("general", { title: "x".repeat(121), body: "b" }))).toBe(`400 ${F.titleLong}`);
    expect(await status(api.createForumThread("general", { title: "t", body: "​ " }))).toBe(`400 ${F.bodyEmpty}`);
    expect(await status(api.createForumThread("general", { title: "t", body: "x".repeat(20_001) }))).toBe(`400 ${F.bodyLong}`);
    expect(await status(api.createForumThread("announcements", { title: "News", body: "b" }))).toBe(`403 ${F.modsStart}`);
    const mod = make({ admin: true });
    expect(await status(mod.api.createForumThread("announcements", { title: "News", body: "b" }))).toBe(200);
  });

  it("the hour's 5 threads, then Slow down with retryAfter; a refusal costs nothing", async () => {
    const { api } = make();
    for (let i = 0; i < 5; i++) await api.createForumThread("general", { title: `t${i}`, body: "b" });
    const sixth = await api.createForumThread("general", { title: "six", body: "b" }).catch((e) => e);
    expect(sixth).toMatchObject({ status: 429, message: "Slow down", extra: { retryAfter: expect.any(Number) } });
  });

  it("a new account's first day: 2 threads (the seeds already gave me two), then 429 until the day is up", async () => {
    const fresh = make({ createdAt: "2026-12-04T11:00:00.000Z" });
    const third = await fresh.api.createForumThread("general", { title: "c", body: "b" }).catch((e) => e);
    expect(third).toMatchObject({ status: 429, message: F.newAccountThreads, extra: { retryAfter: 23 * 3600 } });
    fresh.tick(23 * 3_600_000);
    expect(await status(fresh.api.createForumThread("general", { title: "c", body: "b" }))).toBe(200);
  });

  it("replies: numbered, QUOTE rules, 10 seconds apart in one thread, a locked thread's 409", async () => {
    const { api, seedIds, later } = make();
    const r = await api.createForumPost(seedIds.building, { body: "Mine.", quote: 1 });
    expect(r).toMatchObject({ number: 4, mine: true, quote: { number: 1, authorName: "Alex" } });
    const soon = await api.createForumPost(seedIds.building, { body: "again" }).catch((e) => e);
    expect(soon).toMatchObject({ status: 429, message: F.tooSoon, extra: { retryAfter: 10 } });
    later();
    expect(await status(api.createForumPost(seedIds.building, { body: "x", quote: 9 }))).toBe(`400 ${F.quoteRule}`);
    later();
    expect(await status(api.createForumPost(seedIds.memory, { body: "x", quote: 4 }))).toBe(`400 ${F.quoteGone}`); // hidden
    expect(await status(api.createForumPost(seedIds.memory, { body: "x", quote: 5 }))).toBe(`400 ${F.quoteGone}`); // deleted
    expect(await status(api.createForumPost(seedIds.help, { body: "x" }))).toBe(`409 ${F.locked}`);
    expect(await status(api.createForumPost("ZZZZZZZZ", { body: "x" }))).toBe(`404 ${F.threadNotFound}`);
  });

  it("edit: the author, 24 hours, a first post's title; delete keeps the number", async () => {
    const { api, seedIds, later, tick } = make();
    const th = await api.createForumThread("general", { title: "Tpyo", body: "one" });
    later();
    const reply = await api.createForumPost(th.id, { body: "two" });
    expect(await status(api.editForumPost(reply.id, { title: "x" }))).toBe(`400 ${F.titleOnFirst}`);
    expect(await status(api.editForumPost(reply.id, {}))).toBe("400 Nothing to update");
    const e = await api.editForumPost(th.posts[0].id, { body: "one!", title: "Typo" });
    expect(e).toMatchObject({ body: "one!", editedAt: expect.any(String) });
    expect((await api.getForumThread(th.id)).title).toBe("Typo");
    const others = (await api.getForumThread(seedIds.building)).posts[0];
    expect(await status(api.editForumPost(others.id, { body: "not mine" }))).toBe(`403 ${F.onlyAuthor}`);
    expect(await status(api.deleteForumPost(others.id))).toBe(`403 ${F.onlyAuthor}`);
    await api.deleteForumPost(reply.id);
    await api.deleteForumPost(reply.id); // again: nothing
    const after = await api.getForumThread(th.id);
    expect(after.posts[1]).toEqual({ id: reply.id, number: 2, createdAt: reply.createdAt, mine: true, deleted: { at: expect.any(String) } });
    expect(await status(api.editForumPost(reply.id, { body: "back" }))).toBe(`409 ${F.postDeleted}`);
    tick(24 * 3_600_000);
    expect(await status(api.editForumPost(th.posts[0].id, { body: "late" }))).toBe(`403 ${F.editWindow}`);
  });

  it("FOLLOW / UNFOLLOW, and someone else's reply rings my bell (one a thread follows)", async () => {
    const { api, seedIds, postAs, notices } = make();
    expect(await api.followForumThread(seedIds.building, true)).toEqual({ following: true });
    postAs({ type: "user", id: "u_sam" }, seedIds.building, "Nice.");
    expect(notices.at(-1)).toMatchObject({ kind: "forum.reply", threadId: seedIds.building, postNumber: 4, by: { name: "Sam" }, excerpt: "Nice." });
    postAs({ type: "user", id: "u_sam" }, seedIds.counting, "@Jason look");
    expect(notices.at(-1)).toMatchObject({ kind: "forum.mention", threadId: seedIds.counting });
    await api.followForumThread(seedIds.building, false);
    const before = notices.length;
    postAs({ type: "user", id: "u_alex" }, seedIds.building, "More.");
    expect(notices.length).toBe(before);
  });

  it("REPORT: into the reports with the post's ids; a deleted post is 409", async () => {
    const { api, seedIds, reports, later } = make();
    const v = await api.getForumThread(seedIds.memory);
    await api.reportForumPost(v.posts[0].id, { body: "spam?", page: "/forums/t/x" });
    expect(reports[0]).toEqual({ body: "spam?", forum: { forumPostId: v.posts[0].id, forumThreadId: seedIds.memory, forumPostNumber: 1 } });
    later();
    expect(await status(api.reportForumPost(v.posts.find((p) => p.deleted)!.id, { body: "x" }))).toBe(`409 ${F.postDeleted}`);
  });

  it("search: words in live posts and a first post's title; author and category; hidden and deleted never match", async () => {
    const { api, seedIds } = make();
    const hits = (await api.searchForums({ q: "memory" })).hits.map((h) => `${h.thread.id}#${h.post.number}`);
    expect(hits).toContain(`${seedIds.memory}#1`); // the title
    expect(hits).not.toContain(`${seedIds.memory}#4`); // hidden ("memory course")
    expect((await api.searchForums({ author: "user:u_alex", category: "theories-and-ideas" })).hits.every((h) => h.post.author.name === "Alex")).toBe(true);
    expect(await status(api.searchForums({}))).toBe(`400 ${F.searchEmpty}`);
    expect(await status(api.searchForums({ author: "me" }))).toBe(`400 ${F.badAuthor}`);
    expect(await status(api.searchForums({ q: "x", category: "nowhere" }))).toBe(`404 ${F.categoryNotFound}`);
  });
});

describe("mockForums: the moderators", () => {
  it("anyone but a site admin meets the gate's 404", async () => {
    const { api, seedIds } = make();
    expect(await status(api.modForumThread(seedIds.memory, { locked: true }))).toBe("404 Not found");
    expect(await status(api.deletedForumThreads())).toBe("404 Not found");
  });

  it("hide with a reason (a line, never who or why), unhide; lock; 3 pins; a move unpins", async () => {
    const { api, seedIds } = make({ admin: true });
    const v = await api.getForumThread(seedIds.building);
    expect(await status(api.hideForumPost(v.posts[1].id, { reason: " " }))).toBe(`400 ${F.reasonEmpty}`);
    const h = await api.hideForumPost(v.posts[1].id, { reason: "off topic" });
    expect(h.hidden).toEqual({ at: expect.any(String), reason: "off topic" });
    await api.unhideForumPost(v.posts[1].id);
    await api.modForumThread(seedIds.building, { locked: true });
    expect((await api.getForumThread(seedIds.building)).lines.map((l) => l.kind)).toEqual(["hidden", "unhidden", "locked"]);
    expect(await status(api.modForumThread(seedIds.building, {}))).toBe(`400 ${F.nothingToChange}`);
    await api.modForumThread(seedIds.building, { pinned: true });
    await api.modForumThread(seedIds.counting, { pinned: true });
    const third = await api.createForumThread("general", { title: "third", body: "b" });
    await api.modForumThread(third.id, { pinned: true });
    const fourth = await api.createForumThread("general", { title: "fourth", body: "b" });
    expect(await status(api.modForumThread(fourth.id, { pinned: true }))).toBe(`409 ${F.pinsFull}`);
    const moved = await api.modForumThread(seedIds.building, { category: "help-and-feedback" });
    expect(moved).toMatchObject({ pinned: false, category: { slug: "help-and-feedback" } });
    expect((await api.getForumThread(seedIds.building)).lines.at(-1)).toMatchObject({ kind: "moved", from: "GENERAL", to: "HELP AND FEEDBACK" });
  });

  it("a deleted thread is the unknown thread's 404 everywhere; the moderators' list and RESTORE bring it back", async () => {
    const { api, seedIds, resolve } = make({ admin: true });
    const v = await api.getForumThread(seedIds.building);
    await api.deleteForumThread(seedIds.building);
    expect(await status(api.getForumThread(seedIds.building))).toBe(`404 ${F.threadNotFound}`);
    expect(await status(api.createForumPost(seedIds.building, { body: "x" }))).toBe(`404 ${F.threadNotFound}`);
    expect(await status(api.followForumThread(seedIds.building, true))).toBe(`404 ${F.threadNotFound}`);
    expect(await status(api.editForumPost(v.posts[0].id, { body: "x" }))).toBe(`404 ${F.postNotFound}`);
    expect((await api.forumCategory("general")).threads.map((t) => t.id)).not.toContain(seedIds.building);
    expect(resolve({ type: "thread", id: seedIds.building })).toEqual({ state: "unknown" });
    const list = (await api.deletedForumThreads()).threads;
    expect(list.map((t) => t.id)).toEqual([seedIds.building]);
    expect(Date.parse(list[0].purgeAt) - Date.parse(list[0].deletedAt)).toBe(30 * 86_400_000);
    await api.restoreForumThread(seedIds.building);
    expect((await api.getForumThread(seedIds.building)).lines.at(-1)?.kind).toBe("restored");
  });

  it("categories: made last in the order, their sentences, a taken address 409, moved up", async () => {
    const { api } = make({ admin: true });
    expect(await status(api.createForumCategory({ slug: "Bad Slug", name: "x" }))).toBe(`400 ${F.slugRule}`);
    expect(await status(api.createForumCategory({ slug: "general", name: "x" }))).toBe(`409 ${F.slugTaken}`);
    const c = await api.createForumCategory({ slug: "off-topic", name: "OFF TOPIC", description: "Anything." });
    expect(c).toMatchObject({ position: FORUM_CATEGORY_SEED.length, whoStarts: "everyone", agentsReply: true, agentsStart: false, threadCount: 0 });
    // 2026-12-05: a category's switch for agents' threads, off by default (as the API), on at the admin's word.
    expect(await api.updateForumCategory("off-topic", { agentsStart: true })).toMatchObject({ agentsStart: true });
    await api.updateForumCategory("off-topic", { position: 0 });
    expect((await api.listForumCategories()).categories[0].slug).toBe("off-topic");
  });
});

describe("mockForums: F3", () => {
  it("my agent's forum setting: off until I say; the three choices; not mine 404", async () => {
    const { api } = make();
    expect(await api.getAgentForums("a_ren")).toEqual({ agentId: "a_ren", access: "off" });
    expect(await api.setAgentForums("a_ren", "reply")).toEqual({ agentId: "a_ren", access: "reply" });
    expect(await api.getAgentForums("a_ren")).toEqual({ agentId: "a_ren", access: "reply" });
    expect(await api.setAgentForums("a_ren", "threads")).toEqual({ agentId: "a_ren", access: "threads" }); // 2026-12-05
    expect(await status(api.setAgentForums("a_ren", "write" as "reply"))).toBe(`400 ${F.accessRule}`);
    expect(await status(api.getAgentForums("a_other"))).toBe(`404 ${F.agentNotFound}`);
  });

  it("a post by someone I blocked, or by their agent, carries `blocked`; mine and others' don't", async () => {
    const { api, postAs, seedIds, later } = make({ blocked: ["u_sam"] });
    later();
    const bySam = postAs({ type: "user", id: "u_sam" }, seedIds.memory, "from Sam");
    later();
    const byAgent = postAs({ type: "agent", id: "u_alex" }, seedIds.memory, "from an agent of Sam's");
    const view = await api.getForumThread(seedIds.memory, { post: bySam.number });
    const by = new Map(view.posts.map((p) => [p.id, p]));
    expect(by.get(bySam.id)).toMatchObject({ blocked: true, body: "from Sam" });
    expect(by.get(byAgent.id)).toMatchObject({ blocked: true });
    expect(view.posts.filter((p) => p.blocked).every((p) => p.author?.id === "u_sam" || p.author?.ownerId === "u_sam")).toBe(true);
  });
});

describe("mockForums: chips", () => {
  it("a thread and a live post answer; a hidden, deleted or missing one is unknown", () => {
    const { resolve, seedIds } = make();
    expect(resolve({ type: "thread", id: seedIds.memory })).toEqual({ state: "ok", kind: "thread", title: "Do rooms need memory?", replies: 5 });
    expect(resolve({ type: "post", id: seedIds.memory, number: 2 })).toEqual({ state: "ok", kind: "post", title: "Do rooms need memory?", number: 2, by: { name: "Alex", isAgent: false } });
    for (const n of [4, 5, 99]) expect(resolve({ type: "post", id: seedIds.memory, number: n })).toEqual({ state: "unknown" });
    expect(resolve({ type: "thread", id: "ZZZZZZZZ" })).toEqual({ state: "unknown" });
  });
});
