import { inflateSync } from "node:zlib";
import axe from "axe-core";
import type { Browser, BrowserContext, BrowserContextOptions, CDPSession, Frame, LaunchOptions, Page } from "playwright-core";
import { AXE_OPTIONS, auditHtml, axeToIssues, buildReport, COMPONENT_NOTE, explainedByContext, isPageRule, isWholePage, pageFactIssues, VAGUE_LINK, type PageFacts } from "./engine.js";
import { ComponentTracer, readComponent } from "./components.js";
import { describeExposed, readMarkup, type Markup } from "./exposed.js";
import { startGate, startGuardProxy } from "./net.js";
import { pressKeys, type Pressed, type PressTarget } from "./press-keys.js";
import { deviceName, pageSetup } from "./setup.js";
import type { AuditOptions, AuditReport, Exposed, Issue, PageSetup, Severity, TabStop, WalkEnd } from "./types.js";

const VIEWPORT = { width: 1280, height: 800 };
const NAV_TIMEOUT = 30_000;
const LOAD_TIMEOUT = 8_000;
const IDLE_TIMEOUT = 4_000;
/** For --wait-for and for each --click. */
const SETUP_TIMEOUT = 10_000;
const AXE_TIMEOUT = 20_000;
const CALL_TIMEOUT = 5_000;
/** For helpers that visit every element. They stop themselves after SCAN_BUDGET, so this is only a backstop. */
const SCAN_TIMEOUT = 20_000;
const WALK_BUDGET = 40_000;
const MOUSE_ONLY_RESERVE = 20_000;
const TRACE_BUDGET = 10_000;
const MAX_TRACED = 2000;
/** Below the 130 s the MCP server allows a job, so that starting and closing the browser still fit. */
const RUN_TIMEOUT = 110_000;
const MAX_STOPS = 200;
const MAX_ISSUES_PER_RULE = 50;
const MAX_LISTENERS = 3000;
/** One element can hold several internal tab stops (date fields, media controls, closed shadow roots). */
const MAX_OPAQUE_REPEATS = 40;
/** Separates the segments of a selector that crosses a shadow root or iframe boundary. */
const PIERCE = " >>> ";

// ---------------------------------------------------------------------------
// In-page code. installPageHelpers is serialised and runs in every frame, so it
// must not reference anything outside its own body and its parameters.
// ---------------------------------------------------------------------------

