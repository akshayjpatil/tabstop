/** Finds the React component behind an element, and where in the source it was written.
 *  Everything read here belongs to the audited page and is treated as data: it may be missing, huge or made up. */
import { SourceMap } from "node:module";
import type { CDPSession, Page } from "playwright-core";
import type { SourceComponent } from "./types.js";

type Position = [url: string, line: number, column: number];
/** One place where JSX was written: React 18 and older name it, React 19 keeps the call stack instead. */
interface Written { source?: { file: string; line: number; column?: number }; frames?: Position[] }
interface RawComponent {
  /** Null when only a shortened name is known, as in a production build. */
  name: string | null;
  path: string[];
  /** Development builds only. Where the element itself was written, then the component that contains it, and so on outward. */
  written: Written[];
}

/** Runs in the page, sent there as source, so it must stay self-contained. Null for an element React did not render. */
export function readComponent(el: Element): RawComponent | null {
  const LEVELS = 10, FRAMES = 4;
  /** Reads plain data only, so that no getter of the page runs. */
  const get = (o: any, key: string): any => (o && (typeof o === "object" || typeof o === "function") ? Object.getOwnPropertyDescriptor(o, key)?.value : undefined);
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 500) : "");
  const num = (v: unknown) => (typeof v === "number" ? v : 0);
  type Name = { text: string; chosen: boolean };
  /** Null when `type` is not a component: an HTML element, a fragment, a context. */
  const nameOf = (type: any, depth = 0): Name | null => {
    if (typeof type === "function") { const own = str(get(type, "displayName")); return { text: own || str(get(type, "name")), chosen: !!own }; }
    const inner = get(type, "render") ?? get(type, "type"); // forwardRef, memo
    if (!inner || depth > 3) return null;
    // The one exception: development builds of React keep the displayName of these two behind a getter.
    const chosen = typeof get(type, "$$typeof") === "symbol" ? str(type.displayName) : "";
    return chosen ? { text: chosen, chosen: true } : nameOf(inner, depth + 1);
  };
  const componentName = (node: any): Name | null => {
    if (typeof get(node, "tag") !== "number") { const name = str(get(node, "name")); return name ? { text: name, chosen: true } : null; } // a server component
    return nameOf(get(node, "elementType")) ?? nameOf(get(node, "type"));
  };
  const framesOf = (error: any): Position[] | undefined => {
    const own = error && Object.getOwnPropertyDescriptor(error, "stack");
    // V8 offers the stack through a getter of its own. One the page made is left alone.
    const stack = own?.get ? (/\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(own.get)) ? own.get.call(error) : "") : own?.value;
    if (typeof stack !== "string") return undefined;
    const frames: Position[] = [];
    for (const line of stack.slice(0, 20_000).split("\n")) {
      // Below this, React calls the component. UnknownOwner stands in once React has stopped recording.
      if (/react[-_]stack[-_]bottom[-_]frame/.test(line)) break;
      if (/\bUnknownOwner\b/.test(line)) return [];
      const at = /^\s*at (?:.*\()?([a-z][\w+.-]*:.*):(\d+):(\d+)\)?$/i.exec(line);
      if (!at || /^\s*at (?:\S*\.)?(jsx|jsxs|jsxDEV|createElement|cloneElement) \(/.test(line)) continue;
      if (at[1].length <= 1000 && frames.push([at[1], Number(at[2]), Number(at[3])]) === FRAMES) break;
    }
    return frames;
  };
  const writtenAt = (node: any): Written => {
    const source = get(node, "_debugSource"), file = str(get(source, "fileName"));
    if (file) return { source: { file, line: num(get(source, "lineNumber")), column: num(get(source, "columnNumber")) } };
    const frames = framesOf(get(node, "_debugStack") ?? get(node, "debugStack"));
    return frames ? { frames } : {};
  };

  try {
    const key = Object.keys(el).find(k => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    const fiber = key && get(el, key);
    if (!fiber || typeof fiber !== "object") return null;
    // Only development builds say who wrote an element. Otherwise the components around it have to do.
    const isDev = !!Object.getOwnPropertyDescriptor(fiber, "_debugOwner");
    const owners: Name[] = [], written: Written[] = isDev ? [writtenAt(fiber)] : [];
    for (let node = fiber, n = 0; isDev && n < LEVELS; n++) {
      node = get(node, "_debugOwner") ?? get(node, "owner");
      const name = node && componentName(node);
      if (!name) break;
      owners.push(name);
      if (written.length < LEVELS) written.push(writtenAt(node));
    }
    for (let node = get(fiber, "return"), n = 0; !owners.length && node && n < 2000; node = get(node, "return"), n++) {
      const name = componentName(node);
      if (!name) continue;
      owners.push(name);
      for (let up = get(node, "return"), m = 0; up && m < 2000 && owners.length < LEVELS; up = get(up, "return"), m++) {
        const outer = componentName(up);
        if (outer) owners.push(outer);
      }
    }
    if (!owners.length) return null;
    // A minifier's names say nothing, and one that looks like a word would mislead. A displayName was chosen by a person.
    const usable = ({ text, chosen }: Name) => (isDev ? text || "Anonymous" : text.length > (chosen ? 2 : 3) && (chosen || /^[A-Z]/.test(text)) ? text : null);
    return { name: usable(owners[0]), path: owners.slice(1).map(usable).filter(name => name !== null), written };
  } catch { return null; }
}

