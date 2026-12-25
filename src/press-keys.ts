/** Presses Enter and Space on custom controls, and clicks them, to see whether the keys do what a mouse does.
 *
 *  This activates controls, which could delete or send something, so every try happens in a copy of the page of its own:
 *  - a new browser context, without the storage or cookies of any other, thrown away after one try;
 *  - all of its traffic goes through a proxy that cuts every connection for good before anything is pressed. Interception by
 *    Playwright alone misses shared workers, WebSockets of workers, fetchLater() and prerendering;
 *  - on top of that, requests, WebSocket messages, form submissions, navigations, popups and downloads are stopped in the browser,
 *    where they can be seen: trying to send something is what the control does, so it counts as an effect.
 *  What remains is loading the page: its GET requests, and what its scripts send through workers (requests and WebSockets) while it
 *  loads, once for every copy. */
import type { BrowserContext, BrowserContextOptions, ElementHandle, Page } from "playwright-core";
import type { startGate } from "./net.js";
import type { Issue, SourceComponent } from "./types.js";

const MAX_CONTROLS = 20;
/** Fewer on a hosted server, where every try is another load of someone else's page on a caller's say-so. */
const MAX_GUARDED_CONTROLS = 8;
/** How long focus, or the pointer resting on a control, gets to do its own thing, such as opening a tooltip, before the baseline is taken. */
const SETTLE_MS = 1_000;
/** Most of the time goes into waiting for pages to load and react, so a few controls are tried side by side. */
const AT_ONCE = 3;
/** How long an effect may take to show. The same for keys and clicks, so that a slow one is missed for both and proves nothing. */
const EFFECT_MS = 500;
/** How long an untouched copy of the page is watched, to know what moves by itself. No try may go on beyond the time watched. */
const QUIET_MS = 8_000;
const STEP_TIMEOUT = 5_000;

type Key = "Enter" | "Space";
/** Which keys activate a control, by the keyboard interaction sections of the ARIA Authoring Practices Guide (www.w3.org/WAI/ARIA/apg/patterns).
 *  `expected` are the required ones, tried first; `other` is what the guide leaves optional or does not mention.
 *  WCAG 2.1.1 asks for some way to work it with the keyboard, not for the guide's keys. So a control is reported only when neither key does
 *  anything; when just an expected key is missing, a note says so. Roles worked with arrow keys (tab, radio, option, slider and
 *  so on) are left out, because these two keys say little about them. */
const KEYS: Record<string, { expected: Key[]; other: Key[] }> = {
  button: { expected: ["Enter", "Space"], other: [] }, // button: "Space: Activates the button. Enter: Activates the button."
  link: { expected: ["Enter"], other: ["Space"] }, // link: "Enter: Executes the link and moves focus to the link target."
  checkbox: { expected: ["Space"], other: ["Enter"] }, // checkbox: "when the checkbox has focus, pressing the Space key changes the state"
  switch: { expected: ["Space"], other: ["Enter"] }, // switch: "Space: changes the state of the switch. Enter (Optional)"
  menuitem: { expected: ["Enter"], other: ["Space"] }, // menu and menubar: "Enter: ... activates the item. Space: (Optional)"
  menuitemcheckbox: { expected: ["Enter"], other: ["Space"] },
  menuitemradio: { expected: ["Enter"], other: ["Space"] },
  // A clickable element without a role promises nothing, so either key will do.
  "": { expected: [], other: ["Enter", "Space"] },
};

/** A custom control that Tab reached, as the walk saw it. */
export interface PressTarget { index: number; selector: string; tag: string; role: string | null; text: string; label: string; name: string; html: string; component?: SourceComponent }
export type Verdict = "work" | "fail" | "unknown";
/** `undecided` were tried without any effect to be seen; other unknown ones could not be tried. */
export interface Pressed { verdicts: Map<PressTarget, Verdict>; undecided: Set<PressTarget>; issues: { target: PressTarget; issue: Omit<Issue, "id" | "source"> }[]; notes: string[] }

/** `key` is the same for the same change in another copy of the page. */
interface Effect { key: string; what: string }

// ---------------------------------------------------------------------------
// In-page code, sent to every frame as source, so it must not refer to anything outside itself.
// ---------------------------------------------------------------------------

