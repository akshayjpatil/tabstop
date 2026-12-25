import { JSDOM, VirtualConsole } from "jsdom";
import axe from "axe-core";
import { parse } from "parse5";
import { groupCauses } from "./causes.js";
import { fetchPage } from "./net.js";
import { pageSetup } from "./setup.js";
import type { AuditOptions, AuditReport, Issue, Severity, TabStop } from "./types.js";

export const VERSION = "0.2.0";
const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 };
const sev = (impact?: string | null): Severity =>
  impact === "critical" ? "critical" : impact === "serious" ? "serious" : impact === "moderate" ? "moderate" : "minor";
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
// Attributes are read with getAttribute throughout: on a <form>, `form.id` is the field named "id".
const attr = (el: Element, name: string) => squash(el.getAttribute(name) || "");
const roleOf = (el: Element) => attr(el, "role").toLowerCase().split(" ")[0];

// ---------------------------------------------------------------- selectors

/** CSS.escape, except that pipes and backticks become hex escapes so selectors stay safe in markdown tables. */
function cssEscape(s: string): string {
  return [...s].map((ch, i) => {
    const code = ch.codePointAt(0)!;
    if (code === 0) return "\uFFFD";
    const leadingDigit = /\d/.test(ch) && (i === 0 || (i === 1 && s[0] === "-"));
    if (code < 0x20 || code === 0x7f || leadingDigit || ch === "|" || ch === "`") return `\\${code.toString(16)} `;
    if (s === "-") return "\\-";
    return code >= 0x80 || /[\w-]/.test(ch) ? ch : `\\${ch}`;
  }).join("");
}

/** Beyond this many levels, stop looking for a shorter path and spell out the full one. */
const MAX_SUFFIX_LEVELS = 10;

/** Builds selectors for one unchanging document. Uniqueness is looked up in an index, not asked of
 *  querySelectorAll, which would rescan the whole page several times per element.
 *
 *  Each path step is tag:nth-of-type(n), so two elements match the same path exactly when their
 *  steps are equal at every level. `levels[k]` numbers the distinct (k+1)-step paths. */
class SelectorBuilder {
  private all: Element[];
  private tags = new Map<string, number>();
  private ids = new Map<string, number>();
  private steps = new Map<Element, string>();
  private levels: { pathId: Map<Element, number>; size: number[] }[] = [];

  constructor(root: ParentNode) {
    this.all = [...root.querySelectorAll("*")];
    const position = new Map<ParentNode | null, Map<string, number>>();
    const increment = (counts: Map<string, number>, key: string) => { const n = (counts.get(key) ?? 0) + 1; counts.set(key, n); return n; };
    for (const el of this.all) {
      // Quirks-mode pages match ids without case, so compare them that way everywhere.
      const tag = el.localName.toLowerCase(), id = el.getAttribute("id")?.toLowerCase(), parent = el.parentNode;
      increment(this.tags, tag);
      if (id) increment(this.ids, id);
      if (!position.has(parent)) position.set(parent, new Map());
      this.steps.set(el, `${tag}:${increment(position.get(parent)!, `${el.namespaceURI} ${el.localName}`)}`);
    }
  }

  private level(k: number) {
    if (!this.levels[k]) {
      const parents = k > 0 ? this.level(k - 1).pathId : null;
      const known = new Map<string, number>(), pathId = new Map<Element, number>(), size: number[] = [];
      for (const el of this.all) {
        const above = parents ? (el.parentElement ? parents.get(el.parentElement) : undefined) : 0;
        if (above === undefined) continue; // not that many ancestors
        const key = `${this.steps.get(el)} ${above}`;
        const id = known.get(key) ?? known.size;
        known.set(key, id); pathId.set(el, id); size[id] = (size[id] ?? 0) + 1;
      }
      this.levels[k] = { pathId, size };
    }
    return this.levels[k];
  }
  private isUniqueAt(el: Element, k: number): boolean {
    const { pathId, size } = this.level(k);
    return size[pathId.get(el)!] === 1;
  }

  selector(el: Element): string {
    const path: string[] = [];
    for (let cur: Element | null = el; cur; cur = cur.parentElement) {
      const id = cur.getAttribute("id");
      if (id && this.ids.get(id.toLowerCase()) === 1) return [`#${cssEscape(id)}`, ...path].join(" > ");
      const tag = cur.localName, cls = attr(cur, "class").split(" ")[0];
      const onlyOne = this.tags.get(tag.toLowerCase()) === 1;
      const nth = this.steps.get(cur)?.split(":").pop() ?? 1;
      path.unshift(cssEscape(tag) + (cls ? `.${cssEscape(cls)}` : "") + (onlyOne ? "" : `:nth-of-type(${nth})`));
      if (onlyOne || (path.length <= MAX_SUFFIX_LEVELS && this.isUniqueAt(el, path.length - 1))) break;
    }
    return path.join(" > ");
  }
}

/** A short selector that matches exactly this element in its document. */
export function selectorFor(el: Element): string {
  return new SelectorBuilder(el.getRootNode() as ParentNode).selector(el);
}

// ---------------------------------------------------------------- reading the page

