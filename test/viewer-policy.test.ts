import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse, serialize } from "parse5";
import { readingView } from "../src/extension/viewer/policy";
import { parseTrailer } from "../src/verify-core/trailer";

const encoder = new TextEncoder();
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function preview(bytes: Uint8Array): string {
  const result = readingView(bytes);
  assert.equal(result.allowed, true);
  assert.match(result.srcdoc, /<meta\b[^>]*content-security-policy[^>]*default-src 'none'/i);
  assert.doesNotMatch(result.srcdoc, /<script\b/i);
  return result.srcdoc;
}

function blocked(bytes: Uint8Array, label: string) {
  const result = readingView(bytes);
  assert.equal(result.allowed, false, label);
  assert.ok(result.reason.trim(), label);
  assert.ok(!("srcdoc" in result), label);
}

test("only the reading surface gets a keyboard stop", () => {
  const html = preview(encoder.encode('<body tabindex="4"><p tabindex="2">Read</p></body>'));
  assert.match(html, /<body tabindex="0"><p>Read<\/p>/);
  assert.equal(html.match(/tabindex/g)?.length, 1);
});

test("the signed fixture's prefix retains headings and Unicode in the reading view", () => {
  const signed = readFileSync(join(__dirname, "fixtures", "index.html"));
  const { payload } = parseTrailer(signed);
  const html = preview(payload);
  assert.match(html, /<h1>Lorem Ipsum — Index<\/h1>/);
  assert.match(html, /Lorem ipsum dolor sit amet/);
  assert.doesNotMatch(html, /ATTEST EVIDENCE/);
});

test("keeps text and embedded raster images while removing navigation and author presentation", () => {
  const html = preview(encoder.encode(`<!doctype html><html><head>
    <meta charset="utf-8"><meta name="description" content="author metadata">
    <link rel="canonical" href="https://example.org/post">
    <style>p {color: tomato}</style></head><body>
    <!-- author note --><h2 id="section" class="headline">Résumé</h2>
    <p style="display: none"><a href="https://example.org/details">Read more</a>
    &lt;em&gt;A &amp; B&lt;/em&gt;</p>
    <img src="${png}" alt="pixel"></body></html>`));
  assert.match(html, /<h2>Résumé<\/h2>/);
  assert.match(html, /Read more/);
  assert.match(html, /&lt;em&gt;A &amp; B&lt;\/em&gt;/);
  assert.ok(html.includes(png));
  assert.doesNotMatch(html, /author metadata|author note|example\.org|tomato|<link\b|\s(?:style|id|class|href)=/i);
});

test("preformatted line breaks survive the preview's second HTML parse", () => {
  for (const count of [0, 1, 2, 3]) {
    const lines = "\n".repeat(count);
    const sample = `<pre>${lines}text</pre><pre><code>${lines}nested</code></pre>`;
    const rendered = serialize(parse(preview(encoder.encode(sample))));
    const expected = `<pre>${lines.slice(1)}text</pre><pre><code>${lines}nested</code></pre>`;
    assert.ok(rendered.includes(expected), `${count} leading line feeds`);
  }
});

test("ordered lists keep native labels, start, direction and explicit item values", () => {
  for (const type of ["1", "a", "A", "i", "I", "", " a", "decimal", "ii"]) {
    const html = `<ol type="${type}" start="7" reversed class="custom"><li value="4" type="a">Item</li></ol>`;
    const label = ["1", "a", "A", "i", "I"].includes(type) ? ` type="${type}"` : "";
    assert.ok(preview(encoder.encode(html)).includes(
      `<ol${label} start="7" reversed=""><li value="4">Item</li></ol>`), type);
  }
});

test("smol notes keep their text and numbering without checkbox controls", () => {
  const html = preview(encoder.encode(`<html lang="ar" dir="rtl"><body>
    <ol start="3" reversed><li value="2">ملاحظة<span><input type="checkbox" id="cb1" />
    <label for="cb1"><sup>1</sup></label><span>النص</span></span></li></ol></body></html>`));
  assert.match(html, /<body lang="ar" dir="rtl" tabindex="0">/);
  assert.match(html, /<ol start="3" reversed=""><li value="2">ملاحظة/);
  assert.match(html, /<sup>1<\/sup>.*النص/);
  assert.doesNotMatch(html, /<input|<label|cb1/);
});