function installPageHelpers(isExplained: typeof explainedByContext, vagueLink: RegExp, componentOf: typeof readComponent) {
  const PIERCE = " >>> ";
  const NATIVE = 'a[href],area[href],button,input:not([type="hidden"]),select,textarea,summary,iframe,audio[controls],video[controls]';
  const TEXT_ENTRY = 'textarea,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],input:not([type]),input[type="text"],input[type="search"],input[type="email"],input[type="url"],input[type="tel"],input[type="password"],input[type="number"]';
  const COMPOSITE = '[role="tablist"],[role="menu"],[role="menubar"],[role="radiogroup"],[role="listbox"],[role="grid"],[role="treegrid"],[role="tree"],[role="toolbar"]';
  const COMPOSITE_ITEM = '[role="tab"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="radio"],[role="option"],[role="gridcell"],[role="row"],[role="treeitem"]';
  const WIDGET = '[role="button"],[role="link"],[role="checkbox"],[role="switch"],[role="textbox"],[role="searchbox"],[role="slider"],[role="spinbutton"],[role="combobox"]';
  /** Often a tab stop itself, but it holds content rather than being a control. */
  const PANEL = '[role="tabpanel"]';
  type Box = { left: number; top: number; right: number; bottom: number };
  /** "quiet" has a click listener but no sign that a mouse user would see a control. */
  type Candidate = { el: Element; kind: "widget" | "click" | "quiet" | "composite" | "removed" | "skipped"; strong: boolean };
  const SCAN_BUDGET = 6000;
  const MAX_REPORTED = 50;

  const docId = Math.random().toString(36).slice(2);
  const ids = new WeakMap<Element, number>();
  const byId = new Map<number, Element>();
  const visited = new Set<Element>();
  const listeners = new Map<Element, Set<string>>();
  /** What handles key presses: elements, the document or the window. Null until it is known, and when it cannot be. */
  let keyed: Set<EventTarget> | null = null;
  const keyListeners = new Set<EventTarget>();
  /** Controls on screen when the page had loaded. Null until noted. Others came later, such as the items of a menu. */
  let present: Set<Element> | null = null;
  let candidates: Candidate[] = [];
  let axeTargets = new Set<Element>();
  let modalsAtStart: Element[] = [];
  let muted = false;

  // A form field named "children" replaces form.children, and an image named "body" replaces document.body.
  // $(x).prop therefore reads forms and documents through their prototypes, which a page's markup cannot replace.
  const unclobbered = new WeakMap<object, any>();
  function $<T extends Node>(node: T): T {
    if (!(node instanceof HTMLFormElement || node instanceof Document)) return node;
    if (!unclobbered.has(node)) unclobbered.set(node, new Proxy(node, { get(target, prop) {
      for (let proto = Object.getPrototypeOf(target); proto; proto = Object.getPrototypeOf(proto)) {
        const found = Object.getOwnPropertyDescriptor(proto, prop);
        if (found) return found.get ? found.get.call(target) : typeof found.value === "function" ? found.value.bind(target) : found.value;
      }
    } }));
    return unclobbered.get(node);
  }

  // While muted, the page's own scripts do not see the focus changes tabstop makes to
  // compare renderings, so its handlers cannot move focus or alter the page.
  for (const type of ["focus", "blur", "focusin", "focusout"])
    window.addEventListener(type, e => { if (muted) e.stopImmediatePropagation(); }, true);

  /** What a click before the walk landed on. */
  let clicked: Element | null = null;
  window.addEventListener("click", e => { clicked = e.composedPath()[0] as Element; }, true);

  // --- DOM traversal across open shadow roots ---
  function composedParent(node: Element): Element | null {
    const parent = $(node).assignedSlot ?? $(node).parentElement;
    if (parent) return parent;
    const root = $(node).getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  }
  function closestComposed(el: Element | null, test: (e: Element) => boolean): Element | null {
    for (let cur = el; cur; cur = composedParent(cur)) if (test(cur)) return cur;
    return null;
  }
  const composedContains = (outer: Element, inner: Element) => !!closestComposed(inner, e => e === outer);
  function* deepElements(root: ParentNode & Node): Generator<Element> {
    for (const el of $(root).querySelectorAll("*")) {
      yield el;
      const shadow = $(el).shadowRoot;
      if (shadow) yield* deepElements(shadow);
    }
  }
  /** Elements in the order they are rendered: shadow content replaces light children, and slots hold what is assigned to them. */
  function renderedOrder(root: Element, into: Element[] = []): Element[] {
    into.push(root);
    const assigned = root instanceof HTMLSlotElement ? root.assignedElements() : [];
    for (const child of assigned.length ? assigned : $(root).shadowRoot?.children ?? $(root).children) renderedOrder(child, into);
    return into;
  }
  function ancestorsOf(elements: Iterable<Element>): Set<Element> {
    const all = new Set<Element>();
    for (const el of elements) for (let cur = composedParent(el); cur && !all.has(cur); cur = composedParent(cur)) all.add(cur);
    return all;
  }
  function activeElement(): Element | null {
    let el = $(document).activeElement;
    for (let inner = el; inner; inner = $(inner).shadowRoot?.activeElement ?? null) el = inner;
    return !el || el === $(document).body || el === $(document).documentElement ? null : el;
  }
  /** Active element as seen from this window, following same-origin iframes. */
  function activeAcrossFrames(): Element | null {
    const el = activeElement();
    if (el instanceof HTMLIFrameElement) {
      try { return (el.contentWindow as any).__tabstop.activeAcrossFrames() ?? el; } catch { return el; }
    }
    return el;
  }
  function idOf(el: Element): number {
    let id = ids.get(el);
    if (!id) { id = byId.size + 1; ids.set(el, id); byId.set(id, el); }
    return id;
  }

  // --- Description ---
  /** Shortest unique path inside the element's own document or shadow root, joined across roots. */
  function selector(el: Element): string {
    const root = $(el).getRootNode() as Document | ShadowRoot;
    const local = localSelector(el, root);
    return root instanceof ShadowRoot ? selector(root.host) + PIERCE + local : local;
  }
  function localSelector(el: Element, root: Document | ShadowRoot): string {
    const unique = (s: string) => { const m = $(root).querySelectorAll(s); return m.length === 1 && m[0] === el; };
    let path = "";
    for (let cur: Element | null = el; cur; cur = $(cur).parentElement) {
      const suffix = path && " > " + path;
      if ($(cur).id && $(root).querySelectorAll("#" + CSS.escape($(cur).id)).length === 1) return "#" + CSS.escape($(cur).id) + suffix;
      const tag = CSS.escape($(cur).localName);
      const cls = [...$(cur).classList].slice(0, 2).map(c => "." + CSS.escape(c)).join("");
      if (unique(tag + cls + suffix)) return tag + cls + suffix;
      const parent = $(cur).parentNode as ParentNode & Node | null;
      const siblings = [...(parent ? $(parent).children : [])].filter(s => $(s).localName === $(cur!).localName);
      path = tag + (siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(cur) + 1})` : "") + suffix;
      if (unique(path)) return path;
    }
    return path;
  }
  /** Start tag only, without any value attribute. */
  function startTag(el: Element): string {
    const attrs = [...$(el).attributes].filter(a => a.name !== "value").map(a => ` ${a.name}="${a.value.slice(0, 80)}"`).join("");
    return `<${$(el).localName}${attrs}>`.slice(0, 200);
  }
  const clean = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim().slice(0, 60);
  /** Fallback name, used where Chromium's accessibility tree cannot be queried. Never reads field values. */
  const simpleName = (el: Element) => labelText(el) || clean($(el).getAttribute("placeholder"));
  /** The same without the placeholder, which is not a label. */
  function labelText(el: Element): string {
    const root = $(el).getRootNode() as Document | ShadowRoot;
    const byRef = ($(el).getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map(id => root.getElementById(id)?.textContent || "").join(" ");
    const labels = [...($(el as HTMLInputElement).labels ?? [])].map(l => l.innerText).join(" ");
    const isField = $(el).matches("input,select,textarea,[contenteditable]");
    const button = $(el).matches('input[type="submit"],input[type="button"],input[type="reset"]') ? $(el as HTMLInputElement).value : "";
    return clean(byRef) || clean($(el).getAttribute("aria-label")) || clean(labels) || clean(button) ||
      (isField ? "" : clean($(el as HTMLElement).innerText) || clean($(el).querySelector("img[alt]")?.getAttribute("alt"))) ||
      clean($(el).getAttribute("alt")) || clean($(el).getAttribute("title"));
  }
  /** Takes the contents of fields out of a name Chromium computed. It puts the value of any other field inside a label
   *  into the name, as words of its own, and of any field aria-labelledby points at, which can be the field itself. */
  function withoutFieldValues(el: Element, name: string): string {
    if (clean(name) === simpleName(el)) return clean(name); // made of text alone, and that text may well equal a value
    const root = $(el).getRootNode() as Document | ShadowRoot;
    const named = ($(el).getAttribute("aria-labelledby") || "").split(/\s+/).map(id => root.getElementById(id)).filter(e => !!e);
    const inside = [el, ...($(el as HTMLInputElement).labels ?? []), ...named].flatMap(s => [...s.querySelectorAll(TEXT_ENTRY)]).filter(f => f !== el);
    for (const field of new Set([...named.filter(e => $(e).matches(TEXT_ENTRY)), ...inside])) {
      const value = ((field as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
      const padded = ` ${name} `.replace(/\s+/g, " "), at = value ? padded.lastIndexOf(` ${value} `) : -1;
      if (at >= 0) name = padded.slice(0, at) + padded.slice(at + value.length + 1);
    }
    return clean(name);
  }

  // --- Classification ---
  function isVisible(el: Element): boolean {
    const r = $(el).getBoundingClientRect();
    return r.width >= 4 && r.height >= 4 && $(el).checkVisibility({ opacityProperty: true, visibilityProperty: true } as any);
  }
  function tabindexOf(el: Element): number | null {
    const n = parseInt($(el).getAttribute("tabindex") ?? "", 10);
    return Number.isNaN(n) ? null : n;
  }
  const isNative = (el: Element) => $(el).matches(NATIVE) && ($(el).localName !== "summary" || $(el).parentElement?.localName === "details");
  function isTabbable(el: Element): boolean {
    const ti = tabindexOf(el);
    if (ti !== null ? ti < 0 : !(isNative(el) || $(el).matches(TEXT_ENTRY))) return false;
    return !$(el).matches(":disabled") && !$(el).closest("[inert]") && $(el).checkVisibility({ visibilityProperty: true } as any);
  }
  function inOpenModal(el: Element): boolean {
    return !!closestComposed(el, e => $(e).matches('dialog[open],[aria-modal="true"],[role="dialog"],[role="alertdialog"]'));
  }
  function isModal(e: Element): boolean {
    if (!$(e).matches(':modal,[aria-modal="true"]') || !isVisible(e)) return false;
    const r = $(e).getBoundingClientRect(); // a closed drawer is often just moved off screen
    return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
  }
  function noteModals(): string[] {
    modalsAtStart = [...deepElements(document)].filter(isModal);
    return modalsAtStart.map(selector);
  }
  /** Focus is on a control of the page although a modal, open since before the walk, claims the page is unavailable. */
  function isBehindModal(el: Element): boolean {
    const open = modalsAtStart.filter(isModal);
    return open.length > 0 && !isSentinel(el) && !open.some(m => composedContains(m, el));
  }
  /** Focus guards and redirect targets: focusable, but nothing a user would perceive as a control. */
  function isSentinel(el: Element): boolean {
    return !isNative(el) && !$(el).getAttribute("role") && !$(el).getAttribute("aria-label") && !$(el as HTMLElement).innerText?.trim() &&
      !$(el).querySelector("img,svg,canvas,video") && !$(el).matches(TEXT_ENTRY);
  }
  const isClosedHost = (el: Element) => $(el).localName.includes("-") && !$(el).shadowRoot && tabindexOf(el) === null;
  function isOpaque(el: Element): boolean {
    return isClosedHost(el) || $(el).matches("iframe,object,embed,audio,video," +
      ["date", "time", "month", "week", "datetime-local"].map(t => `input[type="${t}"]`).join());
  }

  // --- Focus state ---
  function focusInfo() {
    const el = activeElement();
    if (!el) return null;
    return { key: `${docId}:${idOf(el)}`, id: idOf(el), seen: visited.has(el), isFrame: $(el).localName === "iframe",
      opaque: isOpaque(el), inModal: inOpenModal(el), selector: selector(el) };
  }
  // requestAnimationFrame is throttled in off-screen cross-origin frames, so never wait on it alone.
  const nextFrame = () => new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); setTimeout(resolve, 60); });
  /** Waits for smooth scrolling and layout shifts around the focused element to finish. */
  async function settle() {
    let last = "";
    for (let i = 0; i < 40; i++) {
      await nextFrame();
      const r = activeElement()?.getBoundingClientRect();
      const now = r ? [r.x, r.y, r.width, r.height].map(Math.round).join() : "none";
      if (now === last) return;
      last = now;
    }
  }
  function union(a: Box, b: Box): Box {
    return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
  }
  const boxOf = (el: Element): Box => { const { left, top, right, bottom } = $(el).getBoundingClientRect(); return { left, top, right, bottom }; };
  /** Region where a focus indicator is expected: the element, plus its label or parent when it is itself not painted. */
  function indicatorBox(el: Element): Box | null {
    let box = boxOf(el);
    for (const label of $(el as HTMLInputElement).labels ?? []) if (isVisible(label)) box = union(box, boxOf(label));
    const r = $(el).getBoundingClientRect();
    if ((r.width < 5 || r.height < 5 || !$(el).checkVisibility({ opacityProperty: true } as any)) && $(el).parentElement) box = union(box, boxOf($(el).parentElement!));
    const pad = 12;
    const clipped = { left: Math.max(0, Math.floor(box.left - pad)), top: Math.max(0, Math.floor(box.top - pad)),
      right: Math.min(innerWidth, Math.ceil(box.right + pad)), bottom: Math.min(innerHeight, Math.ceil(box.bottom + pad)) };
    return clipped.right - clipped.left < 1 || clipped.bottom - clipped.top < 1 ? null : clipped;
  }
  /** Records the focused element as visited and describes it. */
  function visit() {
    const el = activeElement()!;
    // Asked first: the page may have reacted to focus by the time the rest is read.
    const inoperable = isInoperable(el), custom = isCustomControl(el);
    visited.add(el);
    const cs = getComputedStyle(el);
    const r = $(el).getBoundingClientRect();
    return {
      tag: $(el).localName, role: $(el).getAttribute("role"), name: simpleName(el), tabindex: tabindexOf(el), html: startTag(el),
      hint: ["href", "name"].filter(a => $(el).getAttribute(a)).map(a => `${a}=${$(el).getAttribute(a)!.slice(0, 200)}`)[0],
      measurable: !isSentinel(el) && !isClosedHost(el) && $(el).localName !== "iframe" &&
        // A focused region larger than the viewport may have its outline out of view on every side.
        !(r.left <= 0 && r.top <= 0 && r.right >= innerWidth && r.bottom >= innerHeight),
      // WCAG's Understanding document accepts the text caret as a focus indicator.
      caret: $(el).matches(TEXT_ENTRY) && !$(el as HTMLInputElement).readOnly && isVisible(el) && !/^(transparent|rgba\(.*, 0\))$/.test(cs.caretColor),
      component: componentOf(el), box: indicatorBox(el), obscuredBy: obscuredBy(el), small: undersized(el), behindModal: isBehindModal(el), inoperable, custom,
    };
  }

  // --- Rendering comparison ---
  function mutedBlur(id: number) {
    muted = true;
    try { (byId.get(id) as HTMLElement).blur(); } finally { muted = false; }
    return activeElement() !== byId.get(id);
  }
  /** Restores focus. A submenu item may only exist while its parent has focus, so retry via earlier stops. */
  function mutedFocus(id: number) {
    const el = byId.get(id) as HTMLElement;
    const focus = (e: Element) => (e as HTMLElement).focus({ preventScroll: true });
    muted = true;
    try {
      focus(el);
      for (const prev of [...visited].filter(v => v !== el).slice(-3).reverse()) {
        if (activeElement() === el) break;
        focus(prev); focus(el);
      }
    } finally { muted = false; }
    return activeElement() === el;
  }
  /** Lets the page see the blur, for indicators drawn by script. False if the page takes focus straight back. */
  async function naturalBlur(id: number) {
    (byId.get(id) as HTMLElement).blur();
    await nextFrame(); await new Promise(r => setTimeout(r, 80)); await nextFrame();
    return !activeElement();
  }
  function naturalFocus(id: number) { (byId.get(id) as HTMLElement).focus({ preventScroll: true }); }

  // --- Menus and other parts of the page that close when focus leaves them ---
  function notePresent() { present = new Set([...deepElements(document)].filter(e => isTabbable(e) && isVisible(e))); }
  const cameLater = (el: Element) => !!present && !present.has(el);
  const isTransient = (id: number) => cameLater(byId.get(id)!);
  const isShown = (id: number) => { const el = byId.get(id)!; return $(el).isConnected && isVisible(el); };
  /** Controls to move focus to while watching one that is only on screen as long as focus is near it, nearest relatives first.
   *  Anything else could close what the control is in for good, so it is used only when `reopens` says focus brings it back. */
  function neighbours(id: number, reopens: boolean): number[] {
    const el = byId.get(id)!, found = new Set<Element>();
    const usable = (e: Element) => e !== el && !composedContains(e, el) && !composedContains(el, e) && isTabbable(e) && isVisible(e) && !isOpaque(e);
    for (let up = composedParent(el), n = 0; up && up !== $(document).body && n < 6; up = composedParent(up), n++)
      for (const e of $(up).querySelectorAll(NATIVE + ",[tabindex]")) if (cameLater(e) && usable(e)) found.add(e);
    if (reopens) for (const e of [...visited].reverse()) if (usable(e)) found.add(e);
    return [...found].slice(0, 6).map(idOf);
  }
  /** Moves focus to a neighbour, page scripts included. Its box, or null if focus or the watched control did not stay. */
  async function focusNeighbour(id: number, neighbour: number): Promise<Box | null> {
    const el = byId.get(id)!, other = byId.get(neighbour)!, before = boxOf(el);
    (other as HTMLElement).focus({ preventScroll: true });
    await nextFrame(); await new Promise(r => setTimeout(r, 80)); await nextFrame();
    const now = boxOf(el), still = Math.abs(now.left - before.left) < 1 && Math.abs(now.top - before.top) < 1;
    return activeElement() === other && isShown(id) && still ? boxOf(other) : null;
  }

  // --- Focus obscured (2.4.11) ---
  function deepElementFromPoint(x: number, y: number): Element | null {
    let hit = $(document).elementFromPoint(x, y);
    for (let shadow = hit && $(hit).shadowRoot; shadow; shadow = hit && $(hit).shadowRoot) {
      const inner: Element | null = shadow.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }
  function paintsOver(hit: Element, pinned: Element): boolean {
    return !!closestComposed(hit, e => {
      if (!composedContains(pinned, e)) return false;
      const cs = getComputedStyle(e);
      if (parseFloat(cs.opacity) < 0.95) return false;
      const alpha = cs.backgroundColor.match(/^rgba\(.*,\s*([\d.]+)\)$/);
      return $(e).matches("img,video,canvas,iframe") || cs.backgroundImage !== "none" || (alpha ? +alpha[1] >= 0.95 : cs.backgroundColor !== "transparent");
    });
  }
  /** Selector of the fixed/sticky element covering every sampled point of el, or null if any part shows. */
  function obscuredBy(el: Element): string | null {
    const r = $(el).getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right), top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
    if (right - left < 1 || bottom - top < 1) return null;
    let cover: Element | null = null;
    for (const fy of [0.04, 0.27, 0.5, 0.73, 0.96]) for (const fx of [0.04, 0.27, 0.5, 0.73, 0.96]) {
      const hit = deepElementFromPoint(left + (right - left) * fx, top + (bottom - top) * fy);
      if (!hit || composedContains(el, hit) || composedContains(hit, el)) return null;
      const pinned = closestComposed(hit, e => /^(fixed|sticky)$/.test(getComputedStyle(e).position));
      if (!pinned || composedContains(pinned, el) || !paintsOver(hit, pinned)) return null;
      cover ??= pinned;
    }
    return cover && selector(cover);
  }

  // --- Target size (2.5.8) ---
  function targetBox(el: Element): Box {
    let box = boxOf(el);
    for (const child of $(el).querySelectorAll("*")) if (isVisible(child)) box = union(box, boxOf(child));
    for (const label of $(el as HTMLInputElement).labels ?? []) if (isVisible(label)) box = union(box, boxOf(label));
    return box;
  }
  /** Inline exception: the target sits in a line of text that is not itself part of a target. */
  function isInlineInText(el: Element): boolean {
    if (!getComputedStyle(el).display.startsWith("inline")) return false;
    let block = $(el).parentElement;
    while (block && getComputedStyle(block).display.startsWith("inline")) block = block.parentElement;
    if (!block) return false;
    const walker = $(document).createTreeWalker(block, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (/[\p{L}\p{N}]/u.test(text.nodeValue || "") && !text.parentElement?.closest('a,button,[role="button"],[role="link"],script,style')) return true;
    }
    return false;
  }
  /** User agent exception: a native control whose size the author has not changed. */
  function isDefaultControl(el: Element): boolean {
    const cs = getComputedStyle(el);
    if (!$(el).matches("input,button,select,textarea") || cs.appearance === "none") return false;
    if ($(el).matches('[type="checkbox"],[type="radio"]')) return Math.round(parseFloat(cs.width)) === 13 && Math.round(parseFloat(cs.height)) === 13;
    if ($(el).matches('[type="range"],[type="color"],[type="file"]')) return true;
    return cs.fontSize === "13.3333px" && ($(el).localName === "select" || /^(outset|inset)$/.test(cs.borderTopStyle));
  }
  /** Spacing exception: a 24px circle centred on the target touches no other target or undersized target's circle. */
  function hasSpacing(el: Element, box: Box): boolean {
    const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2;
    for (const other of deepElements(document)) {
      if (other === el || !isTabbable(other) || !isVisible(other) || composedContains(el, other) || composedContains(other, el)) continue;
      const b = boxOf(other);
      const dx = Math.max(b.left - cx, 0, cx - b.right), dy = Math.max(b.top - cy, 0, cy - b.bottom);
      if (Math.hypot(dx, dy) < 12) return false;
      const small = b.right - b.left < 24 || b.bottom - b.top < 24;
      if (small && Math.hypot((b.left + b.right) / 2 - cx, (b.top + b.bottom) / 2 - cy) < 24) return false;
    }
    return true;
  }
  function undersized(el: Element): { width: number; height: number } | null {
    if (axeTargets.has(el) || isSentinel(el) || !isVisible(el) || $(el).localName === "area" || !(isNative(el) || $(el).matches(WIDGET + "," + COMPOSITE_ITEM))) return null;
    const box = targetBox(el);
    const width = box.right - box.left, height = box.bottom - box.top;
    if ((width >= 23.5 && height >= 23.5) || box.right <= 0 || box.bottom <= 0) return null;
    return isInlineInText(el) || isDefaultControl(el) || hasSpacing(el, box) ? null : { width: Math.round(width), height: Math.round(height) };
  }

  // --- Mouse-only controls (2.1.1) ---
  /** A handler that only stops propagation or prevents the default gives a mouse user nothing. */
  function doesNothing(source: string): boolean {
    return source.replace(/^\s*(async\s+)?(function\b\s*[\w$]*\s*\([^)]*\)|\([^)]*\)\s*=>|[\w$]+\s*=>)/, "")
      .replace(/[\w$]+\.(stopPropagation|stopImmediatePropagation|preventDefault)\(\)/g, "")
      .replace(/return|false|void 0|[{};,\s]/g, "") === "";
  }
  function noteListener(el: Element, type: string, source: string) {
    // React attaches every event to its root container; its own handlers are read from the props instead.
    if (Object.keys(el).some(k => k.startsWith("_reactListening")) || (source && doesNothing(source))) return;
    if (!listeners.has(el)) listeners.set(el, new Set());
    listeners.get(el)!.add(type);
  }
  function hasClickHandler(el: any): boolean {
    if (listeners.get(el)?.has("click")) return true;
    const own: unknown[] = [el.onclick, el.__click, el.$$click];
    for (const key of Object.keys(el)) if (key.startsWith("__reactProps$")) own.push(el[key]?.onClick);
    return own.some(h => typeof h === "function" ? !doesNothing(Function.prototype.toString.call(h)) : Array.isArray(h));
  }
  function noteKeyListener(target: EventTarget, source: string) {
    // React listens for every event on its root, with a function of four parameters where a page's own takes the event alone.
    // What React then calls is read from the props instead.
    if (Object.keys(target).some(k => k.startsWith("_reactListening")) && /^function\b[^(]*\((\s*[\w$]+\s*,){3}\s*[\w$]+\s*\)/.test(source)) return;
    if (!(source && doesNothing(source))) keyListeners.add(target);
  }
  function keyListenersKnown() { keyed = keyListeners; }
  /** True if a React component around the element, also across a portal, handles key presses. */
  function hasReactKeyHandler(el: any): boolean {
    const key = Object.keys(el).find(k => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    for (let fiber = key && el[key], n = 0; fiber && n < 5000; fiber = fiber.return, n++)
      if (/onKey(Down|Up|Press)/.test(Object.keys(fiber.memoizedProps ?? {}).join())) return true;
    return false;
  }
  /** Tab reaches it and a click works, but nothing on the way from it to the window listens for a key. Browsers turn Enter
   *  and Space into a click on native controls only. A listener anywhere on that path may well do the job, so then this says no. */
  function isInoperable(el: Element): boolean {
    return !!keyed && isCustomControl(el) && !keyed.has(window) && !keyed.has(document) && !closestComposed(el, e => keyed!.has(e) || keyed!.has($(e).getRootNode())) && !hasReactKeyHandler(el);
  }
  /** Not native, so that keys work it only if the page sees to that, and a click does something. */
  function isCustomControl(el: Element): boolean {
    if (isNative(el) || isOpaque(el) || $(el).matches(TEXT_ENTRY + ',label,[aria-disabled="true"]') || !hasClickHandler(el) || !isVisible(el)) return false;
    const role = $(el).matches(WIDGET + "," + COMPOSITE_ITEM);
    if (!role && !(looksClickable(el, true) && (getComputedStyle(el).cursor === "pointer" || $(el).hasAttribute("onclick")))) return false;
    // Reacting to focus itself is another way to work, and a control inside may offer the same action.
    return !listeners.get(el)?.has("focus") && ![...$(el).querySelectorAll("*")].some(isTabbable);
  }
  /** What a mouse user would take for a control: small or pointer-cursored, with something to see. */
  function looksClickable(el: Element, pointer: boolean): boolean {
    if ($(el).matches("html,body,main,form,canvas,option,label") || $(el).closest("label")) return false;
    const r = $(el).getBoundingClientRect();
    if (r.width * r.height > innerWidth * innerHeight * 0.4) return false;
    const text = $(el as HTMLElement).innerText?.trim() || "";
    if (!text && !$(el).getAttribute("aria-label") && !$(el).getAttribute("title") && !$(el).matches("img,svg") && !$(el).querySelector("img,svg") &&
        getComputedStyle(el).backgroundImage === "none") return false;
    return pointer || (text.length <= 80 && $(el).childElementCount <= 3 && !$(el).matches("section,article,ul,ol,table,tbody,nav,header,footer"));
  }
  /** False when the element is covered at its centre, so a mouse user cannot click it either. */
  function isHittable(el: Element): boolean {
    const r = $(el).getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return true;
    const hit = deepElementFromPoint(x, y);
    return !!hit && composedContains(el, hit);
  }
  const isTablist = (el: Element) => $(el).matches('[role="tablist"]');
  /** The composite widget that manages focus for this element. Tabs do not manage what is in their panels, even where the
   *  panels are inside the tablist, and that can be another tablist. */
  function compositeOf(el: Element): Element | null {
    let inPanel = false;
    return closestComposed(el, e => { inPanel ||= $(e).matches(PANEL); return $(e).matches(COMPOSITE) && !(inPanel && isTablist(e)); });
  }
  /** True if a stop is inside the composite. `holders` are the ancestors of all stops. Stops in the panels of a tablist are not its tabs. */
  function holdsStop(el: Element, stops: Set<Element>, holders: Set<Element>): boolean {
    if (!holders.has(el) || !isTablist(el) || !$(el).querySelector(PANEL)) return holders.has(el);
    return [...stops].some(s => closestComposed(s, e => e === el || $(e).matches(PANEL)) === el);
  }
  /** `tabbable` and `holders` are every tabbable element and all of their ancestors, found once for the whole page. */
  function classify(el: Element, tabbable: Set<Element>, holders: Set<Element>): Candidate | null {
    const clicks = hasClickHandler(el), pressed = listeners.get(el);
    if (!clicks && !pressed && !$(el).matches([NATIVE, WIDGET, COMPOSITE, COMPOSITE_ITEM].join())) return null;
    if ($(el).matches('iframe,:disabled,[aria-disabled="true"]') || !isVisible(el) || $(el).closest('[inert],[aria-hidden="true"]')) return null;
    const native = isNative(el);
    const composite = compositeOf(el);
    if (composite || $(el).matches(COMPOSITE_ITEM)) {
      const id = $(el).id && CSS.escape($(el).id);
      const handled = composite !== el || tabbable.has(el) || holdsStop(el, tabbable, holders) || $(el).closest("[aria-activedescendant]") ||
        (id && $(document).querySelector(`[aria-controls~="${id}"],[aria-owns~="${id}"]`)) || !$(el).querySelector(COMPOSITE_ITEM);
      return handled ? null : { el, kind: "composite", strong: false };
    }
    if (tabbable.has(el)) {
      const control = (native && !$(el).matches('[type="radio"]')) || $(el).matches(WIDGET);
      return control ? { el, kind: "skipped", strong: true } : null;
    }
    if (holders.has(el) || closestComposed(composedParent(el), e => tabbable.has(e) && !$(e).matches(PANEL))) return null;
    if ($(el).matches('a[href],button,[role="button"][tabindex],[role="link"][tabindex]')) return { el, kind: "removed", strong: false };
    if (native || $(el).closest("summary")) return null;
    if ($(el).matches(WIDGET)) return isHittable(el) ? { el, kind: "widget", strong: true } : null;
    const pointer = getComputedStyle(el).cursor === "pointer";
    const press = pointer && (pressed?.has("mousedown") || pressed?.has("pointerdown"));
    if (!(clicks || press) || !looksClickable(el, pointer) || !isHittable(el)) return null;
    // Without a pointer cursor or an inline handler, the listener may only record analytics.
    return pointer || $(el).hasAttribute("onclick") ? { el, kind: "click", strong: true } : { el, kind: "quiet", strong: false };
  }
  /** Taken before the walk, because tabbing can open menus and change what is on screen. False if the page was too big to finish. */
  function collectCandidates(): boolean {
    const started = performance.now(), all = [...deepElements(document)];
    const tabbable = new Set(all.filter(isTabbable)), holders = ancestorsOf(tabbable);
    candidates = [];
    for (const el of all) {
      if (performance.now() - started > SCAN_BUDGET) return false;
      const found = classify(el, tabbable, holders);
      if (found) candidates.push(found);
    }
    return true;
  }
  /** tabindex="-1" is fine where the same action is reachable elsewhere, e.g. a duplicate link or a stepper beside a field. */
  function reachableEquivalents(): (el: Element) => boolean {
    const names = new Set([...visited].map(simpleName)), hrefs = new Set([...visited].map(v => $(v as HTMLAnchorElement).href));
    const besideField = new Map<Element, boolean>();
    return el => {
      const parent = $(el).parentElement, near = parent && ($(parent).parentElement ?? parent);
      if (near && !besideField.has(near)) besideField.set(near, [...$(near).querySelectorAll(TEXT_ENTRY + ",select,[role=combobox]")].some(isTabbable));
      const name = simpleName(el), href = $(el as HTMLAnchorElement).href;
      return !!(near && besideField.get(near)) || !name || names.has(name) || (!!href && hrefs.has(href));
    };
  }
  function unreachable(opts: { complete: boolean }) {
    const started = performance.now();
    const modals = [...deepElements(document)].filter(isModal);
    // Focusable scroll areas and tab panels are stops too, but contain controls rather than being one: only real controls count as wrappers.
    const controls = new Set([...visited].filter(e => isTabbable(e) && !$(e).matches(PANEL))), holders = ancestorsOf(visited);
    const hasEquivalent = reachableEquivalents();
    const isMissed = ({ el, kind }: Candidate) => {
      if (!$(el).isConnected || visited.has(el) || (kind === "composite" ? holdsStop(el, visited, holders) : holders.has(el)) || !isVisible(el)) return false;
      if (modals.length && !modals.some(m => composedContains(m, el))) return false;
      if (kind === "skipped") return opts.complete && isTabbable(el);
      return !closestComposed(el, e => controls.has(e)) && (kind !== "removed" || !hasEquivalent(el));
    };
    const missed: Candidate[] = [];
    let finished = true;
    for (const c of candidates) {
      if (performance.now() - started > SCAN_BUDGET) { finished = false; break; }
      if (isMissed(c)) missed.push(c);
    }
    const quiet = missed.filter(c => c.kind === "quiet").map(c => c.el);
    // Report the innermost element when both it and a wrapper are clickable (a tablist around its panels is no such wrapper), and the most certain ones first.
    const loud = missed.filter(c => c.kind !== "quiet"), wrappers = ancestorsOf(loud.map(c => c.el));
    const reported = loud.filter(c => isTablist(c.el) || !wrappers.has(c.el)).sort((a, b) => Number(b.strong) - Number(a.strong));
    return { finished, total: reported.length, quiet: { total: quiet.length, examples: quiet.slice(0, 3).map(selector) },
      missed: reported.slice(0, MAX_REPORTED).map(({ el, kind, strong }) => ({ kind, strong, selector: selector(el), html: startTag(el),
        tag: $(el).localName, role: $(el).getAttribute("role"), name: simpleName(el), component: componentOf(el) })) };
  }
  /** Controls Tab should reach but has not, used to tell a full wrap-around from a cycle in part of the page. */
  function unvisitedCount(): number {
    let n = 0;
    for (const el of deepElements(document))
      if (!visited.has(el) && isNative(el) && !$(el).matches('iframe,[type="radio"]') && isTabbable(el) && isVisible(el)) n++;
    return n;
  }

  /** Remembers what axe already reported as too small. Returns which of them WCAG exempts as unstyled native controls,
   *  an exception axe does not apply. */
  function setAxeTargets(selectors: string[][]): boolean[] {
    const found = selectors.map(path => {
      let root: ParentNode | null = $(document), el: Element | null = null;
      for (const s of path) { el = root?.querySelector(s) ?? null; root = el && $(el).shadowRoot; }
      return el;
    });
    axeTargets = new Set(found.filter((e): e is Element => !!e));
    return found.map(el => !!el && isDefaultControl(el));
  }
  /** The components of elements named by selectors that may cross shadow roots and same-origin iframes. */
  function componentsAt(selectors: string[]) {
    const started = performance.now(), seen = new Map<string, ReturnType<typeof componentOf>>();
    const find = (path: string[]) => {
      let root: (ParentNode & Node) | null = document, el: Element | null = null;
      for (const s of path) {
        const found: NodeListOf<Element> | undefined = root ? $(root).querySelectorAll(s) : undefined;
        if (found?.length !== 1) return null;
        el = found[0];
        root = $(el).shadowRoot ?? ($(el).localName === "iframe" ? (el as HTMLIFrameElement).contentDocument : null);
      }
      return el && componentOf(el);
    };
    for (const s of selectors) {
      if (performance.now() - started > SCAN_BUDGET) break;
      if (!seen.has(s)) try { seen.set(s, find(s.split(PIERCE))); } catch { seen.set(s, null); }
    }
    return selectors.map(s => seen.get(s) ?? null);
  }
  /** Focus already placed inside the page (autofocus, #fragment) means the walk starts part-way through. */
  const startsMidPage = () => !!activeElement() || !!$(document).querySelector(":target");
  /** True if that click made the page put focus somewhere else, such as on the first item of the menu it opened. */
  function clickMovedFocus(): boolean {
    const el = activeElement();
    return !!el && !!clicked && !composedContains(el, clicked);
  }
  const describeFrame = (el: Element) => {
    const cs = getComputedStyle(el);
    return { selector: selector(el), dx: $(el).clientLeft + parseFloat(cs.paddingLeft), dy: $(el).clientTop + parseFloat(cs.paddingTop) };
  };
  /** This window and every same-origin one inside it. */
  function windows(): Window[] {
    return [window, ...[...deepElements(document)].filter(e => e instanceof HTMLIFrameElement).flatMap(e => {
      try { return (e as any).contentWindow.__tabstop.windows() as Window[]; } catch { return []; }
    })];
  }
  const sameOriginAsTop = () => { try { return !!window.top!.document; } catch { return false; } };
  /** The window an element of any same-origin frame belongs to. */
  function windowOf(el: Element): any {
    const read = (proto: object, prop: string, target: object) => Object.getOwnPropertyDescriptor(proto, prop)!.get!.call(target);
    return read(Document.prototype, "defaultView", read(Node.prototype, "ownerDocument", el));
  }

  // --- Structure ---
  function isExposed(el: Element): boolean {
    const cs = getComputedStyle(el), parent = composedParent(el);
    // display:contents has no box, so checkVisibility() calls it invisible although its content shows.
    const rendered = cs.display === "contents" ? cs.visibility === "visible" && (!parent || isExposed(parent)) : $(el).checkVisibility({ visibilityProperty: true } as any);
    return rendered && !closestComposed(el, e => $(e).matches('[inert],[aria-hidden="true"]'));
  }
  /** What the structure checks need to know, read from the rendered page with its real styles and shadow roots. */
  function structure(): PageFacts {
    const ref = (el: Element) => ({ selector: selector(el), html: startTag(el) });
    const role = (el: Element) => ($(el).getAttribute("role") || "").trim().toLowerCase().split(/\s+/)[0];
    const LANDMARKS = ["main", "navigation", "banner", "contentinfo", "complementary", "search"];
    const root = $(document).documentElement, body = $(document).body ?? root;
    const facts: PageFacts = { root: ref(root), body: ref(body), lang: ($(root).getAttribute("lang") || "").trim(), title: $(document).title.trim(),
      hasMain: false, headings: [], landmarks: [], positiveTabindex: [], unconfirmedImages: [], placeholderOnly: [], vagueLinks: [] };
    for (const el of renderedOrder(body)) {
      const own = role(el), tag = $(el).localName;
      if ((/^h[1-6]$/.test(tag) && !own) || own === "heading") {
        const level = parseInt($(el).getAttribute("aria-level") || "", 10) || (/^h[1-6]$/.test(tag) ? Number(tag[1]) : 2);
        if (isExposed(el)) facts.headings.push({ ...ref(el), level, text: simpleName(el) });
      }
      if (own ? LANDMARKS.includes(own) : /^(main|nav|header|footer|aside|search)$/.test(tag)) {
        // <header>/<footer> are only landmarks when they belong to the page, not to a section of it.
        const scoped = !own && /^(header|footer)$/.test(tag) && closestComposed(composedParent(el), e => $(e).matches("article,aside,main,nav,section"));
        if (!scoped && isExposed(el)) { facts.landmarks.push(own || tag); facts.hasMain ||= (own || tag) === "main"; }
      }
      if ((tabindexOf(el) ?? 0) > 0 && isTabbable(el)) facts.positiveTabindex.push({ ...ref(el), tabindex: tabindexOf(el)! });
      if ($(el).matches("img[data-tabstop-todo]")) facts.unconfirmedImages.push(ref(el));
      // axe accepts a placeholder as a name; tabstop does not, because it disappears on input.
      if ($(el).matches("input[placeholder],textarea[placeholder]") && $(el).matches(TEXT_ENTRY) && !labelText(el) && isExposed(el)) facts.placeholderOnly.push(ref(el));
      if ($(el).matches("a[href]:not([aria-describedby])") && ["", "link"].includes(own)) {
        const name = simpleName(el);
        if (vagueLink.test(name) && isExposed(el) && !isExplained(el, $)) facts.vagueLinks.push({ ...ref(el), name });
      }
    }
    return facts;
  }

  /** Which part of the laid-out page is on screen, and how much it is scaled to fit. */
  const visualView = () => { const v = window.visualViewport!; return { x: v.offsetLeft, y: v.offsetTop, scale: v.scale }; };
  const isConnected = (id: number) => !!byId.get(id)?.isConnected;

  const helpers = { isConnected, visualView, deepElements, selector, simpleName, activeElement, activeAcrossFrames, focusInfo, settle, visit, mutedBlur, mutedFocus, naturalBlur, naturalFocus,
    noteListener, collectCandidates, unreachable, unvisitedCount, setAxeTargets, componentsAt, startsMidPage, clickMovedFocus, describeFrame, sameOriginAsTop,
    noteModals, windowOf, structure, withoutFieldValues, notePresent, isTransient, isShown, neighbours, focusNeighbour, noteKeyListener, keyListenersKnown, windows };
  if (!(window as any).__tabstop) Object.defineProperty(window, "__tabstop", { value: helpers, enumerable: false });
  return helpers;
}

type Helpers = ReturnType<typeof installPageHelpers>;
type Missed = ReturnType<Helpers["unreachable"]>["missed"][number];
type FocusInfo = NonNullable<ReturnType<Helpers["focusInfo"]>> & { frame: Frame };
interface Rect { x: number; y: number; width: number; height: number }

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

class TimedOut extends Error {
  constructor(readonly what: string, ms: number) { super(`${what} timed out after ${Math.round(ms / 1000)}s`); }
}
function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TimedOut(what, ms)), ms); });
  work.catch(() => {}); // the loser of the race must not become an unhandled rejection
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

const SCANS = new Set<keyof Helpers>(["structure", "collectCandidates", "unreachable", "noteModals", "unvisitedCount", "notePresent", "componentsAt"]);

/** Calls one in-page helper by name. */
function call<K extends keyof Helpers>(frame: Frame, name: K, ...args: Parameters<Helpers[K]>): Promise<Awaited<ReturnType<Helpers[K]>>> {
  const work = frame.evaluate(([n, a]) => (window as any).__tabstop[n as string](...(a as unknown[])), [name, args] as [string, unknown[]]);
  return withTimeout(work, SCANS.has(name) ? SCAN_TIMEOUT : CALL_TIMEOUT, `Page script (${name})`);
}

interface Pixels { width: number; height: number; channels: number; data: Buffer }
const decoded = new WeakMap<Buffer, Pixels>();
/** Decodes the 8-bit RGB(A) PNGs Chromium produces. A shot is often compared more than once, so the result is kept with it. */
function decodePng(png: Buffer): Pixels {
  const known = decoded.get(png);
  if (known) return known;
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), channels = png[25] === 6 ? 4 : 3;
  if (png[24] !== 8 || (png[25] !== 2 && png[25] !== 6) || png[28] !== 0) throw new Error("Unsupported PNG format");
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12)
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") idat.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(idat)), stride = width * channels, data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const a = x >= channels ? data[at - channels] : 0, b = y ? data[at - stride] : 0, c = x >= channels && y ? data[at - stride - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = a;
      else if (filter === 2) predicted = b;
      else if (filter === 3) predicted = (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      data[at] = raw[y * (stride + 1) + 1 + x] + predicted;
    }
  }
  const pixels = { width, height, channels, data };
  decoded.set(png, pixels);
  return pixels;
}

/** Part of a shot, as raw pixels that compareShots takes like any other shot. */
function crop(png: Buffer, clip: Rect): Buffer {
  const { width: full, height: rows, channels, data } = decodePng(png);
  const x = Math.min(full - 1, Math.floor(clip.x)), y = Math.min(rows - 1, Math.floor(clip.y));
  const width = Math.min(full - x, Math.ceil(clip.width)), height = Math.min(rows - y, Math.ceil(clip.height));
  const part = Buffer.concat(Array.from({ length: height }, (_, row) => data.subarray(((y + row) * full + x) * channels, ((y + row) * full + x + width) * channels)));
  decoded.set(part, { width, height, channels, data: part });
  return part;
}

const TILE = 16;

function overlap(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x, height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** Compares shots taken with focus, twice without it, and with it again. Without a second one of either kind, less is known. Counts pixels that differ by an amount a person could see.
 *  Only a change that comes and goes with focus is an indicator; one that does not come back (`stuck`) may be the page moving on
 *  its own, and pixels that differ between two shots in the same state certainly are (`noisy`). `later` is one more shot with focus,
 *  after a pause: whatever moved during it is left out, along with its surroundings. `restless` collects where that was, so that
 *  a change there that did not come back needs no second look at the next stop. `ignore` is a part of the shot to leave out. */
function compareShots(focused: Buffer, blurred: Buffer, blurredAgain: Buffer, refocused?: Buffer, later?: Buffer, restless = new Set<number>(), ignore?: Rect): { changed: boolean; stuck: boolean; noisy: boolean } {
  if (focused.equals(blurred)) return { changed: false, stuck: false, noisy: !blurred.equals(blurredAgain) };
  const shots = [focused, blurred, blurredAgain, refocused, later].map(b => b && decodePng(b));
  const [a, b, c] = shots as NonNullable<(typeof shots)[number]>[], [, , , d, e] = shots;
  if (shots.some(s => s && (s.width !== a.width || s.height !== a.height))) return { changed: false, stuck: false, noisy: true };
  const differs = (p: typeof a, q: typeof a, i: number) => {
    for (let ch = 0; ch < 3; ch++) if (Math.abs(p.data[i * p.channels + ch] - q.data[i * q.channels + ch]) >= 6) return true;
    return false;
  };
  const columns = Math.ceil(a.width / TILE), tileOf = (i: number) => Math.floor(Math.floor(i / a.width) / TILE) * columns + Math.floor((i % a.width) / TILE);
  const moving = new Set<number>(), changedAt: number[] = [], stuckAt: number[] = [];
  let noise = 0;
  const isIgnored = (x: number, y: number) => !!ignore && x >= ignore.x && x < ignore.x + ignore.width && y >= ignore.y && y < ignore.y + ignore.height;
  for (let i = 0; i < a.width * a.height; i++) {
    if (isIgnored(i % a.width, Math.floor(i / a.width))) continue;
    if (differs(b, c, i) || (d && e && differs(d, e, i))) { noise++; if (e) moving.add(tileOf(i)); }
    else if (differs(a, b, i)) (!d || (differs(d, b, i) && !differs(a, d, i)) ? changedAt : stuckAt).push(tileOf(i));
  }
  for (const t of moving) restless.add(t);
  const enough = (tiles: number[], movers: Set<number>, reach: number) => {
    const isNear = (t: number) => [...movers].some(m => Math.abs((m % columns) - (t % columns)) <= reach && Math.abs(Math.floor(m / columns) - Math.floor(t / columns)) <= reach);
    const verdicts = new Map([...new Set(tiles)].map(t => [t, isNear(t)]));
    return tiles.filter(t => !verdicts.get(t)).length >= 4;
  };
  // A digit of a clock that changed twice can look the same again in places, but not all over. So what did not come back tells on what did beside it.
  const unsteady = e ? new Set([...moving, ...stuckAt]) : moving;
  // Being generous about what surrounds a mover (the other digits of a clock) is safe for changes that prove nothing anyway.
  return { changed: enough(changedAt, unsteady, 2), stuck: enough(stuckAt, restless, 6), noisy: noise >= 4 };
}

// ---------------------------------------------------------------------------
// Launch and navigation
// ---------------------------------------------------------------------------

function unavailable(message: string): Error {
  return Object.assign(new Error(message), { code: "BROWSER_UNAVAILABLE" });
}

/** Focus visibility is judged by comparing screenshots. Partial raster redraws only part of a tile, which under load can shift
 *  anti-aliased pixels, such as rounded corners, and pass for a change or hide that there was none. */
const RENDER_ARGS = ["--disable-partial-raster"];

/** Audited pages are untrusted, so Chromium's own sandbox stays on unless the person running tabstop turns it off. */
async function launchBrowser(chromium: typeof import("playwright-core").chromium, options: LaunchOptions): Promise<Browser> {
  const executablePath = process.env.TABSTOP_CHROMIUM_PATH;
  const chromiumSandbox = process.env.TABSTOP_NO_SANDBOX !== "1";
  const attempts: LaunchOptions[] = [...(executablePath ? [{ executablePath }] : []), {}, { channel: "chrome" }, { channel: "msedge" }];
  let sandboxFailed = false;
  for (const attempt of attempts) {
    try { return await chromium.launch({ headless: true, timeout: 20_000, chromiumSandbox, ...options, ...attempt, args: [...RENDER_ARGS, ...(options.args ?? [])] }); }
    catch (e) { sandboxFailed ||= chromiumSandbox && /sandboxing failed|no usable sandbox|without --no-sandbox/i.test(String(e)); }
  }
  if (sandboxFailed) throw unavailable("Chromium was found, but its sandbox cannot start here, which is usual for root and in containers. Run tabstop as a normal user on a system that allows the sandbox, " +
    "or set TABSTOP_NO_SANDBOX=1 to do without it. Do that only in a throwaway container or for pages you trust.");
  throw unavailable("No usable Chromium found. Run `npx playwright-core install chromium`, install Chrome or Edge, or set TABSTOP_CHROMIUM_PATH to a Chromium executable" +
    (executablePath ? ` (the current value, ${executablePath}, did not start).` : "."));
}

/** Where given HTML is served from. The .invalid domain never exists, and requests to it are answered here. */
const INLINE_URL = "http://tabstop.invalid/";

/** Keeps everything on the way through a proxy, when there is one. Always on, because pressing keys puts one in front of single pages. */
const GUARD_ARGS = ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--dns-prefetch-disable", "--disable-quic"];

/** What a caller that knows the framework of a page adds to loading it. */
export interface PageHooks {
  /** A script that runs before the page's own. */
  init?: string;
  /** Resolves once the page has rendered what is to be checked; throws if it never will. */
  ready?(page: Page): Promise<void>;
}

/** Loads the page. In guarded mode, assertAllowed throws once the main frame has been refused by the network guard,
 *  which can also happen after load, when a script or meta refresh sends the page to a private address. */
async function openPage(context: BrowserContext, url: string, guarded: boolean, setup: PageSetup, html?: string, hooks: PageHooks = {}): Promise<{ page: Page; assertAllowed(): void }> {
  if (hooks.init) await context.addInitScript({ content: hooks.init });
  await context.addInitScript({ content: `(${installPageHelpers})(${explainedByContext}, ${VAGUE_LINK}, ${readComponent});` });
  // The proxy enforces the address policy; this only stops schemes that would not go through it, such as file:.
  // Handlers must not throw or reject: outside a request's own promise that would take down a hosting server.
  if (guarded) await context.route("**/*", route =>
    (/^(https?|data|blob|about):/i.test(route.request().url()) ? route.fallback() : route.abort("blockedbyclient")).catch(() => {}));
  // Given HTML gets an origin of its own, so it can reach neither local files nor a real site's storage.
  if (html !== undefined) await context.route(`${INLINE_URL}**`, route => (route.request().url() === INLINE_URL && route.request().isNavigationRequest()
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.fulfill({ status: 404, body: "" })).catch(() => {}));
  const page = context.pages()[0] ?? await context.newPage();
  page.on("dialog", d => { d.dismiss().catch(() => {}); });
  context.on("page", popup => { if (popup !== page) popup.close().catch(() => {}); });
  let blocked: string | null = null;
  if (guarded) page.on("response", r => {
    if (r.request().isNavigationRequest() && r.frame() === page.mainFrame() && r.headers()["x-tabstop-blocked"]) blocked = r.url();
  });
  const assertAllowed = () => {
    if (blocked) throw new Error(`Blocked: ${new URL(blocked).host} is not a public address. This server only audits public websites.`);
    if (guarded && !/^https?:/i.test(page.url())) throw new Error(`Blocked: ${url} led to an address that could not be loaded, possibly because it is not a public address.`);
  };
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT }).catch(e => {
    if (guarded && /ERR_TUNNEL_CONNECTION_FAILED/.test(String(e)))
      throw new Error(`Could not connect to ${new URL(url).host}, or to a page it redirects to. It is either unreachable or blocked because it is not a public address.`);
    // Keep Playwright's reason, without its call log and terminal colours.
    throw new Error(`Could not load ${url}: ${String(e?.message ?? e).split("\n")[0].replace(/^page\.goto: /, "")}`);
  });
  assertAllowed();
  // A file: page has no HTTP status, which Playwright reports as null or 0.
  if (response && response.status() !== 0 && !response.ok()) throw new Error(`Fetch failed: ${response.status()} ${response.statusText()} for ${url}`);
  // Slow third parties or long polling must not fail the audit: wait a little, then use what has rendered.
  await page.waitForLoadState("load", { timeout: LOAD_TIMEOUT }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: IDLE_TIMEOUT }).catch(() => {});
  await prepare(page, setup, hooks.ready);
  assertAllowed();
  return { page, assertAllowed };
}

/** Brings the page into the state the caller asked for. A step that cannot be done is an error: carrying on would audit another state. */
async function prepare(page: Page, { waitFor, click = [] }: PageSetup, ready?: PageHooks["ready"]) {
  const reason = (e: unknown, selector: string) => {
    const text = String((e as Error)?.message ?? e), many = /resolved to (\d+) elements/.exec(text);
    return many ? `${many[1]} elements match; use a selector that matches one.` : /Timeout/.test(text) ? `no matching element was ${selector === waitFor ? "visible" : "visible and clickable"} within ${SETUP_TIMEOUT / 1000} seconds.`
      : text.split("\n")[0].replace(/^[\w.]+: /, "");
  };
  // Before the controls present are noted, or all of them would count as having come later.
  await ready?.(page);
  if (waitFor) await page.locator(waitFor).first().waitFor({ state: "visible", timeout: SETUP_TIMEOUT })
    .catch(e => { throw new Error(`Could not wait for "${waitFor}": ${reason(e, waitFor)}`); });
  await Promise.all(page.frames().map(f => call(f, "notePresent").catch(() => {})));
  for (const selector of click) {
    await page.locator(selector).click({ timeout: SETUP_TIMEOUT }).catch(e => { throw new Error(`Could not click "${selector}": ${reason(e, selector)}`); });
    await page.waitForTimeout(300); // for what it opens to appear, or to start loading
    await page.waitForLoadState("networkidle", { timeout: IDLE_TIMEOUT }).catch(() => {});
  }
}

async function sameOriginFrames(page: Page): Promise<Frame[]> {
  const frames = await Promise.all(page.frames().map(async f => (await call(f, "sameOriginAsTop").catch(() => false)) ? f : null));
  return frames.filter((f): f is Frame => !!f);
}

// ---------------------------------------------------------------------------
// axe-core in the live page
// ---------------------------------------------------------------------------

async function runAxe(page: Page, frames: Frame[]): Promise<Issue[]> {
  // evaluate() goes through the DevTools protocol, which a page's CSP does not restrict.
  for (const frame of frames) await withTimeout(frame.evaluate(axe.source), CALL_TIMEOUT, "Loading axe-core").catch(e => { if (frame === page.mainFrame()) throw e; });
  const results: any = await withTimeout(page.evaluate(async options => {
    const { violations } = await (window as any).axe.run(document, options);
    return { violations };
  }, AXE_OPTIONS), AXE_TIMEOUT, "axe-core");
  // A target is one entry per frame, and an entry is itself a list when it crosses shadow roots.
  const small = results.violations.filter((v: any) => v.id === "target-size").flatMap((v: any) => v.nodes).filter((n: any) => n.target.length === 1);
  const exempt = await call(page.mainFrame(), "setAxeTargets", small.map((n: any) => [n.target[0]].flat()));
  const exemptNodes = new Set(small.filter((_: unknown, i: number) => exempt[i]));
  for (const v of results.violations) v.nodes = v.nodes.filter((n: any) => !exemptNodes.has(n));
  for (const v of results.violations) for (const n of v.nodes) n.target = [n.target.flat().join(PIERCE)];
  return axeToIssues(results).map(i => /type=["']?password/i.test(i.html || "") ? { ...i, html: i.html!.replace(/\svalue=("[^"]*"?|'[^']*'?|[^\s>]+)/gi, "") } : i);
}

// ---------------------------------------------------------------------------
// Keyboard walk
// ---------------------------------------------------------------------------

interface Stop extends TabStop { key: string }
export interface FocusedStop extends Pick<TabStop, "selector" | "tag" | "role" | "exposed"> {
  seen: boolean; opaque: boolean;
  /** Null when Chromium's accessibility tree could not be read here. */
  name: string | null;
  typed: Markup["typed"];
}

class KeyboardWalk {
  stops: Stop[] = [];
  issues: Issue[] = [];
  notes: string[] = [];
  unmeasured = 0;
  behindModal: string[] = [];
  /** Controls that only the page's own scripts can make work with keys. */
  custom: PressTarget[] = [];
  private count = 0;
  private stopsByKey = new Map<string, FocusInfo>();
  private framePrefix = new Map<Frame, string>();
  startsMidPage = false;
  private screenshotFailures = 0;
  /** Screen pixels per CSS pixel of the page: 1, except where a phone zooms out to fit a page. */
  private zoom = 1;
  /** Tiles of the viewport seen moving while focus stayed put. */
  private restless = new Set<number>();

  constructor(private page: Page, private cdp: CDPSession, private viewport: { width: number; height: number }, private tracer: ComponentTracer) {}

  addIssue(rule: string, severity: Severity, wcag: string, message: string, selector: string, fix: string, html?: string, name?: string) {
    this.issues.push({ id: `kb-${++this.count}`, rule, severity, wcag, message, selector, fix, source: "tabstop", ...(html ? { html } : {}), ...(name ? { name } : {}) });
  }

  // --- Reading focus ---

  private async childFrame(frame: Frame): Promise<Frame | null> {
    const handle = await frame.evaluateHandle(() => (window as any).__tabstop.activeElement());
    try { return (await handle.asElement()?.contentFrame()) ?? null; } finally { await handle.dispose().catch(() => {}); }
  }

  /** The focused element, following focus into iframes. Null when focus has left the document. */
  private async readFocus(): Promise<FocusInfo | null> {
    let frame = this.page.mainFrame(), outer: FocusInfo | null = null;
    for (;;) {
      let info: Awaited<ReturnType<Helpers["focusInfo"]>>;
      try { info = await call(frame, "focusInfo"); } catch (e) { if (outer) return outer; throw e; }
      if (!info) return outer;
      const focus: FocusInfo = { ...info, frame };
      const child = info.isFrame ? await this.childFrame(frame).catch(() => null) : null;
      if (!child) return focus;
      outer = focus; frame = child;
    }
  }

  async press(key: string): Promise<FocusInfo | null> {
    await withTimeout(this.page.keyboard.press(key), CALL_TIMEOUT, `Pressing ${key}`);
    const focus = await this.readFocus();
    if (focus) await call(focus.frame, "settle").catch(() => {});
    // Focus handlers can move focus again, so read it once the page has settled.
    return this.readFocus();
  }

  /** Gives the focused element focus again as if a key had put it there, because browsers style focus set by a mouse differently. */
  private async focusAsKeyboard(): Promise<FocusInfo | null> {
    const focus = await this.readFocus();
    if (!focus) return null;
    await withTimeout(this.page.keyboard.press("ScrollLock"), CALL_TIMEOUT, "Pressing a key");
    await call(focus.frame, "mutedBlur", focus.id);
    await call(focus.frame, "mutedFocus", focus.id);
    return this.readFocus();
  }

  /** For tabstop announce: the control that has focus as the browser describes it, without the checks that would move focus. */
  async describeFocus(): Promise<FocusedStop | null> {
    const focus = await this.readFocus();
    if (!focus) return null;
    const { seen, opaque } = focus, basics = await call(focus.frame, "visit");
    const identity = await withTimeout(this.accessibleIdentity(focus), CALL_TIMEOUT, "Accessibility tree").catch(() => null);
    const markup = await withTimeout(focus.frame.evaluate(`(${readMarkup}).call(window.__tabstop.activeElement(), "")`) as Promise<Markup>, CALL_TIMEOUT, "Page script").catch(() => null);
    return { seen, opaque, selector: (await this.prefix(focus.frame)) + focus.selector, tag: basics.tag, role: identity ? identity.role : basics.role,
      name: identity?.name ?? null, ...(identity?.exposed ? { exposed: identity.exposed } : {}), typed: markup?.typed ?? null };
  }

  async prefix(frame: Frame): Promise<string> {
    if (!frame.parentFrame()) return "";
    let prefix = this.framePrefix.get(frame);
    if (prefix === undefined) {
      const el = await frame.frameElement();
      const { selector } = await el.evaluate((e: any) => (e.ownerDocument.defaultView as any).__tabstop.describeFrame(e));
      prefix = (await this.prefix(frame.parentFrame()!)) + selector + PIERCE;
      this.framePrefix.set(frame, prefix);
    }
    return prefix;
  }

  /** Converts a box in frame coordinates to a screenshot clip in viewport coordinates. */
  private async toClip(frame: Frame, box: { left: number; top: number; right: number; bottom: number }): Promise<Rect | null> {
    let x = 0, y = 0;
    if (frame.parentFrame()) {
      const el = await frame.frameElement(), at = await el.boundingBox();
      if (!at) return null;
      const { dx, dy } = await el.evaluate((e: any) => (e.ownerDocument.defaultView as any).__tabstop.describeFrame(e));
      x = at.x + dx; y = at.y + dy;
    }
    // A phone can show a page zoomed out, or only part of the width it is laid out in.
    const view = await call(this.page.mainFrame(), "visualView");
    this.zoom = view.scale;
    const toX = (v: number) => (v + x - view.x) * view.scale, toY = (v: number) => (v + y - view.y) * view.scale;
    const left = Math.max(0, toX(box.left)), top = Math.max(0, toY(box.top));
    const width = Math.min(this.viewport.width, toX(box.right)) - left, height = Math.min(this.viewport.height, toY(box.bottom)) - top;
    return width >= 1 && height >= 1 ? { x: left, y: top, width, height } : null;
  }

  /** Role, name and what else is exposed, from Chromium's own accessibility tree; null where the main DevTools session cannot see the element. */
  private async accessibleIdentity(focus: FocusInfo): Promise<{ role: string | null; name: string; exposed?: Exposed } | null> {
    const { result } = await this.cdp.send("Runtime.evaluate", { expression: "window.__tabstop.activeAcrossFrames()", objectGroup: "tabstop" });
    if (!result.objectId) return null;
    const check = await this.cdp.send("Runtime.callFunctionOn", { objectId: result.objectId, returnByValue: true,
      functionDeclaration: "function () { return window.__tabstop.windowOf(this).__tabstop.focusInfo()?.key }" });
    if (check.result.value !== focus.key) return null;
    const { nodes } = await this.cdp.send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
    const node = nodes[0];
    if (!node || node.ignored) return null;
    const name = await this.cdp.send("Runtime.callFunctionOn", { objectId: result.objectId, returnByValue: true, arguments: [{ value: String(node.name?.value ?? "") }],
      functionDeclaration: "function (name) { return window.__tabstop.windowOf(this).__tabstop.withoutFieldValues(this, name) }" });
    const markup = await this.cdp.send("Runtime.callFunctionOn", { objectId: result.objectId, returnByValue: true, arguments: [{ value: String(node.description?.value ?? "") }], functionDeclaration: String(readMarkup) });
    const role = String(node.role?.value ?? "");
    // Capitalised values are Chromium internals (e.g. DisclosureTriangle), not ARIA roles.
    return { role: /^[a-z]+$/.test(role) && role !== "generic" && role !== "none" ? role : null, name: String(name.result.value ?? ""), ...(markup.exceptionDetails ? {} : { exposed: describeExposed(node, markup.result.value) }) };
  }

  // --- Focus visibility ---

  private async shoot(clip: Rect): Promise<Buffer> {
    // "disabled" jumps transitions to their end state and rests looping animations; the caret is judged separately.
    // One image pixel per CSS pixel, also on a high-density screen: clips, tiles and thresholds are in those, and it is much faster.
    const take = (part?: Rect) => this.page.screenshot({ ...(part ? { clip: part } : {}), scale: "css", animations: "disabled", caret: "hide", timeout: CALL_TIMEOUT });
    const whole = clip.width === this.viewport.width && clip.height === this.viewport.height;
    // Playwright misplaces a clip on a page that a phone shows zoomed out, so cut it out of the whole screen there.
    return whole ? take() : this.zoom === 1 ? take(clip) : crop(await take(), clip);
  }

  /** Compares the page's rendering with and without focus. Null when that could not be established. */
  private async focusIsVisible(focus: FocusInfo, clip: Rect | null): Promise<boolean | null> {
    if (this.screenshotFailures >= 2) return null;
    const { frame, id } = focus;
    let noisy = false;
    try {
      // A control that is not painted itself, such as a checkbox drawn by its label, never counts as shown.
      const shown = await call(frame, "isShown", id), gone = async () => shown && !await call(frame, "isShown", id);
      if (clip) {
        const focused = await this.shoot(clip);
        const blurred = await call(frame, "mutedBlur", id) ? await this.shoot(clip) : null;
        const hides = !!blurred && await gone();
        const restored = await call(frame, "mutedFocus", id);
        const near = blurred && compareShots(focused, blurred, blurred, restored && !focused.equals(blurred) ? await this.shoot(clip) : undefined);
        // The control went away with focus, or a script may take it away: then the page changing proves nothing about an indicator.
        if (hides) return restored ? await this.differsFromNeighbours(focus, clip, true) : null;
        if (near?.changed) return true;
        if (!restored) return null;
        if (shown && await call(frame, "isTransient", id)) return await this.differsFromNeighbours(focus, clip, false);
        noisy = !!near && (near.noisy || near.stuck);
      }
      // Nothing changed next to the element. Before reporting that, let the page's own scripts react
      // to the blur and look at the whole viewport, which catches indicators drawn by script or elsewhere.
      const all = { x: 0, y: 0, ...this.viewport };
      const focused = await this.shoot(all);
      if (!await call(frame, "naturalBlur", id)) return null;
      const blurred = await this.shoot(all), closed = await gone();
      const shots = [blurred, focused.equals(blurred) ? blurred : await this.shoot(all)] as const;
      await call(frame, "naturalFocus", id);
      await call(frame, "settle");
      const back = (await this.readFocus())?.key === focus.key || await call(frame, "mutedFocus", id);
      if (closed) return null; // what changed is that something closed
      let anywhere = compareShots(focused, ...shots);
      if (anywhere.changed && back) {
        // Something changed, perhaps a clock. See if it comes back with focus, then watch for what moves without any help.
        const again = await this.shoot(all);
        anywhere = compareShots(focused, ...shots, again, undefined, this.restless);
        // The longer one is enough for a clock that shows seconds. Where something is known to move, it may just not have moved yet.
        const until = Date.now() + (anywhere.stuck || this.restless.size ? 1100 : 400);
        while ((anywhere.changed || anywhere.stuck) && Date.now() < until) {
          await new Promise(r => setTimeout(r, 200));
          anywhere = compareShots(focused, ...shots, again, await this.shoot(all), this.restless);
        }
      }
      if (anywhere.changed) return true;
      return noisy || anywhere.stuck ? null : false; // movement next to the element could hide an indicator
    } catch {
      this.screenshotFailures++;
      await call(frame, "mutedFocus", id).catch(() => {});
      return null;
    }
  }

  /** For a control that is only there while focus is near it: compares it having focus with another control there having it.
   *  Null when no such comparison could be made of the whole control. */
  private async differsFromNeighbours({ frame, id, key }: FocusInfo, clip: Rect, reopens: boolean): Promise<boolean | null> {
    const refocus = async () => {
      await call(frame, "naturalFocus", id); await call(frame, "settle");
      return (await this.readFocus())?.key === key || await call(frame, "mutedFocus", id);
    };
    /** The part of the shot that no comparison has covered yet. */
    let unseen: Rect | null = null, judged = false;
    for (const other of await call(frame, "neighbours", id, reopens)) {
      const focused = await this.shoot(clip);
      const box = await call(frame, "focusNeighbour", id, other);
      const elsewhere = box && await this.shoot(clip);
      if (!await refocus()) return null;
      if (!elsewhere) continue;
      // The neighbour's own indicator must not count as this control's.
      const pad = 6, at = await this.toClip(frame, { left: box.left - pad, top: box.top - pad, right: box.right + pad, bottom: box.bottom + pad });
      const mask = at ? { ...at, x: at.x - clip.x, y: at.y - clip.y } : { x: 0, y: 0, width: 0, height: 0 };
      const shots = compareShots(focused, elsewhere, elsewhere, focused.equals(elsewhere) ? undefined : await this.shoot(clip), undefined, undefined, mask);
      if (shots.changed) return true;
      if (shots.noisy || shots.stuck) continue;
      unseen = judged && unseen ? overlap(unseen, mask) : judged ? null : overlap(mask, { x: 0, y: 0, width: clip.width, height: clip.height });
      judged = true;
      if (!unseen) return false;
    }
    return null;
  }

  // --- One stop ---

  private async record(focus: FocusInfo) {
    const seen = await call(focus.frame, "visit");
    const identity = await withTimeout(this.accessibleIdentity(focus), CALL_TIMEOUT, "Accessibility tree").catch(() => null);
    const selector = (await this.prefix(focus.frame)) + focus.selector;
    const name = identity?.name || seen.name, role = identity?.role ?? seen.role;
    const index = this.stops.length + 1, component = this.tracer.note(seen.component, false), earlier = this.issues.length;
    const label = `${selector}${name ? ` "${name}"` : ""}`;
    this.stopsByKey.set(focus.key, focus);

    if (seen.behindModal) this.behindModal.push(label);

    let focusVisible: boolean | null = null;
    if (seen.obscuredBy) {
      focusVisible = false;
      this.addIssue("focus-obscured", "serious", "2.4.11 Focus Not Obscured (Minimum)",
        `Tab stop ${index} (${label}) is completely hidden behind ${seen.obscuredBy} when it receives focus.`, selector,
        `Add scroll-padding (or scroll-margin on the control) at least as large as ${seen.obscuredBy}, or make that element dismissible or non-fixed, so the focused control is not covered.`, seen.html);
    } else if (seen.measurable) {
      const clip = seen.box && await this.toClip(focus.frame, seen.box).catch(() => null);
      focusVisible = seen.caret || await this.focusIsVisible(focus, clip);
      if (focusVisible === null) this.unmeasured++;
      if (focusVisible === false) this.addIssue("focus-visible", "serious", "2.4.7 Focus Visible",
        `Tab stop ${index} (${label}) looks the same with and without keyboard focus: no visible focus indicator was rendered.`, selector,
        "Add a :focus-visible style, e.g. `outline: 2px solid; outline-offset: 2px`, with at least 3:1 contrast against adjacent colors, and check an ancestor's overflow does not clip it.", seen.html);
    }
    if (seen.inoperable) this.addIssue("keyboard-inoperable", "serious", "2.1.1 Keyboard",
      `Tab stop ${index} (${label}) responds to mouse clicks, but no keyboard handler was found for it, so Enter and Space most likely do nothing. The keys were not pressed, because that could trigger the action.`, selector,
      'Use a <button type="button"> (or <a href> for navigation), which works with the keyboard by itself. If the element cannot change, handle keydown for Enter, and for Space unless it is a link.', seen.html, name);
    if (seen.small) this.addIssue("target-size", "serious", "2.5.8 Target Size (Minimum)",
      `Tab stop ${index} (${label}) is ${seen.small.width}×${seen.small.height}px and too close to another target; WCAG 2.2 asks for 24×24px or equivalent spacing.`, selector,
      "Increase the clickable area to at least 24×24px (44×44px recommended), or add spacing around it.", seen.html);
    for (const issue of this.issues.slice(earlier)) Object.assign(issue, this.tracer.note(seen.component));
    if (seen.custom) this.custom.push({ index, selector, tag: seen.tag, role: seen.role, text: seen.name, label, name, html: seen.html, ...component });
    this.stops.push({ key: focus.key, index, selector, tag: seen.tag, role, name, tabindex: seen.tabindex, focusVisible, ...(seen.hint ? { hint: seen.hint } : {}), ...(identity?.exposed ? { exposed: identity.exposed } : {}), ...component });
  }

  // --- Traps ---

  /** Presses a key repeatedly; returns the first focus outside the cycle ("left" = out of the document), or null. */
  private async escapes(key: string, cycle: Set<string>): Promise<FocusInfo | "left" | null> {
    for (let i = 0; i <= cycle.size; i++) {
      const focus = await this.press(key);
      if (!focus) return "left";
      if (!cycle.has(focus.key)) return focus;
    }
    return null;
  }

  private async checkTrap(cycle: Stop[], at: FocusInfo): Promise<{ end: WalkEnd } | { next: FocusInfo | null }> {
    const keys = new Set(cycle.map(s => s.key)), last = cycle[cycle.length - 1];
    const where = cycle.length === 1 ? `on ${last.selector}` : `cycling through ${cycle.length} controls (${cycle.slice(0, 5).map(s => s.selector).join(", ")}${cycle.length > 5 ? ", …" : ""})`;
    const before = await this.readFocus();
    await this.press("Escape");
    const released = await this.escapes("Tab", keys);
    if (released) {
      this.notes.push(`Tab alone keeps focus ${where}, but Escape followed by Tab releases it. Check that the page tells keyboard users about this (WCAG 2.1.2).`);
      return { next: released === "left" ? null : released };
    }
    const restore = this.stopsByKey.get(at.key);
    if (restore && before) await call(restore.frame, "naturalFocus", restore.id).catch(() => {});
    const backwards = await this.escapes("Shift+Tab", keys);
    this.addIssue("keyboard-trap", backwards ? "serious" : "critical", "2.1.2 No Keyboard Trap",
      backwards ? `Tab cannot move past this point: focus keeps ${where}, and only Shift+Tab leaves. Escape did not release it.`
        : `Keyboard trap: focus keeps ${where}. Tab, Shift+Tab and Escape did not move it out.`, last.selector,
      "Let Tab and Shift+Tab move focus out: do not call preventDefault() or refocus on Tab/blur outside a modal dialog. If this is a modal, use <dialog>.showModal() or role=\"dialog\" with aria-modal=\"true\" and close it on Escape.");
    Object.assign(this.issues[this.issues.length - 1], { cycle: cycle.map(s => s.selector) }, last.component ? { component: last.component } : {});
    this.notes.push(`The keyboard walk ended at a focus trap after ${this.stops.length} stops; controls beyond it were not walked.`);
    return { end: "trap" };
  }

  // --- The walk ---

  /** Pages that rebuild their DOM on focus never show the same element twice, so recognise the wrap-around by position. */
  private async isRerenderOfEarlierStop(focus: FocusInfo): Promise<boolean> {
    const twin = [...this.stopsByKey.values()].find(s => s.frame === focus.frame && s.selector === focus.selector);
    return !!twin && !await call(twin.frame, "isConnected", twin.id);
  }

  /** No new stop is started after `deadline`. */
  async run(deadline: number): Promise<WalkEnd> {
    const main = this.page.mainFrame();
    this.startsMidPage = await call(main, "startsMidPage");
    if (this.startsMidPage) this.notes.push("The page starts with focus (or a #fragment target) part-way through, so the tab order is listed from there and then wraps to the top.");
    const repeats = new Map<string, number>();
    let wasOutside = false, checkedTrap = false;
    /** How many stops there were when focus last left the document. */
    let leftAfter = 0;
    // Where a click made the page put focus is the first stop of what it opened, and may be gone once Tab moves on.
    let focus = await call(main, "clickMovedFocus") ? await this.focusAsKeyboard() : null;
    focus ??= await this.press("Tab");
    for (;;) {
      if (!focus) {
        // One pass outside the document is the browser UI, or an element that dropped focus. Two is the end.
        if (wasOutside) return "complete";
        wasOutside = true;
        leftAfter = this.stops.length;
      } else if (!focus.seen) {
        if (this.stops.length >= MAX_STOPS || Date.now() > deadline) {
          this.notes.push(`The keyboard walk was capped after ${this.stops.length} tab stops; later controls were not walked.`);
          return "capped";
        }
        if (wasOutside && await this.isRerenderOfEarlierStop(focus)) return "complete";
        await this.record(focus);
        wasOutside = false;
      } else if (wasOutside) {
        return "complete";
      } else if (focus.opaque) {
        const n = (repeats.get(focus.key) ?? 0) + 1;
        repeats.set(focus.key, n);
        if (n > MAX_OPAQUE_REPEATS) {
          this.notes.push(`Focus stayed inside ${(await this.prefix(focus.frame)) + focus.selector} for ${n} presses of Tab, and its contents cannot be inspected. Check by hand that a keyboard user can leave it.`);
          return "stopped";
        }
      } else {
        const at = focus;
        const first = this.stops.findIndex(s => s.key === at.key), cycle = this.stops.slice(first);
        // Focus left the document on the way round, so nothing holds it. Earlier stops can be missing because what they were in closed.
        if (leftAfter > first) return "complete";
        const inModal = at.inModal || cycle.some(s => this.stopsByKey.get(s.key)!.inModal);
        if (inModal) {
          const earlier = this.stops.length - cycle.length;
          this.notes.push(earlier ? `After ${earlier} other stop(s), focus entered an open dialog that keeps it inside, as a modal should. Controls after that point were not walked.`
            : "An open dialog keeps keyboard focus inside it, as a modal should. Only the dialog was walked, not the page behind it.");
          return "modal";
        }
        if (cycle.length === this.stops.length) {
          const left = await Promise.all((await sameOriginFrames(this.page)).map(f => call(f, "unvisitedCount").catch(() => 0)));
          if (!left.some(n => n > 0)) return "complete";
        }
        if (checkedTrap) {
          this.notes.push(`The keyboard walk returned to controls it had already visited and was ended after ${this.stops.length} stops.`);
          return "stopped";
        }
        checkedTrap = true;
        const result = await this.checkTrap(cycle, at);
        if ("end" in result) return result.end;
        focus = result.next;
        continue;
      }
      if (Date.now() > deadline + 5_000) { this.notes.push(`The keyboard walk ran out of time after ${this.stops.length} tab stops.`); return "capped"; }
      focus = await this.press("Tab");
    }
  }
}

// ---------------------------------------------------------------------------
// Mouse-only controls
// ---------------------------------------------------------------------------

/** Tells each frame which elements have press, focus and key listeners; only the DevTools protocol exposes addEventListener ones.
 *  False when there were too many press listeners to read them all. */
async function noteListeners(cdp: CDPSession): Promise<boolean> {
  const evaluate = async (expression: string) => (await cdp.send("Runtime.evaluate", { expression, objectGroup: "tabstop" })).result;
  const of = async (objectId: string, depth?: number) => (await cdp.send("DOMDebugger.getEventListeners", { objectId, ...(depth ? { depth, pierce: true } : {}) })).listeners;
  type Listener = Awaited<ReturnType<typeof of>>[number];
  const inDocument = (await of((await evaluate("document")).objectId!, -1)).filter(l => l.backendNodeId);
  const tell = async (objectId: string, l: Listener) => {
    await cdp.send("Runtime.callFunctionOn", { objectId, arguments: [{ value: l.type }, l.handler?.objectId ? { objectId: l.handler.objectId } : { value: "" }],
      functionDeclaration: `function (type, handler) {
        const page = (this.ownerDocument ?? this).defaultView?.__tabstop ?? this.__tabstop, source = typeof handler === "function" ? Function.prototype.toString.call(handler) : "";
        if (!page) return;
        if (type.startsWith("key")) page.noteKeyListener(this, source);
        else if (this instanceof Element) page.noteListener(this, type.replace("focusin", "focus"), source);
      }` });
  };
  const tellAll = (some: Listener[]) => Promise.all(some.map(async l =>
    tell((await cdp.send("DOM.resolveNode", { backendNodeId: l.backendNodeId, objectGroup: "tabstop" })).object.objectId!, l)).map(p => p.catch(() => {}))); // a node may be gone by now
  const press = inDocument.filter(l => /^(click|mousedown|pointerdown)$/.test(l.type)), isKey = (l: Listener) => /^key(down|up|press)$/.test(l.type);
  await tellAll(press.slice(0, MAX_LISTENERS));

  // "Nothing handles keys here" can only be said when every listener was read, those on windows included.
  const others = inDocument.filter(l => isKey(l) || /^focus(in)?$/.test(l.type));
  if (press.length <= MAX_LISTENERS && others.length <= MAX_LISTENERS) try {
    await tellAll(others);
    const count = Number((await evaluate("window.__tabstop.windows().length")).value);
    for (let i = 0; i < count; i++) {
      const { objectId } = await evaluate(`window.__tabstop.windows()[${i}]`);
      for (const l of await of(objectId!)) if (isKey(l)) await tell(objectId!, l);
    }
    await evaluate("window.__tabstop.windows().forEach(w => w.__tabstop.keyListenersKnown())");
  } catch { /* then no control is reported as not handling keys */ }
  return press.length <= MAX_LISTENERS;
}

function reportUnreachable(walk: KeyboardWalk, tracer: ComponentTracer, prefix: string, m: Missed) {
  const what = `<${m.tag}${m.role ? ` role="${m.role}"` : ""}>${m.name ? ` "${m.name}"` : ""}`;
  const text: Record<Exclude<Missed["kind"], "quiet">, [string, string]> = {
    click: [`${what} responds to mouse clicks, but Tab never reaches it.`,
      m.tag === "a" ? "Give the link an href, or use a <button> if it performs an action." : 'Use a <button type="button"> (or <a href> for navigation). If the element cannot change, add role="button", tabindex="0" and Enter/Space key handling.'],
    widget: [`${what} is presented as a control, but Tab never reaches it.`,
      `Use the native HTML element, or add tabindex="0" and keyboard handling for role="${m.role}".`],
    composite: [`${what} has items, but Tab reaches none of them.`,
      'Give the current item tabindex="0" and the others tabindex="-1", and move between them with the arrow keys (roving tabindex).'],
    removed: [`${what} is visible, but tabindex="-1" takes it out of the tab order and no equivalent control was reached.`,
      "Remove tabindex=\"-1\", or make sure the same action is available from a control Tab reaches."],
    skipped: [`${what} should be in the tab order, but a full Tab walk never landed on it; a script may be moving focus away.`,
      "Remove scripts that blur or redirect focus when this control receives it."],
  };
  if (m.kind === "quiet") return;
  const [message, fix] = text[m.kind];
  walk.addIssue("keyboard-unreachable", m.strong ? "critical" : "serious", "2.1.1 Keyboard", message, prefix + m.selector, fix, m.html, m.name);
  Object.assign(walk.issues[walk.issues.length - 1], tracer.note(m.component));
  if (m.kind === "skipped") walk.issues[walk.issues.length - 1].fullWalkOnly = true;
}

// ---------------------------------------------------------------------------
// The audit
// ---------------------------------------------------------------------------

/** Keeps a huge page's report readable. */
function limitPerRule(issues: Issue[], notes: string[]): Issue[] {
  const counts = new Map<string, number>();
  const kept = issues.filter(i => { const n = (counts.get(i.rule) ?? 0) + 1; counts.set(i.rule, n); return n <= MAX_ISSUES_PER_RULE; });
  for (const [rule, n] of counts) if (n > MAX_ISSUES_PER_RULE) notes.push(`${n} ${rule} issues were found; the first ${MAX_ISSUES_PER_RULE} are listed.`);
  return kept;
}

/** axe and structure findings. Everything is read from the live page; a static copy is only a fallback for the part that failed. */
async function auditContent(page: Page, cdp: CDPSession, frames: Frame[], url: string, assertAllowed: () => void, notes: string[], component: boolean, tracer: ComponentTracer): Promise<{ issues: Issue[]; structure: AuditReport["structure"] }> {
  const facts = await call(page.mainFrame(), "structure").catch(() => null);
  const axeIssues = await runAxe(page, frames).catch(async () => {
    // axe can loop forever, e.g. on a form with a field named "parentNode". Stop it, or the page stays frozen for the walk too.
    await withTimeout(cdp.send("Runtime.terminateExecution"), CALL_TIMEOUT, "Stopping axe-core").catch(() => {});
    return null;
  });
  const html = facts && axeIssues ? "" : await page.content();
  assertAllowed();
  const relevant = (found: Issue[]) => (component ? found.filter(i => !isPageRule(i)) : found);
  if (facts && axeIssues) {
    const issues = relevant([...pageFactIssues(facts, axeIssues), ...axeIssues]);
    // Asked now, while the page still looks as it did when these were found.
    const components = await call(page.mainFrame(), "componentsAt", issues.slice(0, MAX_TRACED).map(i => i.selector)).catch(() => []);
    if (issues.length > MAX_TRACED && components.some(c => c)) notes.push(`Components were looked up for the first ${MAX_TRACED} findings on the page's content only.`);
    return { issues: issues.map((issue, i) => ({ ...issue, ...tracer.note(components[i]) })), structure: facts };
  }

  const copy = await auditHtml(html, url, page.url());
  if (!axeIssues) notes.push("axe-core could not run in the live page, so its checks ran on a static copy of the rendered HTML, without external stylesheets or shadow DOM: color contrast was not measured, and hidden content may be reported.");
  if (!facts) notes.push("Headings, landmarks and links could not be read from the live page, so they come from a static copy of the rendered HTML, without external stylesheets or shadow DOM.");
  // The walk measures focus visibility itself. Beside live axe, tabstop's own versions of its checks would only repeat it.
  const replaced = new Set(["focus-visible", ...(axeIssues ? ["image-alt", "form-label", "accessible-name", "html-lang", "document-title"] : [])]);
  const own = copy.issues.filter(i => i.source === "tabstop" && !replaced.has(i.rule));
  const checks = axeIssues ?? copy.issues.filter(i => i.source === "axe");
  if (!facts) return { issues: relevant([...own, ...checks]), structure: copy.structure };
  const elementChecks = own.filter(i => ["image-alt", "form-label", "accessible-name"].includes(i.rule) && !/data-tabstop-todo/.test(i.html ?? ""));
  return { issues: relevant([...pageFactIssues({ ...facts, placeholderOnly: [] }, checks), ...elementChecks, ...checks]), structure: facts };
}

