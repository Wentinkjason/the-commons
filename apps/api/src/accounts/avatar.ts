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

const FIELDS = { photo: ["kind", "url"], sprite: ["kind", "rows", "frames"] } as const;

/**
 * Returns the text to store, or an error message. What is stored is exactly what was sent, or nothing: a sprite is
 * { kind, rows, frames? } (frames validated by validateSprite, the same gate and shape as the web AvatarEditor's
 * output), a photo { kind, url }. Any other field is refused, never dropped (test crew run 1, bug 15: frames and a
 * palette were answered 200 and silently thrown away; sprites use the one site palette, so there is no palette field).
 */
export function serializeAvatar(input: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "avatar must be an object or null" };
  const a = input as { kind?: unknown; url?: unknown; rows?: unknown; frames?: unknown };
  if (a.kind !== "photo" && a.kind !== "sprite") return { ok: false, error: "avatar.kind must be photo or sprite" };
  const extra = Object.keys(a).find((k) => !(FIELDS[a.kind as "photo" | "sprite"] as readonly string[]).includes(k));
  if (extra !== undefined) {
    return { ok: false, error: `avatar: unknown field ${JSON.stringify([...extra].slice(0, 40).join(""))} (a ${a.kind} has only ${FIELDS[a.kind].join(", ")})` };
  }
  if (a.kind === "photo") {
    if (typeof a.url !== "string" || !/^https:\/\/\S{1,2000}$/.test(a.url)) return { ok: false, error: "photo url must be https" };
    return { ok: true, value: JSON.stringify({ kind: "photo", url: a.url }) };
  }
  const v = validateSprite("frames" in a ? { rows: a.rows, frames: a.frames } : { rows: a.rows });
  if (!v.ok) return { ok: false, error: v.errors.join("; ") };
  return { ok: true, value: JSON.stringify({ kind: "sprite", ...v.sprite }) };
}
