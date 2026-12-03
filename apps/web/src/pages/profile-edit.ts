// What: the profile editor's pure logic (PHASE1-SPEC "Profiles and signatures", 2026-12-02): the draft the /profile form
// holds, the patch it sends (only what changed), the link list's add / remove / move, the check before the request (the
// shared validator the API refuses with, so the words match), and how a page shows a link (label, real host, kind).
// Why: "edits send only what changed" and "the API's own sentences for every refusal, checked in the browser before the
// request": both are rules a test can hold without a browser.
// How to tell it works: profile-edit.test.ts; e2e/profiles.mjs drives the editor.
// What makes it stale: a new profile field (add it to Draft, draftOf and patchOf), or the shared validator changing.
import {
  DISPLAY_NAME_MAX, LINKS_MAX, linkHost, normalizeLinkUrl, normalizeSignature, validateLinks, type LinkKind, type Me, type MePatch, type ProfileLink,
  type ProfileVisibility,
} from "@commons/shared";

/** A link as the editor holds it: what was typed, and a key that survives reordering (React rows). */
export interface DraftLink { key: string; label: string; url: string; kind: LinkKind }
export interface Draft {
  displayName: string;
  bio: string;
  signature: string;
  profileVisibility: ProfileVisibility;
  links: DraftLink[];
}

let keySeq = 0;
const nextKey = () => `l${++keySeq}`;

export function draftOf(me: Me): Draft {
  return {
    displayName: me.displayName,
    bio: me.bio ?? "",
    signature: me.signature ?? "",
    profileVisibility: me.profileVisibility,
    links: me.links.map((l) => ({ key: nextKey(), ...l })),
  };
}

const linksOf = (d: Draft): ProfileLink[] => d.links.map(({ label, url, kind }) => ({ label: label.trim(), url: url.trim(), kind }));

/**
 * What to send: only the fields that differ from `me` (a name or bio compared trimmed, as the API stores them; links by
 * value and order; the signature by its stored form). Empty when nothing changed (the form then says so, sends nothing).
 */
export function patchOf(me: Me, d: Draft): MePatch {
  const patch: MePatch = {};
  if (d.displayName.trim() !== me.displayName) patch.displayName = d.displayName.trim();
  if (d.bio.trim() !== (me.bio ?? "")) patch.bio = d.bio.trim();
  if (d.profileVisibility !== me.profileVisibility) patch.profileVisibility = d.profileVisibility;
  const links = linksOf(d);
  if (JSON.stringify(links) !== JSON.stringify(me.links)) patch.links = links;
  const sig = normalizeSignature(d.signature);
  const sigNow = sig.ok ? sig.value : d.signature;
  if (sigNow !== me.signature) patch.signature = sig.ok ? sig.value : d.signature;
  return patch;
}

/**
 * The first problem the API would answer for this patch, in its words, or null. Links are checked against their
 * normalized form, so "https://Example.com" that the server stores as "https://example.com/" isn't a change.
 */
export function problemOf(patch: MePatch): string | null {
  if (patch.displayName !== undefined) {
    if (!patch.displayName) return "Your name can't be empty";
    if (patch.displayName.length > DISPLAY_NAME_MAX) return `Names max out at ${DISPLAY_NAME_MAX} characters`;
  }
  if (patch.links !== undefined) {
    const v = validateLinks(patch.links);
    if (!v.ok) return v.error;
  }
  if (patch.signature !== undefined) {
    const v = normalizeSignature(patch.signature);
    if (!v.ok) return v.error;
  }
  return null;
}

/**
 * The patch as it will be stored: links normalized (so an unchanged list typed in another case drops out), the
 * signature in its stored form. Call after problemOf said null.
 */
export function finalPatch(me: Me, patch: MePatch): MePatch {
  const out: MePatch = { ...patch };
  if (out.links !== undefined) {
    const v = validateLinks(out.links);
    if (v.ok) {
      if (JSON.stringify(v.value) === JSON.stringify(me.links)) delete out.links;
      else out.links = v.value;
    }
  }
  return out;
}