/** Reports what a mouse can use and Tab cannot. Whatever keeps this from being complete is said in the notes, never passed over. */
/** False when a frame could not be checked, or only part of it was. */
async function checkMouseOnly(walk: KeyboardWalk, tracer: ComponentTracer, frames: Frame[], complete: boolean, notes: string[]): Promise<boolean> {
  let checked = true;
  const quiet: string[] = []; let quietTotal = 0;
  for (const frame of frames) {
    if (frame.isDetached()) continue;
    try {
      const prefix = await walk.prefix(frame);
      const found = await call(frame, "unreachable", { complete });
      found.missed.forEach(m => reportUnreachable(walk, tracer, prefix, m));
      if (found.total > found.missed.length) notes.push(`${found.total} controls that a mouse can use but Tab never reaches were found; the first ${found.missed.length} are listed.`);
      checked &&= found.finished;
      if (!found.finished) notes.push("The page is too large to compare every clickable element with the keyboard walk, so some mouse-only controls may be missing from this report.");
      quietTotal += found.quiet.total; quiet.push(...found.quiet.examples.map(e => prefix + e));
    } catch {
      checked = false;
      notes.push(`Mouse-only controls were not checked${frame.parentFrame() ? " in one of the iframes" : ""}: the page did not respond in time.`);
    }
  }
  if (quietTotal) notes.push(`${quietTotal} element(s) that Tab does not reach have click listeners but do not look like controls (${quiet.slice(0, 3).join(", ")}). If clicking them does something for the user, make them keyboard accessible (WCAG 2.1.1); if it only records analytics, ignore this.`);
  return checked;
}

