import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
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

test("smol notes keep their text and numbering without checkbox controls", () => {
  const html = preview(encoder.encode(`<html lang="ar" dir="rtl"><body>
    <ol start="3" reversed><li value="2">ملاحظة<span><input type="checkbox" id="cb1" />
    <label for="cb1"><sup>1</sup></label><span>النص</span></span></li></ol></body></html>`));
  assert.match(html, /<body lang="ar" dir="rtl">/);
  assert.match(html, /<ol start="3" reversed=""><li value="2">ملاحظة/);
  assert.match(html, /<sup>1<\/sup>.*النص/);
  assert.doesNotMatch(html, /<input|<label|cb1/);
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
