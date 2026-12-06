// The doc preview's Markdown (components/markdown.ts, drawn by MarkdownView.tsx): PHASE3-SPEC D3's "a hostile Markdown
// corpus produces a parsed DOM with only allowed tags, no on* and no non-http(s)/mailto href". The nodes are the DOM to
// be (MarkdownView makes exactly one element per node, with only the attributes checked here); the rendered markup is
// also checked through react-dom/server for the same three things. e2e/docs.mjs reads the real DOM in Chrome.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MD_TAGS, parseMarkdown, type MdElement, type MdNode } from "./markdown";
import { MarkdownView } from "./MarkdownView";

const Q = '"';
const HOSTILE = [
  "<script>alert(1)</script>",
  "<img src=x onerror=alert(1)>",
  `<a href=${Q}javascript:alert(1)${Q}>x</a>`,
  "[click](javascript:alert(1))",
  "[click](JaVaScRiPt:alert(1))",
  "[click]( javascript:alert(1) )",
  "[click](java\tscript:alert(1))",
  "[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
  "[click](vbscript:msgbox(1))",
  "[click](file:///etc/passwd)",
  "[x](//evil.example/path)",
  "[x](/relative)",
  "![tracker](https://evil.example/pixel.png)",
  "![x](javascript:alert(1))",
  "<javascript:alert(1)>",
  `<https://ok.example/${Q} onmouseover=${Q}alert(1)>`,
  `[x](https://ok.example/${Q} onmouseover=${Q}alert(1))`,
  "<svg onload=alert(1)>",
  "<iframe src=https://evil.example></iframe>",
  "<style>body{display:none}</style>",
  "```html\n<script>alert(1)</script>\n```",
  "```mermaid\nflowchart TD\nA-->B\n```",
  "```vega-lite\n{" + Q + "mark" + Q + ":" + Q + "bar" + Q + "}\n```",
  "> <img src=x onerror=alert(1)>\n> [a](javascript:1)",
  "- [ ] <b>task</b>\n- [x] done [y](mailto:a@b.example)",
  "**<u>bold</u>** _<i>em</i>_ ~~<s>del</s>~~ `<code>`",
  "&lt;script&gt; &#106;avascript:alert(1)",
  "[a](https://ok.example) https://bare.example/path. mailto:me@example.test",
  "# <h1 onclick=x>title</h1>",
  "1) one\n2) two\n\n7. seven",
];

function walk(nodes: MdNode[], seen: { tags: Set<string>; attrs: Set<string>; hrefs: string[] }) {
  for (const n of nodes) {
    if (typeof n === "string") continue;
    seen.tags.add(n.tag);
    for (const k of Object.keys(n.attrs ?? {})) seen.attrs.add(k);
    if (n.attrs?.href) seen.hrefs.push(n.attrs.href);
    walk(n.children, seen);
  }
}

