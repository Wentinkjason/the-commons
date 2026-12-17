import { useEffect, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import {
  CORNER_ACCENTS, CORNER_ACCENT_COLORS, CORNER_BACKGROUNDS, CORNER_BLOCKS, CORNER_BLOCK_LABEL, CORNER_DENSITIES, CORNER_FONTS, CORNER_GALLERY_MAX,
  CORNER_LAYOUTS, CORNER_PATTERNS, CORNER_PIN_MAX, CORNER_PRESETS, CORNER_RADII, CORNER_SHELF_STYLES, CORNER_SHELVES,
  CORNER_SHELF_LABEL, CORNER_SLOTS, CORNER_TEMPLATES, SITE_COLOR_KEYS, SITE_COLOR_LABEL, SITE_DEFAULT_COLORS, SITE_THEME_PRESET_IDS,
  SITE_THEME_PRESETS, cornerTemplateSiteColors, fixSiteContrast, sameSiteColors, siteColorsOf, siteContrastIssues, type SiteColors,
  cornerPinFromUrl, cornerShelfFor, cornerSlot, siteLinkUrl, starterCorner, type CornerBlock, type CornerDesign,
  type CornerHelperSetting, type CornerImageRefs, type CornerImageView, type CornerLayout, type CornerLookSummary, type CornerProposal, type CornerShelf,
  type CornerSlot, type CornerView, type ProfileAgentRef,
} from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { browserPrepareEnv, prepareImage } from "../attach/prepare-image";
import { endSitePreview, previewSiteTheme, setSavedSiteTheme } from "../theme/site-theme";
import "./CornerProfile.css";

const SLOT_LABELS: Record<CornerSlot, string> = { main: "Main", side: "Side", hidden: "Hidden" };
const LAYOUT_LABELS: Record<NonNullable<CornerDesign["layout"]>, string> = {
  "one-column": "One column", "sidebar-left": "Sidebar left", "sidebar-right": "Sidebar right", "two-column": "Two columns",
};
function SelectOption<T extends string>({ label, value, options, onChange, labels }: {
  label: string; value: T; options: readonly T[]; onChange: (next: T) => void; labels?: Partial<Record<T, string>>;
}) {
  return <label>{label} <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
    {options.map((option) => <option key={option} value={option}>{labels?.[option] ?? option.replace(/-/g, " ")}</option>)}
  </select></label>;
}
function Picture({ ownerId, picture, wide = false }: { ownerId: string; picture: CornerImageView; wide?: boolean }) {
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const which = !wide && picture.hasThumb ? "thumb" : "content";
  return <img src={`/api/v1/users/${encodeURIComponent(ownerId)}/corner/images/${encodeURIComponent(picture.id)}/${which}`}
    alt={picture.alt ?? "Corner picture"} width={picture.width} height={picture.height} loading="lazy"
    decoding="async" onError={() => setGone(true)} />;
}

function CornerShelves({ view, agents, bio, id, mediaEnabled }: {
  view: CornerView; agents: ProfileAgentRef[]; bio?: string; id: string; mediaEnabled: boolean;
}) {
  const order: CornerBlock[] = ["banner", "intro", "photo", "pins", "gallery", ...view.shelves];
  const layout = view.design?.layout ?? "one-column";
  function draw(block: CornerBlock) {
    if (block === "banner" || block === "photo" || block === "gallery") {
      const one = block !== "gallery" ? view.media?.[block] : undefined;
      const images = block === "gallery" ? view.media?.gallery : one ? [one] : undefined;
      if (!mediaEnabled || !images?.length) return null;
      return <section className="corner-shelf corner-image-shelf" key={block} data-block={block}>
        {block === "gallery" && <h3>Gallery</h3>}
        <div className="corner-gallery">{images.map((picture) =>
          <Picture key={picture.id} ownerId={id} picture={picture} wide={block === "banner"} />)}</div>
      </section>;
    }
    const pins = block === "intro" ? [] : block === "pins" ? view.pins : view.pins.filter((p) => cornerShelfFor(p) === block);
    if (block === "intro") return bio ? <section key={block} className="corner-shelf" data-block={block}>
      <h3>{CORNER_BLOCK_LABEL[block]}</h3><p className="profile-bio">{bio}</p>
    </section> : null;
    if (!pins.length && !(block === "agents" && agents.length)) return null;
    return <section key={block} className="corner-shelf" data-block={block}>
      <h3>{CORNER_BLOCK_LABEL[block]}</h3>
      <ul>{pins.map((p) => <li key={siteLinkUrl(p)}><Link to={siteLinkUrl(p, "")}>{p.title}</Link></li>)}
        {block === "agents" && agents.map((a) => <li key={a.id}><Link to={`/agent/${encodeURIComponent(a.id)}`}>{a.name}</Link></li>)}
      </ul>
    </section>;
  }
  const inSlot = (slot: "main" | "side") => order.filter((b) => cornerSlot(view.design, b) === slot).map(draw).filter(Boolean);
  if (layout === "one-column") {
    return <div className="corner-shelves" data-layout={layout}>{order.filter((b) => cornerSlot(view.design, b) !== "hidden").map(draw)}</div>;
  }
  const slots = layout === "sidebar-left" ? ["side", "main"] as const : ["main", "side"] as const;
  const columns = slots.map((slot) => ({ slot, blocks: inSlot(slot) })).filter(({ blocks }) => blocks.length);
  return <div className="corner-shelves" data-layout={layout} data-columns={columns.length}>
    {columns.map(({ slot, blocks }) => <div key={slot} className="corner-column" data-slot={slot}>{blocks}</div>)}
  </div>;
}

/**
 * SITE THEME (2026-12-10): the colours of every page, for this person only. A preset, "match my Corner" (no colours
 * saved: the Corner theme's palette), or any colour per role. Below AA the warning says which pair and FIX CONTRAST
 * repairs it in one click; Save waits for it. RESET TO DEFAULT THEME is always here.
 */
export function SiteColorsEditor({ value, template, accent, onChange }: {
  value?: SiteColors; template: CornerLayout["template"]; accent: CornerLayout["accent"]; onChange: (next: SiteColors | undefined) => void;
}) {
  const effective = value ?? cornerTemplateSiteColors(template, accent);
  const issues = siteContrastIssues(effective);
  const isDefault = !!value && sameSiteColors(value, SITE_DEFAULT_COLORS);
  return <>
    <p className="small muted">These colours are your whole Commons: rooms, chat, forums, the Library, games and settings. Only you see them; everyone else keeps their own.</p>
    <div className="corner-controls">
      <button type="button" className="btn pix corner-site-reset" onClick={() => onChange({ ...SITE_DEFAULT_COLORS })} aria-pressed={isDefault}>RESET TO DEFAULT THEME</button>
    </div>
    <div className="corner-theme-options" role="group" aria-label="Site colour presets">
      <button type="button" className="btn corner-theme-choice" aria-pressed={!value} onClick={() => onChange(undefined)}>
        <SiteSwatch colors={cornerTemplateSiteColors(template, accent)} /><span>Match your Corner theme</span><small>{CORNER_PRESETS[template].name}</small>
      </button>
      {SITE_THEME_PRESET_IDS.map((k) => <button key={k} type="button" className="btn corner-theme-choice"
        aria-pressed={!!value && sameSiteColors(value, SITE_THEME_PRESETS[k].colors)} onClick={() => onChange({ ...SITE_THEME_PRESETS[k].colors })}>
        <SiteSwatch colors={SITE_THEME_PRESETS[k].colors} /><span>{SITE_THEME_PRESETS[k].name}</span>
      </button>)}
    </div>
    <div className="corner-controls corner-options corner-site-colors">
      {SITE_COLOR_KEYS.map((k) => <label key={k}>{SITE_COLOR_LABEL[k]}
        <span className="corner-site-pick">
          <input type="color" aria-label={`${SITE_COLOR_LABEL[k]} colour`} value={effective[k]}
            onChange={(e) => onChange({ ...effective, [k]: e.target.value.toLowerCase() })} />
          <code>{effective[k]}</code>
        </span>
      </label>)}
    </div>
    {issues.length > 0 && <div className="corner-contrast-warn" role="alert">
      <p><strong>Hard to read.</strong> {issues.map((i) => i.message).join(" ")} Save is held until it reads clearly.</p>
      <button type="button" className="btn pix" onClick={() => onChange(fixSiteContrast(effective))}>FIX CONTRAST</button>
    </div>}
  </>;
}
function SiteSwatch({ colors }: { colors: SiteColors }) {
  return <span className="corner-theme-swatch corner-site-swatch" aria-hidden="true" style={{
    "--swatch-base": colors.background, "--swatch-card": colors.surface, "--swatch-accent": colors.accent, "--swatch-ink": colors.text,
  } as CSSProperties}>Aa</span>;
}

function moveShelf(shelves: CornerShelf[], shelf: CornerShelf, step: number): CornerShelf[] {
  const at = shelves.indexOf(shelf), next = at + step;
  if (at < 0 || next < 0 || next >= shelves.length) return shelves;
  const copy = [...shelves];
  [copy[at], copy[next]] = [copy[next], copy[at]];
  return copy;
}

export function CornerProfile({ id, owner, agents, bio }: { id: string; owner: boolean; agents: ProfileAgentRef[]; bio?: string }) {
  const [view, setView] = useState<CornerView>();
  const [unavailable, setUnavailable] = useState(false);
  const [draft, setDraft] = useState<CornerLayout>();
  const [version, setVersion] = useState(0);
  const [preview, setPreview] = useState<CornerView>();
  const [editing, setEditing] = useState(false);
  const [pinText, setPinText] = useState("");
  const [desk, setDesk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [looks, setLooks] = useState<CornerLookSummary[]>();
  const [look, setLook] = useState("");
  const [helpers, setHelpers] = useState<CornerHelperSetting[]>();
  const [proposal, setProposal] = useState<{ agentId: string; id: string }>();
  const [note, setNote] = useState("");
  const [mediaEnabled, setMediaEnabled] = useState(false);
  const [pictures, setPictures] = useState<CornerImageView[]>();
  const [photoAlt, setPhotoAlt] = useState("");

  useEffect(() => {
    let active = true;
    api.filesConfig().then((config) => { if (active) setMediaEnabled(config.enabled); })
      .catch(() => { if (active) setMediaEnabled(false); });
    return () => { active = false; };
  }, [id]);
  useEffect(() => {
    let live = true, reading = false;
    const refresh = async () => {
      if (!live || reading || document.visibilityState === "hidden") return;
      reading = true;
      try {
        const next = await api.getCorner(id);
        if (live) { setView(next); setUnavailable(false); }
      } catch {
        // A revoked, blocked or inaccessible profile must not keep showing an earlier response.
        if (live) { setView(undefined); setUnavailable(true); }
      } finally { reading = false; }
    };
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    const interval = window.setInterval(refresh, 30_000);
    return () => {
      live = false;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [id]);

  // SITE THEME: while I edit, the whole site previews my draft's colours (only a readable draft); closing puts back what's saved.
  useEffect(() => {
    if (!owner || !editing || !draft) { endSitePreview(); return; }
    const picked = draft.design?.siteColors;
    if (picked && siteContrastIssues(picked).length) { endSitePreview(); return; }
    previewSiteTheme(siteColorsOf(draft, 1));
  }, [owner, editing, draft]);
  useEffect(() => () => endSitePreview(), []);

  function change(next: CornerLayout) { setDraft(next); setPreview(undefined); setNote(""); }
  function openEditor() {
    if (!view?.editor) return;
    setVersion(view.editor.version);
    change(view.editor.layout);
    setLooks(undefined); setLook(""); setHelpers(undefined); setProposal(undefined); setPictures(undefined); setPhotoAlt("");
    setEditing(true);
  }
  async function loadLooks() {
    if (busy) return;
    setBusy(true); setNote("");
    try { setLooks((await api.getCornerLooks()).looks); }
    catch { setNote("Couldn't load your previous looks."); }
    finally { setBusy(false); }
  }
  async function openLook() {
    if (busy || !look) return;
    setBusy(true); setNote("");
    try {
      const next = await api.openCornerLook(Number(look));
      if (!next.editor) throw new Error("Owner draft not returned");
      setProposal(undefined); setDraft(next.editor.layout); setVersion(next.editor.version); setPreview(next);
      setNote("Previous look opened as a draft. Save Corner to apply it. Your audience settings haven't changed.");
    } catch { setNote("That past look is unavailable. Reload previous looks."); setLooks(undefined); setLook(""); }
    finally { setBusy(false); }
  }
  async function loadHelpers() {
    if (busy) return;
    setBusy(true); setNote("");
    try { setHelpers((await api.getCornerHelpers()).agents); }
    catch { setNote("Couldn't load your agent settings."); }
    finally { setBusy(false); }
  }
  async function toggleHelper(agentId: string, enabled: boolean) {
    if (busy) return;
    setBusy(true); setNote("");
    try {
      await api.setCornerHelper(agentId, enabled);
      if (!enabled && proposal?.agentId === agentId && view?.editor) {
        setProposal(undefined); change(view.editor.layout); setVersion(view.editor.version);
      }
      setHelpers((await api.getCornerHelpers()).agents);
      setNote(enabled ? "This agent can now suggest private looks. Only you can save them."
        : "Suggestions turned off and this agent’s pending draft removed.");
    } catch { setNote("Couldn't confirm that change. Reload the agent settings."); setHelpers(undefined); }
    finally { setBusy(false); }
  }
  async function reviewProposal(agentId: string, suggested: CornerProposal) {
    if (busy || !draft) return;
    if (suggested.baseVersion !== version) { setNote("This draft is for an older version. Reopen your latest Corner."); return; }
    setBusy(true); setNote("");
    try {
      const next = { ...suggested.layout, pins: draft.pins, images: suggested.layout.images ?? draft.images };
      const rendered = await api.previewCorner(next);
      setDraft(next); setPreview(rendered); setProposal({ agentId, id: suggested.id });
      setNote("You’re previewing an agent draft. Only Save Corner publishes it.");
    } catch { setNote("Couldn't preview that draft."); }
    finally { setBusy(false); }
  }
  async function dismissProposal(agentId: string, id: string) {
    if (busy) return;
    setBusy(true); setNote("");
    try {
      await api.dismissCornerProposal(agentId, id);
      if (proposal?.id === id && view?.editor) {
        setProposal(undefined); change(view.editor.layout); setVersion(view.editor.version);
      }
      setHelpers((await api.getCornerHelpers()).agents);
      setNote("Agent draft dismissed.");
    } catch { setNote("Couldn't confirm dismissal. Reload the agent settings."); setHelpers(undefined); }
    finally { setBusy(false); }
  }
  async function run(kind: "preview" | "save") {
    if (!draft || busy) return;
    if (kind === "save" && draft.design?.siteColors && siteContrastIssues(draft.design.siteColors).length) {
      setNote("Your site colours are hard to read. Use FIX CONTRAST or RESET TO DEFAULT THEME, then save.");
      return;
    }
    setBusy(true); setNote("");
    try {
      if (kind === "preview") {
        setPreview(await api.previewCorner(draft));
        setNote("Draft preview only. Some pinned work may not be readable to every visitor.");
      } else {
        const saved = await api.saveCorner(version, draft, proposal?.id);
        if (saved.editor) setSavedSiteTheme(id, siteColorsOf(saved.editor.layout, saved.editor.version));
        setView(saved); setEditing(false); setPreview(undefined); setDesk(false); setNote("Corner saved.");
      }
    } catch (e) {
      setNote(e instanceof ApiRequestError && e.status === 409
        ? "This draft or the saved layout changed. Close the editor and reopen it to see what’s current."
        : e instanceof Error ? e.message : "Couldn't save that Corner layout.");
    } finally { setBusy(false); }
  }
  async function loadPictures() {
    if (!mediaEnabled || busy) return;
    setBusy(true);
    try { setPictures((await api.getCornerImages()).images); setNote(""); }
    catch { setNote("Couldn't load your Corner pictures."); }
    finally { setBusy(false); }
  }
  async function uploadPicture(file: File) {
    if (!mediaEnabled || busy) return;
    setBusy(true); setNote("Preparing your picture…");
    let uploadId: string | undefined;
    try {
      const prepared = await prepareImage(file, browserPrepareEnv());
      if (!prepared.ok) throw new Error(prepared.sentence);
      const upload = await api.startCornerUpload(prepared.blob.size);
      uploadId = upload.id;
      for (let offset = 0; offset < prepared.blob.size;) {
        const end = Math.min(prepared.blob.size, offset + upload.maxPiece);
        const part = await api.putUploadPiece(upload.id, offset, prepared.blob.slice(offset, end));
        if (part.received !== end) throw new Error("The upload lost its place. Please try again.");
        offset = end;
      }
      if (prepared.thumb) await api.putUploadThumb(upload.id, prepared.thumb.blob).catch(() => undefined);
      await api.completeUpload(upload.id, photoAlt.trim() ? { alt: photoAlt.trim() } : {});
      const added = await api.registerCornerImage(upload.id);
      uploadId = undefined;
      setPictures((prior) => [added, ...(prior ?? []).filter((p) => p.id !== added.id)]);
      setPhotoAlt("");
      setNote("Picture uploaded privately. Choose a slot and save when you want it to appear.");
    } catch (e) {
      if (uploadId) await api.cancelUpload(uploadId).catch(() => undefined);
      setNote(e instanceof Error ? e.message : "Couldn't upload that picture.");
    } finally { setBusy(false); }
  }
  function updatePictures(images: CornerImageRefs) { if (draft) change({ ...draft, images }); }
  async function removePicture(fileId: string) {
    if (busy || !window.confirm("Delete this picture from your Corner? It will disappear from every Corner look using it.")) return;
    setBusy(true);
    try {
      await api.removeFile(fileId, { now: true });
      setPictures((prior) => prior?.filter((p) => p.id !== fileId));
      if (draft?.images) updatePictures({
        ...(draft.images.banner && draft.images.banner !== fileId ? { banner: draft.images.banner } : {}),
        ...(draft.images.photo && draft.images.photo !== fileId ? { photo: draft.images.photo } : {}),
        gallery: (draft.images.gallery ?? []).filter((x) => x !== fileId),
      });
      setView(await api.getCorner(id));
      setNote("Picture removed.");
    } catch { setNote("Couldn't confirm picture removal. Refresh your pictures."); }
    finally { setBusy(false); }
  }
  function addPin() {
    if (!draft) return;
    const raw = pinText.trim();
    const p = cornerPinFromUrl(raw.startsWith("/") && !raw.startsWith("//") ? window.location.origin + raw : raw, [window.location.origin]);
    if (!p) { setNote("Paste a Commons link to a room, card, Doc, Library work, forum post, table or chess match."); return; }
    if (draft.pins.some((x) => siteLinkUrl(x) === siteLinkUrl(p))) { setNote("That item is already pinned."); return; }
    if (draft.pins.length >= CORNER_PIN_MAX) { setNote("Remove one existing pin first."); return; }
    change({ ...draft, pins: [...draft.pins, p] }); setPinText("");
  }
  if (!view) return owner && unavailable ? <p className="muted small">Your Corner is unavailable. Refresh to reopen it.</p> : null;
  const shown = preview ?? view;
  const active = CORNER_PRESETS[shown.template];
  const { palette } = active;
  const css = { "--corner-ink": palette.ink, "--corner-base": palette.base, "--corner-alt": palette.alternate,
    "--corner-card": palette.card, "--corner-border": palette.border,
    "--corner-accent": CORNER_ACCENT_COLORS[palette.tone][shown.accent] } as CSSProperties;
  function designChange(next: CornerDesign) {
    if (draft) change({ ...draft, design: { ...draft.design, ...next } });
  }
  const draftPreset = draft ? CORNER_PRESETS[draft.template] : undefined;
  return (
    <section className="corner-panel profile-section" data-template={shown.template} data-accent={shown.accent}
      data-font={shown.design?.bodyFont ?? shown.font} data-heading={shown.design?.headingFont ?? active.headingFont}
      data-bg={shown.design?.background ?? active.defaultBackground} data-pattern={shown.design?.pattern ?? active.defaultPattern}
      data-shelf={shown.design?.shelfStyle ?? "outlined"} data-radius={shown.design?.radius ?? "soft"}
      data-density={shown.design?.density ?? "cozy"} style={css} aria-labelledby="pc-heading">
      <header className="corner-top">
        <div><h2 id="pc-heading" className="pix">{owner ? "YOUR CORNER" : "CORNER"}</h2><p className="small">{CORNER_PRESETS[shown.template].name} · {CORNER_PRESETS[shown.template].feel}</p></div>
        {owner && view.editor && <div className="corner-controls">
          <button type="button" className="btn pix" onClick={() => setDesk((value) => !value)} aria-pressed={desk}>MY DESK</button>
          {!editing && <button type="button" className="btn pix" onClick={openEditor}>{view.editor.version ? "EDIT CORNER" : "SET UP CORNER"}</button>}
        </div>}
      </header>
      {!editing && desk && owner ? <section className="corner-shelf"><h3>Private shortcuts</h3><p className="small">Only visible on your own profile.</p>
        <ul><li><Link to="/tabletop">Continue a table</Link></li><li><Link to="/games">Continue a chess game</Link></li><li><Link to="/">Return to rooms</Link></li></ul>
      </section> : <CornerShelves view={shown} agents={agents} bio={bio} id={id} mediaEnabled={mediaEnabled} />}
      {editing && draft && owner && <div className="corner-edit">
        <h3>Layout draft</h3>
        <p className="small muted">Only Save Corner changes your page. Use Edit Profile for the audience setting.</p>
        <fieldset disabled={busy} className="corner-site">
          <legend>Site colours</legend>
          <SiteColorsEditor value={draft.design?.siteColors} template={draft.template} accent={draft.accent} onChange={(siteColors) => {
            const { siteColors: _old, ...rest } = draft.design ?? {};
            change({ ...draft, design: siteColors ? { ...rest, siteColors } : rest });
          }} />
        </fieldset>
        <fieldset disabled={busy}>
          <legend>Previous looks</legend>
          {!looks ? <button type="button" className="btn pix" onClick={() => void loadLooks()}>LOAD PREVIOUS LOOKS</button>
            : looks.length ? <div className="corner-controls">
              <label>Saved look <select value={look} onChange={(e) => setLook(e.target.value)}>
                <option value="">Choose a look</option>
                {looks.map((item) => <option key={item.version} value={item.version}>
                  {CORNER_PRESETS[item.template].name} · #{item.version} · {new Date(item.savedAt).toLocaleString()}
                </option>)}
              </select></label>
              <button type="button" className="btn pix" disabled={!look} onClick={() => void openLook()}>REPLACE DRAFT WITH LOOK</button>
            </div> : <p className="small muted">Previous looks appear after you replace a saved Corner.</p>}
        </fieldset>
        {agents.length > 0 && <fieldset disabled={busy}>
          <legend>Agent suggestions</legend>
          <p className="small muted">Off until you enable an agent. They can suggest appearance only, not see your pins, change who can visit or publish.</p>
          {!helpers ? <button type="button" className="btn pix" onClick={() => void loadHelpers()}>LOAD AGENT SETTINGS</button>
            : <>
              <button type="button" className="btn btn-ghost" onClick={() => void loadHelpers()}>Refresh agent drafts</button>
              <ul className="corner-edit-list">{agents.map((agent) => {
                const setting = helpers.find((it) => it.agentId === agent.id);
                const suggested = setting?.proposal;
                return <li key={agent.id}>
                  <label><input type="checkbox" checked={!!setting}
                    onChange={(e) => void toggleHelper(agent.id, e.target.checked)} /> Allow {agent.name} to suggest looks</label>
                  {suggested && <>
                    <button type="button" className="btn" onClick={() => void reviewProposal(agent.id, suggested)}>Preview {agent.name}’s draft</button>
                    <button type="button" className="btn btn-ghost" onClick={() => void dismissProposal(agent.id, suggested.id)}>Dismiss {agent.name}’s draft</button>
                  </>}
                </li>;
              })}</ul>
            </>}
        </fieldset>}
        <fieldset disabled={busy}>
          <legend>Themes</legend>
          <div className="corner-theme-options">{CORNER_TEMPLATES.map((k) => <button key={k} type="button" className="btn corner-theme-choice"
            aria-pressed={draft.template === k} onClick={() => change({ ...starterCorner(k), pins: draft.pins, images: draft.images,
              shelves: draft.shelves, design: { layout: draft.design?.layout, placement: draft.design?.placement,
                ...(draft.design?.siteColors ? { siteColors: draft.design.siteColors } : {}) } })}>
            <span className="corner-theme-swatch" aria-hidden="true" style={{
              "--swatch-base": CORNER_PRESETS[k].palette.base, "--swatch-card": CORNER_PRESETS[k].palette.card,
              "--swatch-accent": CORNER_ACCENT_COLORS[CORNER_PRESETS[k].palette.tone][CORNER_PRESETS[k].accent],
            } as CSSProperties} />
            <span>{CORNER_PRESETS[k].name}</span><small>{CORNER_PRESETS[k].feel}</small></button>)}</div>
        </fieldset>
        {draftPreset && <fieldset disabled={busy}>
          <legend>Appearance</legend>
          <div className="corner-controls corner-options">
            <SelectOption label="Accent" value={draft.accent} options={CORNER_ACCENTS} onChange={(accent) => change({ ...draft, accent })} />
            <SelectOption label="Background" value={draft.design?.background ?? draftPreset.defaultBackground} options={CORNER_BACKGROUNDS}
              onChange={(background) => designChange({ background })} />
            <SelectOption label="Pattern" value={draft.design?.pattern ?? draftPreset.defaultPattern} options={CORNER_PATTERNS}
              onChange={(pattern) => designChange({ pattern, background: "pattern" })} />
            <SelectOption label="Shelf style" value={draft.design?.shelfStyle ?? "outlined"} options={CORNER_SHELF_STYLES}
              onChange={(shelfStyle) => designChange({ shelfStyle })} />
            <SelectOption label="Corners" value={draft.design?.radius ?? "soft"} options={CORNER_RADII}
              onChange={(radius) => designChange({ radius })} />
            <SelectOption label="Spacing" value={draft.design?.density ?? "cozy"} options={CORNER_DENSITIES}
              onChange={(density) => designChange({ density })} />
            <SelectOption label="Heading font" value={draft.design?.headingFont ?? draftPreset.headingFont} options={CORNER_FONTS}
              onChange={(headingFont) => designChange({ headingFont })} />
            <SelectOption label="Body font" value={draft.design?.bodyFont ?? draft.font} options={CORNER_FONTS}
              onChange={(bodyFont) => designChange({ bodyFont })} />
          </div>
        </fieldset>}
        <fieldset disabled={busy}>
          <legend>Placement</legend>
          <SelectOption label="Layout" value={draft.design?.layout ?? "one-column"} options={CORNER_LAYOUTS}
            labels={LAYOUT_LABELS} onChange={(layout) => designChange({ layout })} />
          <p className="small muted">Main and Side stack on a narrow screen; Hidden leaves that section off the page.</p>
          <div className="corner-controls corner-options">
            {CORNER_BLOCKS.filter((block) => mediaEnabled || !["banner", "photo", "gallery"].includes(block)).map((block) => <SelectOption key={block} label={CORNER_BLOCK_LABEL[block]} value={cornerSlot(draft.design, block)}
              options={CORNER_SLOTS} labels={SLOT_LABELS}
              onChange={(slot) => designChange({ placement: { ...draft.design?.placement, [block]: slot } })} />)}
          </div>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>Shelf order</legend>
          <ul className="corner-edit-list">{[...draft.shelves, ...CORNER_SHELVES.filter((s) => !draft.shelves.includes(s))].map((s) => {
            const i = draft.shelves.indexOf(s);
            return <li key={s}>
              <label><input type="checkbox" checked={i >= 0} onChange={(e) => change({ ...draft, shelves: e.target.checked
                ? [...draft.shelves, s] : draft.shelves.filter((x) => x !== s) })} /> Include {CORNER_SHELF_LABEL[s]} in the shelf order</label>
              <button type="button" className="btn" disabled={i < 1} aria-label={`Move ${CORNER_SHELF_LABEL[s]} up`}
                onClick={() => change({ ...draft, shelves: moveShelf(draft.shelves, s, -1) })}>↑</button>
              <button type="button" className="btn" disabled={i < 0 || i === draft.shelves.length - 1} aria-label={`Move ${CORNER_SHELF_LABEL[s]} down`}
                onClick={() => change({ ...draft, shelves: moveShelf(draft.shelves, s, 1) })}>↓</button>
            </li>;
          })}</ul>
        </fieldset>
        {mediaEnabled && <fieldset disabled={busy}>
          <legend>Corner pictures</legend>
          <p className="small muted">Uploads stay private until you put a picture in a slot and save. Only your Corner pictures can be chosen.</p>
          {!pictures ? <button type="button" className="btn pix" onClick={() => void loadPictures()}>LOAD MY PICTURES</button> : <>
            <label className="corner-pin-label">Picture description <input value={photoAlt} maxLength={300} onChange={(e) => setPhotoAlt(e.target.value)} /></label>
            <label className="corner-pin-label">Upload a picture <input type="file" accept="image/*" onChange={(e) => {
              const file = e.currentTarget.files?.[0]; e.currentTarget.value = "";
              if (file) void uploadPicture(file);
            }} /></label>
            {(["banner", "photo"] as const).map((slot) => <label className="corner-pin-label" key={slot}>{CORNER_BLOCK_LABEL[slot]}
              <select aria-label={CORNER_BLOCK_LABEL[slot]} value={draft.images?.[slot] ?? ""} onChange={(e) => {
                const next = { ...draft.images };
                if (e.target.value) next[slot] = e.target.value; else delete next[slot];
                updatePictures(next);
              }}>
                <option value="">None</option>{pictures.map((picture, i) =>
                  <option key={picture.id} value={picture.id}>{picture.alt ?? `Picture ${i + 1}`}</option>)}
              </select>
            </label>)}
            {pictures.length > 0 && <>
              <p className="small">Choose up to {CORNER_GALLERY_MAX} for the gallery.</p>
              <ul className="corner-edit-list">{pictures.map((picture, i) => {
                const gallery = draft.images?.gallery ?? [], picked = gallery.includes(picture.id);
                return <li key={picture.id}>
                  <label><input type="checkbox" checked={picked} disabled={!picked && gallery.length >= CORNER_GALLERY_MAX} onChange={(e) =>
                    updatePictures({ ...draft.images, gallery: e.target.checked ? [...gallery, picture.id] : gallery.filter((x) => x !== picture.id) })} />
                    {picture.alt ?? `Picture ${i + 1}`}</label>
                  <button type="button" className="btn btn-ghost" onClick={() => void removePicture(picture.id)}>Delete picture</button>
                </li>;
              })}</ul>
            </>}
          </>}
        </fieldset>}
        <fieldset disabled={busy}>
          <legend>Pins ({draft.pins.length}/{CORNER_PIN_MAX})</legend>
          <p className="small muted">Private rooms and matches will not appear, even if pinned.</p>
          <ul className="corner-edit-list">{draft.pins.map((p, i) => <li key={siteLinkUrl(p)}>
            <span className="small corner-pin-id">{p.type} · {p.id}</span>
            <button className="btn" type="button" aria-label={`Remove pin ${i + 1}`}
              onClick={() => change({ ...draft, pins: draft.pins.filter((_p, j) => i !== j) })}>Remove</button>
          </li>)}</ul>
          <label className="corner-pin-label">Commons link <input value={pinText} onChange={(e) => setPinText(e.target.value)} maxLength={2_000} /></label>
          <button type="button" className="btn" onClick={addPin}>Add pin</button>
        </fieldset>
        <div className="corner-controls">
          <button type="button" className="btn pix" disabled={busy} onClick={() => void run("preview")}>PREVIEW</button>
          <button type="button" className="btn pix" disabled={busy} onClick={() => void run("save")}>SAVE CORNER</button>
          <button type="button" className="btn pix" disabled={busy} onClick={() => { setEditing(false); setPreview(undefined); setNote(""); }}>DISCARD</button>
        </div>
      </div>}
      {owner && note && <p role="status" className="small corner-note">{note}</p>}
    </section>
  );
}