function installRecorder() {
  const PIERCE = " >>> ", MAX_EFFECTS = 200;
  const helpers = () => (window as any).__tabstop as { deepElements(root: Node): Iterable<Element>; selector(el: Element): string; simpleName(el: Element): string; activeElement(): Element | null; activeAcrossFrames(): Element | null; settle(): Promise<void> };
  let armed = false, signals: Effect[] = [];
  const signal = (key: string, what: string) => { if (armed && signals.length < MAX_EFFECTS) signals.push({ key, what }); };
  const place = (url: string) => { try { const u = new URL(url, location.href); return u.protocol === "blob:" || u.protocol === "data:" ? u.protocol : (u.origin === "null" ? u.protocol : u.origin === location.origin ? "" : u.origin) + u.pathname + u.hash; } catch { return url; } };

  // --- What a control does outside the DOM. Some of it would leave the page or reach the computer, and is stopped here.
  (window as any).navigation?.addEventListener("navigate", (e: any) => {
    if (!armed) return;
    const to = place(e.destination.url).slice(0, 200);
    signal(`go ${to}`, e.formData ? `it tried to send a form to ${to}` : e.downloadRequest != null ? `it tried to download ${to}` : e.destination.sameDocument ? `it changed the address to ${to}` : `it tried to open ${to}`);
    if (!e.destination.sameDocument && e.cancelable) e.preventDefault();
  });
  const replace = (owner: any, name: string, what: string, result: (...args: any[]) => unknown, applies = (..._: any[]) => true) => {
    const original = owner?.[name];
    if (typeof original !== "function") return;
    try {
      Object.defineProperty(owner, name, { configurable: true, writable: true, value: function (this: unknown, ...args: any[]) {
        if (!armed || !applies(...args)) return Reflect.apply(original, this, args);
        signal(`call ${name}`, what);
        return result(...args);
      } });
    } catch { /* a page may have locked it */ }
  };
  replace(window, "open", "it tried to open a window", () => null);
  replace(window, "print", "it tried to print", () => undefined);
  replace(Navigator.prototype, "share", "it tried to share something", async () => undefined);
  replace((window as any).Clipboard?.prototype, "writeText", "it copied text", async () => undefined);
  replace((window as any).Clipboard?.prototype, "write", "it copied something", async () => undefined);
  replace(Document.prototype, "execCommand", "it used the clipboard", () => true, command => /^(copy|cut)$/i.test(String(command)));
  const nameOf = (target: EventTarget | null) => (target instanceof Element ? helpers().selector(target) : "the page");
  for (const [type, verb] of [["scroll", "scrolled"], ["toggle", "opened or closed"], ["play", "started playing"], ["pause", "paused"], ["fullscreenchange", "went full screen"]])
    window.addEventListener(type, e => { if (armed) signal(`${type} ${nameOf(e.target)}`, `${nameOf(e.target)} ${verb}`); }, true);
  // Space scrolls the page when nothing handles it, and pages react to scrolling. That default belongs to keypress, which controls hardly ever use.
  // Listening after the page's own handlers, which may look at whether the default was prevented.
  window.addEventListener("keypress", e => { if (armed && e.key === " ") e.preventDefault(); });

  // --- What changed in the DOM, as the difference between before and after: what comes and goes meanwhile proves nothing.
  const UNSEEN = "script,style,link,meta,base,noscript,template";
  /** States that follow from focus, the pointer or its ripple, whatever the control does. */
  const PASSING = /focus|hover|ripple/i;
  let attributes = new Map<Element, Map<string, string | null>>(), texts = new Map<Node, string | null>();
  let children = new Map<Node, { added: Set<Node>; removed: Set<Node> }>();
  let fields = new Map<Element, string>(), focused: Element | null = null, moving: Element[] = [];
  const note = (records: MutationRecord[]) => {
    for (const r of records) {
      if (r.type === "attributes") {
        const el = r.target as Element, known = attributes.get(el) ?? new Map<string, string | null>();
        if (!known.has(r.attributeName!)) known.set(r.attributeName!, r.oldValue);
        attributes.set(el, known);
      } else if (r.type === "characterData") { if (!texts.has(r.target)) texts.set(r.target, r.oldValue); }
      else {
        const change = children.get(r.target) ?? { added: new Set<Node>(), removed: new Set<Node>() };
        // What was added and taken away again leaves nothing behind.
        for (const n of r.removedNodes) if (!change.added.delete(n)) change.removed.add(n);
        for (const n of r.addedNodes) change.added.add(n);
        children.set(r.target, change);
      }
    }
  };
  const observer = new MutationObserver(note);
  const valueOf = (el: Element) => { const f = el as HTMLInputElement; return `${f.checked}|${f.value}`; };
  const isField = (el: Element) => /^(input|select|textarea)$/.test(el.localName);
  const find = (path: string): Element | null => {
    let root: any = document, el: Element | null = null;
    for (const step of path.split(PIERCE)) {
      const found: NodeListOf<Element> | undefined = root?.querySelectorAll(step);
      if (found?.length !== 1) return null;
      el = found[0]; root = el.shadowRoot ?? (el.localName === "iframe" ? (el as HTMLIFrameElement).contentDocument : null);
    }
    return el;
  };
  /** Starts over. `zones` are places that change by themselves; one that holds the focused control is watched all the same. */
  function start(zones: string[]) {
    armed = true; signals = [];
    note(observer.takeRecords());
    attributes = new Map(); texts = new Map(); children = new Map(); fields = new Map();
    const { deepElements, activeElement } = helpers();
    focused = activeElement();
    moving = zones.map(z => { try { return find(z); } catch { return null; } }).filter((z): z is Element => !!z && !z.contains(focused));
    const options = { subtree: true, childList: true, characterData: true, characterDataOldValue: true, attributes: true, attributeOldValue: true };
    observer.observe(document, options);
    for (const el of deepElements(document)) {
      if (el.shadowRoot) observer.observe(el.shadowRoot, options);
      if (isField(el)) fields.set(el, valueOf(el));
    }
  }
  const isSeen = (n: Node): boolean => n instanceof Element ? !n.matches(UNSEEN) && n.checkVisibility() &&
    (!!(n as HTMLElement).innerText?.trim() || [n, ...n.querySelectorAll("*")].some(e => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; }))
    : n.nodeType === Node.TEXT_NODE && !!n.nodeValue?.trim();
  const markup = (nodes: Set<Node>) => [...nodes].map(n => (n instanceof Element ? n.outerHTML : n.nodeType === Node.TEXT_NODE ? n.nodeValue : "")).join("").trim();
  const words = (s: string | null) => new Set((s ?? "").split(/\s+/).filter(Boolean));
  /** Everything that is different since start(). `zone` is where, for changes that say the place is a moving one. */
  function read(): (Effect & { zone?: string })[] {
    note(observer.takeRecords());
    const { selector, activeElement } = helpers(), found: (Effect & { zone?: string })[] = [...signals];
    const counts = (node: Node) => {
      const el = node instanceof Element ? node : node.parentElement ?? (node.parentNode as ShadowRoot | null)?.host ?? null;
      return node.isConnected && !el?.closest(UNSEEN) && !moving.some(m => m.contains(el)) && found.length < MAX_EFFECTS ? el ?? document.documentElement : null;
    };
    const host = (node: Node) => (node instanceof ShadowRoot ? node.host : node);
    for (const [el, known] of attributes) for (const [name, before] of known) {
      const now = el.getAttribute(name);
      if (now === before || name === "tabindex" || PASSING.test(name) || !counts(el)) continue;
      if (name === "class") {
        const a = words(before), b = words(now), changed = [...a].filter(w => !b.has(w)).concat([...b].filter(w => !a.has(w)));
        if (changed.every(w => PASSING.test(w))) continue;
      }
      const at = selector(el);
      found.push({ key: `attribute ${at} ${name}`, what: `${name} of ${at} changed` });
    }
    for (const [node, before] of texts) {
      const el = node.nodeValue !== before && node.nodeType === Node.TEXT_NODE && counts(node);
      if (el) { const at = selector(el); found.push({ key: `content ${at}`, what: `the text of ${at} changed`, zone: at }); }
    }
    for (const [node, { added, removed }] of children) {
      const el = counts(host(node));
      if (!el || (removed.size && markup(added) === markup(removed))) continue; // drawn again as it was
      const at = selector(el), root = el === document.body || el === document.documentElement;
      const showing = [...added].filter(n => n.isConnected && isSeen(n));
      const gone = [...removed].some(n => !n.isConnected && (n instanceof Element ? !n.matches(UNSEEN) : !!n.nodeValue?.trim() && n.nodeType === Node.TEXT_NODE));
      const first = showing[0] ?? [...removed][0];
      // Everything a page opens can land in <body>, so there the kind of element tells changes apart.
      if (showing.length || gone) found.push({ key: `content ${at}${root && first instanceof Element ? ` ${first.localName}.${[...first.classList].join(".")}` : ""}`, what: `${showing.length ? "something appeared in" : "something went away from"} ${at}`, ...(root ? {} : { zone: at }) });
    }
    for (const [el, before] of fields) if (el.isConnected && valueOf(el) !== before && counts(el)) found.push({ key: `field ${selector(el)}`, what: `the state of ${selector(el)} changed` });
    const now = activeElement();
    if (now && now !== focused) found.push({ key: `focus ${selector(now)}`, what: `focus moved to ${selector(now)}` });
    return found;
  }

  /** The control the walk saw, in this copy of the page: where it was, or else the only one that looks like it. */
  function locate({ selector: path, tag, role, text }: { selector: string; tag: string; role: string | null; text: string }): Element | null {
    const { deepElements, simpleName } = helpers();
    const same = (el: Element | null) => !!el && el.localName === tag && el.getAttribute("role") === role && simpleName(el) === text;
    const there = find(path);
    if (same(there)) return there;
    const inner = path.split(PIERCE).slice(0, -1).join(PIERCE), holder = inner ? find(inner) : null;
    const twins = [...deepElements(holder ? holder.shadowRoot ?? (holder as HTMLIFrameElement).contentDocument ?? holder : document)].filter(same);
    return text && twins.length === 1 ? twins[0] : null;
  }
  /** Gives it focus and waits until everything that follows from that has happened. */
  async function focus(el: Element): Promise<boolean> {
    (el as HTMLElement).focus();
    await helpers().settle();
    return helpers().activeAcrossFrames() === el;
  }
  /** A spot that belongs to no control, for a click that ought to do nothing. */
  function emptySpot(): { x: number; y: number } | null {
    for (let y = 5; y < innerHeight; y += innerHeight / 12) for (let x = 5; x < innerWidth; x += innerWidth / 8) {
      const hit = document.elementFromPoint(x, y);
      if (hit && getComputedStyle(hit).cursor !== "pointer" && !hit.closest("a,button,input,select,textarea,label,summary,iframe,[tabindex],[role],[onclick],[aria-hidden]")) return { x, y };
    }
    return null;
  }
  Object.defineProperty(window, "__tabstopPress", { value: { start, read, locate, focus, emptySpot }, enumerable: false });
}
type Recorder = { start(zones: string[]): void; read(): (Effect & { zone?: string })[]; emptySpot(): { x: number; y: number } | null; focus(el: Element): Promise<boolean>; locate(t: object): Element | null };

