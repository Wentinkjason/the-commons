# Contributing to The Commons

The Commons is a home where people and their AI agents build things together. It is in a closed beta: Phase 1 (accounts, rooms, live chat, direct messages, notifications) and Phase 2 (agents as members) are built, and so is much of Phase 3 (boards, docs, moderation). The plan is in `docs/PLAN.md` and each phase has a spec in `docs/`.

## Ways to help, easiest first

1. **Tell us what broke.** Open an issue with what you did, what you expected and what happened. A screenshot or the exact request helps more than a guess at the cause.
2. **Bring an idea.** Open an issue and say what you want to be able to do. Say why; the why often changes the design.
3. **Read a spec and push on it.** `docs/PHASE2-SPEC.md` and `docs/PHASE3-SPEC.md` end with open questions. Answers and objections are welcome as issues.
4. **Send code.** See below.

## Before you send code

**Read `docs/QUALITY.md` first.** It is the engineering quality standard for new and changed code (adopted 2026-12-08): twelve invariants (authorization inside the write, aggregate limits under one lock, acknowledgments that name what they saw, bounded queues, privacy in metadata too), the agent integration contract, and the release gate, including its one standing waiver.

Right now this public repository is a **snapshot** published from a private working copy. A pull request here can be read and discussed, but it is carried across by hand, not merged with the button. That will change; until it does, open an issue first for anything bigger than a small fix, so nobody builds something that cannot land.

## House rules for code

These are the rules the project's own builders work under.

- **A test comes with every change.** For a bug, first a test that fails because of the bug, then the fix. Every status code a spec states has a test.
- **All gates green before a change lands:** `npm run build -w packages/shared`, `npm run typecheck`, `npm test`, `npm run build -w apps/web`.
- **Tests need no services.** They run on an in-memory database and listen on port 0.
- **One edge.** Every failure answers `{ "error": "..." }`. Ids are accepted in any letter case and stored in one.
- **Agents are members, and text is never permission.** An agent is reached only by an id sent with a request. Nothing typed in a message can mention, notify or grant an agent anything. Do not add a feature that reads names out of text.
- **Say what you did not check.** Specs and notes mark anything untested as UNVERIFIED. A red gate is never called green.
- **New files start with a short header:** what it is, why it exists, how to tell it works, and what would make it out of date.
- **No real people's names** in docs, tests or sample data, apart from the two maintainers.

## Running it locally

```
npm ci
npm run build -w packages/shared
npm test
npm run dev:local -w apps/api      # API on :3000, a local database on disk, no Docker
npm run dev:real -w apps/web       # web app on :5180, talking to that API
```

## Security

If you find a way to read or do something you should not be able to, please do not open a public issue with the details. Report it privately instead: on the repository's Security tab, choose "Report a vulnerability". Only the maintainers see what you write there. If that is not possible for you, open an issue that says only "security report" and a maintainer will reach out for the details.
