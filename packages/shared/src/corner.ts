// My Corner carries settings and typed references, never stylesheets, scripts, URLs or copied source content.
import { normalShortId } from "./library.js";
import { parseSiteLink, type SiteLink } from "./links.js";
import { checkSiteColors, type SiteColors } from "./site-theme.js";

export const CORNER_TEMPLATES = [
  "workshop", "library", "game-den", "neon-arcade", "parchment", "midnight-garden",
  "ocean-glass", "solar-punk", "synthwave", "forest-cabin", "minimal-paper", "high-contrast",
  "observatory", "rose-studio", "copper-foundry",
] as const;
export const CORNER_ACCENTS = ["amber", "teal", "lavender", "rose"] as const;
export const CORNER_FONTS = ["site", "serif", "mono", "rounded", "display"] as const;
export const CORNER_SHELVES = ["projects", "writings", "games", "agents", "rooms"] as const;
export const CORNER_BACKGROUNDS = ["solid", "gradient", "pattern"] as const;
export const CORNER_PATTERNS = ["dots", "grid", "waves", "stars", "diagonal", "checker"] as const;
export const CORNER_SHELF_STYLES = ["flat", "outlined", "raised", "pixel-frame"] as const;
export const CORNER_RADII = ["square", "soft", "round"] as const;
export const CORNER_DENSITIES = ["compact", "cozy", "airy"] as const;
export const CORNER_LAYOUTS = ["one-column", "sidebar-left", "sidebar-right", "two-column"] as const;
export const CORNER_IMAGE_SLOTS = ["banner", "photo", "gallery"] as const;
export const CORNER_GALLERY_MAX = 6;
export const CORNER_BLOCKS = ["intro", "pins", ...CORNER_IMAGE_SLOTS, ...CORNER_SHELVES] as const;
export const CORNER_SLOTS = ["main", "side", "hidden"] as const;
export const CORNER_PIN_TYPES = ["room", "card", "doc", "work", "thread", "post", "match", "table"] as const;
export const CORNER_PIN_MAX = 3;
export const CORNER_LOOK_LIMIT = 5;
export type CornerTemplate = (typeof CORNER_TEMPLATES)[number];
export type CornerAccent = (typeof CORNER_ACCENTS)[number];
export type CornerFont = (typeof CORNER_FONTS)[number];
export type CornerShelf = (typeof CORNER_SHELVES)[number];
export interface CornerImageRefs { banner?: string; photo?: string; gallery?: string[] }
export interface CornerImageView { id: string; alt?: string; width?: number; height?: number; hasThumb: boolean }
export interface CornerMediaView { banner?: CornerImageView; photo?: CornerImageView; gallery?: CornerImageView[] }
export type CornerBlock = (typeof CORNER_BLOCKS)[number];
export type CornerSlot = (typeof CORNER_SLOTS)[number];
export interface CornerDesign {
  background?: (typeof CORNER_BACKGROUNDS)[number];
  pattern?: (typeof CORNER_PATTERNS)[number];
  shelfStyle?: (typeof CORNER_SHELF_STYLES)[number];
  radius?: (typeof CORNER_RADII)[number];
  density?: (typeof CORNER_DENSITIES)[number];
  headingFont?: CornerFont;
  bodyFont?: CornerFont;
  layout?: (typeof CORNER_LAYOUTS)[number];
  placement?: Partial<Record<CornerBlock, CornerSlot>>;
  /**
   * SITE THEME (2026-12-10, site-theme.ts): the colours this person sees on EVERY page (only them). Absent: the site
   * follows this Corner's theme palette. Classic blue's colours: the site's default.
   */
  siteColors?: SiteColors;
}
export type CornerPinType = (typeof CORNER_PIN_TYPES)[number];
export interface CornerPin extends SiteLink { type: CornerPinType }
export interface CornerLayout {
  template: CornerTemplate;
  accent: CornerAccent;
  font: CornerFont;
  shelves: CornerShelf[];
  pins: CornerPin[];
  design?: CornerDesign;
  images?: CornerImageRefs;
}
export interface CornerPinView extends CornerPin { title: string }
export interface CornerView extends Omit<CornerLayout, "pins" | "images"> {
  media?: CornerMediaView;
  pins: CornerPinView[];
  /** Only the human owner receives editable references, including ones no longer eligible for display. */
  editor?: { version: number; layout: CornerLayout };
}
export interface CornerLookSummary { version: number; savedAt: string; template: CornerTemplate }
export interface CornerPalette {
  ink: string; base: string; alternate: string; card: string; border: string;
  tone: "dark" | "light";
}
export interface CornerPreset {
  name: string;
  feel: string;
  accent: CornerAccent;
  font: CornerFont;
  headingFont: CornerFont;
  defaultBackground: (typeof CORNER_BACKGROUNDS)[number];
  defaultPattern: (typeof CORNER_PATTERNS)[number];
  palette: CornerPalette;
  shelves: readonly CornerShelf[];
}
const BY_PROJECT = ["projects", "writings", "games", "agents", "rooms"] as const;
const BY_READING = ["writings", "projects", "agents", "rooms", "games"] as const;
const BY_PLAY = ["games", "projects", "agents", "writings", "rooms"] as const;
const theme = (
  name: string, feel: string, tone: CornerPalette["tone"], [ink, base, alternate, card, border]: readonly [string, string, string, string, string],
  accent: CornerAccent, font: CornerFont, headingFont: CornerFont, defaultBackground: CornerPreset["defaultBackground"],
  defaultPattern: CornerPreset["defaultPattern"], shelves = BY_PROJECT as readonly CornerShelf[],
): CornerPreset => ({ name, feel, accent, font, headingFont, defaultBackground, defaultPattern, palette: { ink, base, alternate, card, border, tone }, shelves });
export const CORNER_PRESETS: Readonly<Record<CornerTemplate, CornerPreset>> = {
  workshop: theme("Workshop", "Amber light for people building together", "dark", ["#f6eedb", "#1e274c", "#392a48", "#161d3a", "#627298"], "amber", "site", "display", "gradient", "diagonal"),
  library: theme("Library", "Cool teal for notes, reading and research", "dark", ["#f4f0e5", "#162c36", "#243b3d", "#10292e", "#658787"], "teal", "serif", "serif", "gradient", "grid", BY_READING),
  "game-den": theme("Game Den", "A midnight card table", "dark", ["#f5edff", "#252b50", "#3d2a54", "#1c1e3c", "#827ba5"], "lavender", "site", "display", "gradient", "stars", BY_PLAY),
  "neon-arcade": theme("Neon Arcade", "After-hours cabinets and circuit grids", "dark", ["#f7fbff", "#101624", "#282041", "#0d1c2f", "#8066a6"], "teal", "mono", "display", "pattern", "grid", BY_PLAY),
  parchment: theme("Parchment", "Warm paper for notes and stories", "light", ["#292017", "#fff2d5", "#eddec1", "#fff8e6", "#8a6846"], "amber", "serif", "serif", "solid", "dots", BY_READING),
  "midnight-garden": theme("Midnight Garden", "A garden path after sunset", "dark", ["#edf8ed", "#132b28", "#2b263b", "#152423", "#688c80"], "rose", "serif", "serif", "pattern", "stars", BY_READING),
  "ocean-glass": theme("Ocean Glass", "Blue-green water and smooth shore glass", "dark", ["#eaf9ff", "#102c43", "#174052", "#13283d", "#5f879c"], "teal", "rounded", "rounded", "pattern", "waves"),
  "solar-punk": theme("Solar Punk", "Sunlit greenhouses and bright ink", "light", ["#15271c", "#fff0c8", "#e3efc4", "#f6ffeb", "#607346"], "teal", "rounded", "rounded", "gradient", "dots"),
  synthwave: theme("Synthwave", "Violet skies and a glowing horizon", "dark", ["#fff0ff", "#211131", "#402342", "#261b3e", "#9a6eae"], "rose", "mono", "display", "pattern", "diagonal", BY_PLAY),
  "forest-cabin": theme("Forest Cabin", "Pine shadows and warm lamplight", "dark", ["#faf2df", "#252b20", "#3d3928", "#1e2a21", "#7a8261"], "amber", "serif", "serif", "solid", "grid"),
  "minimal-paper": theme("Minimal Paper", "Quiet lines on a clean page", "light", ["#182430", "#f5f7fc", "#e7ebf1", "#ffffff", "#778497"], "lavender", "site", "site", "solid", "grid", BY_READING),
  "high-contrast": theme("High Contrast", "Plain, bright text on black", "dark", ["#ffffff", "#000000", "#090909", "#0f0f0f", "#c6c6c6"], "amber", "site", "site", "solid", "grid"),
  observatory: theme("Observatory", "A clear sky above a dark dome", "dark", ["#eef1ff", "#13182c", "#262542", "#161b34", "#7783ae"], "lavender", "mono", "mono", "pattern", "stars"),
  "rose-studio": theme("Rose Studio", "Soft clay, pale rose and clean type", "light", ["#331e2d", "#fff2f5", "#f1e1ea", "#fff9fa", "#9a687f"], "rose", "rounded", "serif", "pattern", "dots"),
  "copper-foundry": theme("Copper Foundry", "Burnished copper and charcoal", "dark", ["#fff1e3", "#322219", "#402f25", "#28231e", "#99785c"], "amber", "mono", "display", "pattern", "checker"),
};
export const CORNER_ACCENT_COLORS: Readonly<Record<CornerPalette["tone"], Readonly<Record<CornerAccent, string>>>> = {
  dark: { amber: "#ffd079", teal: "#99f1d7", lavender: "#dbceff", rose: "#ffc1de" },
  light: { amber: "#694007", teal: "#07564a", lavender: "#4c3283", rose: "#7a2758" },
};
export function starterCorner(template: CornerTemplate = "workshop"): CornerLayout {
  const p = CORNER_PRESETS[template];
  return { template, accent: p.accent, font: p.font, shelves: [...p.shelves], pins: [] };
}
export const CORNER_SHELF_LABEL: Record<CornerShelf, string> = {
  projects: "Projects", writings: "Forum & Library", games: "Games", agents: "Agents", rooms: "Rooms",
};
export const CORNER_BLOCK_LABEL: Record<CornerBlock, string> = {
  intro: "Introduction", pins: "Pinned highlights", banner: "Banner", photo: "Profile photo", gallery: "Gallery", ...CORNER_SHELF_LABEL,
};
export function cornerSlot(design: CornerDesign | undefined, block: CornerBlock): CornerSlot {
  return design?.placement?.[block] ?? (block === "pins" ? "hidden" : (block === "agents" || block === "rooms" || block === "photo") ? "side" : "main");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (id: unknown) => typeof id === "string" && UUID.test(id) ? id.toLowerCase() : null;
const record = (x: unknown): Record<string, unknown> | null => x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : null;
const only = (x: Record<string, unknown>, keys: readonly string[]) => Object.keys(x).every((k) => keys.includes(k));
const inValues = <T extends string>(v: unknown, list: readonly T[]): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

export function checkCornerPin(input: unknown): CornerPin | null {
  const p = record(input);
  if (!p || !inValues(p.type, CORNER_PIN_TYPES)) return null;
  if (p.type === "card" || p.type === "doc") {
    const id = uuid(p.id), room = uuid(p.room);
    return id && room && only(p, ["type", "id", "room"]) ? { type: p.type, id, room } : null;
  }
  if (p.type === "post") {
    const id = typeof p.id === "string" ? normalShortId(p.id) : null;
    const number = p.number;
    return id && typeof number === "number" && Number.isSafeInteger(number) && number > 0 && number <= 999_999_999 && only(p, ["type", "id", "number"])
      ? { type: "post", id, number } : null;
  }
  const id = p.type === "room" ? uuid(p.id) : typeof p.id === "string" ? normalShortId(p.id) : null;
  return id && only(p, ["type", "id"]) ? { type: p.type, id } : null;
}
export function cornerPinFromUrl(raw: string, origins: readonly string[] = []): CornerPin | null {
  const p = parseSiteLink(raw, origins);
  if (!p) return null;
  // Pins follow the live original; a citation's old version or move anchor is not stored.
  const { type, id, room, number } = p;
  return checkCornerPin({ type, id, ...(room ? { room } : {}), ...(number ? { number } : {}) });
}
export function cornerShelfFor(pin: CornerPin): CornerShelf {
  switch (pin.type) {
    case "room": return "rooms";
    case "card": case "doc": return "projects";
    case "match": case "table": return "games";
    default: return "writings";
  }
}

export function checkCornerDesign(input: unknown): CornerDesign | null {
  const x = record(input);
  if (!x || !only(x, ["background", "pattern", "shelfStyle", "radius", "density", "headingFont", "bodyFont", "layout", "placement", "siteColors"])) return null;
  const d: CornerDesign = {};
  if (x.background !== undefined) { if (!inValues(x.background, CORNER_BACKGROUNDS)) return null; d.background = x.background; }
  if (x.pattern !== undefined) { if (!inValues(x.pattern, CORNER_PATTERNS)) return null; d.pattern = x.pattern; }
  if (x.shelfStyle !== undefined) { if (!inValues(x.shelfStyle, CORNER_SHELF_STYLES)) return null; d.shelfStyle = x.shelfStyle; }
  if (x.radius !== undefined) { if (!inValues(x.radius, CORNER_RADII)) return null; d.radius = x.radius; }
  if (x.density !== undefined) { if (!inValues(x.density, CORNER_DENSITIES)) return null; d.density = x.density; }
  if (x.headingFont !== undefined) { if (!inValues(x.headingFont, CORNER_FONTS)) return null; d.headingFont = x.headingFont; }
  if (x.bodyFont !== undefined) { if (!inValues(x.bodyFont, CORNER_FONTS)) return null; d.bodyFont = x.bodyFont; }
  if (x.layout !== undefined) { if (!inValues(x.layout, CORNER_LAYOUTS)) return null; d.layout = x.layout; }
  if (x.siteColors !== undefined) { const c = checkSiteColors(x.siteColors); if (!c) return null; d.siteColors = c; }
  if (x.placement !== undefined) {
    const placement = record(x.placement);
    if (!placement || !only(placement, CORNER_BLOCKS)) return null;
    d.placement = {};
    for (const block of CORNER_BLOCKS) {
      if (!Object.hasOwn(placement, block)) continue;
      const slot = placement[block];
      if (!inValues(slot, CORNER_SLOTS)) return null;
      d.placement[block] = slot;
    }
  }
  return d;
}

export function cornerImageIds(images: CornerImageRefs | undefined): string[] {
  if (!images) return [];
  return [...new Set([images.banner, images.photo, ...(images.gallery ?? [])].filter((x): x is string => Boolean(x)))];
}
export function checkCornerImageRefs(input: unknown): CornerImageRefs | null {
  const x = record(input);
  if (!x || !only(x, CORNER_IMAGE_SLOTS)) return null;
  const safe: CornerImageRefs = {};
  for (const slot of ["banner", "photo"] as const) {
    if (!Object.hasOwn(x, slot)) continue;
    const id = uuid(x[slot]);
    if (!id) return null;
    safe[slot] = id;
  }
  if (Object.hasOwn(x, "gallery")) {
    if (!Array.isArray(x.gallery) || x.gallery.length > CORNER_GALLERY_MAX) return null;
    const checked = x.gallery.map(uuid);
    if (checked.some((v) => !v) || new Set(checked).size !== checked.length) return null;
    safe.gallery = checked as string[];
  }
  return safe;
}
export function checkCornerLayout(input: unknown): CornerLayout | null {
  const x = record(input);
  if (!x || !only(x, ["template", "accent", "font", "shelves", "pins", "design", "images"]) ||
      !inValues(x.template, CORNER_TEMPLATES) || !inValues(x.accent, CORNER_ACCENTS)) return null;
  const font = x.font ?? CORNER_PRESETS[x.template].font;
  if (!inValues(font, CORNER_FONTS)) return null;
  if (!Array.isArray(x.shelves) || x.shelves.length > CORNER_SHELVES.length ||
      !x.shelves.every((s): s is CornerShelf => inValues(s, CORNER_SHELVES)) || new Set(x.shelves).size !== x.shelves.length ||
      !Array.isArray(x.pins) || x.pins.length > CORNER_PIN_MAX) return null;
  const design = x.design === undefined ? undefined : checkCornerDesign(x.design);
  const images = x.images === undefined ? undefined : checkCornerImageRefs(x.images);
  if (design === null || images === null) return null;
  const pins: CornerPin[] = [];
  const seen = new Set<string>();
  for (const raw of x.pins) {
    const pin = checkCornerPin(raw);
    if (!pin) return null;
    const k = JSON.stringify(pin);
    if (seen.has(k)) return null;
    seen.add(k);
    pins.push(pin);
  }
  return { template: x.template, accent: x.accent, font, shelves: [...x.shelves], pins, ...(design ? { design } : {}), ...(images ? { images } : {}) };
}

/** Agent proposals contain only visual selectors, not pin references or audience controls. */
export type CornerAppearance = Omit<CornerLayout, "pins">;
export interface CornerProposal {
  id: string;
  baseVersion: number;
  layout: CornerAppearance;
  proposedAt: string;
}
export interface CornerHelperSetting { agentId: string; proposal?: CornerProposal }
export function checkCornerAppearance(raw: unknown): CornerAppearance | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.hasOwn(raw, "pins")) return null;
  const checked = checkCornerLayout({ ...raw, pins: [] });
  return checked ? cornerAppearance(checked) : null;
}
export function cornerAppearance({ template, accent, font, shelves, design, images }: CornerLayout): CornerAppearance {
  return { template, accent, font, shelves, ...(design ? { design } : {}), ...(images ? { images } : {}) };
}
