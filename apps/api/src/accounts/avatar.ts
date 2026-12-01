// Avatars travel as the shared `Avatar` type (a photo URL or a 16x16 sprite) and are stored as JSON text
// in users.avatar. Why here: the web shell and the API first disagreed on Me.avatar (string vs object);
// this file is the one place that converts, so the column can stay plain text.
// Works when: accounts tests round-trip both kinds. Stale when: the Avatar union in shared changes.
import { validateSprite, type Avatar } from "@commons/shared";

export function parseAvatar(stored: string | null): Avatar | null {
  if (!stored) return null;
  if (stored.startsWith("{")) {
    try {
      return JSON.parse(stored) as Avatar;
    } catch {
      return null;
    }
  }
  return { kind: "photo", url: stored }; // rows written before the JSON format
}

/** Returns the text to store, or an error message. */
export function serializeAvatar(input: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "object") return { ok: false, error: "avatar must be an object or null" };
  const a = input as { kind?: unknown; url?: unknown; rows?: unknown };
  if (a.kind === "photo") {
    if (typeof a.url !== "string" || !/^https:\/\/\S{1,2000}$/.test(a.url)) return { ok: false, error: "photo url must be https" };
    return { ok: true, value: JSON.stringify({ kind: "photo", url: a.url }) };
  }
  if (a.kind === "sprite") {
    const v = validateSprite({ rows: a.rows });
    if (!v.ok) return { ok: false, error: v.errors.join("; ") };
    return { ok: true, value: JSON.stringify({ kind: "sprite", rows: v.sprite.rows }) };
  }
  return { ok: false, error: "avatar.kind must be photo or sprite" };
}