test("expands disclosures, keeps their contents and replaces paired toggle labels", () => {
  const out = preview(encoder.encode(`<details class="toc" open>
    <summary id="heading"><span>Show contents</span><span>Hide contents</span> · 2 sections</summary>
    <ol><li><a href="#a">Start</a></li><li>End</li></ol>
    <details lang="fr"><summary><em>Note</em></summary>Texte</details></details>`));
  assert.match(out, /<div class="summary">Contents · 2 sections<\/div>/);
  assert.match(out, /<ol><li><a>Start<\/a><\/li><li>End<\/li><\/ol>/);
  assert.match(out, /<div lang="fr"><div class="summary"><em>Note<\/em><\/div>Texte<\/div>/);
  assert.doesNotMatch(out, /<details|<summary|Show contents|Hide contents|href=|id=/);
  for (const content of ["<script>void 0</script>", "<img src='picture.png'>", "<button>Open</button>"]) {
    blocked(encoder.encode(`<details><summary>More</summary>${content}</details>`), content);
  }
  blocked(encoder.encode("<summary>Orphan</summary>"), "summary without details");
});

const symbol = `<svg role="img" viewBox="0 0 20 20" style="width: 2em" xmlns="http://www.w3.org/2000/svg" version="1.1">
  <title>Triangle &amp; point</title>
  <path d="m 2,2 16,0 -8,16 z" id="marker" style="fill:#c00"/>
</svg>`;

test("rebuilds a titled polygon with just its geometry and solid color", () => {
  const out = preview(encoder.encode(`<p>Mark ${symbol} here</p>`));
  assert.match(out, /<svg role="img" viewBox="0 0 20 20" width="1em" height="1em">/);
  assert.match(out, /<title>Triangle &amp; point<\/title><path d="m 2,2 16,0 -8,16 z" fill="#c00"><\/path><\/svg> here/);
  assert.doesNotMatch(out, /\s(?:style|id|xmlns|version)=/);
  const hex = preview(encoder.encode(symbol.replace('style="fill:#c00"', 'fill="#0A63cb"')));
  assert.match(hex, /fill="#0A63cb"/);
});

test("other SVG structures, handlers, references and unsupported styles block display", () => {
  for (const [part, replacement] of [
    ["<svg ", '<svg onload="void 0" '],
    ["<title>", "<title><em>More</em>"],
    ["<path ", '<path onclick="void 0" '],
    ["<path ", '<path href="#other" '],
    ["</svg>", '<use href="#marker"/></svg>'],
    ["/>", "><animate/></path>"],
    ["0 0 20 20", "0 0 0 20"],
    ["m 2,2 16,0 -8,16 z", "M 2,2"],
    ["fill:#c00", "fill:url(#pattern)"],
    ["fill:#c00", "fill:#c00;stroke:blue"],
  ] as const) {
    blocked(encoder.encode(symbol.replace(part, replacement)), replacement);
  }
});

test("active, interactive, foreign and externally loaded content prevents a preview", () => {
  for (const markup of [
    "<script>void 0</script>", '<body onload="void 0">Hello</body>', '<p onclick="void 0">Hello</p>',
    "<svg></svg>", "<math></math>", '<meta http-equiv="refresh" content="10">',
    '<img src="https://example.org/photo.png">', '<img src="photo.png">',
    `<img src="${png}" srcset="photo.png 2x">`, '<img src="data:image/svg+xml;base64,PHN2Zy8+">',
    "<form></form>", "<input>", '<input type="checkbox" id="cb1" name="test">',
    "<button>Go</button>", "<iframe></iframe>", "<object></object>", "<embed>",
    '<link rel="stylesheet" href="site.css">', '<base href="https://example.org/">',
  ]) {
    blocked(encoder.encode(`<!doctype html><html>${markup}</html>`), markup);
  }
});

test("invalid UTF-8 and NUL are rejected before HTML parsing can replace them", () => {
  blocked(Uint8Array.of(0x41, 0xff, 0x42), "invalid UTF-8");
  blocked(encoder.encode("<p>A\0B</p>"), "NUL");
});
