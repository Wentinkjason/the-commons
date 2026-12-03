// The doc preview's Markdown (components/markdown.ts, drawn by MarkdownView.tsx): PHASE3-SPEC D3's "a hostile Markdown
// corpus produces a parsed DOM with only allowed tags, no on* and no non-http(s)/mailto href". The nodes are the DOM to
// be (MarkdownView makes exactly one element per node, with only the attributes checked here); the rendered markup is
// also checked through react-dom/server for the same three things. e2e/docs.mjs reads the real DOM in Chrome.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MD_TAGS, parseMarkdown, type MdNode } from "./markdown";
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
    for (const a of seen.attrs) expect(["href", "className", "start"]).toContain(a);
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

  it("fenced mermaid and vega-lite show as code with a line saying drawings come later", () => {
    const html = renderToStaticMarkup(createElement(MarkdownView, { text: "```mermaid\nflowchart TD\n```" }));
    expect(html).toContain("A Mermaid diagram&#x27;s source. Drawings come in a later update.");
    expect(html).toContain('<pre><code class="lang-mermaid">flowchart TD</code></pre>');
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
});