/** Runs in the page, so the request takes the route, and meets the network guard, of any other request the page makes. */
async function fetchText([url, maxBytes, timeoutMs]: [string, number, number]): Promise<string | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let text = "", size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    if ((size += value.length) > maxBytes) { await reader.cancel(); return null; }
    text += decoder.decode(value, { stream: true });
  }
}

const MAX_MAP_BYTES = 16 * 1024 * 1024;
/** Decoding takes some 50 times the memory of this part of a map, and the hosted server's audits have 512 MB. */
const MAX_MAPPINGS = 4 * 1024 * 1024;
const MAX_MAPS = 100;
const MAX_SCRIPTS = 5000;
const MAX_HELD_BYTES = 64 * 1024 * 1024;
const MAP_TIMEOUT = 5_000;

const LIBRARY = /(^|[\\/])node_modules[\\/]|\/\.vite\/deps\/|\/@react-refresh\b|^webpack\/|^\(webpack\)/;
// Control characters, and those that hide or reorder text.
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, " ").trim().slice(0, max) : "");
const wholeNumber = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** The path of a source file, as a developer would write it: without the bundler's prefix or the dev server's origin. */
function sourcePath(source: string, root: unknown, base: string): string {
  let path = typeof root === "string" && root && !/^([a-z][\w+.-]*:|\/)/i.test(source) ? `${root.replace(/\/$/, "")}/${source}` : source;
  const bundler = /^(?:webpack|webpack-internal|turbopack):\/\/[^/]*\/(.*)$/i.exec(path);
  if (bundler) path = bundler[1].replace(/\?\w*$/, "").replace(/^\([^)]*\)\//, "").replace(/^\[project\]\//, "");
  else if (!/^\//.test(path) && /^https?:/i.test(base) || /^(https?|file):/i.test(path)) {
    try {
      const url = new URL(path, base);
      path = decodeURIComponent(url.pathname);
      // Vite serves files from outside the project under /@fs with their full path.
      if (path.startsWith("/@fs/")) path = path.slice(4); else if (url.protocol !== "file:") path = path.slice(1);
    } catch { /* then as it is */ }
  }
  return path.replace(/^(\.{1,2}\/)+/, "");
}

interface Script { url: string; map: string; startLine: number; startColumn: number; endLine: number }
type Place = NonNullable<SourceComponent["source"]> | "library" | null;

/** Collects components while a page is audited, then finds their source files in one go. */
export class ComponentTracer {
  /** An element with a finding was rendered by a build of React without component names. */
  lacksNames = false;
  private known = new Map<string, SourceComponent | null>();
  private pending = new Map<SourceComponent, { names: string[]; written: Written[] }>();

  /** What readComponent returned, ready to spread into an issue. Elements written in the same place share one object, whose source follows in resolve(). */
  note(raw: RawComponent | null | undefined, hasFinding = true): { component?: SourceComponent } {
    if (!raw || typeof raw !== "object") return {};
    const key = JSON.stringify(raw);
    let component = this.known.get(key);
    if (component === undefined) {
      const names = [raw.name, ...(Array.isArray(raw.path) ? raw.path : [])].slice(0, 10).map(n => clean(n, 80));
      component = names[0] ? named(names) : null;
      this.known.set(key, component);
      if (component && Array.isArray(raw.written)) this.pending.set(component, { names, written: raw.written.slice(0, 10) });
    }
    this.lacksNames ||= hasFinding && !component;
    return component ? { component } : {};
  }

