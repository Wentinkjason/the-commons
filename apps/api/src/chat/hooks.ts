// What: PHASE3-SPEC C0b's message hooks. postMessage runs every registered PostMessageHook at three points: `validate`
// (after the post's own checks, before a rate-limit slot is taken or anything is stored: throw an HttpError to refuse),
// `inTransaction` (inside the post's transaction, after the message row and its mentions, before its audit row: write
// rows that must commit or roll back with the message; throw to roll the whole post back) and `afterCommit` (after the
// message.created event: best-effort, a failure is swallowed and never fails the committed post). deleteMessage runs
// every DeleteMessageHook's `inTransaction` inside its transaction (throw to roll the delete back). Each hook gets a
// `bag`, one object per call shared by its own three phases (validate's findings for inTransaction).
// Why: D5a's refs (validate them, write message_refs and unit_mentions grants in the message's transaction; delete the
// grants with the message) and later lanes add files and register here, instead of editing postMessage.
// How to tell it works: core/seams.test.ts ("postMessage and deleteMessage hooks").
// What makes it stale: a hook needing to change the MessageView that message.created carries (add a phase for it here,
// with its test), or hooks registered per app rather than per process (today one registry, as one process runs).
import type { Actor, MessageView, PostMessageRequest } from "@commons/shared";
import type { Ctx, MemberRow, Tx } from "../core/common.js";
import type { messages } from "../db/schema.js";

type MessageRow = typeof messages.$inferSelect;

export interface PostHookCall {
  actor: Actor;
  roomId: string;
  member: MemberRow;
  /** The request as it came (ids canonicalised): a hook reads its own field (D5a: `refs`). */
  input: PostMessageRequest;
  /** One object per post, shared by this hook's phases. */
  bag: Record<string, unknown>;
}

export interface PostMessageHook {
  name: string;
  validate?(ctx: Ctx, call: PostHookCall): void | Promise<void>;
  inTransaction?(tx: Tx, ctx: Ctx, call: PostHookCall & { message: MessageRow }): Promise<void>;
  afterCommit?(ctx: Ctx, call: PostHookCall & { message: MessageRow; view: MessageView }): Promise<void>;
}

export interface DeleteMessageHook {
  name: string;
  inTransaction(tx: Tx, ctx: Ctx, call: { actor: Actor; message: MessageRow }): Promise<void>;
}

const postHooks: PostMessageHook[] = [];
const deleteHooks: DeleteMessageHook[] = [];

function register<H extends { name: string }>(list: H[], hook: H): () => void {
  if (list.some((h) => h.name === hook.name)) throw new Error(`message hook "${hook.name}" is registered already`);
  list.push(hook);
  return () => {
    const i = list.indexOf(hook);
    if (i >= 0) list.splice(i, 1);
  };
}

/** Register a post hook (in registration order); returns its unregister function. One hook a name. */
export const registerPostMessageHook = (hook: PostMessageHook) => register(postHooks, hook);
/** Register a delete hook; returns its unregister function. One hook a name. */
export const registerDeleteMessageHook = (hook: DeleteMessageHook) => register(deleteHooks, hook);

/** One post's run through the hooks: a bag per hook, kept across its phases. */
export function postHookRun(base: Omit<PostHookCall, "bag">) {
  const hooks = [...postHooks];
  const calls = hooks.map((h) => ({ hook: h, call: { ...base, bag: {} as Record<string, unknown> } }));
  return {
    async validate(ctx: Ctx) {
      for (const { hook, call } of calls) await hook.validate?.(ctx, call);
    },
    async inTransaction(tx: Tx, ctx: Ctx, message: MessageRow) {
      for (const { hook, call } of calls) await hook.inTransaction?.(tx, ctx, { ...call, message });
    },
    async afterCommit(ctx: Ctx, message: MessageRow, view: MessageView) {
      for (const { hook, call } of calls) {
        try {
          await hook.afterCommit?.(ctx, { ...call, message, view });
        } catch {
          /* best-effort, like a live event: the post has committed */
        }
      }
    },
  };
}

/** Every delete hook, inside deleteMessage's transaction. */
export async function runDeleteHooks(tx: Tx, ctx: Ctx, call: { actor: Actor; message: MessageRow }) {
  for (const hook of [...deleteHooks]) await hook.inTransaction(tx, ctx, call);
}
