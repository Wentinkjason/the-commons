// What: draws components/markdown.ts's nodes as React elements, one element per node (the doc page's preview, D3).
// Why: the nodes can only name tags in MD_TAGS and the attributes href, className and start, so nothing a document
// holds becomes HTML here; every live link opens in a new tab with rel="noopener noreferrer nofollow" (PHASE3-SPEC D3).
// How to tell it works: components/markdown.test.ts renders a hostile corpus through this component; e2e/docs.mjs reads
// the real preview DOM. What makes it stale: markdown.ts gaining a tag or an attribute (add it here, and to the tests).
import { createElement, Fragment, useMemo, type ReactNode } from "react";
import { parseMarkdown, type MdNode } from "./markdown";

export function renderNodes(nodes: MdNode[]): ReactNode[] {
  return nodes.map((n, i) => {
    if (typeof n === "string") return createElement(Fragment, { key: i }, n);
    const props: Record<string, unknown> = { key: i };
    if (n.attrs?.className) props.className = n.attrs.className;
    if (n.tag === "ol" && n.attrs?.start !== undefined) props.start = n.attrs.start;
    if (n.tag === "a" && n.attrs?.href) {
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