  /** Adds source locations to the components noted so far. Whatever cannot be found is left out. */
  async resolve(page: Page, cdp: CDPSession): Promise<void> {
    let scripts: Map<string, Script[]> | undefined, maps = 0;
    const places = new Map<string, Place>();
    /** Reads one script's map for all the positions wanted in it, and keeps only the answers. */
    const locate = async (positions: Position[]) => {
      const byScript = new Map<Script, Position[]>();
      for (const at of positions) {
        if (places.has(at.join())) continue;
        places.set(at.join(), LIBRARY.test(at[0]) ? "library" : null);
        if (LIBRARY.test(at[0])) continue;
        scripts ??= await loadedScripts(cdp);
        // Code reloaded while editing has the same address; the last one is in use.
        const script = scripts.get(at[0])?.filter(s => at[1] - 1 >= s.startLine && at[1] - 1 <= s.endLine).pop();
        if (script?.map) byScript.set(script, [...(byScript.get(script) ?? []), at]);
      }
      for (const [script, wanted] of byScript) {
        if (++maps > MAX_MAPS) return;
        const find = await readMap(page, script).catch(() => null);
        for (const at of find ? wanted : []) places.set(at.join(), find!(at));
      }
    };
    for (let level = 0; this.pending.size; level++) {
      await locate([...this.pending.values()].flatMap(({ written }) => written[level]?.frames ?? []));
      for (const [component, { names, written }] of this.pending) {
        const at = written[level];
        // An element that a library wrote is traced to where the app uses that library. An unknown place ends the search,
        // because the next one outward would pass for the answer.
        const found = at?.source ? given(at.source) : at?.frames ? at.frames.map(f => places.get(f.join()) ?? null).find(p => p !== "library") : at && "library";
        if (found === "library" || (found === undefined && at?.frames?.length)) continue;
        // What the app wrote there is the library's outermost component, not the inner one that made the element.
        if (found && level > 1) { delete component.path; Object.assign(component, named(names.slice(level - 1))); }
        if (found) component.source = found;
        this.pending.delete(component);
      }
    }
  }
}

function named([name, ...outer]: string[]): SourceComponent {
  const path = outer.filter(Boolean).slice(0, 4);
  return { name, ...(path.length ? { path } : {}) };
}

function given({ file, line, column }: NonNullable<Written["source"]>): Place {
  const path = clean(file, 300);
  if (LIBRARY.test(path)) return "library";
  return path && wholeNumber(line) ? { file: path, line, ...(wholeNumber(column) ? { column } : {}) } : null;
}

/** Every script of the page and its same-process frames with its source map address, also those made with eval. */
async function loadedScripts(cdp: CDPSession): Promise<Map<string, Script[]>> {
  const scripts = new Map<string, Script[]>();
  let count = 0, held = 0;
  const add = (s: { url: string; sourceMapURL?: string; startLine: number; startColumn: number; endLine: number; hasSourceURL?: boolean }) => {
    const { url, startLine, startColumn, endLine } = s;
    if (!url || ++count > MAX_SCRIPTS) return;
    // A page can make any number of scripts, each with a long inline map: all of them are held here.
    let address = s.sourceMapURL ?? "";
    if (address.length > MAX_MAP_BYTES * 1.4 || held + address.length > MAX_HELD_BYTES) address = "";
    held += address.length;
    scripts.set(url, [...(scripts.get(url) ?? []), { url, map: address, ...(s.hasSourceURL ? { startLine: 0, startColumn: 0, endLine: endLine - startLine } : { startLine, startColumn, endLine }) }]);
  };
  cdp.on("Debugger.scriptParsed", add);
  try {
    await cdp.send("Debugger.enable");
    // A page's own `debugger` statement must not stop it.
    await cdp.send("Debugger.setSkipAllPauses", { skip: true });
  } finally {
    cdp.off("Debugger.scriptParsed", add);
    await cdp.send("Debugger.disable").catch(() => {});
  }
  return scripts;
}

async function readMap(page: Page, script: Script): Promise<((at: Position) => Place) | null> {
  let text: unknown, base = script.url;
  const inline = /^data:[^,]*?(;base64)?,/i.exec(script.map.slice(0, 200));
  if (inline) {
    if (script.map.length > MAX_MAP_BYTES * 1.4) return null;
    const data = script.map.slice(inline[0].length);
    text = inline[1] ? Buffer.from(data, "base64").toString("utf8") : decodeURIComponent(data);
  } else {
    base = new URL(script.map, script.url).href;
    if (!/^https?:/i.test(base)) return null;
    text = await page.evaluate(fetchText, [base, MAX_MAP_BYTES, MAP_TIMEOUT] as [string, number, number]);
  }
  if (typeof text !== "string" || text.length > MAX_MAP_BYTES) return null;
  const json = JSON.parse(text.replace(/^\)\]\}'[^\n]*\n/, "")), parts: any[] = json.sections ? json.sections.map((s: any) => s.map) : [json];
  if (parts.some(p => typeof p.mappings !== "string") || parts.reduce((n, p) => n + p.mappings.length, 0) > MAX_MAPPINGS) return null;
  for (const p of parts) delete p.sourcesContent;
  const map = new SourceMap(json);
  return ([, line, column]) => {
    const generated = line - 1 - script.startLine;
    const entry = map.findEntry(generated, column - 1 - (generated ? 0 : script.startColumn));
    if (!("originalSource" in entry) || entry.generatedLine !== generated || typeof entry.originalSource !== "string") return null;
    return given({ file: sourcePath(entry.originalSource, json.sourceRoot, base), line: entry.originalLine + 1, column: entry.originalColumn + 1 });
  };
}
