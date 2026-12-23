/** Deterministic, safe fixes for local HTML. No LLM required.
 *  Anything needing human judgement is flagged TODO, never invented.
 *
 *  parse5 is only used to locate elements. Fixes are text splices at source
 *  offsets, so every byte that is not being fixed stays exactly as written. */
import { parse, parseFragment, type DefaultTreeAdapterTypes as Tree } from "parse5";

export interface FixResult { output: string; applied: string[]; todos: string[]; }

/** Replace source[start, end) with text. */
interface Splice { start: number; end: number; text: string; }
/** `start` and `end` are offsets into the source. */
interface Range { start: number; end: number; }

const HTML_NS = "http://www.w3.org/1999/xhtml";
const PARSE_OPTIONS = { sourceCodeLocationInfo: true };
const IMG_TODO_ATTR = `data-tabstop-todo="describe this image, or keep alt='' if decorative"`;
const UNLABELLABLE_INPUTS = new Set(["hidden", "submit", "button", "reset", "image"]);
const JSX_TODO = "This looks like JSX/TSX, which tabstop cannot safely edit yet. Nothing was changed: run the fix on the rendered HTML instead.";

export function fixHtml(source: string): FixResult {
  // A byte order mark would otherwise be parsed as text ahead of <html>.
  if (source.startsWith("\uFEFF")) {
    const result = fixHtml(source.slice(1));
    return { ...result, output: "\uFEFF" + result.output };
  }
  if (looksLikeJsx(source)) return { output: source, applied: [], todos: [JSX_TODO] };

  const elements = elementsOf(parseDocumentOrFragment(source));
  const labelled = labelledElements(elements);
  const splices: Splice[] = [];
  const applied: string[] = [];
  const todos: string[] = [];
  const counts = { alt: 0, tabindex: 0, rel: 0 };
  const labels: string[] = [];
  const seen = new Set<number>();

  for (const el of elements) {
    const tag = startTagOf(source, el);
    // Implied elements have no source; reconstructed ones repeat an earlier tag.
    if (!tag || seen.has(tag.start)) continue;
    seen.add(tag.start);

    const additions: string[] = [];
    const isHtml = el.namespaceURI === HTML_NS;
    const name = el.tagName;

    // 1. Document language.
    if (isHtml && name === "html" && !attr(el, "lang")?.trim()) {
      const language = declaredLanguage(elements);
      if (language) {
        const existing = tag.attrs.lang;
        const text = `lang="${language}"`;
        if (existing) splices.push({ ...existing, text });
        else additions.push(text);
        applied.push(`Added ${text} to <html> from the language the page already declares`);
      } else {
        todos.push('<html> needs a lang attribute: add the language the page is written in, e.g. lang="en"');
      }
    }

    // 2. Image alt placeholders (flagged, not invented).
    if (isHtml && name === "img" && attr(el, "alt") === undefined && !isHiddenOrDecorative(el)) {
      const src = describeSource(el);
      if (["aria-label", "aria-labelledby", "title"].some(a => attr(el, a)?.trim())) {
        // alt="" would mark the image decorative and discard the author's name.
        todos.push(`Image ${src} has a name but no alt attribute: move that text into alt`);
      } else {
        additions.push('alt=""');
        if (attr(el, "data-tabstop-todo") === undefined) additions.push(IMG_TODO_ATTR);
        todos.push(`Image ${src} needs real alt text (placeholder alt="" inserted)`);
        counts.alt++;
      }
    }

    // 3. Form control names, taken only from the author's own placeholder.
    if (isHtml && needsLabel(el) && !labelled.has(el)) {
      const placeholder = attr(el, "placeholder");
      if (placeholder?.trim()) {
        const existing = tag.attrs["aria-label"];
        const text = `aria-label="${escapeAttribute(placeholder)}"`;
        if (existing) splices.push({ ...existing, text });
        else additions.push(text);
        labels.push(`Added aria-label="${placeholder}" to <${name}> from its placeholder (prefer a visible <label>)`);
      } else {
        const id = attr(el, "id"), field = attr(el, "name");
        todos.push(`<${name}>${id ? ` #${id}` : ""}${field ? ` name="${field}"` : ""} needs a human-written label`);
      }
    }

    // 4. Positive tabindex.
    const tabindex = tag.attrs.tabindex;
    if (tabindex && /^[\t\n\f\r ]*\+?0*[1-9]/.test(attr(el, "tabindex") ?? "")) {
      // Removing one of two tabindex attributes would bring the second to life.
      if (isNativelyFocusable(el) && !repeats(source, tag, "tabindex"))
        splices.push(removal(source, tabindex));
      else splices.push({ ...tabindex, text: 'tabindex="0"' });
      counts.tabindex++;
    }

    // 5. target=_blank rel hardening (a11y-adjacent, safe).
    if ((name === "a" || name === "area") && attr(el, "target")?.toLowerCase() === "_blank") {
      const rel = attr(el, "rel");
      const tokens = (rel ?? "").toLowerCase().split(/\s+/);
      if (!tokens.includes("noopener") && !tokens.includes("noreferrer")) {
        const existing = tag.attrs.rel;
        if (existing) splices.push(appendRel(source, existing, rel ?? ""));
        else additions.push('rel="noopener"');
        counts.rel++;
      }
    }

    if (additions.length) {
      const at = tag.insertAt;
      splices.push({ start: at, end: at, text: additions.map(a => ` ${a}`).join("") });
    }
  }

  if (counts.alt) applied.push(`Added alt="" placeholders to ${counts.alt} image(s), flagged data-tabstop-todo`);
  applied.push(...labels);
  if (counts.tabindex) applied.push(`Neutralised ${counts.tabindex} positive tabindex value(s) — verify DOM order gives a logical tab sequence`);
  if (counts.rel) applied.push(`Added rel="noopener" to ${counts.rel} target="_blank" link(s)`);

  return { output: applySplices(source, splices), applied, todos };
}

// ---- source editing ----------------------------------------------------

function applySplices(source: string, splices: Splice[]): string {
  // Back to front, so earlier offsets stay valid.
  return [...splices]
    .sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce((out, s) => out.slice(0, s.start) + s.text + out.slice(s.end), source);
}

/** Delete an attribute along with the whitespace in front of it. */
function removal(source: string, { start, end }: Range): Splice {
  while (/\s/.test(source[start - 1])) start--;
  // Keep a separator if the neighbours would otherwise run together.
  return { start, end, text: /[\s/>]/.test(source[end]) ? "" : " " };
}

function appendRel(source: string, range: Range, value: string): Splice {
  const raw = source.slice(range.start, range.end);
  // Quoted and non-empty: insert inside the quotes, leaving the tokens as written.
  if (value.trim() && /=\s*(["'])[\s\S]*\1$/.test(raw))
    return { start: range.end - 1, end: range.end - 1, text: " noopener" };
  const merged = value.trim() ? `${value} noopener` : "noopener";
  return { ...range, text: `rel="${escapeAttribute(merged)}"` };
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ---- parsing -----------------------------------------------------------

/** Only a source with its own <html> tag is a document; anything else is parsed
 *  as a fragment so that e.g. bare table rows are not discarded. */
function parseDocumentOrFragment(source: string): Tree.Document | Tree.DocumentFragment {
  const document = parse(source, PARSE_OPTIONS);
  const root = document.childNodes.find(n => n.nodeName === "html") as Tree.Element | undefined;
  return root?.sourceCodeLocation?.startTag ? document : parseFragment(source, PARSE_OPTIONS);
}

/** All nodes in document order. <template> content is deliberately not visited. */
function nodesOf(root: Tree.ParentNode): Tree.ChildNode[] {
  const nodes: Tree.ChildNode[] = [];
  const stack = [...root.childNodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    nodes.push(node);
    if ("childNodes" in node) for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  return nodes;
}

const isElement = (node: Tree.Node): node is Tree.Element => "tagName" in node;
const elementsOf = (root: Tree.ParentNode) => nodesOf(root).filter(isElement);

/** Attribute value by source name, e.g. "xml:lang". */
function attr(el: Tree.Element, name: string): string | undefined {
  return el.attrs.find(a => (a.prefix ? `${a.prefix}:${a.name}` : a.name) === name)?.value;
}

/** Source positions of an element's start tag, or undefined if it was implied. */
function startTagOf(source: string, el: Tree.Element) {
  const location = el.sourceCodeLocation?.startTag;
  if (!location) return undefined;
  const { startOffset: start, endOffset: end } = location;
  const attrs: Record<string, Range> = {};
  // New attributes go after the last one, ahead of any "/>" or ">".
  let insertAt = start + /^<[^\t\n\f\r />]+/.exec(source.slice(start, end))![0].length;
  for (const [name, a] of Object.entries(el.sourceCodeLocation!.attrs ?? {})) {
    attrs[name] = { start: a.startOffset, end: a.endOffset };
    insertAt = Math.max(insertAt, a.endOffset);
  }
  return { start, end, attrs, insertAt };
}

/** Whether the start tag writes an attribute twice (the parser keeps only the first). */
function repeats(source: string, tag: Range, name: string): boolean {
  const unquoted = source.slice(tag.start, tag.end).replace(/=\s*("[^"]*"|'[^']*')/g, "= ");
  return (unquoted.match(new RegExp(`(?<=[\\s/])${name}(?=[\\s=/>])`, "gi"))?.length ?? 0) > 1;
}

// ---- element rules -----------------------------------------------------

/** The language the author already states elsewhere (xml:lang, Content-Language or
 *  og:locale). Never a default: a wrong lang is worse for screen readers than none. */
function declaredLanguage(elements: Tree.Element[]): string | undefined {
  const root = elements.find(el => el.tagName === "html");
  const meta = (key: string, value: string) =>
    elements.find(el => el.tagName === "meta" && attr(el, key)?.toLowerCase() === value);
  const candidates = [
    root && attr(root, "xml:lang"),
    ...[meta("http-equiv", "content-language"), meta("property", "og:locale")].map(el => el && attr(el, "content")),
  ];
  return candidates.map(c => c?.trim().replace(/_/g, "-")).find(c => c && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(c));
}

function isHiddenOrDecorative(el: Tree.Element): boolean {
  const role = attr(el, "role")?.trim().split(/\s+/)[0].toLowerCase();
  if (role === "presentation" || role === "none") return true;
  for (let node: Tree.Node | null = el; node && isElement(node); node = node.parentNode)
    if (attr(node, "aria-hidden")?.toLowerCase() === "true") return true;
  return false;
}

const inputType = (el: Tree.Element) => attr(el, "type")?.toLowerCase() ?? "text";

function needsLabel(el: Tree.Element): boolean {
  if (el.tagName === "input") { if (UNLABELLABLE_INPUTS.has(inputType(el))) return false; }
  else if (el.tagName !== "select" && el.tagName !== "textarea") return false;
  return !["aria-label", "aria-labelledby", "title"].some(a => attr(el, a)?.trim());
}

function isLabelable(el: Tree.Element): boolean {
  if (el.tagName === "input") return inputType(el) !== "hidden";
  return ["button", "meter", "output", "progress", "select", "textarea"].includes(el.tagName);
}

/** Controls that a <label> with some text already names. */
function labelledElements(elements: Tree.Element[]): Set<Tree.Element> {
  const byId = new Map<string, Tree.Element>();
  for (const el of elements) {
    const id = attr(el, "id");
    if (id && !byId.has(id)) byId.set(id, el);
  }
  const labelled = new Set<Tree.Element>();
  for (const label of elements) {
    if (label.tagName !== "label" || !hasText(label)) continue;
    const id = attr(label, "for");
    const control = id !== undefined ? byId.get(id) : elementsOf(label).find(isLabelable);
    if (control) labelled.add(control);
  }
  return labelled;
}

function hasText(node: Tree.ChildNode): boolean {
  if (node.nodeName === "#text") return (node as Tree.TextNode).value.trim() !== "";
  if (!isElement(node)) return false;
  if (["script", "style", "select", "textarea", "datalist"].includes(node.tagName)) return false;
  if (attr(node, "aria-label")?.trim() || (node.tagName === "img" && attr(node, "alt")?.trim())) return true;
  return node.childNodes.some(hasText);
}

function isNativelyFocusable(el: Tree.Element): boolean {
  switch (el.tagName) {
    case "button": case "input": case "select": case "textarea": case "iframe": return true;
    case "a": case "area": return attr(el, "href") !== undefined || attr(el, "xlink:href") !== undefined;
    case "audio": case "video": return attr(el, "controls") !== undefined;
    case "summary": {
      const parent = el.parentNode as Tree.Element;
      return parent?.tagName === "details"
        && parent.childNodes.find(n => n.nodeName === "summary") === el;
    }
    default: return false;
  }
}

function describeSource(el: Tree.Element): string {
  const src = attr(el, "src") ?? attr(el, "data-src");
  if (!src) return "with no src";
  return `"${src.length > 100 ? `${src.slice(0, 100)}…` : src}"`;
}

// ---- JSX detection -----------------------------------------------------

/** An attribute written as `x={…}` or `{...x}`. Leaves {{ mustache }} and
 *  {% template %} values alone, but catches style={{ key: … }}. */
const JSX_ATTRIBUTE = /(?:\{\.\.\.|[^\s=/>]+\s*=\s*\{(?:(?![{%#])|\{\s*(?:\.\.\.|[\w'"]+\s*:)))/y;
const MODULE_LINE = /^[ \t]*(?:import\s+(?:[\w*{][^;'"]*?\sfrom\s+)?["'][^"'\n]+["']|export\s+(?:default\s+(?:async\s+)?(?:function\b|class\b|\(|[\w$]+\s*;)|(?:const|let|var)\s+[\w$]+\s*[=:]|(?:async\s+)?function\b[^\n(]*\(|class\s+[\w$]+[^\n]*\{|\{[^}]*\}))/m;

/** Parsing first means comments, scripts, quoted values and <template> content
 *  cannot trigger a false match. */
function looksLikeJsx(source: string): boolean {
  if (/^\s*(?:<!--[\s\S]*?-->\s*)*<(?:![Dd][Oo][Cc][Tt][Yy][Pp][Ee]\b|(?:html|HTML)[\s>])/.test(source)) return false;
  const fragment = parseFragment(source, PARSE_OPTIONS);
  // Module syntax is only looked for outside of any element.
  const raw = (node: Tree.ChildNode) => {
    const location = node.sourceCodeLocation;
    return location ? source.slice(location.startOffset, location.endOffset) : "";
  };
  if (fragment.childNodes.some(n => n.nodeName === "#text" && MODULE_LINE.test(raw(n)))) return true;

  return nodesOf(fragment).some(node => {
    if (node.nodeName === "#text") {
      const parent = (node.parentNode as Tree.Element | null)?.tagName ?? "";
      return !["script", "style", "textarea", "title", "pre", "code", "noscript"].includes(parent)
        && raw(node).includes("<>") && source.includes("</>");
    }
    if (!isElement(node)) return false;
    const tag = startTagOf(source, node);
    if (!tag) return false;
    // <Card>, but not the all-caps <DIV> of old HTML.
    if (/^<[A-Z][A-Z0-9.]*[a-z]/.test(source.slice(tag.start, tag.end))) return true;
    return Object.values(tag.attrs).some(({ start }) => {
      JSX_ATTRIBUTE.lastIndex = start;
      return JSX_ATTRIBUTE.test(source) || /^className\s*=/.test(source.slice(start, start + 20));
    });
  });
}