const NEVER_RENDERED = new Set(["script", "style", "template", "noscript", "head"]);
const FORM_CONTROLS = new Set(["button", "input", "select", "textarea"]);
const BUTTON_INPUTS = new Set(["submit", "button", "reset"]);
/** Elements whose content is a user's value or a fallback, never a label. */
const NO_LABEL_TEXT = new Set(["input", "select", "textarea", "iframe", "audio", "video", "script", "style", "noscript", "template"]);
const INLINE = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "code", "em", "font", "i", "kbd", "mark", "q", "s", "small", "span", "strong", "sub", "sup", "u", "var", "wbr"]);
const NAMED_BY_CONTENT = new Set(["", "none", "presentation", "generic", "button", "cell", "checkbox", "columnheader", "gridcell", "heading", "link",
  "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "row", "rowheader", "switch", "tab", "tooltip", "treeitem"]);
const NOT_NAMED_BY_CONTENT = new Set(["main", "nav", "section", "article", "aside", "form", "table", "ul", "ol", "dl", "img", "body", "html"]);
const LABELABLE = 'button,input:not([type="hidden" i]),meter,output,progress,select,textarea';
const TABBABLE_CANDIDATES = "a[href],area[href],button,input,select,textarea,summary,audio,video,iframe,[tabindex],[contenteditable]";

const inputType = (el: Element) => (attr(el, "type") || "text").toLowerCase();
const isButtonInput = (el: Element) => el.localName === "input" && BUTTON_INPUTS.has(inputType(el));
/** null when missing or not a number, which browsers ignore. */
function tabindexOf(el: Element): number | null {
  const n = parseInt(el.getAttribute("tabindex") ?? "", 10);
  return Number.isNaN(n) ? null : n;
}
const isEditable = (el: Element) => /^(|true|plaintext-only)$/i.test(el.getAttribute("contenteditable") ?? "false");
const isEditingHost = (el: Element) => {
  const outer = el.parentElement?.closest("[contenteditable]");
  return isEditable(el) && !(outer && isEditable(outer));
};
const isDetailsSummary = (el: Element) => el.localName === "summary" && el.parentElement?.localName === "details" &&
  [...el.parentElement.children].find(c => c.localName === "summary") === el;

function isDisabled(el: Element): boolean {
  if (!FORM_CONTROLS.has(el.localName)) return false;
  if (el.hasAttribute("disabled")) return true;
  for (let fs = el.closest("fieldset[disabled]"); fs; fs = fs.parentElement?.closest("fieldset[disabled]") ?? null) {
    // Controls inside a disabled fieldset's first legend stay enabled.
    const legend = [...fs.children].find(c => c.localName === "legend");
    if (!legend?.contains(el)) return true;
  }
  return false;
}

/** Answers visibility, naming and focusability questions about one document. The document
 *  must not change while a reader is in use, because computed styles are cached. */
class PageReader {
  private rendered = new Map<Element, boolean>();
  private visibility = new Map<Element, boolean>();
  private selectors: SelectorBuilder;
  private labels = new Map<Element, Element[]>();
  constructor(readonly doc: Document) {
    this.selectors = new SelectorBuilder(doc);
    // Indexed once: jsdom's element.labels searches the whole document on every call.
    for (const label of doc.querySelectorAll("label")) {
      const target = label.getAttribute("for");
      const control = target === null ? label.querySelector(LABELABLE) : doc.getElementById(target);
      if (control?.matches(LABELABLE)) this.labels.set(control, [...(this.labels.get(control) ?? []), label]);
    }
  }

  selector(el: Element): string { return this.selectors.selector(el); }

  private style(el: Element) { return this.doc.defaultView?.getComputedStyle(el); }

  /** False when the element or an ancestor generates no box (display:none, closed <details>, ...). */
  isRendered(el: Element): boolean {
    let known = this.rendered.get(el);
    if (known === undefined) { known = this.computeRendered(el); this.rendered.set(el, known); }
    return known;
  }
  private computeRendered(el: Element): boolean {
    if (NEVER_RENDERED.has(el.localName)) return false;
    if (attr(el, "hidden").toLowerCase() === "until-found") return false;
    const parent = el.parentElement;
    if (parent) {
      if (!this.isRendered(parent)) return false;
      if (parent.localName === "details" && !parent.hasAttribute("open") && !isDetailsSummary(el)) return false;
      if (parent.localName === "video" || parent.localName === "audio") return false; // fallback content
    }
    const style = this.style(el);
    return style ? style.display !== "none" : !el.hasAttribute("hidden");
  }
  private hasVisibility(el: Element): boolean {
    let known = this.visibility.get(el);
    if (known === undefined) { known = !/^(hidden|collapse)$/.test(this.style(el)?.visibility ?? ""); this.visibility.set(el, known); }
    return known;
  }
  isVisible(el: Element): boolean { return this.isRendered(el) && this.hasVisibility(el); }
  /** Visible and present in the accessibility tree. */
  isExposed(el: Element): boolean {
    return this.isVisible(el) && !el.closest('[aria-hidden="true" i],[inert]');
  }

  isFocusable(el: Element): boolean {
    if (isDisabled(el) || el.closest("[inert]")) return false;
    if (el.localName === "input" && inputType(el) === "hidden") return false;
    if (tabindexOf(el) === null && !this.isNativelyFocusable(el)) return false;
    return el.localName === "area" ? this.isAreaVisible(el) : this.isVisible(el);
  }
  private isNativelyFocusable(el: Element): boolean {
    if (FORM_CONTROLS.has(el.localName) || el.localName === "iframe") return true;
    if (el.localName === "a" || el.localName === "area") return el.hasAttribute("href");
    if (el.localName === "audio" || el.localName === "video") return el.hasAttribute("controls");
    return isDetailsSummary(el) || isEditingHost(el);
  }
  /** An <area> has no box of its own; it is reachable through a visible image that uses its <map>. */
  private isAreaVisible(area: Element): boolean {
    const map = area.closest("map");
    const names = [map?.getAttribute("name"), map?.getAttribute("id")].filter(Boolean).map(n => `#${n}`);
    return [...this.doc.querySelectorAll("img[usemap]")].some(img => names.includes(img.getAttribute("usemap")!) && this.isVisible(img));
  }

  /** Elements reached by pressing Tab, in order. */
  tabStops(): Element[] {
    const tabbable = [...this.doc.querySelectorAll(TABBABLE_CANDIDATES)]
      .filter(el => (tabindexOf(el) ?? 0) >= 0 && this.isFocusable(el));
    // A radio group is one stop: the checked radio, or the first when none is checked.
    const groups = new Map<Element | null, Map<string, Element>>();
    const groupOf = (el: Element) => el.localName === "input" && inputType(el) === "radio" ? el.getAttribute("name") : null;
    for (const el of tabbable) {
      const name = groupOf(el); if (!name) continue;
      const form = (el as HTMLInputElement).form;
      const inForm = groups.get(form) ?? new Map<string, Element>(); groups.set(form, inForm);
      if (!inForm.has(name) || (el as HTMLInputElement).checked) inForm.set(name, el);
    }
    const stops = tabbable.filter(el => {
      const name = groupOf(el);
      return !name || groups.get((el as HTMLInputElement).form)!.get(name) === el;
    });
    // Positive tabindex first (ascending), then document order — per HTML spec.
    const positive = stops.filter(el => (tabindexOf(el) ?? 0) > 0).sort((a, b) => tabindexOf(a)! - tabindexOf(b)!);
    return [...positive, ...stops.filter(el => !((tabindexOf(el) ?? 0) > 0))];
  }

  /** Text a screen reader would read inside a node. Never includes field values.
   *  `viaReference` is set while following aria-labelledby, which is not followed a second time. */
  text(node: Element, includeHidden = false, viaReference = false): string {
    const nameOf = (el: Element): string => (viaReference ? "" : this.referencedText(el)) || (this.ownLabel(el) ?? collect(el));
    const collect = (parent: Element): string => [...parent.childNodes].map(child => {
      if (child.nodeType === 3) return includeHidden || this.hasVisibility(parent) ? child.textContent || "" : "";
      if (child.nodeType !== 1) return "";
      const el = child as Element;
      if (!includeHidden && (!this.isRendered(el) || attr(el, "aria-hidden") === "true")) return "";
      const own = nameOf(el);
      // A title names an element that has nothing else, such as an icon.
      const text = squash(own) ? own : NO_LABEL_TEXT.has(el.localName) ? "" : attr(el, "title");
      return INLINE.has(el.localName) ? text : ` ${text} `;
    }).join("");
    return squash(viaReference ? nameOf(node) : this.ownLabel(node) ?? collect(node));
  }
  private referencedText(el: Element): string {
    return squash(attr(el, "aria-labelledby").split(" ").filter(Boolean)
      .map(id => this.doc.getElementById(id)).filter(ref => ref !== null)
      .map(ref => this.text(ref, !this.isVisible(ref), true)).join(" "));
  }
  /** Text that stands in for an element's content; null means "read the content". */
  private ownLabel(el: Element): string | null {
    const label = attr(el, "aria-label");
    if (label) return label;
    if (el.localName === "img") return attr(el, "alt") || attr(el, "title");
    if (el.localName === "svg") return squash(([...el.children].find(c => c.localName === "title") ?? el.querySelector("title"))?.textContent || "") || null;
    if (isButtonInput(el)) return attr(el, "value");
    return NO_LABEL_TEXT.has(el.localName) || isEditable(el) ? "" : null;
  }

  /** Accessible name, without the placeholder fallback (a placeholder is not a label). */
  label(el: Element): string {
    return this.referencedText(el) || attr(el, "aria-label") || this.nativeLabel(el) || this.contentLabel(el) || attr(el, "title");
  }
  private nativeLabel(el: Element): string {
    const labels = (this.labels.get(el) ?? []).filter(l => this.isExposed(l)).map(l => this.text(l));
    const labelled = squash(labels.join(" "));
    if (labelled) return labelled;
    if (isButtonInput(el)) {
      const fallback = ({ submit: "Submit", reset: "Reset" } as Record<string, string>)[inputType(el)] ?? "";
      return el.hasAttribute("value") ? attr(el, "value") : fallback;
    }
    if (el.localName === "img" || el.localName === "area" || (el.localName === "input" && inputType(el) === "image")) return attr(el, "alt");
    return "";
  }
  private contentLabel(el: Element): string {
    const role = roleOf(el);
    if (!NAMED_BY_CONTENT.has(role) || (!role && NOT_NAMED_BY_CONTENT.has(el.localName))) return "";
    return NO_LABEL_TEXT.has(el.localName) || isEditable(el) ? "" : this.text(el);
  }
  name(el: Element): string {
    return this.label(el) || (["input", "textarea"].includes(el.localName) ? attr(el, "placeholder") : "");
  }

  headings(): { el: Element; level: number; text: string }[] {
    return [...this.doc.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')]
      .filter(el => ["", "heading"].includes(roleOf(el)) && this.isExposed(el))
      .map(el => {
        const ariaLevel = parseInt(attr(el, "aria-level"), 10);
        const level = ariaLevel > 0 ? ariaLevel : /^h[1-6]$/.test(el.localName) ? Number(el.localName[1]) : 2;
        return { el, level, text: this.text(el) };
      });
  }
  landmarks(): string[] {
    const roles = ["main", "navigation", "banner", "contentinfo", "complementary", "search"];
    return [...this.doc.querySelectorAll("main,nav,header,footer,aside,search,[role]")].filter(el => {
      const role = roleOf(el);
      if (role ? !roles.includes(role) : !this.isExposed(el)) return false;
      // <header>/<footer> are only landmarks when they belong to the page, not to a section of it.
      const scoped = !role && /^(header|footer)$/.test(el.localName) && el.parentElement?.closest("article,aside,main,nav,section");
      return !scoped && this.isExposed(el);
    }).map(el => roleOf(el) || el.localName);
  }

  ref(el: Element) { return { selector: this.selector(el), html: el.outerHTML.slice(0, 200) }; }
  facts(): PageFacts {
    const { doc } = this;
    const ref = (el: Element) => ({ el, ...this.ref(el) });
    const landmarks = this.landmarks();
    return {
      root: ref(doc.documentElement), body: ref(doc.body), lang: attr(doc.documentElement, "lang"), title: doc.title.trim(),
      headings: this.headings().map(({ el, level, text }) => ({ ...ref(el), level, text })), landmarks, hasMain: landmarks.includes("main"),
      positiveTabindex: [...doc.querySelectorAll("[tabindex]")].filter(el => (tabindexOf(el) ?? 0) > 0 && this.isFocusable(el)).map(el => ({ ...ref(el), tabindex: tabindexOf(el)! })),
      unconfirmedImages: [...doc.querySelectorAll("img[data-tabstop-todo]")].map(ref),
      placeholderOnly: [],
      vagueLinks: [...doc.querySelectorAll("a[href]")].filter(el => ["", "link"].includes(roleOf(el)) && !attr(el, "aria-describedby") && this.isExposed(el) &&
        VAGUE_LINK.test(this.label(el)) && !explainedByContext(el)).map(el => ({ ...ref(el), name: this.label(el) })),
    };
  }
}

export function computeTabOrder(doc: Document): TabStop[] { return describeTabStops(new PageReader(doc)); }
function describeTabStops(page: PageReader): TabStop[] {
  return page.tabStops().map((el, i) => ({
    index: i + 1, selector: page.selector(el), tag: el.localName, role: el.getAttribute("role"),
    name: page.name(el).slice(0, 60), tabindex: tabindexOf(el), focusVisible: null,
  }));
}

// ---------------------------------------------------------------- focus-style heuristic

interface StyleRule { selectors: string[]; style: CSSStyleDeclaration; conditional: boolean; }

/** Split on commas that are not inside brackets, strings or escapes. */
function splitSelectors(text: string): string[] {
  const parts = [""]; let depth = 0;
  for (const token of text.match(/\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[\s\S]/g) ?? []) {
    if (token === "(" || token === "[") depth++;
    if (token === ")" || token === "]") depth--;
    if (token === "," && depth === 0) parts.push(""); else parts[parts.length - 1] += token;
  }
  return parts.map(p => p.trim()).filter(Boolean);
}

function collectStyleRules(rules: CSSRuleList, parents: string[] = [], conditional = false): StyleRule[] {
  return [...rules].flatMap(rule => {
    const r = rule as any;
    const media: string = r.media?.mediaText ?? "";
    if (/^print$/i.test(media)) return [];
    if (r.selectorText) {
      let selectors = splitSelectors(r.selectorText);
      if (parents.length) {
        const parent = `:is(${parents.join(", ")})`;
        selectors = selectors.map(s => s.includes("&") ? s.replaceAll("&", parent) : `${parent} ${s}`);
      }
      return [{ selectors, style: r.style, conditional }, ...(r.cssRules ? collectStyleRules(r.cssRules, selectors, conditional) : [])];
    }
    if (!r.cssRules) return [];
    // @media (...), @supports and @container may not apply; @layer and @media screen always do.
    const applies = r.conditionText === undefined || /^(|all|screen)$/i.test(media || r.conditionText);
    return collectStyleRules(r.cssRules, parents, conditional || !applies);
  });
}

const removesOutline = (s: CSSStyleDeclaration) => s.outlineStyle === "none" || /^0(px)?$/.test(s.outlineWidth);
const showsOutline = (s: CSSStyleDeclaration) => /(^|;)\s*outline(-style|-width)?\s*:/.test(s.cssText) && !removesOutline(s);
/** Any declaration that could be seen when it switches on at focus. Deliberately generous. */
const showsSomething = (s: CSSStyleDeclaration) => showsOutline(s) || s.cssText.split(";").some(decl => {
  const [, prop, value] = decl.match(/^\s*([\w-]+)\s*:\s*(.*?)\s*(?:!important)?\s*$/s) ?? [];
  return prop && /^(box-shadow|border|background|color|fill|stroke|text-decoration|transform|filter|opacity|font|width|height|scale|animation)/.test(prop) &&
    !/^(none|0(px)?|initial|unset|inherit)$/.test(value);
});
const matches = (el: Element, sel: string) => { try { return el.matches(sel); } catch { return false; } };

/** Does this selector style `el`, or something reacting to it, when `el` has focus? */
function reactsToFocus(el: Element, selector: string): boolean {
  for (const m of selector.matchAll(/:focus(-visible|-within)?(?![\w-])/g)) {
    const before = selector.slice(0, m.index);
    if (/\([^)]*$/.test(before)) { // inside :is(), :has(), :not()...
      if (!/:not\([^)]*$/.test(before)) return true; // too intricate to resolve; assume it helps
      continue;
    }
    const upToFocus = !before || /[\s>+~]$/.test(before) ? `${before}*` : before;
    if (m[1] === "-within") { try { if (el.closest(upToFocus)) return true; } catch { return true; } }
    else if (matches(el, upToFocus)) return true;
  }
  return false;
}
/** Does this selector remove the keyboard focus outline of `el`? Mouse-only and pseudo-element rules do not. */
function targetsFocusOutline(el: Element, selector: string): boolean {
  if (/::|:not\([^)]*focus|:focus-within|:hover|:active/.test(selector)) return false;
  // ":focus" alone means "*:focus", so a compound that starts with it needs the "*" back.
  return matches(el, selector.replace(/(?<=^|[\s>+~(,]):focus(-visible)?(?![\w-])/g, "*").replace(/:focus(-visible)?(?![\w-])/g, ""));
}

/** Tab stops whose outline is removed by page CSS with no replacement style in sight. */
function stopsWithoutFocusStyle(page: PageReader): Element[] {
  const { doc } = page;
  const sheets = [...doc.styleSheets].filter(s => !/^print$/i.test(s.media?.mediaText ?? ""));
  // An external stylesheet was not loaded and may well hold the replacement: stay silent.
  if (doc.querySelector('link[rel~="stylesheet" i]') || sheets.some(s => [...s.cssRules].some(r => /^\s*@import/i.test(r.cssText)))) return [];
  const rules = sheets.flatMap(s => collectStyleRules(s.cssRules, [], !/^(|all|screen)$/i.test(s.media?.mediaText ?? "")));
  const removals = rules.filter(r => !r.conditional && removesOutline(r.style));
  const onFocus = rules.filter(r => r.selectors.some(s => s.includes(":focus")) && showsSomething(r.style));
  const outlined = rules.filter(r => showsOutline(r.style));
  return page.tabStops().filter(el => {
    // Text fields show a caret, and embedded documents and players draw their own focus.
    const typesText = el.localName === "textarea" || isEditable(el) ||
      (el.localName === "input" && !/^(checkbox|radio|submit|button|reset|image|color|file|range)$/.test(inputType(el)));
    if (typesText || ["iframe", "audio", "video"].includes(el.localName)) return false;
    const removed = removesOutline((el as HTMLElement).style) || removals.some(r => r.selectors.some(s => targetsFocusOutline(el, s)));
    return removed && !onFocus.some(r => r.selectors.some(s => reactsToFocus(el, s))) &&
      !outlined.some(r => r.selectors.some(s => matches(el, s)));
  });
}

// ---------------------------------------------------------------- structural checks

export const VAGUE_LINK = /^(click here|here|read more|more|link)$/i;

/** Does the text around a vague link say where it goes? True for a sentence it is part of, or a heading of its own section or card.
 *  This function is also sent into live pages as source, so it must stay self-contained; `read` guards against
 *  form fields whose name hides a DOM property. */
export function explainedByContext(link: Element, read: <T extends Element>(el: T) => T = el => el): boolean {
  const isPage = (el: Element) => read(el).matches('main,body,html,[role="main"]');
  const isInline = (el: Element) => read(el).matches("a,abbr,b,bdi,bdo,cite,code,em,font,i,kbd,mark,q,s,small,span,strong,sub,sup,time,u,var");
  let block: Element | null = read(link).parentElement;
  while (block && isInline(block)) block = read(block).parentElement;
  const textAround = (el: Element): string => [...read(el).childNodes].map(n => n.nodeType === 3 ? n.textContent
    : n.nodeType === 1 && isInline(n as Element) && !read(n as Element).matches("a") ? textAround(n as Element) : " ").join("");
  if (block && !isPage(block) && (textAround(block).match(/[\p{L}\p{N}]+/gu) ?? []).length >= 3) return true;

  for (let box: Element | null = block; box && !isPage(box); box = read(box).parentElement) {
    const headings = read(box).querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]');
    if (!headings.length) continue;
    // Other containers only count as a card when they hold a single heading that is not the page's own title.
    return read(box).matches('section,article,li,[role="article"],[role="listitem"],[role="region"]') || (headings.length === 1 && !headings[0].matches("h1"));
  }
  return false;
}

/** Points at an element. `el` is only set when the page is being read in this process. */
interface ElementRef { selector: string; html?: string; el?: Element; }
/** What the structure checks need to know about a page, whether read through jsdom or in a live browser. */
export interface PageFacts {
  root: ElementRef; body: ElementRef; lang: string; title: string; hasMain: boolean;
  headings: (ElementRef & { level: number; text: string })[];
  landmarks: string[];
  positiveTabindex: (ElementRef & { tabindex: number })[];
  /** Images that `tabstop --fix` marked and nobody has confirmed since. */
  unconfirmedImages: ElementRef[];
  /** Live page only: fields named by nothing but a placeholder. domChecks covers these in DOM mode. */
  placeholderOnly: ElementRef[];
  /** Links with a vague name and nothing around them that explains it. */
  vagueLinks: (ElementRef & { name: string })[];
}

interface Finding { issue: Issue; el?: Element; }

function structureFindings(facts: PageFacts): Finding[] {
  const findings: Finding[] = [];
  const add = (rule: string, severity: Severity, wcag: string, message: string, { el, selector, html }: ElementRef, fix: string) =>
    findings.push({ el, issue: { id: `ts-${findings.length + 1}`, rule, severity, wcag, message, selector, ...(html ? { html } : {}), fix, source: "tabstop" } });

  if (!facts.lang)
    add("html-lang", "serious", "3.1.1 Language of Page", "<html> has no lang attribute; screen readers may use the wrong pronunciation.", facts.root, 'Add lang="en" (or the page language) to <html>.');
  if (!facts.title)
    add("document-title", "serious", "2.4.2 Page Titled", "Page has no <title>.", facts.root, "Add a descriptive <title>.");
  if (!facts.headings.some(h => h.level === 1))
    add("heading-h1", "moderate", "1.3.1 Info and Relationships", "No <h1> on the page.", facts.body, "Add one <h1> naming the page's main topic.");
  let prev = 0;
  for (const heading of facts.headings) {
    if (prev && heading.level > prev + 1)
      add("heading-order", "moderate", "1.3.1 Info and Relationships", `Heading level skips from h${prev} to h${heading.level}: "${heading.text.slice(0, 50)}".`, heading, `Use h${prev + 1} here, or restructure so levels increase by one.`);
    prev = heading.level;
  }
  if (!facts.hasMain)
    add("landmark-main", "moderate", "1.3.1 Info and Relationships", "No <main> landmark; screen-reader users cannot jump to the primary content.", facts.body, "Wrap the primary content in <main>.");
  for (const img of facts.unconfirmedImages)
    add("image-alt", "critical", "1.1.1 Non-text Content", "Image is still marked data-tabstop-todo: nobody has confirmed its alt text yet.", img,
      'Write alt text describing the image, or keep alt="" if it is purely decorative, then remove the data-tabstop-todo attribute.');
  for (const field of facts.placeholderOnly)
    add("form-label", "critical", "1.3.1 Info and Relationships / 4.1.2 Name Role Value", "Form control has only a placeholder, which disappears when the user types.", field,
      "Add a <label for> pointing at this control's id (placeholder text is not a label).");
  for (const el of facts.positiveTabindex)
    add("positive-tabindex", "serious", "2.4.3 Focus Order", `Positive tabindex="${el.tabindex}" hijacks the natural tab order and almost always breaks keyboard navigation.`, el,
      'Remove the tabindex (use tabindex="0" only if the element is not natively focusable) and fix the DOM order instead.');
  for (const link of facts.vagueLinks)
    add("link-purpose", "minor", "2.4.4 Link Purpose (In Context)", `Link text "${link.name}" does not describe its destination, and no nearby sentence or heading explains it.`, link,
      "Rewrite the link text to name the destination, e.g. \"Read the pricing guide\".");
  return findings;
}

/** Structure issues for a live page, without those that axe already reported for the page as a whole. */
export function pageFactIssues(facts: PageFacts, axeIssues: Issue[]): Issue[] {
  const reported = new Set(axeIssues.filter(i => !i.selector.includes(">>>")).map(i => i.rule)); // not from inside an iframe
  return structureFindings(facts).map(f => f.issue)
    .filter(i => !(["html-lang", "document-title"].includes(i.rule) && AXE_EQUIVALENTS[i.rule].some(rule => reported.has(rule))));
}

/** Checks that axe covers in a live page. In DOM mode tabstop also runs its own, stricter versions. */
function domChecks(page: PageReader): Finding[] {
  const { doc } = page;
  const findings: Finding[] = [];
  const add = (rule: string, severity: Severity, wcag: string, message: string, el: Element, fix: string) =>
    findings.push({ el, issue: { id: `tsd-${findings.length + 1}`, rule, severity, wcag, message, ...page.ref(el), fix, source: "tabstop" } });
  const exposed = (selector: string) => [...doc.querySelectorAll(selector)].filter(el => page.isExposed(el));

  for (const img of exposed("img:not([alt]):not([data-tabstop-todo])")) {
    if (["none", "presentation"].includes(roleOf(img)) || page.label(img)) continue;
    add("image-alt", "critical", "1.1.1 Non-text Content", "Image has no alt attribute.", img, 'Add alt text describing the image, or alt="" if purely decorative.');
  }
  for (const el of exposed("input,select,textarea")) {
    if (el.localName === "input" && (inputType(el) === "hidden" || inputType(el) === "image" || isButtonInput(el))) continue;
    if (!page.label(el))
      add("form-label", "critical", "1.3.1 Info and Relationships / 4.1.2 Name Role Value",
        `Form control <${el.localName}${el.localName === "input" ? ` type="${inputType(el)}"` : ""}> has no associated label.`, el,
        "Add a <label for> pointing at this control's id (placeholder text is not a label).");
  }
  for (const el of exposed("a[href],button")) {
    if (!page.label(el))
      add("accessible-name", "critical", "4.1.2 Name Role Value / 2.4.4 Link Purpose",
        `<${el.localName}> has no accessible name; screen readers announce it as just "${el.localName === "a" ? "link" : "button"}".`, el,
        "Add visible text or an aria-label describing the action/destination.");
  }
  const unstyled = stopsWithoutFocusStyle(page);
  if (unstyled.length)
    add("focus-visible", "serious", "2.4.7 Focus Visible",
      `CSS removes the focus outline (outline:none) with no :focus replacement on ${unstyled.length} tab stop(s) — keyboard users cannot see where they are.`, unstyled[0],
      "Add a visible :focus-visible style (outline or box-shadow with ≥3:1 contrast) instead of removing outlines.");
  return findings;
}

// ---------------------------------------------------------------- axe

export const AXE_OPTIONS = {
  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
  resultTypes: ["violations"],
  // axe would otherwise request the page's @import and cross-origin stylesheets itself.
  preload: false,
};

/** Rules about the page as a whole, which a component's HTML cannot satisfy. */
const PAGE_RULES = new Set(["html-lang", "document-title", "heading-h1", "landmark-main"]);
const AXE_PAGE_RULES = { "html-has-lang": { enabled: false }, "document-title": { enabled: false }, bypass: { enabled: false } };

/** A finding from either checker that only makes sense for a whole page. */
export const isPageRule = (i: Issue) => PAGE_RULES.has(i.rule) || (i.source === "axe" && Object.hasOwn(AXE_PAGE_RULES, i.rule));
export const COMPONENT_NOTE = "This HTML has no doctype or <html> tag, so it was audited as a component: page title, language, <h1> and <main> were not checked.";

/** Whether the source is a page of its own: it has a doctype, or writes out <html>, <head> or <body>. */
export function isWholePage(html: string): boolean {
  const nodes: any[] = parse(html, { sourceCodeLocationInfo: true }).childNodes;
  const root = nodes.find(n => n.nodeName === "html");
  return nodes.some(n => n.nodeName === "#documentType") || [root, ...(root?.childNodes ?? [])].some(n => n?.sourceCodeLocation?.startTag && /^(html|head|body)$/.test(n.nodeName));
}

/** Reports quote markup, so passwords are taken out of the document before anything reads it. */
function removePasswords(root: ParentNode) {
  for (const el of root.querySelectorAll("input,template")) {
    if (el.localName === "template") removePasswords((el as HTMLTemplateElement).content);
    else if (inputType(el) === "password") el.removeAttribute("value");
  }
}

/** Runs axe-core inside the jsdom window. Throws if axe fails: a missing axe run must never look like a clean page. */
async function axeChecks(dom: JSDOM, page: PageReader, wholePage: boolean): Promise<{ issues: Issue[]; notes: string[]; elements: Map<Issue, Element> }> {
  const window = dom.window as any;
  try {
    window.eval(axe.source);
    const results = await window.axe.run({ exclude: [["noscript"]] }, { ...AXE_OPTIONS, iframes: false,
      // Selectors come from our own index: axe's generator takes minutes on pages with thousands of issues.
      selectors: false, elementRef: true,
      // jsdom has no layout or canvas, so these rules can only guess. The report notes say so.
      rules: { "color-contrast": { enabled: false }, "target-size": { enabled: false },
        // Only ever yields "needs review", which tabstop does not report, and is quadratic in form fields.
        "form-field-multiple-labels": { enabled: false }, ...(wholePage ? {} : AXE_PAGE_RULES) } });
    const failedRules = (results.incomplete ?? []).filter((r: any) => r.error).map((r: any) => r.id);
    const notes = failedRules.length ? [`These axe-core rules crashed on this page and were not checked: ${failedRules.join(", ")}.`] : [];
    const issues = axeToIssues(results);
    const nodes: Element[] = results.violations.flatMap((v: any) => v.nodes.map((n: any) => n.element)); // same order as the issues
    issues.forEach((issue, i) => { issue.selector = page.selector(nodes[i]); });
    return { issues, notes, elements: new Map(issues.map((issue, i) => [issue, nodes[i]])) };
  } catch (e) {
    throw new Error(`axe-core failed on this page, so no score was produced: ${(e as Error)?.message ?? e}`, { cause: e });
  }
}

/** "wcag1411" -> "WCAG 1.4.11": principle and guideline are one digit each, the rest is the criterion. */
function criterionFromTags(tags: string[]): string {
  const digits = tags.map(t => /^wcag(\d)(\d)(\d+)$/.exec(t)).find(m => m);
  return digits ? `WCAG ${digits.slice(1).join(".")}` : "WCAG";
}

/** Convert raw axe results (from jsdom or a real page) to tabstop issues. */
export function axeToIssues(results: any): Issue[] {
  const issues: Issue[] = [];
  for (const v of results.violations) {
    for (const node of v.nodes) {
      issues.push({ id: `axe-${issues.length + 1}`, rule: v.id, severity: sev(node.impact || v.impact), wcag: criterionFromTags(v.tags),
        message: `${v.help}. ${node.failureSummary?.replace(/\n+/g, " ") || ""}`.trim(),
        // Targets inside iframes and shadow roots are nested arrays; ">>>" marks each boundary.
        selector: (node.target ?? []).flat(Infinity).join(" >>> ") || "html", html: node.html?.slice(0, 200),
        fix: v.helpUrl ? `See ${v.helpUrl} — ${v.description}` : v.description, source: "axe" });
    }
  }
  return issues;
}

/** axe rules that report the same problem as a tabstop rule. */
const AXE_EQUIVALENTS: Record<string, string[]> = {
  "image-alt": ["image-alt", "role-img-alt"],
  "html-lang": ["html-has-lang"],
  "document-title": ["document-title"],
  "form-label": ["label", "select-name", "aria-input-field-name", "aria-toggle-field-name"],
  "accessible-name": ["button-name", "link-name", "aria-command-name", "aria-toggle-field-name", "aria-input-field-name"],
};

/** Drop a tabstop finding only when axe reported the same problem on the same element. */
function withoutAxeDuplicates(findings: Finding[], axeElements: Map<Issue, Element>): Issue[] {
  const axeRulesOn = new Map<Element, Set<string>>();
  for (const [issue, el] of axeElements) axeRulesOn.set(el, (axeRulesOn.get(el) ?? new Set()).add(issue.rule));
  return findings.filter(({ issue, el }) => !AXE_EQUIVALENTS[issue.rule]?.some(rule => el && axeRulesOn.get(el)?.has(rule))).map(f => f.issue);
}

// ---------------------------------------------------------------- audits

export function scoreIssues(issues: Issue[]): { score: number; summary: Omit<AuditReport["summary"], "elements" | "causes"> } {
  const summary = { critical: 0, serious: 0, moderate: 0, minor: 0, total: issues.length };
  issues.forEach(i => summary[i.severity]++);
  const score = Math.max(0, 100 - summary.critical * 15 - summary.serious * 8 - summary.moderate * 4 - summary.minor);
  return { score, summary };
}

/** Expects issues sorted by severity, and keeps that order; a rule is listed at its worst severity. */
function countByRule(issues: Issue[]): AuditReport["byRule"] {
  const rules = new Map<string, AuditReport["byRule"][number]>();
  for (const { rule, severity } of issues) {
    const seen = rules.get(rule);
    if (seen) seen.count++; else rules.set(rule, { rule, severity, count: 1 });
  }
  return [...rules.values()];
}

function domModeNotes(page: PageReader): string[] {
  const notes = ["DOM mode has no layout engine: colour contrast, target size and visible focus were not measured. Page scripts were not run and external stylesheets were not loaded."];
  const frames = page.doc.querySelectorAll("iframe,frame").length;
  if (frames) notes.push(`The contents of ${frames} embedded frame(s) were not audited.`);
  if (!page.isVisible(page.doc.body))
    notes.push("The page's CSS hides the whole <body> until scripts run, so most checks had nothing to look at. Do not rely on this score; audit in browser mode.");
  return notes;
}

export function buildReport(parts: Pick<AuditReport, "target" | "mode" | "issues" | "tabOrder" | "structure" | "notes">): AuditReport {
  const issues = [...parts.issues].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const { score, summary } = scoreIssues(issues), causes = groupCauses(issues);
  return { tool: "tabstop", version: VERSION, target: parts.target, mode: parts.mode, timestamp: new Date().toISOString(), score,
    summary: { ...summary, elements: new Set(issues.map(i => i.selector)).size, causes: causes.length }, byRule: countByRule(issues), causes, issues, notes: parts.notes, tabOrder: parts.tabOrder,
    structure: { headings: parts.structure.headings.map(({ level, text }) => ({ level, text: text.slice(0, 80) })), landmarks: parts.structure.landmarks } };
}

/** Empties <noscript>, as a browser with scripts on does. Parsed as markup, a tracking pixel in one would even end the <head> early. */
function withoutNoscript(html: string): string {
  if (!/<noscript/i.test(html)) return html;
  const cuts: [number, number][] = [];
  const visit = (node: any) => {
    const at = node.sourceCodeLocation;
    if (node.nodeName === "noscript" && at?.startTag) cuts.push([at.startTag.endOffset, at.endTag?.startOffset ?? at.endOffset]);
    for (const child of [...(node.childNodes ?? []), ...(node.content ? [node.content] : [])]) visit(child);
  };
  visit(parse(html, { sourceCodeLocationInfo: true, scriptingEnabled: true }));
  return cuts.sort((a, b) => b[0] - a[0]).reduce((text, [from, to]) => text.slice(0, from) + text.slice(to), html);
}

export async function auditHtml(html: string, target = "inline-html", url?: string): Promise<AuditReport> {
  // A VirtualConsole with no listeners keeps jsdom's "Not implemented" and CSS parse noise off stderr.
  const dom = new JSDOM(withoutNoscript(html), { url: url || "https://example.invalid/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  try {
    removePasswords(dom.window.document);
    const page = new PageReader(dom.window.document);
    // What came from a URL is a page however little markup it has.
    const wholePage = !!url || isWholePage(html);
    const axeRun = await axeChecks(dom, page, wholePage);
    const facts = page.facts();
    const own = withoutAxeDuplicates([...structureFindings(facts).filter(f => wholePage || !PAGE_RULES.has(f.issue.rule)), ...domChecks(page)], axeRun.elements);
    return buildReport({ target, mode: "dom", issues: [...own, ...axeRun.issues], structure: facts, tabOrder: describeTabStops(page),
      notes: [...domModeNotes(page), ...(wholePage ? [] : [COMPONENT_NOTE]), ...axeRun.notes] });
  } finally { dom.window.close(); }
}

/** Runs the Playwright adapter. Returns the reason instead of a report when no browser can be started. */
async function tryBrowser(audit: (adapter: typeof import("./browser.js")) => Promise<AuditReport>): Promise<{ report: AuditReport } | { unavailable: string }> {
  const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].trim();
  let adapter: typeof import("./browser.js");
  try { adapter = await import("./browser.js"); } // playwright-core is optional and may be missing
  catch (e) { return { unavailable: firstLine(e) }; }
  try { return { report: await audit(adapter) }; }
  catch (e) {
    if ((e as { code?: string })?.code === "BROWSER_UNAVAILABLE") return { unavailable: firstLine(e) };
    throw e; // the browser ran but the page failed: that is a result, not a reason to fall back
  }
}

/** The report from a real browser, or null when the mode allows doing without one; `notes` then says why. */
async function browserReport(opts: AuditOptions, notes: string[], audit: Parameters<typeof tryBrowser>[0]): Promise<AuditReport | null> {
  const mode = opts.mode ?? "auto", needsBrowser = !!pageSetup(opts);
  if (mode === "dom") {
    if (needsBrowser) throw new Error("Emulating a device, setting a viewport, waiting for an element, clicking and pressing keys need browser mode.");
    return null;
  }
  const result = await tryBrowser(audit);
  if ("report" in result) return result.report;
  // Falling back would check the page in another state than the one asked for.
  if (mode === "browser" || needsBrowser) throw new Error(`${mode === "browser" ? "Browser mode was requested" : "This needs a browser"}, but no browser could be started: ${result.unavailable}`);
  notes.push(`Browser mode was not used, so this is a DOM-only audit: ${result.unavailable}`);
  return null;
}

export async function auditUrl(url: string, opts: AuditOptions = {}): Promise<AuditReport> {
  const notes: string[] = [];
  if (/^\s*file:/i.test(url)) {
    if (opts.allowPrivateNetwork === false) throw new Error("Blocked: a file: URL is not a public address.");
    if ((opts.mode ?? "auto") !== "browser") throw new Error("file: URLs can only be audited in browser mode.");
  }
  const measured = await browserReport(opts, notes, adapter => adapter.auditUrlBrowser(url, opts));
  if (measured) return measured;
  const { html, finalUrl } = await fetchPage(url, { allowPrivateNetwork: opts.allowPrivateNetwork });
  const report = await auditHtml(html, url, finalUrl || url);
  report.notes.unshift(...notes);
  return report;
}

/** Audits HTML source in the mode asked for. auditHtml is the DOM-only form. */
export async function auditSource(html: string, opts: AuditOptions = {}, target = "inline-html"): Promise<AuditReport> {
  const notes: string[] = [];
  const measured = await browserReport(opts, notes, adapter => adapter.auditHtmlBrowser(html, opts, target));
  if (measured) return measured;
  const report = await auditHtml(html, target);
  report.notes.unshift(...notes);
  return report;
}
