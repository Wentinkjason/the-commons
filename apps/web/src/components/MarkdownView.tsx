// What: draws components/markdown.ts's nodes as React elements, one element per node (the doc page's preview, D3).
// Why: the nodes can only name tags in MD_TAGS and the attributes href, className and start, so nothing a document
// holds becomes HTML here; every live link opens in a new tab with rel="noopener noreferrer nofollow" (PHASE3-SPEC D3).
// SPACES-SPEC L1b (2026-12-04): a link to a Library work (on koinon.place or this page's origin, link-resolver.ts
// workLinkOf) is drawn as a chip instead (library/WorkChip.tsx): an in-app link, so it opens here, not in a new tab. The
// docs' preview and the Library's own reader both get chips this way.
// SPACES-SPEC F2 (2026-12-04): a forum thread's or post's address is a chip too (components/SiteChip.tsx), so forum
// posts, docs and the Library draw [THREAD] and [POST] chips as well as [LIB].
// DESIGN-TOOLS-SPEC D1 (2026-12-05): with `drawings` (a doc's preview only) a fenced ```mermaid or ```vega-lite block
// is drawn (diagrams/Drawing.tsx, its libraries loaded only then), the first DRAWINGS_PER_DOC of them, each named for
// the doc ("<title> diagram", "<title> chart 2") with its source one tap away. Without it (forum posts, the Library)
// the block shows as code under a line saying what it is.
// How to tell it works: components/markdown.test.ts renders a hostile corpus through this component; e2e/docs.mjs reads
// the real preview DOM; library/work-chip.test.tsx and forums/forum-chip.test.tsx draw chips through it;
// diagrams/drawing.test.tsx draws fenced blocks through it; e2e/diagrams.mjs in Chrome. What makes it stale:
// markdown.ts gaining a tag or an attribute (add it here, and to the tests).
import { createElement, Fragment, useMemo, type ReactNode } from "react";
import { parseMarkdown, type MdNode } from "./markdown";
import { SiteChip } from "./SiteChip";
import { chipLinkOf } from "../library/link-resolver";
import { Drawing } from "../diagrams/Drawing";
import { DRAWINGS_PER_DOC } from "../diagrams/rules";

const textOf = (nodes: MdNode[]): string => nodes.map((n) => (typeof n === "string" ? n : textOf(n.children))).join("");

/** Drawing fenced diagrams: the doc's title (for each drawing's name) and how many have been drawn so far. */
interface DrawCtx { title: string; counts: { mermaid: number; chart: number; all: number } }

const NOTE: Record<"mermaid" | "chart", string> = {
  mermaid: "A Mermaid diagram's source (diagrams draw in a room's documents).",
  chart: "A chart's source (Vega-Lite; charts draw in a room's documents).",
};

export function renderNodes(nodes: MdNode[], draw?: DrawCtx): ReactNode[] {
  return nodes.map((n, i) => {
    if (typeof n === "string") return createElement(Fragment, { key: i }, n);
    const props: Record<string, unknown> = { key: i };
    if (n.tag === "pre" && n.attrs?.drawing) {
      const kind = n.attrs.drawing;
      const code = createElement("pre", null, ...renderNodes(n.children));
      if (!draw) {
        return createElement(Fragment, { key: i }, createElement("p", null, createElement("span", { className: "md-note" }, NOTE[kind])), code);
      }
      const all = ++draw.counts.all;
      if (all > DRAWINGS_PER_DOC) {
        const over = `Only the first ${DRAWINGS_PER_DOC} diagrams and charts in a document are drawn; this one shows as its source.`;
        return createElement(Fragment, { key: i }, createElement("p", null, createElement("span", { className: "md-note" }, over)), code);
      }
      const nth = ++draw.counts[kind];
      const word = kind === "mermaid" ? "diagram" : "chart";
      const label = `${draw.title} ${word}${nth > 1 ? ` ${nth}` : ""}`;
      // Keyed by its place among the drawings, so text typed above it doesn't start it over.
      return createElement(Drawing, { key: `drawing-${all}`, kind, source: textOf(n.children), label, sourceSwitch: true });
    }
    if (n.attrs?.className) props.className = n.attrs.className;
    if (n.tag === "ol" && n.attrs?.start !== undefined) props.start = n.attrs.start;
    if (n.tag === "a" && n.attrs?.href) {
      const chip = chipLinkOf(n.attrs.href, typeof location === "undefined" ? undefined : location.origin);
      if (chip) return createElement(SiteChip, { key: i, link: chip, href: n.attrs.href, className: "md-link" }, textOf(n.children));
      props.href = n.attrs.href;
      props.target = "_blank";
      props.rel = "noopener noreferrer nofollow";
    }
    if (n.tag === "hr" || n.tag === "br") return createElement(n.tag, props);
    return createElement(n.tag, props, ...renderNodes(n.children, draw));
  });
}

/** `drawings`: draw fenced diagrams and charts, named for this doc title (a doc's preview only). */
export function MarkdownView({ text, className, drawings }: { text: string; className?: string; drawings?: { title: string } }) {
  const nodes = useMemo(() => parseMarkdown(text), [text]);
  const title = drawings?.title;
  const draw = title === undefined ? undefined : { title, counts: { mermaid: 0, chart: 0, all: 0 } };
  return <div className={className}>{renderNodes(nodes, draw)}</div>;
}
