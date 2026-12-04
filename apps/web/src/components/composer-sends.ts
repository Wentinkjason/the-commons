// What: the composer's sends as plain functions (test crew run 3, bug 1, 2026-12-02). A message leaves the box the
// moment Enter is pressed, so whatever is typed while it is on its way stays in the box; sends go out one after another,
// in the order they were made; when one fails, it and every send queued behind it come back into the box, in front of
// what was typed since, with their @mention picks moved along with their text.
// Why: send() awaited the POST and then cleared the box unconditionally, wiping everything typed during the round trip,
// and a second Enter inside that window returned early on the "sending" guard and was lost without a word.
// How to tell it works: composer-sends.test.ts; e2e/room-page.mjs step 1 (a POST held 0, 600 and 1500 ms, real keys).
// What makes it stale: the composer's picks (mention-picks.ts Picked/Span) changing shape, or sends becoming parallel.
import type { MentionRef } from "@commons/shared";
import type { Picked } from "./mention-picks";

/** What sits in the box: its text and the @ picks whose spans are offsets into that text. */
export interface Draft { text: string; picked: Picked[] }

/** One send, taken out of the box: the text as typed (for a put-back), its picks, and what goes to the API. */
export interface Outgoing extends Draft {
  body: string;
  replyTo?: string;
  mentions?: MentionRef[];
  /** UPLOADS-SPEC F1f part 2: the READY pictures this message carries (file ids, tray order). */
  attachments?: string[];
}

/** Picks moved `by` characters (their text now starts `by` later). */
function shift(picked: Picked[], by: number): Picked[] {
  return picked.map((p) => ({ ...p, spans: p.spans.map((s) => ({ ...s, at: s.at + by })) }));
}

/** Two pick lists over one text: one entry per member, spans in order. */
function merge(a: Picked[], b: Picked[]): Picked[] {
  const out = a.map((p) => ({ ...p, spans: [...p.spans] }));
  for (const p of b) {
    const same = out.find((x) => x.type === p.type && x.id === p.id);
    if (same) same.spans = [...same.spans, ...p.spans].sort((x, y) => x.at - y.at);
    else out.push({ ...p, spans: [...p.spans] });
  }
  return out;
}

/**
 * Sends that never went out, put back in front of what is in the box now: each on its own line, in the order they
 * were made, the box's own text last. Not one character is dropped (a send's text is put back as it was typed, not
 * trimmed); every pick keeps pointing at its "@Name".
 */
export function putBack(unsent: readonly Draft[], box: Draft): Draft {
  const parts = [...unsent, ...(box.text ? [box] : [])];
  let text = "";
  let picked: Picked[] = [];
  for (const part of parts) {
    if (text) text += "\n";
    picked = merge(picked, shift(part.picked, text.length));
    text += part.text;
  }
  return { text, picked };
}

/**
 * The composer's queue: `push` a send and it goes out after every send before it. `onFailed` gets the sends that
 * failed or never went out (the failed one first) and the error; the queue is empty after it. A send whose
 * `run` resolves is done.
 */
export function sendQueue(run: (o: Outgoing) => Promise<void>, onFailed: (unsent: Outgoing[], error: unknown) => void, onProgress?: (pending: number) => void) {
  let waiting: Outgoing[] = [];
  let busy = false;

  async function drain() {
    if (busy) return;
    busy = true;
    while (waiting.length) {
      const next = waiting[0];
      try {
        await run(next);
        waiting = waiting.slice(1);
        onProgress?.(waiting.length);
      } catch (e) {
        const unsent = waiting;
        waiting = [];
        onFailed(unsent, e);
      }
    }
    busy = false;
  }

  return {
    push(o: Outgoing) {
      waiting = [...waiting, o];
      void drain();
    },
    /** Sends made and not yet answered (the one on its way included). */
    get pending(): number { return waiting.length; },
  };
}