describe("the doc preview's Markdown", () => {
  it("a hostile corpus: only allowed tags, no on* attribute, no href outside http, https and mailto", () => {
    const seen = { tags: new Set<string>(), attrs: new Set<string>(), hrefs: [] as string[] };
    for (const src of HOSTILE) walk(parseMarkdown(src), seen);
    walk(parseMarkdown(HOSTILE.join("\n\n")), seen);
    for (const t of seen.tags) expect(MD_TAGS as readonly string[]).toContain(t);
    // `drawing` marks a fenced diagram's <pre> for MarkdownView (DESIGN-TOOLS-SPEC D1); it never reaches the DOM (below).
    for (const a of seen.attrs) expect(["href", "className", "start", "drawing"]).toContain(a);
    for (const h of seen.hrefs) expect(new URL(h).protocol).toMatch(/^(https?|mailto):$/);
    expect(seen.tags.has("img")).toBe(false);
    // The rendered markup: the same three things, in the elements React makes.
    const html = renderToStaticMarkup(createElement(MarkdownView, { text: HOSTILE.join("\n\n") }));
    const tags = [...html.matchAll(/<([a-z0-9]+)[\s>/]/g)].map((m) => m[1]);
    for (const t of tags) expect(["div", ...MD_TAGS]).toContain(t);
    const attrs = [...html.matchAll(/<[a-z0-9]+((?:\s+[a-z-]+="[^"]*")*)\s*\/?>/g)].flatMap((m) => [...m[1].matchAll(/([a-z-]+)="/g)].map((x) => x[1]));
    for (const a of attrs) expect(["href", "class", "start", "target", "rel"]).toContain(a);
    for (const m of html.matchAll(/href="([^"]*)"/g)) expect(m[1]).toMatch(/^(https?:|mailto:)/);
  });

  it("links open in a new tab with rel noopener noreferrer nofollow; an image is a labelled link, never an img", () => {
    const html = renderToStaticMarkup(createElement(MarkdownView, { text: "[site](https://ok.example) ![a cat](https://ok.example/cat.png)" }));
    expect(html).toContain('<a href="https://ok.example/" target="_blank" rel="noopener noreferrer nofollow">site</a>');
    expect(html).toContain('class="md-image-link"');
    expect(html).toContain(">Image: a cat</a>");
    expect(html).not.toContain("<img");
  });

  it("the usual Markdown", () => {
    const html = renderToStaticMarkup(createElement(MarkdownView, {
      text: "# Plan\n\nSome **bold**, *em*, ~~gone~~ and `code`.\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n\n> quoted\n\n---\n\n```js\nlet x = 1 < 2;\n```",
    }));
    expect(html).toBe(
      "<div><h1>Plan</h1><p>Some <strong>bold</strong>, <em>em</em>, <del>gone</del> and <code>code</code>.</p>"
      + "<ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul><ol><li>first</li><li>second</li></ol>"
      + "<blockquote><p>quoted</p></blockquote><hr/><pre><code class=" + Q + "lang-js" + Q + ">let x = 1 &lt; 2;</code></pre></div>",
    );
  });

  it("fenced mermaid and vega-lite are marked for drawing; outside a doc's preview they show as code under a line", () => {
    expect(parseMarkdown("```mermaid\nflowchart TD\n```\n\n```vega-lite\n{}\n```")).toEqual([
      { tag: "pre", attrs: { drawing: "mermaid" }, children: [{ tag: "code", attrs: { className: "lang-mermaid" }, children: ["flowchart TD"] }] },
      { tag: "pre", attrs: { drawing: "chart" }, children: [{ tag: "code", attrs: { className: "lang-vega-lite" }, children: ["{}"] }] },
    ]);
    const html = renderToStaticMarkup(createElement(MarkdownView, { text: "```mermaid\nflowchart TD\n```" }));
    expect(html).toBe('<div><p><span class="md-note">A Mermaid diagram&#x27;s source (diagrams draw in a room&#x27;s documents).</span></p><pre><code class="lang-mermaid">flowchart TD</code></pre></div>');
    // Other fences are plain code, unmarked.
    expect(parseMarkdown("```js\nx\n```")[0]).toEqual({ tag: "pre", children: [{ tag: "code", attrs: { className: "lang-js" }, children: ["x"] }] });
  });

  it("a bare address longer than the 2,100-character window stays whole text, never a link to its first part", () => {
    const long = `https://long.example/${"a".repeat(2_200)}`;
    const nodes = parseMarkdown(`see ${long} here`);
    const seen = { tags: new Set<string>(), attrs: new Set<string>(), hrefs: [] as string[] };
    walk(nodes, seen);
    expect(seen.hrefs).toEqual([]);
    expect(nodes).toEqual([{ tag: "p", children: [`see ${long} here`] }]);
    // One that ends exactly at the window's edge (2,100 characters) is still a link, whole, at the end of the text or
    // before a space.
    const edge = `https://edge.example/${"b".repeat(2_100 - "https://edge.example/".length)}`;
    expect(edge).toHaveLength(2_100);
    for (const src of [edge, `${edge} after`]) {
      const p = parseMarkdown(src)[0] as MdElement;
      expect(p.children[0], src.slice(-6)).toEqual({ tag: "a", attrs: { href: edge }, children: [edge] });
    }
  });

  it("a link's label never holds another link: a bare address or an <address> in it is text", () => {
    expect(parseMarkdown("[see https://a.example/x](https://b.example)")).toEqual([
      { tag: "p", children: [{ tag: "a", attrs: { href: "https://b.example/" }, children: ["see https://a.example/x"] }] },
    ]);
    expect(parseMarkdown("[mail mailto:me@example.test now](https://b.example)")).toEqual([
      { tag: "p", children: [{ tag: "a", attrs: { href: "https://b.example/" }, children: ["mail mailto:me@example.test now"] }] },
    ]);
    expect(parseMarkdown("[go <https://a.example> now](https://b.example)")).toEqual([
      { tag: "p", children: [{ tag: "a", attrs: { href: "https://b.example/" }, children: ["go <https://a.example> now"] }] },
    ]);
    // Emphasis in a label still works, and an address inside it stays text too.
    expect(parseMarkdown("[**https://a.example/x** docs](https://b.example)")).toEqual([
      { tag: "p", children: [{ tag: "a", attrs: { href: "https://b.example/" }, children: [{ tag: "strong", children: ["https://a.example/x"] }, " docs"] }] },
    ]);
    // A label whose target isn't live is a span; an address in it is text there too (one rule for every label).
    expect(parseMarkdown("[see https://a.example/x](javascript:alert(1))")).toEqual([
      { tag: "p", children: [{ tag: "span", children: ["see https://a.example/x"] }, ")"] },
    ]);
    // In the rendered markup: one <a>, never one inside another.
    const html = renderToStaticMarkup(createElement(MarkdownView, { text: "[see https://a.example/x and <https://c.example>](https://b.example)" }));
    expect(html.match(/<a /g)).toHaveLength(1);
    // Outside a label, both still link.
    const outside = parseMarkdown("https://a.example/x and <https://c.example>");
    const seen = { tags: new Set<string>(), attrs: new Set<string>(), hrefs: [] as string[] };
    walk(outside, seen);
    expect(seen.hrefs).toEqual(["https://a.example/x", "https://c.example/"]);
  });

  it("pathological inputs end quickly (no stack overflow, no quadratic scan)", () => {
    const big = 200_000;
    const inputs = ["*".repeat(big), "_a".repeat(big / 2), "[".repeat(big), "`".repeat(big), "**a".repeat(big / 3), "> ".repeat(big / 2),
      "- ".repeat(big / 2), "~~".repeat(big / 2), "[a](".repeat(big / 4), "*a ".repeat(big / 3), "a*".repeat(big / 2), "``a".repeat(big / 3)];
    for (const src of inputs) {
      const t = Date.now();
      parseMarkdown(src);
      expect(Date.now() - t, src.slice(0, 6)).toBeLessThan(1500);
    }
    const nested = Array.from({ length: 200 }, (_, i) => `${"  ".repeat(Math.min(i, 6))}- item ${i}`).join("\n");
    expect(() => parseMarkdown(nested)).not.toThrow();
    expect(() => parseMarkdown(">".repeat(5000) + " deep")).not.toThrow();
  });

  it("B-01: a line of spaces ending where the block rules can't follow doesn't freeze the tab", () => {
    parseMarkdown("# warm\n\n- up");
    const review = ("# " + " ".repeat(2500) + " \n\n").repeat(4); // the security review's body
    let t = performance.now();
    parseMarkdown(review);
    expect(performance.now() - t).toBeLessThan(50);
    const n = 10_000;
    for (const head of ["# ", "###### ", "```", "~~~", "- ", "1. ", "> ", "***"]) {
      for (const run of [" ".repeat(n), "\t".repeat(n), " \t".repeat(n / 2), "#".repeat(n), "`".repeat(n), "~".repeat(n)]) {
        for (const end of [" ", " ", "`", "x"]) {
          const src = `para\n${head}${run}${end}\n\n${head}${run}${end}`;
          t = performance.now();
          parseMarkdown(src);
          expect(performance.now() - t, JSON.stringify(src.slice(0, 12))).toBeLessThan(150);
        }
      }
    }
  });

  it("B-01: headings, fences and items read as before the rules were rewritten", () => {
    const html = (src: string) => renderToStaticMarkup(createElement(MarkdownView, { text: src }));
    expect(parseMarkdown("## Title ##")).toEqual([{ tag: "h2", children: ["Title"] }]);
    expect(parseMarkdown("####### x")).toEqual([{ tag: "p", children: ["####### x"] }]);
    expect(parseMarkdown("#######")).toEqual([{ tag: "h6", children: [] }]);
    expect(parseMarkdown("# a b")).toEqual([{ tag: "p", children: ["# a b"] }]);
    expect(parseMarkdown("``` Mermaid x\na\n```")).toEqual([{ tag: "pre", attrs: { drawing: "mermaid" }, children: [{ tag: "code", attrs: { className: "lang-mermaid" }, children: ["a"] }] }]);
    expect(parseMarkdown("3. c\n4. d")).toEqual([{ tag: "ol", attrs: { start: 3 }, children: [{ tag: "li", children: ["c"] }, { tag: "li", children: ["d"] }] }]);
    expect(html("> q\n- a\n\n~~~\nx\n~~~~")).toContain("<blockquote>");
  });
});