/** Makes a browser context like the one the page is audited in. */
type NewContext = (more: BrowserContextOptions) => Promise<BrowserContext>;

/** What there is to report so far. Set once the page's content has been audited, for a run that is cut short after that. */
interface Progress { report?: () => AuditReport }

/** Lets what was seen when keys were pressed replace what was only concluded. */
async function checkKeys(walk: KeyboardWalk, options: Parameters<typeof pressKeys>[1]) {
  const pressed: Pressed = { verdicts: new Map(), undecided: new Set(), issues: [], notes: [] };
  // It keeps to the deadline by itself. This is for a browser that stops answering.
  await withTimeout(pressKeys(walk.custom, options, pressed), Math.max(0, options.deadline + 3_000 - Date.now()), "Pressing keys")
    .catch(() => { pressed.notes.push(`Pressing Enter and Space ran out of time, so not every custom control Tab reached was tried.`); });
  for (const [target, verdict] of pressed.verdicts) {
    walk.stops[target.index - 1].keys = verdict;
    if (verdict !== "unknown" || pressed.undecided.has(target)) walk.issues = walk.issues.filter(i => i.rule !== "keyboard-inoperable" || i.selector !== target.selector);
  }
  for (const { issue: { rule, severity, wcag, message, selector, fix, ...rest } } of pressed.issues) {
    walk.addIssue(rule, severity, wcag, message, selector, fix);
    Object.assign(walk.issues[walk.issues.length - 1], rest);
  }
  walk.notes.push(...pressed.notes);
}

