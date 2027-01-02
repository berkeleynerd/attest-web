import { html, parse, serializeOuter, type DefaultTreeAdapterTypes as Tree } from "parse5";

type View = { allowed: true; srcdoc: string } | { allowed: false; reason: string };

const readable = new Set(`
  html head body header main footer article aside nav section address div p h1 h2 h3 h4 h5 h6
  br hr wbr blockquote pre code kbd samp var cite q em strong small s b i u span sub sup
  ins del mark dfn abbr time bdi bdo ruby rt rp a ol ul li dl dt dd figure figcaption img
  table caption colgroup col thead tbody tfoot tr th td
`.trim().split(/\s+/));
const raster = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/]+={0,2}$/i;
const header = `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
  body { margin: auto; padding: 2rem 5%; max-width: 68ch; color: #192f37; background: white;
         font: 1.125rem/1.65 Georgia, serif; overflow-wrap: anywhere }
  :root { color-scheme: light dark }
  body:focus-visible { outline: 2px solid currentColor; outline-offset: -3px }
  h1,h2,h3,h4,h5,h6 { line-height: 1.2 }
  body > :first-child { margin-top: 0 }
  @media (prefers-color-scheme: dark) {
    body { color: #e8f5f4; background: #18292d }
    body pre, body .note + span { color: #c9e2e0; background: #243a3e }
  }
  img { max-width: 100%; height: auto }
  pre { overflow: auto; padding: 1em; background: #f2f6f5 }
  blockquote { border-inline-start: 3px solid #9fbdb7; margin-inline: 0; padding-inline-start: 1.5em }
  .note + span { margin-inline: .4em; font-size: .9em; color: #46615b; background: #f2f6f5 }
  .summary { font-weight: bold; margin-block: 1em .5em }
  table { border-collapse: collapse }
  th,td { border: 1px solid #bdcdca; padding: .3em .6em }
</style></head>`;

