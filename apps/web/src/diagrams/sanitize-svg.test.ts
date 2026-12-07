// @vitest-environment jsdom
// What: the drawn SVG's last guard (diagrams/sanitize-svg.ts, DESIGN-TOOLS-SPEC D1): a hostile corpus goes in and only
// the safe parts come out: no script, no on* attribute, no element that loads (image, img, iframe, object, embed,
// feImage, animate, set), no link (an <a> is unwrapped, its text kept), href only to `#id`, no url() but `url(#id)`,
// no escape, @import or image-set() in style text, nothing outside the allowlist in a <foreignObject>. What a real
// drawing needs survives: shapes, text, markers, gradients, clip paths, its <style>, a foreignObject's label text.
// Why: everything a doc holds is member text; Mermaid's strict mode and Vega's interpreter are the libraries' guards,
// and this one is ours, the same for both.
// How to tell it works: `npm test -w apps/web`; e2e/diagrams.mjs reads the drawn shadow DOM in Chrome.
// What makes it stale: sanitize-svg.ts's allowlist changing (add the element here, with what it must not carry).
import { describe, expect, it } from "vitest";
import { HTML_ELEMENTS, SVG_ELEMENTS, cleanCss, cleanSvg } from "./sanitize-svg";

const HOSTILE = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" id="d1" viewBox="0 0 100 50" onload="alert(1)" style="max-width: 300px; background: url(https://evil.example/bg.png)">
  <style>@import url("https://evil.example/x.css"); #d1 .n{fill:url(#g);stroke:url( https://evil.example/s )} #d1 .e{background:\\75 rl(https://evil.example/e)} #d1 .i{background:image-set("https://evil.example/i.png" 1x)} #d1 .m{fill:#f2a541}</style>
  <script>alert(1)</script>
  <defs>
    <linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient>
    <linearGradient id="g2" href="https://evil.example/grad.svg#a" xlink:href="#g"/>
    <marker id="arrow" viewBox="0 0 10 10"><path d="M0,0L10,5L0,10z"/></marker>
    <clipPath id="c"><rect width="10" height="10"/></clipPath>
    <filter id="f"><feGaussianBlur stdDeviation="2"/><feImage href="https://evil.example/f.png"/></filter>
  </defs>
  <g class="n" clip-path="url(#c)" filter="url(#f)">
    <rect class="m" width="40" height="20" fill="url(https://evil.example/p.svg#x)" stroke="#000" onclick="alert(1)" onmouseover="alert(2)"/>
    <path d="M0 0 L10 10" marker-end="url(#arrow)"/>
    <text x="5" y="15" style="font-family: Inter; fill: \\75 rl(https://evil.example/t)">Start</text>
  </g>
  <image href="https://evil.example/cat.png" width="10" height="10"/>
  <image xlink:href="https://evil.example/cat2.png"/>
  <use href="#arrow"/><use href="https://evil.example/sprite.svg#a"/><use xlink:href="data:image/svg+xml,&lt;svg onload=alert(1)&gt;"/>
  <a href="javascript:alert(1)"><text x="1" y="40">Linked label</text></a>
  <a xlink:href="https://evil.example/"><text>Second link</text></a>
  <animate attributeName="href" to="javascript:alert(1)"/>
  <set attributeName="onmouseover" to="alert(1)"/>
  <iframe src="https://evil.example"></iframe>
  <foreignObject width="80" height="20">
    <div xmlns="http://www.w3.org/1999/xhtml" class="label" style="color: #f3e9d2; background-image: url(https://evil.example/fo.png)" onclick="alert(1)">
      <span class="nodeLabel"><p>Done <b>now</b><br/>next</p></span>
      <img src="https://evil.example/img.png" onerror="alert(1)"/>
      <iframe src="https://evil.example"></iframe>
      <a href="https://evil.example/">a link</a>
      <object data="https://evil.example/o"></object><embed src="https://evil.example/e"/>
      <form action="https://evil.example/f"><input value="x"/></form>
      <style>body{display:none}</style>
    </div>
  </foreignObject>
  <text><tspan onload="x">Tail</tspan><textPath href="#arrow">along</textPath></text>
  <!-- a comment --><desc>A drawing</desc>
</svg>`;

const all = (root: Element) => [root, ...Array.from(root.querySelectorAll("*"))];

describe("cleanSvg: a hostile drawing comes out with only its safe parts", () => {
  const svg = cleanSvg(HOSTILE)!;
  it("is an svg, built fresh into this document", () => {
    expect(svg).toBeDefined();
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(svg.ownerDocument).toBe(document);
    expect(svg.getAttribute("viewBox")).toBe("0 0 100 50");
    expect(svg.id).toBe("d1");
  });
  it("only allowlisted elements; nothing that loads or runs; no link", () => {
    for (const el of all(svg)) {
      const name = el.localName;
      if (el.namespaceURI === "http://www.w3.org/2000/svg") expect(SVG_ELEMENTS.has(name), name).toBe(true);
      else {
        expect(el.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
        expect(HTML_ELEMENTS.has(name), name).toBe(true);
      }
    }
    for (const bad of ["script", "image", "img", "iframe", "a", "animate", "set", "feImage", "object", "embed", "form", "input"]) {
      expect(svg.getElementsByTagName(bad).length, bad).toBe(0);
    }
  });
  it("no on* attribute, no href but #id, no url() but url(#id), no javascript:, no escape", () => {
    for (const el of all(svg)) {
      for (const a of Array.from(el.attributes)) {
        expect(a.name.toLowerCase().startsWith("on"), `${a.name} on ${el.localName}`).toBe(false);
        expect(["src", "action", "xlink:href", "formaction"]).not.toContain(a.name);
        if (a.localName === "href") expect(a.value, el.localName).toMatch(/^#[\w.:-]+$/);
        for (const m of a.value.matchAll(/url\s*\(\s*['"]?([^'")]*)/gi)) expect(m[1].trim().startsWith("#"), `${a.name}=${a.value}`).toBe(true);
        expect(a.value.toLowerCase()).not.toContain("javascript:");
        expect(a.value).not.toContain("\\");
      }
    }
    expect(svg.outerHTML).not.toContain("evil.example");
  });
  it("style text keeps what draws and loses what loads", () => {
    const css = svg.querySelector("style")!.textContent!;
    expect(css).not.toMatch(/@import|evil|image-set|\\/i);
    expect(css).toContain("fill:url(#g)");
    expect(css).toContain("#d1 .m{fill:#f2a541}");
    expect(svg.getAttribute("style")).toContain("max-width: 300px");
    // The foreignObject's own <style> (HTML, not an allowed label element) is gone.
    expect(svg.querySelector("foreignObject style")).toBeNull();
  });
  it("what a drawing needs survives: shapes, markers, gradients, clip paths, filters, labels, fragment refs", () => {
    expect(svg.querySelector("rect.m")?.getAttribute("width")).toBe("40");
    expect(svg.querySelector("rect.m")?.hasAttribute("fill")).toBe(false); // its outside paint server dropped
    expect(svg.querySelector("path[marker-end]")?.getAttribute("marker-end")).toBe("url(#arrow)");
    expect(svg.querySelector("g.n")?.getAttribute("clip-path")).toBe("url(#c)");
    expect(svg.querySelector("g.n")?.getAttribute("filter")).toBe("url(#f)");
    expect(svg.querySelector("linearGradient#g stop")).not.toBeNull();
    expect(svg.querySelector("linearGradient#g2")?.getAttribute("href")).toBe("#g");
    expect(Array.from(svg.querySelectorAll("use")).map((u) => u.getAttribute("href"))).toEqual(["#arrow", null, null]);
    expect(svg.querySelector("textPath")?.getAttribute("href")).toBe("#arrow");
    const text = svg.textContent!.replace(/\s+/g, " ");
    for (const t of ["Start", "Linked label", "Second link", "Done now", "next", "a link", "Tail", "along", "A drawing"]) expect(text, t).toContain(t);
    const fo = svg.querySelector("foreignObject div")!;
    expect(fo.getAttribute("style")).toContain("color: #f3e9d2");
    expect(fo.getAttribute("style")).not.toContain("evil");
    expect(fo.querySelector("p b")?.textContent).toBe("now");
    expect(fo.querySelector("br")).not.toBeNull();
  });
  it("markup with no svg answers undefined; text around it is ignored", () => {
    expect(cleanSvg("<div>no drawing</div>")).toBeUndefined();
    expect(cleanSvg("<script>alert(1)</script>")).toBeUndefined();
    expect(cleanSvg("hello <svg><rect width='1'/></svg>")?.querySelector("rect")).not.toBeNull();
  });
});

// Review card #7 (Juno, 2026-12-05): a shadow root scopes selectors, not pixels. A drawing whose SVG or style says
// position:fixed;inset:0 could cover the app (a fake banner, a layer eating clicks meant for the bell). The host
// contains its paint (Drawing.css, e2e/diagrams.mjs measures it); here, the positioning itself never survives.
describe("a drawing can't place itself over the page", () => {
  it("style text loses position, inset, top/left/right/bottom, z-index and :host; the rest stays (!important too: Mermaid's classDef colours need it)", () => {
    const out = cleanCss(":host{position:fixed} :host(.x) svg{inset:0} svg{position:fixed!important;inset:0;top:0;left:0;right:0;bottom:0;z-index:99999;inset-inline-start:0;fill:#f00} .a{padding-top:2px;margin-left:1px;text-anchor:middle; TOP : 5px} .b>*{fill:#0f0 !important}");
    expect(out).not.toMatch(/position|inset|z-index|:host/i);
    expect(out).not.toMatch(/(^|[;{\s])(top|left|right|bottom)\s*:/i);
    for (const kept of ["fill:#f00", "padding-top:2px", "margin-left:1px", "text-anchor:middle", "fill:#0f0 !important"]) expect(out).toContain(kept);
  });
  it("an svg that says position:fixed;inset:0, inline and in a <style>, comes out without it (its size stays: the host clips it)", () => {
    const svg = cleanSvg(`<svg viewBox="0 0 10 10" style="position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647">
      <style>svg{position:fixed;inset:0;width:100vw;height:100vh} :host{position:fixed;inset:0} #x{z-index:9}</style>
      <foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml" style="position:fixed;top:0;left:0;width:100vw;height:100vh">Approve</div></foreignObject>
      <rect style="position:absolute;top:-999px" width="5" height="5"/></svg>`)!;
    for (const el of [svg, ...Array.from(svg.querySelectorAll("*"))]) {
      expect(el.getAttribute("style") ?? "", el.localName).not.toMatch(/position|inset|z-index|(^|[;\s])(top|left|right|bottom)\s*:/i);
    }
    expect(svg.querySelector("style")!.textContent).not.toMatch(/position|inset|z-index|:host/i);
    expect(svg.getAttribute("style")).toContain("width:100vw");
    expect(svg.textContent).toContain("Approve");
  });
});

describe("filter cost is capped", () => {
  it("feGaussianBlur and feDropShadow stdDeviation at most 20, feMorphology radius at most 10, none below 0", () => {
    const svg = cleanSvg(`<svg><defs><filter id="f">
      <feGaussianBlur stdDeviation="5000"/><feGaussianBlur stdDeviation="3 1e9"/><feDropShadow dx="2" dy="2" stdDeviation="900"/>
      <feMorphology operator="dilate" radius="400 -3"/><feMorphology radius="4"/><feGaussianBlur stdDeviation="2.5"/>
    </filter></defs><rect filter="url(#f)" width="5" height="5"/></svg>`)!;
    const blurs = Array.from(svg.querySelectorAll("feGaussianBlur")).map((e) => e.getAttribute("stdDeviation"));
    expect(blurs).toEqual(["20", "3 20", "2.5"]);
    expect(svg.querySelector("feDropShadow")?.getAttribute("stdDeviation")).toBe("20");
    expect(Array.from(svg.querySelectorAll("feMorphology")).map((e) => e.getAttribute("radius"))).toEqual(["10 0", "4"]);
  });
  it("CSS blur() and drop-shadow() lengths at most 20px (other units 0px); colours untouched", () => {
    const out = cleanCss(".a{filter:blur(400px)} .b{filter:drop-shadow(0 0 300px rgba(10,200,30,0.5)) blur(2px)} .c{filter:blur(50vw)} .d{filter:drop-shadow(-90px 4px 3px #000)}");
    expect(out).toContain("blur(20px)");
    expect(out).toContain("drop-shadow(0 0 20px rgba(10,200,30,0.5))");
    expect(out).toContain("blur(2px)");
    expect(out).toContain("blur(0px)");
    expect(out).toContain("drop-shadow(-20px 4px 3px #000)");
  });
});

describe("cleanCss", () => {
  it("drops escapes, @import, url() to anything but #id, image-set(), expression(), javascript:", () => {
    const out = cleanCss("@import 'x.css'; a{fill:url(#ok);b:url(//e);c:URL( \"https://e\" );d:u\\72l(x);e:image-set('a' 1x);f:expression(alert(1));g:javascript:alert(1);h:url(  '#also-ok' )}");
    expect(out).not.toMatch(/@import|\/\/e|https|\\|image-set|expression|javascript/i);
    expect(out).toContain("fill:url(#ok)");
    expect(out).toContain("url(  '#also-ok' )");
    // An unclosed url( to the web is made invalid too.
    expect(cleanCss("a{b:url(https://e")).not.toMatch(/url\(/i);
  });
  it("review B-05: a loading call split around a token that is taken out never comes back together (one pass deleted the token after url() was checked)", () => {
    for (const css of [
      "a{fill:urjavascript:l(https://e.example/p.png)}",
      "a{fill:urvbscript:l(https://e.example/p.png)}",
      "a{fill:ur-moz-bindingl(https://e.example/p.png)}",
      "a{fill:urbehavior:l(https://e.example/p.png)}",
      "a{b:ur;position:fixed;l(https://e.example/p.png)}",
      "a{b:urposition:x;l(https://e.example/p.png)}",
      "a{fill:image-sjavascript:et('https://e.example/p.png' 1x)}",
      "@imjavascript:port 'https://e.example/x.css'; a{fill:red}",
      "a{fill:urjavascript:javascript:l(https://e.example/p.png)}",
    ]) {
      const out = cleanCss(css);
      expect(out, css).not.toMatch(/(url|image-set|image)\s*\(|@import/i);
    }
  });
});