async function auditPage(context: BrowserContext, url: string, guarded: boolean, runTimeoutMs: number, progress: Progress, setup: PageSetup, newContext: NewContext, html?: string, asComponent = false, hooks?: PageHooks): Promise<AuditReport> {
  const started = Date.now(), component = asComponent || (html !== undefined && !isWholePage(html));
  // A component gets a doctype, or its styles would follow the rules for pages of the 1990s.
  const { page, assertAllowed } = await openPage(context, url, guarded, setup, component && html !== undefined ? `<!doctype html>${html}` : html, hooks);
  const main = page.mainFrame(), frames = await sameOriginFrames(page);
  const notes: string[] = [];
  if (html !== undefined) notes.push("The HTML was loaded on its own, so stylesheets, scripts and images with relative addresses were missing.");
  if (component) notes.push(html === undefined ? "Audited as a component: page title, language, <h1> and <main> were not checked." : COMPONENT_NOTE);
  const cdp = await context.newCDPSession(page);
  const tracer = new ComponentTracer();
  const { issues, structure } = await auditContent(page, cdp, frames, url, assertAllowed, notes, component, tracer);

  const walk = new KeyboardWalk(page, cdp, page.viewportSize() ?? VIEWPORT, tracer);
  let end: WalkEnd = "capped", mouseOnlyChecked = false;
  const report = (extra: string[] = []): AuditReport => {
    const all = [...notes];
    const kept = limitPerRule(walk.issues, all);
    if (tracer.lacksNames) all.push("This page uses a production build of React, which shortens or drops component names. Check a development build to see which component and source file each finding is from.");
    if (walk.unmeasured) all.push(`Focus visibility could not be determined at ${walk.unmeasured} tab stop(s).`);
    return { ...buildReport({ target: url, mode: "browser", issues: [...issues, ...kept],
      tabOrder: walk.stops.map(({ key: _key, ...stop }) => stop), structure, notes: [...all, ...walk.notes, ...extra] }), walkEnd: end, startsMidPage: walk.startsMidPage, mouseOnlyChecked,
      ...(pageSetup(setup) ? { setup } : {}) };
  };
  progress.report = () => report([`The audit ran out of time after ${walk.stops.length} tab stop(s), so this report is incomplete. ${end === "capped" ? "Later controls were not walked, and not" : "Not"} every control was checked for mouse-only access.`]);

  const listened = await withTimeout(noteListeners(cdp), SCAN_TIMEOUT, "Reading click listeners").catch(() => false);
  if (!listened) notes.push("Not all click listeners could be read, so some mouse-only controls may be missing from this report.");
  const scanned = await Promise.all(frames.map(f => call(f, "collectCandidates").catch(() => false)));
  if (scanned.includes(false)) notes.push("The page is too large to look at every clickable element, so some mouse-only controls may be missing from this report.");
  const modals = await call(main, "noteModals").catch(() => []);

  // A slow page may have used up most of the run already. Leave time after the walk to look for mouse-only controls.
  const walkUntil = Math.min(Date.now() + WALK_BUDGET, started + runTimeoutMs - Math.min(MOUSE_ONLY_RESERVE, runTimeoutMs / 5));
  try { end = await walk.run(walkUntil); }
  catch (e) {
    if (page.isClosed()) throw e;
    // Typically a focus handler that navigated away, which discards everything on the page.
    end = "lost";
    walk.notes.push(`The keyboard walk stopped after ${walk.stops.length} tab stop(s) because the page navigated or stopped responding. Later controls were not walked, and mouse-only controls were not checked.`);
  }
  const checked = end !== "lost" && await checkMouseOnly(walk, tracer, frames, end === "complete", notes);
  mouseOnlyChecked = checked && listened && !scanned.includes(false);

  if (walk.behindModal.length) walk.addIssue("modal-focus-escape", "moderate", "2.4.3 Focus Order",
    `A dialog marked aria-modal="true" is open, but Tab also reaches ${walk.behindModal.length} control(s) on the page behind it: ${walk.behindModal.slice(0, 3).join(", ")}${walk.behindModal.length > 3 ? ", …" : ""}.`,
    modals[0], "Open the dialog with <dialog>.showModal(), or add the inert attribute to the rest of the page while it is open. If the page is meant to stay usable, remove aria-modal.");
  else if (modals.length && end === "complete" && (await call(main, "noteModals").catch(() => modals)).length) {
    // Tab leaves a native modal for the browser's own controls, which looks like the end of the page.
    end = "modal";
    notes.push("A modal dialog was open, so only its contents were walked, not the page behind it.");
  }
  // Last, because it can do without: what has no source location by then still has its component's name.
  await withTimeout(tracer.resolve(page, cdp), Math.max(0, Math.min(TRACE_BUDGET, started + runTimeoutMs - 5_000 - Date.now())), "Finding source files").catch(() => {});
  if (setup.pressKeys) await checkKeys(walk, { newContext, startGate, guarded, deadline: started + runTimeoutMs - 8_000,
    open: async fresh => (await openPage(fresh, url, guarded, setup, component && html !== undefined ? `<!doctype html>${html}` : html, hooks)).page });
  const foreign = page.frames().length - frames.length;
  if (foreign > 0) notes.push(`${foreign} cross-origin or script-disabled iframe(s) were tabbed through where possible, but not checked by axe-core or for mouse-only controls.`);
  return report();
}