// Rebuild a small inline symbol from geometry and a solid color. Keep no
// author styles, resource references, IDs or other SVG content.
function restrictSymbol(svg: Tree.Element): void {
  const parts = svg.childNodes.filter(n => !("value" in n && !n.value.trim()));
  const [title, path] = parts;
  if (parts.length !== 2 || !title || !("tagName" in title) || title.tagName !== "title" ||
      !path || !("tagName" in path) || path.tagName !== "path" ||
      title.namespaceURI !== html.NS.SVG || path.namespaceURI !== html.NS.SVG ||
      title.attrs.length || title.childNodes.length !== 1 || path.childNodes.length ||
      svg.attrs.some(a => !["role", "viewBox", "style", "xmlns", "version", "width", "height"].includes(a.name)) ||
      path.attrs.some(a => !["d", "id", "style", "fill"].includes(a.name))) {
    throw new Error("Unsupported SVG structure");
  }
  const text = title.childNodes[0];
  const viewBox = svg.attrs.find(a => a.name === "viewBox")?.value.trim();
  const d = path.attrs.find(a => a.name === "d")?.value.trim();
  const style = path.attrs.find(a => a.name === "style")?.value.trim();
  const fill = style === undefined ? path.attrs.find(a => a.name === "fill")?.value
    : /^fill\s*:\s*(#[a-f0-9]+)\s*;?$/i.exec(style)?.[1];
  // One closed polygon, expressed as a move followed by implicit straight lines.
  if (!text || !("value" in text) || !text.value.trim() ||
      !viewBox || !/^0\s+0\s+[1-9]\d{0,4}\s+[1-9]\d{0,4}$/.test(viewBox) ||
      !d || d.length > 4096 || !/^[Mm]\s*-?\d{1,5},-?\d{1,5}(?:\s+-?\d{1,5},-?\d{1,5}){2,}\s*[Zz]$/.test(d) ||
      !fill || !/^#[a-f0-9]{3}(?:[a-f0-9]{3})?$/i.test(fill)) {
    throw new Error("Unsupported SVG symbol");
  }
  svg.childNodes = [title, path];
  svg.attrs = [{ name: "role", value: "img" }, { name: "viewBox", value: viewBox },
    { name: "width", value: "1em" }, { name: "height", value: "1em" }];
  path.attrs = [{ name: "d", value: d }, { name: "fill", value: fill }];
}

// Some summaries contain two alternating CSS labels for the same control.
// In the always-expanded reader replace just that pair, retaining the count.
function expandSummary(summary: Tree.Element): void {
  const [show, hide] = summary.childNodes;
  function label(node: Tree.ChildNode | undefined, action: string): boolean {
    if (!node || !("tagName" in node) || node.tagName !== "span" || node.childNodes.length !== 1) return false;
    const text = node.childNodes[0];
    return !!text && "value" in text && text.value === action + " contents";
  }
  if (label(show, "Show") && label(hide, "Hide")) {
    summary.childNodes.splice(0, 2, { nodeName: "#text", value: "Contents", parentNode: summary });
  }
}

// Work on a plain data tree. No part of the input enters a browser DOM until
// the entire tree passes and only the retained elements have been serialized.
function restrict(parent: Tree.ParentNode): void {
  parent.childNodes = parent.childNodes.filter(node => {
    if (!("tagName" in node)) return node.nodeName === "#text";
    const { tagName, attrs } = node;
    const attr = (name: string) => attrs.find(a => a.name === name)?.value;
    if (node.namespaceURI === html.NS.SVG && tagName === "svg") {
      restrictSymbol(node);
      return true;
    }
    if (node.namespaceURI !== html.NS.HTML || attrs.some(a => a.name.startsWith("on"))) {
      throw new Error("Unsupported markup");
    }
    // Author CSS is never evaluated. Links become inert text and metadata
    // (including smol's canonical URL) does not enter the reading view.
    if (tagName === "title" || tagName === "style") return false;
    if (tagName === "meta" && attr("http-equiv") === undefined &&
        (attr("charset") ?? "utf-8").toLowerCase() === "utf-8") return false;
    if (tagName === "link" && attr("rel")?.toLowerCase() === "canonical") return false;
    // Check even content that started out closed before replacing its controls.
    if (tagName === "details" || tagName === "summary") {
      if (tagName === "summary" && (!("tagName" in parent) || parent.tagName !== "details")) {
        throw new Error("Unexpected summary");
      }
      restrict(node);
      node.nodeName = node.tagName = "div";
      node.attrs = attrs.filter(a => a.name === "lang" || a.name === "dir");
      if (tagName === "summary") {
        expandSummary(node);
        node.attrs.push({ name: "class", value: "summary" });
      }
      return true;
    }
    // Expand smol's numbered notes inline, without their checkbox controls.
    if (tagName === "input" && attrs.length === 2 && attr("type") === "checkbox" &&
        /^cb[0-9]+$/.test(attr("id") ?? "")) return false;
    if (tagName === "label" && attrs.length === 1 && /^cb[0-9]+$/.test(attr("for") ?? "")) {
      node.nodeName = node.tagName = "span";
      node.attrs = [{ name: "class", value: "note" }];
      restrict(node);
      return true;
    }
    if (!readable.has(tagName)) throw new Error("Unsupported element");
    if (tagName === "img" && (!raster.test(attr("src") ?? "") || attr("srcset") !== undefined)) {
      throw new Error("Unsupported image");
    }
    node.attrs = attrs.filter(({ name, value }) =>
      name === "lang" || name === "dir" ||
      (tagName === "img" && (name === "src" || name === "alt")) ||
      ((tagName === "td" || tagName === "th") && (name === "colspan" || name === "rowspan")) ||
      (tagName === "ol" && (name === "start" || name === "reversed" ||
        (name === "type" && ["1", "a", "A", "i", "I"].includes(value)))) ||
      (tagName === "li" && name === "value"));
    restrict(node);
    // The frame's HTML parser consumes one LF immediately after <pre>.
    // Restore that LF only when the filtered text starts with one.
    if (tagName === "pre") {
      const first = node.childNodes[0];
      if (first && "value" in first && first.value.startsWith("\n")) first.value = "\n" + first.value;
    }
    return true;
  });
}

export function readingView(payload: Uint8Array): View {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    if (text.includes("\0")) throw new Error("NUL");
  } catch {
    return { allowed: false, reason: "The reader requires UTF-8 text without NUL characters." };
  }
  try {
    const tree = parse(text);
    restrict(tree);
    const root = tree.childNodes.find((n): n is Tree.Element => n.nodeName === "html");
    const body = root?.childNodes.find((n): n is Tree.Element => n.nodeName === "body");
    if (!root || !body) throw new Error("Missing body");
    for (const attr of root.attrs) {
      if (!body.attrs.some(a => a.name === attr.name)) body.attrs.push(attr);
    }
    // Only the reader sets focus order, after removing author attributes.
    // This lets Tab and Page Down reach passive text in both browser engines.
    body.attrs.push({name: "tabindex", value: "0"});
    return { allowed: true, srcdoc: header + serializeOuter(body) + "</html>" };
  } catch {
    return { allowed: false, reason: "This page contains markup or resources outside the offline reading policy." };
  }
}