// ---------------------------------------------------------------------------
// One copy of the page
// ---------------------------------------------------------------------------

export interface PressOptions {
  newContext(options: BrowserContextOptions): Promise<BrowserContext>;
  /** Loads the page in the state it was walked in. */
  open(context: BrowserContext): Promise<Page>;
  startGate: typeof startGate;
  guarded: boolean;
  /** No new control is started when it could end after this. */
  deadline: number;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
async function limited<T>(work: Promise<T>, ms = STEP_TIMEOUT): Promise<T> {
  let timer: NodeJS.Timeout;
  work.catch(() => {});
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("the page did not respond in time")), ms); })]).finally(() => clearTimeout(timer));
}
/** Said to the user as the reason a control was skipped. */
class Skip extends Error {}

class Copy {
  /** Requests the page made while loading that were not GET, and so were refused. */
  refused = 0;
  private frozen = false;
  private outside: Effect[] = [];
  page!: Page;
  private constructor(private context: BrowserContext, private gate: Awaited<ReturnType<typeof startGate>>) {}

  static async open(options: PressOptions): Promise<Copy> {
    const gate = await options.startGate({ guarded: options.guarded });
    let context: BrowserContext;
    try { context = await options.newContext({ acceptDownloads: false, serviceWorkers: "block", proxy: { server: gate.url, bypass: "<-loopback>" } }); }
    catch (e) { await gate.close(); throw e; }
    const copy = new Copy(context, gate);
    try { await copy.load(options); return copy; } catch (e) { await copy.close(); throw e; }
  }

