// What: the check every Yjs update from an editor passes before the doc store applies it (PHASE3-SPEC D2, "The update
// check"). It decodes the update with Y.decodeUpdate and refuses: bytes that don't decode; a struct whose parent is a
// string other than `content` or is an ID (another root, a nested type's child); a struct with a parentSub (a map
// entry); content other than plain text (ContentString) or a deletion (ContentDeleted), so no embed, mark, map value,
// nested type, binary or JSON; text that can't be stored (NUL, a lone surrogate: core/text.ts unstorable); more than
// MAX_CLIENTS_PER_UPDATE client ids among its structs. GC and Skip structs pass. A struct with a null parent passes:
// after it is applied any struct still pending refuses the update (docs/store.ts applyUpdate checks pendingStructs and
// pendingDs), and every existing item lives under `content`, so an item placed by its origin lands there too.
// Why: a doc is one root Y.Text named `content`. An update is bytes from a browser; anything else in it would be stored
// for good (a CRDT update can't be taken back) and would reach every editor and the folded text.
// How to tell it works: docs/socket.test.ts "hostile updates" (random bytes, embed, mark, map entry, second root,
// nested type, parentSub, an ID parent, a gap, a missing origin, a delete-only update naming unseen structs, U+0000,
// five client ids: each refused with no row, and the next valid update accepted).
// What makes it stale: a new doc kind that is not one Y.Text (K1a's canvas keeps its own elements table, not this), a
// Yjs version past 13.6.33 (the struct classes and decodeUpdate's shape are read from it), the spec's client id number.
import * as Y from "yjs";
import { HttpError } from "../errors.js";
import { unstorable } from "../core/text.js";
import { BAD_UPDATE, DOC_ROOT } from "./store.js";

/** At most this many client ids among one update's structs (PHASE3-SPEC D2). */
export const MAX_CLIENTS_PER_UPDATE = 4;
export const TOO_MANY_CLIENTS = `One change may come from at most ${MAX_CLIENTS_PER_UPDATE} editors`;

/**
 * 400 unless `update` holds only plain text inserted under the doc's one root and deletions. Returns the client ids its
 * structs carry (its deletions name the clients whose text they delete, which are not counted: deleting a paragraph
 * that ten people wrote is one editor's change).
 */
export function checkUpdate(update: Uint8Array): { clients: number[] } {
  let decoded: { structs: Array<Y.Item | Y.GC | Y.Skip> };
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    throw new HttpError(400, BAD_UPDATE);
  }
  const clients = new Set<number>();
  for (const s of decoded.structs) {
    clients.add(s.id.client);
    if (s instanceof Y.GC || s instanceof Y.Skip) continue;
    if (!(s instanceof Y.Item)) throw new HttpError(400, BAD_UPDATE);
    const parent = s.parent as unknown;
    if (parent !== null && parent !== DOC_ROOT) throw new HttpError(400, BAD_UPDATE); // another root, or an ID (a nested type)
    if (s.parentSub !== null) throw new HttpError(400, BAD_UPDATE); // a map entry
    const c = s.content;
    if (c instanceof Y.ContentString) {
      const why = unstorable(c.str);
      if (why) throw new HttpError(400, why);
    } else if (!(c instanceof Y.ContentDeleted)) {
      throw new HttpError(400, BAD_UPDATE); // embed, mark, map value, nested type, binary, JSON, sub-doc
    }
  }
  if (clients.size > MAX_CLIENTS_PER_UPDATE) throw new HttpError(400, TOO_MANY_CLIENTS);
  return { clients: [...clients] };
}
