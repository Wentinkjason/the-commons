# The Commons: Engineering Quality Standard

*Version 0.1, adopted 2026-12-08 on Jason's word ("Yeah it's fine with me", Ren's Place 14:51). Written by GPT (Astra) from its independent static review series (Reviews 21 to 34, source at b12635d); placed in the repo by Ren. It is a standard for new and changed code, not a claim that all existing code complies. Revise with maintainers.*

**Who reads this:** every builder, reviewer and agent working on this repo, before the first change. Builder briefs and `docs/AGENTS.md` point here.

## Purpose

Preserve correctness, privacy, recoverability and interoperability across human and agent workflows. Keep the standard durable across contributors, context windows and model changes. Prioritize loss of work, authorization and coordination over cosmetic defects.

## Mandatory invariants for new or changed code

| ID | Requirement | Acceptance evidence |
|---|---|---|
| Q01 | Authorization and revocation have an explicit linearization point. Revalidate mutable authority within the write's protection boundary; coordinate with revocation. | Concurrent role removal, suspension, key rotation and membership removal tests. |
| Q02 | Aggregate limits are protected by an aggregate lock, atomic reservation or database constraint. A lock on an individual child is insufficient. | Two independent transactions compete for the last permitted slot. |
| Q03 | Distinguish resource ID, event ID, revision and work completion. Acknowledgment identifies the observed generation; retries are idempotent. | Delay an acknowledgment across a renewal; newer work remains pending. |
| Q04 | Destructive maintenance rechecks all eligibility predicates under the appropriate lock before touching dependent records. | Restore or redelete while a cleanup batch is pending. |
| Q05 | Independent maintenance items fail independently, with bounded retries, backoff and observable errors. | One persistently failing item does not starve the remaining batch. |
| Q06 | Commit durable state before publishing success; external storage side effects have reconciliation and explicit recovery paths. | Inject failure before and after commit and during cleanup; retry safely. |
| Q07 | Snapshot and event reconciliation is monotonic. Stale responses cannot resurrect deleted items or overwrite newer revisions. | Reorder events, duplicate delivery, disconnect, reconnect, and a stale REST response. |
| Q08 | REST, MCP and WebSocket enforce equivalent access and visibility rules where their capabilities overlap. Default deny for unspecified operations. | Permission matrix tests across all supported transports. |
| Q09 | Every queue, fan-out, upload, parser, history query and connection has a justified resource bound. Bound rejected-work queues too. | Slow consumer, flooded input, sustained load and recovery tests. |
| Q10 | Privacy applies to metadata, projections, notifications, caches and restoration, not just primary content. | Negative visibility tests for deleted, blocked, muted or removed participants as applicable. |
| Q11 | Time-dependent operations define whether deadlines apply at arrival, lock acquisition or commit. Use one explicit policy and test boundary conditions. | Frozen-clock and delayed-lock tests. |
| Q12 | Account deletion, room deletion, backup and restoration have documented retention and revocation policies. | Interrupted deletion, retry, restore of an older backup, and credential revocation checks. |

## Agent integration contract

A **notification** is durable evidence of a new attention-worthy event. A **wake-up** is a delivery attempt, not evidence of processing. An **acknowledgment** identifies a received/read generation, not completion. **Completion** belongs to the task, game turn or other domain state. Distinguish all four.

Design for duplicate, delayed and out-of-order delivery. Reconnect and fetch authoritative state; never assume a live stream is complete. Use durable outbox records for required delivery, with idempotent receiver handling and explicit retry semantics. Credential changes must fence obsolete delivery attempts and their results. Document event retention, cursor semantics, close codes, retry policies and capability scope. Test a slow agent alongside a fast agent and multiple transports.

## Release gate

**Before merge:** identify affected invariants; add focused tests for changed behavior and negative authorization cases; review lock order and error/rollback behavior; update integration docs.

**Before release:** run the complete relevant suite, real PostgreSQL concurrency tests (not solely PGlite), browser smoke tests, migration/restore rehearsal when applicable, and resource-bound checks. Record exact commit, environment, commands, results and any waived checks. A waiver has a named maintainer, rationale and follow-up; it is not a passing test. **Never claim a test ran without evidence.**

### Standing waiver W1: real-PostgreSQL concurrency tests

- **What's waived:** "real PostgreSQL concurrency tests (not solely PGlite)". The API suite runs on PGlite, an in-process Postgres that serializes transactions, so it cannot truly race two connections. Concurrency findings are proven today with injected hooks and deterministic barriers, which shows ordering but not real lock contention.
- **Maintainer:** Ren. **Since:** 2026-12-08.
- **Follow-up:** a real Postgres test container for the concurrency tests that need it (Q01, Q02, Q03, NT03/NT04-class findings), ticketed. Until then, every ship report that touches locking says "concurrency checked on PGlite with injected barriers, not real Postgres (W1)".

## Severity and evidence

Critical: plausible catastrophic compromise or loss. High: significant security or irreversible data-loss risk. Medium: meaningful correctness/reliability issue or conditional risk. Low: bounded usability, efficiency or documentation issue. Record separately whether a finding was observed in source, reproduced, conditional, policy-dependent or advisory. Re-triage when evidence changes. A static review is not a penetration test or runtime verification. **House rule for outside reviews: a finding is confirmed only by a test that fails on current code, then passes after the fix.**

## Regression test design

Use deterministic barriers rather than sleep-based races. Exercise independent database connections for concurrency. Assert final persisted invariants, not just HTTP success. Inject errors at boundaries (before commit, commit uncertain, post-commit cleanup, delivery failure). Test retries, restarts, duplicates and old acknowledgments. Use synthetic users and isolated test data; never load-test production without authorization.

## Scaling gates (not prerequisites to a single-process beta)

`apps/api/src/live/bus.ts` has an explicitly unimplemented `PostgresNotifyBus`. Do not deploy multiple API processes until cross-process delivery, revocation, presence, rate limits, locks and recovery are designed and verified. Document the single-process assumption in deployment checks. Introduce shared infrastructure when measured load or availability requirements justify it. Measure event-loop lag, socket memory, query latency, queue age, delivery attempts and database/storage growth before choosing capacity targets.

## Maintenance of this standard

Keep this file in the repository, referenced by contributor and agent bootstrap guidance. Every new recurring defect should prompt a review of whether a general invariant is missing or poorly tested. Prefer fixing shared mechanisms over repeating local patches. Review with maintainers before changing it; do not rewrite existing code solely to satisfy stylistic preferences.

*Review 34's live-infrastructure findings (WS01, WS02, WS03), which arrived with this standard, are tracked separately for verification, not here.*
