/** Deterministic, safe fixes for local HTML (fix-jsx.ts does the same for JSX). No LLM required.
 *  Anything needing human judgement is flagged TODO, never invented.
 *
 *  parse5 is only used to locate elements. Fixes are text splices at source
 *  offsets, so every byte that is not being fixed stays exactly as written. */
import { parse, parseFragment, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { fixJsx } from "./fix-jsx.js";

export interface FixResult { output: string; applied: string[]; todos: string[]; }

/** Replace source[start, end) with text. */
export interface Splice { start: number; end: number; text: string; }
/** `start` and `end` are offsets into the source. */
interface Range { start: number; end: number; }

const HTML_NS = "http://www.w3.org/1999/xhtml";
const PARSE_OPTIONS = { sourceCodeLocationInfo: true };
export const IMG_TODO_ATTR = `data-tabstop-todo="describe this image, or keep alt='' if decorative"`;
/** ERB, ASP and PHP code, wherever it sits in a tag. */
const SERVER_CODE = /<%|<\?(?:php|=)/i;
/** Template syntax that must never be copied out as if it were text. */
export const TEMPLATE_SYNTAX = /\{\{|\{%|<%|<\?|\$\{/;
const TEMPLATE_TODO = "Server template code inside a tag cannot be edited safely. Nothing was changed: run the fix on the rendered HTML instead.";
export const UNLABELLABLE_INPUTS = new Set(["hidden", "submit", "button", "reset", "image"]);

export function fixHtml(source: string): FixResult {
  // A byte order mark would otherwise be parsed as text ahead of <html>.
  if (source.startsWith("\uFEFF")) {
    const result = fixHtml(source.slice(1));
    return { ...result, output: "\uFEFF" + result.output };
  }
  if (looksLikeJsx(source)) return fixJsx(source);

  const nodes = nodesOf(parseDocumentOrFragment(source));
  const elements = nodes.filter(isElement);
  if (elements.some(el => hasTemplateCode(source, el)))
    return { output: source, applied: [], todos: [TEMPLATE_TODO] };

  const labelled = labelledElements(nodes);
  const hidden = hiddenElements(elements);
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
    if (isHtml && name === "html" && !attr(el, "lang")?.trim() && !isBound(el, "lang")) {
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
    if (isHtml && name === "img" && !has(el, "alt") && !hidden.has(el) && !isDecorative(el)) {
      const src = describeSource(el);
      if (hasNameAttribute(el)) {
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
      if (placeholder?.trim() && !TEMPLATE_SYNTAX.test(placeholder)) {
        const existing = tag.attrs["aria-label"];
        const text = `aria-label="${escapeAttribute(placeholder)}"`;
        if (existing) splices.push({ ...existing, text });
        else additions.push(text);
        labels.push(`Added aria-label="${clip(placeholder)}" to <${name}> from its placeholder (prefer a visible <label>)`);
        todos.push(`<${name}> is named from its placeholder "${clip(placeholder)}": add a visible <label>, as a placeholder is often a poor name`);
      } else {
        const id = attr(el, "id"), field = attr(el, "name");
        todos.push(`<${name}>${id ? ` #${clip(id)}` : ""}${field ? ` name="${clip(field)}"` : ""} needs a human-written label`);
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
      // rel="opener" is a deliberate request for the link back, which noopener would cut.
      if (!tokens.includes("opener") && !tokens.includes("noopener") && !tokens.includes("noreferrer") && !isBound(el, "rel")) {
        const existing = tag.attrs.rel;
        // An unquoted {{ a b }} is several attributes to the parser; rewriting one would break it.
        if (existing && TEMPLATE_SYNTAX.test(source.slice(existing.start, existing.end)) && !/["']$/.test(source.slice(existing.start, existing.end))) {
          todos.push('A target="_blank" link has a templated rel: make sure it includes noopener');
        } else {
          if (existing) splices.push(appendRel(source, existing, rel ?? ""));
          else additions.push('rel="noopener"');
          counts.rel++;
        }
      }
    }

    if (additions.length) {
      const at = tag.insertAt;
      splices.push({ start: at, end: at, text: additions.map(a => ` ${a}`).join("") });
    }
  }

  if (counts.alt) applied.push(`Added alt="" placeholders to ${counts.alt} image(s), flagged data-tabstop-todo`);
  for (const label of labels) applied.push(label);
  if (counts.tabindex) applied.push(`Neutralised ${counts.tabindex} positive tabindex value(s) — verify DOM order gives a logical tab sequence`);
  if (counts.rel) applied.push(`Added rel="noopener" to ${counts.rel} target="_blank" link(s)`);

  return { output: applySplices(source, splices), applied, todos };
}

// ---- source editing ----------------------------------------------------

export function applySplices(source: string, splices: Splice[]): string {
  // Joined in one pass: rebuilding the string per splice is quadratic.
  const parts: string[] = [];
  let done = 0;
  for (const s of [...splices].sort((a, b) => a.start - b.start || a.end - b.end)) {
    parts.push(source.slice(done, s.start), s.text);
    done = s.end;
  }
  parts.push(source.slice(done));
  return parts.join("");
}

/** Delete an attribute along with the whitespace in front of it. */
function removal(source: string, { start, end }: Range): Splice {
  while (/\s/.test(source[start - 1])) start--;
  // Keep a separator if the neighbours would otherwise run together. That includes
  // a following "/", which an unquoted value in front would swallow.
  return { start, end, text: /[\s>]/.test(source[end]) ? "" : " " };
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
  return languageTag(candidates);
}

/** Text taken from a page or source file into a message. One such text is repeated for every finding it applies to. */
export const clip = (text: string) => (text.length > 100 ? `${text.slice(0, 100)}…` : text);

/** The first candidate that is a well-formed language tag. */
export function languageTag(candidates: (string | undefined)[]): string | undefined {
  return candidates.map(c => c?.trim().replace(/_/g, "-")).find(c => c && c.length <= 35 && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(c));
}

/** Value of a framework binding (Vue, Angular, Alpine, Svelte, Ember) that may
 *  supply `name` at run time, or undefined if there is none. */
function boundValue(el: Tree.Element, name: string): string | undefined {
  const plain = name.replace(/-/g, "");
  return el.attrs.find(a => {
    const written = a.prefix ? `${a.prefix}:${a.name}` : a.name;
    // These can supply any attribute at all.
    if (written === "v-bind" || written === "x-bind" || written === "...attributes") return true;
    if (written === `{${name}}`) return true;
    // :x, v-bind:x, x-bind:x, bind-x, [x], [attr.x] and property names like [ariaLabel].
    const target = /^(?::|v-bind:|x-bind:|bind-|\[(?:attr\.)?)([^\].]+)/.exec(written)?.[1];
    return target?.replace(/-/g, "") === plain;
  })?.value;
}

const isBound = (el: Tree.Element, name: string) => boundValue(el, name) !== undefined;
const has = (el: Tree.Element, name: string) => attr(el, name) !== undefined || isBound(el, name);
const hasNameAttribute = (el: Tree.Element) =>
  ["aria-label", "aria-labelledby", "title"].some(a => attr(el, a)?.trim() || isBound(el, a));

function hasTemplateCode(source: string, el: Tree.Element): boolean {
  const range = el.sourceCodeLocation?.startTag;
  if (!range) return false;
  const tag = source.slice(range.startOffset, range.endOffset);
  if (SERVER_CODE.test(tag)) return true;
  // Template blocks between attributes are what is left once values are removed.
  return /\{[{%]/.test(tag
    .replace(/=\s*(?:"[^"]*"|'[^']*')/g, "=")
    .replace(/=\s*(?:\{\{[^}]*\}\}|\{%[^%]*%\}|\{(?![{%])|[^\s>{"'])+/g, "="));
}

function isDecorative(el: Tree.Element): boolean {
  if (isBound(el, "role") || isBound(el, "aria-hidden")) return true;
  const role = attr(el, "role")?.trim().split(/\s+/)[0].toLowerCase();
  return role === "presentation" || role === "none";
}

/** Elements that are, or sit inside, aria-hidden="true". Expects document order. */
function hiddenElements(elements: Tree.Element[]): Set<Tree.Node> {
  const hidden = new Set<Tree.Node>();
  for (const el of elements)
    if (attr(el, "aria-hidden")?.toLowerCase() === "true" || (el.parentNode && hidden.has(el.parentNode)))
      hidden.add(el);
  return hidden;
}

const inputType = (el: Tree.Element) => attr(el, "type")?.toLowerCase() ?? "text";

function needsLabel(el: Tree.Element): boolean {
  if (el.tagName === "input") { if (UNLABELLABLE_INPUTS.has(inputType(el))) return false; }
  else if (el.tagName !== "select" && el.tagName !== "textarea") return false;
  return !hasNameAttribute(el);
}

function isLabelable(el: Tree.Element): boolean {
  if (el.tagName === "input") return inputType(el) !== "hidden";
  return ["button", "meter", "output", "progress", "select", "textarea"].includes(el.tagName);
}

/** Controls that a <label> with some text already names. */
function labelledElements(nodes: Tree.ChildNode[]): Set<Tree.Element> {
  // Walked bottom up, so each node can read its children's answers without
  // recursing (deep nesting would overflow, or take quadratic time).
  const withText = new Set<Tree.Node>();
  const firstControl = new Map<Tree.Node, Tree.Element>();
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (node.nodeName === "#text" && (node as Tree.TextNode).value.trim()) withText.add(node);
    if (!isElement(node)) continue;
    const control = node.childNodes
      .map(c => isElement(c) && isLabelable(c) ? c : firstControl.get(c))
      .find(Boolean);
    if (control) firstControl.set(node, control);
    if (["script", "style", "select", "textarea", "datalist"].includes(node.tagName)) continue;
    if (suppliesText(node) || node.childNodes.some(c => withText.has(c))) withText.add(node);
  }

  const byId = new Map<string, Tree.Element>();
  const byBoundId = new Map<string, Tree.Element>();
  for (const el of nodes.filter(isElement)) {
    const id = attr(el, "id"), boundId = boundValue(el, "id");
    if (id && !byId.has(id)) byId.set(id, el);
    if (boundId) byBoundId.set(boundId, el);
  }

  const labelled = new Set<Tree.Element>();
  for (const label of nodes.filter(isElement)) {
    if (label.tagName !== "label" || !withText.has(label)) continue;
    const id = attr(label, "for");
    // :for, [for], [attr.for] or [htmlFor]: matched by the bound expression.
    const boundFor = boundValue(label, "for") ?? boundValue(label, "htmlfor");
    const control = id !== undefined ? byId.get(id)
      : boundFor !== undefined ? byBoundId.get(boundFor)
      : firstControl.get(label);
    if (control) labelled.add(control);
  }
  return labelled;
}

/** Whether an element itself contributes text, directly or through a binding. */
function suppliesText(el: Tree.Element): boolean {
  if (el.tagName === "img") return Boolean(attr(el, "alt")?.trim()) || isBound(el, "alt");
  return Boolean(attr(el, "aria-label")?.trim()) || isBound(el, "aria-label")
    || ["v-text", "v-html", "x-text", "x-html", "ng-bind"].some(a => attr(el, a) !== undefined)
    || ["innertext", "textcontent", "innerhtml"].some(a => isBound(el, a));
}

function isNativelyFocusable(el: Tree.Element): boolean {
  switch (el.tagName) {
    case "button": case "input": case "select": case "textarea": case "iframe": return true;
    case "a": case "area": return has(el, "href") || has(el, "xlink:href");
    case "audio": case "video": return has(el, "controls");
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
const MODULE_LINE = /^[ \t]*(?:import\s+(?:[\w*{][^;'"]{0,1000}?\sfrom\s+)?["'][^"'\n]+["']|export\s+(?:default\s+(?:async\s+)?(?:function\b|class\b|\(|[\w$]+\s*;)|(?:const|let|var)\s+[\w$]+\s*[=:]|(?:async\s+)?function\b[^\n(]*\(|class\s+[\w$]+[^\n]*\{|\{[^}]{0,1000}\}))/m;

/** Parsing first means comments, scripts, quoted values and <template> content
 *  cannot trigger a false match. */
function looksLikeJsx(source: string): boolean {
  if (/^\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<(?:![Dd][Oo][Cc][Tt][Yy][Pp][Ee]\b|(?:html|HTML)[\s>])/.test(source)) return false;
  const fragment = parseFragment(source, PARSE_OPTIONS);
  // Module syntax is only looked for outside of any element.
  const raw = (node: Tree.ChildNode) => {
    const location = node.sourceCodeLocation;
    return location ? source.slice(location.startOffset, location.endOffset) : "";
  };
  if (fragment.childNodes.some(n => n.nodeName === "#text" && MODULE_LINE.test(raw(n)))) return true;

  const closesFragment = source.includes("</>");
  return nodesOf(fragment).some(node => {
    if (node.nodeName === "#text") {
      const parent = (node.parentNode as Tree.Element | null)?.tagName ?? "";
      return !["script", "style", "textarea", "title", "pre", "code", "noscript"].includes(parent)
        && closesFragment && raw(node).includes("<>");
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
