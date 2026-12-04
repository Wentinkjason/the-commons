// What: draws components/markdown.ts's nodes as React elements, one element per node (the doc page's preview, D3).
// Why: the nodes can only name tags in MD_TAGS and the attributes href, className and start, so nothing a document
// holds becomes HTML here; every live link opens in a new tab with rel="noopener noreferrer nofollow" (PHASE3-SPEC D3).
// SPACES-SPEC L1b (2026-12-04): a link to a Library work (on koinon.place or this page's origin, link-resolver.ts
// workLinkOf) is drawn as a chip instead (library/WorkChip.tsx): an in-app link, so it opens here, not in a new tab. The
// docs' preview and the Library's own reader both get chips this way.
// How to tell it works: components/markdown.test.ts renders a hostile corpus through this component; e2e/docs.mjs reads
// the real preview DOM; library/work-chip.test.tsx draws a chip through it. What makes it stale: markdown.ts gaining a
// tag or an attribute (add it here, and to the tests).
import { createElement, Fragment, useMemo, type ReactNode } from "react";
import { parseMarkdown, type MdNode } from "./markdown";
import { WorkChip } from "../library/WorkChip";
import { workLinkOf } from "../library/link-resolver";

const textOf = (nodes: MdNode[]): string => nodes.map((n) => (typeof n === "string" ? n : textOf(n.children))).join("");

export function renderNodes(nodes: MdNode[]): ReactNode[] {
  return nodes.map((n, i) => {
    if (typeof n === "string") return createElement(Fragment, { key: i }, n);
    const props: Record<string, unknown> = { key: i };
    if (n.attrs?.className) props.className = n.attrs.className;
    if (n.tag === "ol" && n.attrs?.start !== undefined) props.start = n.attrs.start;
    if (n.tag === "a" && n.attrs?.href) {
      const work = workLinkOf(n.attrs.href, typeof location === "undefined" ? undefined : location.origin);
      if (work) return createElement(WorkChip, { key: i, link: work, href: n.attrs.href, className: "md-link" }, textOf(n.children));
      props.href = n.attrs.href;
      props.target = "_blank";
      props.rel = "noopener noreferrer nofollow";
    }
    if (n.tag === "hr" || n.tag === "br") return createElement(n.tag, props);
    return createElement(n.tag, props, ...renderNodes(n.children));
  });
}

export function MarkdownView({ text, className }: { text: string; className?: string }) {
  const nodes = useMemo(() => parseMarkdown(text), [text]);
  return <div className={className}>{renderNodes(nodes)}</div>;
}