/** Real-browser audit: renders the page, runs axe-core in it, then physically tabs through it.
 *  Throws an Error with code "BROWSER_UNAVAILABLE" when no browser can be started. */
export async function auditUrlBrowser(url: string, opts: AuditOptions = {}, limits: { runTimeoutMs?: number } = {}): Promise<AuditReport> {
  return auditInBrowser(url, opts, limits);
}
/** The same for HTML source. It gets no access to local files, and in guarded mode none to private addresses. */
export async function auditHtmlBrowser(html: string, opts: AuditOptions = {}, target = "inline-html"): Promise<AuditReport> {
  return { ...await auditInBrowser(INLINE_URL, opts, {}, html), target };
}

async function auditInBrowser(url: string, opts: AuditOptions, limits: { runTimeoutMs?: number }, html?: string): Promise<AuditReport> {
  checkScheme(url, opts.allowPrivateNetwork === false);
  const session = await openBrowser(opts.allowPrivateNetwork === false);
  try { return await session.audit(url, opts, limits, html); }
  finally { await session.close(); }
}

function checkScheme(url: string, guarded: boolean) {
  if (!(guarded ? /^https?:\/\//i : /^(https?|file):\/\//i).test(url)) throw new Error(`Only http(s) URLs${guarded ? "" : " and file: URLs"} can be audited: ${url}`);
}

/** One browser for any number of audits, each in a context of its own. */
export interface BrowserSession {
  audit(url: string, opts?: AuditOptions, limits?: { runTimeoutMs?: number } & PageHooks, html?: string): Promise<AuditReport>;
  close(): Promise<void>;
}

export async function openBrowser(guarded: boolean): Promise<BrowserSession> {
  const playwright = await import("playwright-core").catch(() => null);
  if (!playwright) throw unavailable("playwright-core is not installed. Run `npm install playwright-core` to enable the browser audit.");

  // If the guard cannot start this throws, and no browser is ever launched without it.
  const guard = guarded ? await startGuardProxy() : null;
  const launch = () => launchBrowser(playwright.chromium, { args: GUARD_ARGS, ...(guard ? { proxy: { server: guard.url, bypass: "<-loopback>" } } : {}) });
  const shut = async (browser: Browser) => { await withTimeout(browser.close(), 10_000, "Closing the browser").catch(() => {}); };
  let starting: Promise<Browser>;
  try { starting = Promise.resolve(await launch()); }
  catch (e) { await guard?.close().catch(() => {}); throw e; }
  return {
    async audit(url, opts = {}, { runTimeoutMs = RUN_TIMEOUT, ...hooks } = {}, html) {
      // The guard is part of the browser, so it cannot be turned on or off for one audit.
      checkScheme(url, guarded);
      const seen = starting;
      let browser = await seen;
      // A page that crashed the browser must not take the audits after it along. One new browser for all who waited.
      if (!browser.isConnected()) {
        if (starting === seen) starting = launch();
        browser = await starting;
      }
      const setup: PageSetup = { ...pageSetup(opts), ...(opts.device ? { device: deviceName(playwright.devices, opts.device) } : {}) };
      // The browser a device normally has is dropped: Chromium renders the page whatever it is.
      const { defaultBrowserType: _, ...device } = setup.device ? playwright.devices[setup.device] : { defaultBrowserType: "chromium", viewport: VIEWPORT };
      const newContext: NewContext = more => browser.newContext({ ...device, ...(setup.viewport ? { viewport: setup.viewport } : {}), acceptDownloads: false, ...(guard ? { serviceWorkers: "block" as const } : {}), ...more });
      const context = await newContext({});
      try {
        const progress: Progress = {};
        const what = `Browser audit of ${url}`;
        return await withTimeout(auditPage(context, url, guarded, runTimeoutMs, progress, setup, newContext, html, opts.component, hooks), runTimeoutMs, what)
          .catch(e => { if (e instanceof TimedOut && e.what === what && progress.report) return progress.report(); throw e; });
      } finally {
        // A context that will not close is stuck in its page; only closing the browser ends that.
        await withTimeout(context.close(), 10_000, "Closing the page").catch(() => shut(browser));
      }
    },
    async close() {
      await starting.then(shut, () => {});
      await guard?.close().catch(() => {});
    },
  };
}

/** A page in a browser that assistive technology can read, for tabstop announce. */
export interface TabbedPage {
  browser: string; startsMidPage: boolean;
  tab(): Promise<unknown>;
  focused(): Promise<FocusedStop | null>;
}
export interface SpokenBrowser {
  page: Page; pid: number | undefined;
  open(url: string, setup: PageSetup): Promise<TabbedPage>;
  close(): Promise<void>;
}
/** Nothing here ends the process on Ctrl+C, as Playwright would: the screen reader has to be stopped first. */
export async function openSpokenBrowser(setup: PageSetup, headless: boolean): Promise<SpokenBrowser> {
  const playwright = await import("playwright-core").catch(() => null);
  if (!playwright) throw unavailable("playwright-core is not installed. Run `npm install playwright-core` to use tabstop announce.");
  const browser = await launchBrowser(playwright.chromium, { headless, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    // Chromium turns its accessibility support on when it notices a screen reader, which can be too late for the first page.
    args: ["--force-renderer-accessibility"], env: { ...process.env as Record<string, string>, ACCESSIBILITY_ENABLED: "1" } });
  const close = () => withTimeout(browser.close(), 10_000, "Closing the browser").catch(() => {});
  try {
    const context = await browser.newContext({ viewport: setup.viewport ?? VIEWPORT, acceptDownloads: false });
    const page = await context.newPage(), system = await browser.newBrowserCDPSession();
    const { processInfo } = await system.send("SystemInfo.getProcessInfo");
    return { page, pid: processInfo.find(p => p.type === "browser")?.id, close, open: async (url, setup) => {
      await openPage(context, url, false, setup);
      const cdp = await context.newCDPSession(page), walk = new KeyboardWalk(page, cdp, page.viewportSize() ?? VIEWPORT, new ComponentTracer());
      return { browser: `Chromium ${browser.version()}`, startsMidPage: await call(page.mainFrame(), "startsMidPage"), tab: () => walk.press("Tab"), focused: () => walk.describeFocus() };
    } };
  } catch (e) { await close(); throw e; }
}