// ---------------------------------------------------------------- the link list

/**
 * A new row starts EMPTY (the placeholder shows "https://"). Repair 2026-12-02 (review "person-on-a-phone"): it used to
 * be prefilled with "https://", so a pasted address became "https://https://..." and was refused with a sentence about
 * dots; an untouched row was refused as unreadable.
 */
export function addLink(d: Draft, kind: LinkKind = "social"): Draft {
  if (d.links.length >= LINKS_MAX) return d;
  return { ...d, links: [...d.links, { key: nextKey(), label: "", url: "", kind }] };
}

/**
 * The address field's typing aid (the editor's, not the shared validator's): a scheme typed or pasted after another
 * one collapses to the last ("https://https://x.tv" is "https://x.tv"; "https://http://x.tv" is "http://x.tv", which
 * the validator then refuses in its own words). Anything else is left exactly as typed.
 */
export function collapseScheme(url: string): string {
  return url.replace(/^\s*(?:https?:\/\/)+(?=https?:\/\/)/i, "");
}

/**
 * Which field a "Link N: ..." refusal is about, so the editor can focus it and mark it aria-invalid: the label ("give
 * it a label", "labels ...", "Labels ...", "A label ..."), the kind, or else the address. Null for any other sentence.
 */
export function linkErrorTarget(error: string): { index: number; field: "label" | "kind" | "url" } | null {
  const m = /^Link (\d+): (.*)$/s.exec(error);
  if (!m) return null;
  const rest = m[2];
  const field = /^(give it a label|labels |Labels |A label )/.test(rest) ? "label" : /^kind /.test(rest) ? "kind" : "url";
  return { index: Number(m[1]) - 1, field };
}

/** What the polite status line says after a move, a remove or an add ("Link moved to 1 of 8"). */
export function linkListStatus(action: "moved" | "removed" | "added", position: number, total: number): string {
  if (action === "moved") return `Link moved to ${position + 1} of ${total}`;
  if (action === "removed") return `Link ${position + 1} removed, ${total} left`;
  return `Link ${position + 1} added`;
}
export function removeLink(d: Draft, key: string): Draft {
  return { ...d, links: d.links.filter((l) => l.key !== key) };
}
/** Move one place up (-1) or down (+1); at an end it stays. */
export function moveLink(d: Draft, key: string, by: -1 | 1): Draft {
  const i = d.links.findIndex((l) => l.key === key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= d.links.length) return d;
  const links = d.links.slice();
  [links[i], links[j]] = [links[j], links[i]];
  return { ...d, links };
}
export function editLink(d: Draft, key: string, change: Partial<Omit<DraftLink, "key">>): Draft {
  return { ...d, links: d.links.map((l) => (l.key === key ? { ...l, ...change } : l)) };
}

// ---------------------------------------------------------------- how a page shows a link

/** The rel every outside link carries: no opener, no referrer, no ranking credit, marked as user content. */
export const OUTSIDE_LINK_REL = "noopener noreferrer nofollow ugc";

/**
 * A link as drawn: its label, the real host in plain text (punycode never decoded), the LIVE STREAM label, and the href.
 * Repair 2026-12-02 (review "privacy-and-links", finding 6): the stored URL is checked again here with the shared
 * validator; one that fails (a "javascript:" a bad row could hold: React 18 doesn't block it) gets NO href, and the row
 * is drawn as plain text.
 */
export function linkShown(l: ProfileLink): { label: string; host: string; stream: boolean; href?: string } {
  const ok = normalizeLinkUrl(l.url);
  return { label: l.label, host: ok.ok ? linkHost(ok.value) : "", stream: l.kind === "stream", ...(ok.ok ? { href: ok.value } : {}) };
}

/** "Joined December 2026" from an ISO time (the page's one date). */
export function joinedLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `Joined ${d.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}`;
}