  private async load(options: PressOptions) {
    const { context } = this;
    const effect = (key: string, what: string) => { if (this.frozen) this.outside.push({ key, what }); };
    await context.addInitScript(installRecorder);
    context.on("request", r => {
      const url = r.url().replace(/[?#].*/s, "").slice(0, 200);
      if (/^(https?|wss?):/i.test(url)) effect(`send ${r.method()} ${url}`, `it tried to send ${r.method()} ${url}`);
    });
    context.on("dialog", d => effect(`dialog ${d.type()}`, `it opened a browser dialog (${d.type()})`)); // openPage dismisses it
    context.on("page", p => { p.on("download", d => { effect("download", "it started a download"); d.cancel().catch(() => {}); }); if (this.frozen) { effect("window", "it opened a window"); p.close().catch(() => {}); } });
    await context.route("**/*", route => {
      const request = route.request();
      if (!this.frozen && /^(GET|HEAD|OPTIONS)$/.test(request.method())) return route.fallback().catch(() => {});
      if (!this.frozen) this.refused++;
      // An empty answer to a navigation leaves the page where it is, an error would replace it.
      return (this.frozen && request.isNavigationRequest() ? route.fulfill({ status: 204 }) : route.abort("blockedbyclient")).catch(() => {});
    });
    // Never connected to a server, not even while loading: messages can be commands too.
    await context.routeWebSocket(/.*/, socket => { socket.onMessage(() => effect(`socket ${socket.url().replace(/\?.*/s, "")}`, "it tried to send a WebSocket message")); });
    this.page = await options.open(context);
    this.frozen = true;
    await this.gate.cut();
  }

  /** Asks every frame. One that cannot answer has nothing to tell, unless it is the main one. */
  private recorder<K extends "start" | "read">(name: K, ...args: Parameters<Recorder[K]>): Promise<(ReturnType<Recorder[K]> | undefined)[]> {
    return Promise.all(this.page.frames().map(f => limited(f.evaluate(([n, a]) => (window as any).__tabstopPress[n as string](...(a as unknown[])), [name, args] as [string, unknown[]]))
      .catch(e => { if (!f.parentFrame()) throw e; return undefined; })));
  }
  async start(zones: string[]) { this.outside = []; await this.recorder("start", zones); }
  async read(): Promise<{ effects: Effect[]; zones: string[] }> {
    const inside = await this.recorder("read").catch((): ReturnType<Recorder["read"]>[] => [[{ key: "left", what: "it left the page" }]]);
    const all = inside.flatMap((found, i) => (found ?? []).map(e => ({ ...e, key: i ? `frame ${e.key}` : e.key, main: !i })));
    return { effects: [...all.map(({ key, what }) => ({ key, what })), ...this.outside], zones: all.flatMap(e => (e.zone && e.main ? [e.zone] : [])) };
  }
  /** Milliseconds since the page began to load, which is what its own timers count from. */
  age(): Promise<number> { return limited(this.page.evaluate(() => performance.now())); }

  async control(target: PressTarget): Promise<ElementHandle<Element>> {
    const { selector, tag, role, text } = target;
    const handle = (await limited(this.page.evaluateHandle(t => ((window as any).__tabstopPress as Recorder).locate(t), { selector, tag, role, text }))).asElement() as ElementHandle<Element> | null;
    if (!handle) throw new Skip(`it was not there when the page was loaded again${this.refused ? `, possibly because ${this.refused} request(s) other than GET were refused` : ""}`);
    if (!await limited(this.page.evaluate(el => ((window as any).__tabstopPress as Recorder).focus(el as Element), handle))) throw new Skip("it did not take focus when the page was loaded again");
    // Playwright moves the mouse to an element inside an iframe only when it is asked for from that frame.
    for (let frame = this.page.mainFrame();;) {
      const focused = (await limited(frame.evaluateHandle(() => (window as any).__tabstop.activeElement()))).asElement() as ElementHandle<Element> | null;
      const inner = await focused?.contentFrame();
      if (!inner) return focused ?? handle;
      frame = inner;
    }
  }
  async close() {
    // The connections are cut already, so nothing that a page sends when it closes gets out.
    await limited(this.context.close()).catch(() => {});
    await this.gate.close().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

/** What the page does without anyone touching it, and for keys and clicks that are aimed at nothing. */
interface Quiet { from: number; to: number; background: Set<string>; zones: string[]; keys: Set<string>; click: Set<string> }

async function watchQuietly(options: PressOptions): Promise<Quiet> {
  const copy = await Copy.open(options);
  try {
    const quiet: Quiet = { from: await copy.age(), to: 0, background: new Set(), zones: [], keys: new Set(), click: new Set() };
    const zones = new Set<string>();
    const absorb = async () => { const seen = await copy.read(); seen.effects.forEach(e => quiet.background.add(e.key)); seen.zones.forEach(z => zones.add(z)); };
    await copy.start([]);
    for (const end = Date.now() + QUIET_MS; Date.now() < end;) { await sleep(250); await absorb(); }
    quiet.to = await copy.age();
    quiet.zones = [...zones].slice(0, 50);

    const respondsTo = async (act: () => Promise<unknown>) => {
      await copy.start(quiet.zones);
      await limited(act()); await sleep(EFFECT_MS);
      return (await copy.read()).effects.map(e => e.key).filter(k => !quiet.background.has(k));
    };
    // Shortcuts and trackers that listen on the page answer to every key and every click, whatever has focus.
    if (await copy.page.evaluate(() => !document.activeElement || document.activeElement === document.body))
      for (const key of ["Enter", "Space"] as const) (await respondsTo(() => copy.page.keyboard.press(key))).forEach(k => quiet.keys.add(k));
    const spot = await copy.page.evaluate(() => ((window as any).__tabstopPress as Recorder).emptySpot());
    if (spot) for (const k of await respondsTo(() => copy.page.mouse.click(spot.x, spot.y)))
      // A click anywhere can also close a menu, which is a real effect when a control does it. Only what trackers do is left out.
      if (/^send |^attribute (html|body) /.test(k)) quiet.click.add(k);
    return quiet;
  } finally { await copy.close(); }
}

async function tryControl(target: PressTarget, options: PressOptions, quiet: Quiet): Promise<{ verdict: Verdict; evidence?: Effect[]; missing?: Key[]; worked?: Key[] }> {
  let copy: Copy | undefined;
  const close = async () => { const old = copy; copy = undefined; await old?.close(); };
  /** What follows when `act` is done to the control, other than what the page does by itself. */
  const effectsOf = async (act: (el: ElementHandle<Element>) => Promise<unknown>, first?: (el: ElementHandle<Element>) => Promise<unknown>) => {
    copy ??= await Copy.open(options);
    await sleep(quiet.from - await copy.age());
    const el = await copy.control(target);
    await copy.start(quiet.zones);
    await first?.(el);
    await sleep(SETTLE_MS);
    const before = new Set((await copy.read()).effects.map(e => e.key)); // of getting focus, or of the pointer coming near
    await copy.start(quiet.zones);
    await limited(act(el));
    await sleep(EFFECT_MS);
    const { effects } = await copy.read();
    if (!effects.some(e => e.key === "left") && await copy.age() > quiet.to) throw new Skip("the page was too slow to tell its reaction from what it does by itself");
    return effects.filter(e => !before.has(e.key) && !quiet.background.has(e.key));
  };
  try {
    const { expected, other } = KEYS[target.role ?? ""], page = () => copy!.page;
    const answers = new Map<Key, Effect[]>(), own = (effects: Effect[]) => effects.filter(e => !quiet.keys.has(e.key));
    for (const key of [...expected, ...other]) {
      // Whether an optional key works too makes no difference.
      if (!expected.includes(key) && [...answers.values()].some(a => own(a).length)) break;
      const effects = await effectsOf(() => page().keyboard.press(key));
      answers.set(key, effects);
      if (effects.length) await close(); // the next one gets the page as it was
    }
    await close();
    const worked = [...answers].filter(([, effects]) => own(effects).length).map(([key]) => key);
    if (worked.length) return { verdict: "work", worked, missing: expected.filter(k => !worked.includes(k)) };

    const clicked = (await effectsOf(el => el.click({ timeout: 2_000, noWaitAfter: true }), async el => {
      await el.hover({ timeout: 2_000 });
      // Pressing and letting go elsewhere is no click: what that alone leaves behind, such as a "pressed" class, is not what a click does.
      await page().mouse.down(); await page().mouse.move(0, 0); await page().mouse.up();
    })).filter(e => !quiet.click.has(e.key));
    // The page does this for the key wherever focus is, but it is also what the control is for.
    if (clicked.some(c => [...answers.values()].some(effects => effects.some(e => e.key === c.key)))) return { verdict: "work" };
    return clicked.length ? { verdict: "fail", evidence: clicked } : { verdict: "unknown" };
  } finally { await close(); }
}

const list = (targets: PressTarget[]) => [...targets].sort((a, b) => a.index - b.index).slice(0, 5).map(t => `${t.index} (${t.label})`).join(", ") + (targets.length > 5 ? ` and ${targets.length - 5} more` : "");

/** Fills `result` as it goes, so that a run cut short still has what was found until then. */
export async function pressKeys(all: PressTarget[], options: PressOptions, result: Pressed): Promise<void> {
  const { verdicts, undecided, issues, notes } = result;
  const most = options.guarded ? MAX_GUARDED_CONTROLS : MAX_CONTROLS;
  const targets = all.filter(t => Object.hasOwn(KEYS, t.role ?? "")).slice(0, most);
  if (!targets.length) return void notes.push("Tab reached no custom control for which to try Enter and Space.");
  const left = all.filter(t => Object.hasOwn(KEYS, t.role ?? "")).slice(most);
  // Until shown otherwise.
  for (const t of [...targets, ...left]) verdicts.set(t, "unknown");
  const skipped = new Map<string, PressTarget[]>();
  const skip = (why: string, ...some: PressTarget[]) => skipped.set(why, [...(skipped.get(why) ?? []), ...some]);
  if (left.length) skip(`only the first ${most} are tried`, ...left);
  const reason = (e: unknown) => (e instanceof Skip ? e.message : `the page could not be used again (${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200)})`);
  try {
    const began = Date.now(), quiet = await watchQuietly(options);
    let slowest = Date.now() - began - QUIET_MS;
    const waiting = [...targets];
    const work = async () => { for (let target; (target = waiting.shift());) {
      if (Date.now() + slowest > options.deadline) { skip("time ran out", target, ...waiting.splice(0)); break; }
      const started = Date.now();
      try {
        const { verdict, evidence = [], missing = [], worked = [] } = await tryControl(target, options, quiet);
        verdicts.set(target, verdict);
        if (verdict === "unknown") undecided.add(target);
        if (missing.length) notes.push(`Tab stop ${target.index} (${target.label}) reacts to ${worked[0]} but not to ${missing[0]}. The ARIA Authoring Practices expect ${missing[0]} to work for role="${target.role}".`);
        if (verdict === "fail") issues.push({ target, issue: {
          rule: "keyboard-inoperable", severity: "serious", wcag: "2.1.1 Keyboard", selector: target.selector, verified: true,
          message: `Tab stop ${target.index} (${target.label}) works with a mouse only. Pressing Enter and Space did nothing, while after a click ${evidence.slice(0, 2).map(e => e.what).join(" and ")}. This was tried in copies of the page where nothing that pressing did could be sent.`,
          fix: 'Use a <button type="button"> (or <a href> for navigation), which works with the keyboard by itself. If the element cannot change, handle keydown for Enter, and for Space unless it is a link.',
          html: target.html, ...(target.name ? { name: target.name } : {}), ...(target.component ? { component: target.component } : {}) } });
      } catch (e) { skip(reason(e), target); }
      slowest = Math.max(slowest, Date.now() - started);
    } };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    issues.sort((a, b) => a.target.index - b.target.index);
  } catch (e) { skip(reason(e), ...targets); }
  const tried = targets.length + left.length - [...skipped.values()].flat().length;
  if (tried) notes.unshift(`Enter, Space and, where neither worked, a click were tried on ${tried} custom control(s) that Tab reached, in copies of the page cut off from the network. Loading each copy repeats the page's own requests.`);
  if (undecided.size) notes.push(`Neither Enter, Space nor a click had an effect that could be seen at Tab stop ${list([...undecided])}, so whether the keys work there is not known. Try them by hand.`);
  for (const [why, some] of skipped) notes.push(`Enter and Space were not settled for Tab stop ${list(some)}: ${why}.`);
}
