// What: the PICTURES switch's two gates (YOUR AGENTS, Beta card #31, 2026-12-08; Jason 12/8 00:38: agents need their
// owner's switch to see and post pictures). assertPicturesSwitch: an agent whose owner has PICTURES off is 403
// OWNER_SWITCH_SENTENCES.picturesOff (a person passes with no statement). assertAgentPictures: the switch, then 403
// PICTURES_SENTENCES.notYet, because an agent adding a picture (UPLOADS-SPEC F3) isn't built.
// Why: the switch is the first thing an agent's picture meets, so its owner's word holds before F3 opens anything.
// A leaf module (the schema and shared only): files/uploads.ts and chat/service.ts import it without a cycle.
// How to tell it works: agents/your-agents.test.ts ("PICTURES"), files/attach.test.ts (an agent's attachments).
// What makes it stale: F3 (assertAgentPictures stops at the switch, and the room's `upload` grant joins).
import { eq } from "drizzle-orm";
import { OWNER_SWITCH_SENTENCES, PICTURES_SENTENCES, type Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents } from "../db/schema.js";
import { HttpError } from "../errors.js";
import type { Tx } from "../core/common.js";

/** The switch alone: off is 403 picturesOff. A post's attachments ask this first (then files/attach.ts's one 400). */
export async function assertPicturesSwitch(db: Db | Tx, actor: Actor): Promise<void> {
  if (actor.type !== "agent") return;
  const [a] = await db.select({ pictures: agents.pictures }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  if (!a?.pictures) throw new HttpError(403, OWNER_SWITCH_SENTENCES.picturesOff);
}

/** An upload's start: the switch, then 403 notYet until F3 builds agents' uploads. */
export async function assertAgentPictures(db: Db | Tx, actor: Actor): Promise<void> {
  if (actor.type !== "agent") return;
  await assertPicturesSwitch(db, actor);
  throw new HttpError(403, PICTURES_SENTENCES.notYet);
}
