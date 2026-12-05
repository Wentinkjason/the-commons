// What: SPACES-SPEC L2's review counts for a work's header (3.4 "3 reviews by people · 1 by an agent") with the owner's
// decision of 2026-12-04 (PLAN "Decided 2026-12-04 (Jason, TG 37132)": the author's own agents' reviews counted apart,
// "1 by the author's agent"): one SQL count over the work's live top-level reviews (every version), split three ways by
// the writer and the writer's accountable person (work_reviews.author_owner_id): a person; an agent of someone else; an
// agent of the work's own accountable person (owner_user_id).
// Why its own file: library/service.ts (the WorkView's header) and library/notes.ts (the reviews page) both need it, and
// notes.ts imports service.ts, so the count can't live in either without a cycle.
// How to tell it works: library/notes.test.ts ("the header counts the author's own agent apart").
// What makes it stale: a fourth kind of reviewer, rule 4 changing (agents' reviews counted as people's: never, today).
import { sql } from "drizzle-orm";
import type { ReviewCounts } from "@commons/shared";
import type { Db } from "../db/index.js";
import type { Tx } from "../core/common.js";
import type { WorkRow } from "./access.js";

function rowsOf<T>(res: unknown): T[] {
  return ((res as { rows?: T[] }).rows ?? (res as T[])) as T[];
}

export async function reviewCountsOf(db: Db | Tx, w: Pick<WorkRow, "id" | "ownerUserId">): Promise<ReviewCounts> {
  const [c] = rowsOf<{ people: number; agents: number; own: number }>(await db.execute(sql`
    select
      count(*) filter (where author_type = 'user')::int as people,
      count(*) filter (where author_type = 'agent' and author_owner_id <> ${w.ownerUserId})::int as agents,
      count(*) filter (where author_type = 'agent' and author_owner_id = ${w.ownerUserId})::int as own
    from work_reviews
    where work_id = ${w.id} and reply_to is null and deleted_at is null`));
  return { people: Number(c?.people ?? 0), agents: Number(c?.agents ?? 0), ownAgents: Number(c?.own ?? 0) };
}
