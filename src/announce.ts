/** Records what a real screen reader says at each tab stop. The screen reader is driven by Guidepup, which is optional and never
 *  loaded by anything else here. It takes over this computer's screen reader and window focus, so it only ever runs from the
 *  command line, on request, and must never become an MCP tool. */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import * as os from "node:os";
import { promisify } from "node:util";
import { openSpokenBrowser, type SpokenBrowser, type TabbedPage } from "./browser.js";
import { VERSION } from "./engine.js";
import { exposedText } from "./exposed.js";
import { describeSetup, inline, tableCode } from "./report.js";
import type { PageSetup, TabStop } from "./types.js";

/** Each stop takes a few seconds, because speech has to end before the next key press. */
const MAX_STOPS = 100;
/** One element can hold several tab stops of its own that cannot be told apart, such as the parts of a date field. */
const MAX_REPEATS = 40;
const LISTEN = 1500;

export interface ScreenReader {
  name: string; version: string;
  /** Set for a screen reader that can only be asked for the last thing it said, so that an old phrase may be returned again. */
  repeats?: boolean;
  start(): Promise<void>;
  /** Also brings back the screen reader that was running before. */
  stop(): Promise<void>;
  /** Does something and returns what was said meanwhile, up to the first pause. */
  hear(action: () => Promise<unknown>): Promise<string>;
}

export interface SpokenStop extends Pick<TabStop, "index" | "selector" | "tag" | "role" | "exposed"> {
  /** The accessible name. Null when the browser's accessibility tree could not be read here. */
  name: string | null;
  /** What was said, with the contents of fields taken out. Null when it was heard but may hold some that cannot be recognised. */
  spoken: string | null;
  /** silent: nothing was said. name-missing: something was, but not a single word of the control's name. */
  problem?: "silent" | "name-missing";
}
export interface AnnounceReport {
  tool: "tabstop"; version: string; target: string; timestamp: string;
  environment: { screenReader: string; screenReaderVersion: string; os: string; browser: string };
  stops: SpokenStop[]; problems: number;
  /** False when the walk gave up before the end of the page. */
  complete: boolean;
  setup?: PageSetup; notes: string[];
}

// ---------------------------------------------------------------- what was said

const squash = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const words = (s: string) => s.normalize("NFKD").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w);

const phrases = (speech: string) => speech.split(/(?<=[.,;:!?])\s+/);
/** Orca says when it changes modes, which is not about the control. */
const saysNothing = (speech: string) => phrases(speech).every(p => ["", "browsemode", "focusmode"].includes(squash(p)));

/** Whether a name was heard. Screen readers shorten names and say symbols and numbers in their own way, so one word is enough.
 *  Null for a name without letters, which cannot be judged. */
export function heardName(name: string, speech: string): boolean | null {
  const known = words(name).filter(w => /\p{L}/u.test(w)), said = new Set(words(speech));
  if (!known.length) return null;
  return known.some(w => said.has(w)) || squash(speech).includes(squash(name));
}

/** Takes the contents of fields out of what was said, a phrase at a time. */
export function withoutTyped(speech: string, typed: string[], name: string): string {
  const named = new Set(words(name)), secret = new Set(typed.flatMap(words).filter(w => !named.has(w))), whole = typed.map(squash).filter(t => t);
  const isTyped = (phrase: string) => {
    const said = squash(phrase);
    // A password is spoken as bullets, which still tell how long it is.
    return !!said && !squash(name).includes(said) && ((typed.length > 0 && phrase.includes("•")) || words(phrase).some(w => secret.has(w)) || whole.some(t => t.includes(said) || said.includes(t)));
  };
  // VoiceOver runs the name and the contents into one phrase. All of it goes, and the name, which the page gave, is put back.
  const cut = (phrase: string) => (name && squash(phrase).includes(squash(name)) ? `${name} [field contents]` : "[field contents]");
  return phrases(speech).map(p => (isTyped(p) ? cut(p) : p)).filter((p, i, all) => !p.endsWith("[field contents]") || all[i - 1] !== p).join(" ");
}

// ---------------------------------------------------------------- the walk

const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

async function quiet(reader: ScreenReader) {
  for (let i = 0, last = ""; i < 8; i++) {
    const said = await reader.hear(() => wait(LISTEN));
    if (!said || (reader.repeats && said === last)) return;
    last = said;
  }
}

/** New windows do not always come to the front, and a screen reader only reads the one that is. Best effort: the sound check tells. */
async function raise({ page, pid }: SpokenBrowser) {
  await page.bringToFront();
  const run = (file: string, ...args: string[]) => promisify(execFile)(file, args, { timeout: 15_000 }).catch(() => {});
  if (pid && process.platform === "darwin") await run("osascript", "-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`);
  if (pid && process.platform === "win32") await run("powershell", "-NoProfile", "-Command", `(New-Object -ComObject WScript.Shell).AppActivate(${pid})`);
}

const CHECK = "Sound check";
/** Makes sure the screen reader reads this browser before anything is said about the page. Otherwise a window that stayed in the
 *  background would look like a page that says nothing. */
async function soundCheck(reader: ScreenReader, browser: SpokenBrowser) {
  let heard = "";
  for (let i = 0; i < 4; i++) {
    await raise(browser);
    await browser.page.goto("about:blank");
    await browser.page.setContent(`<!doctype html><html lang="en"><title>tabstop</title><p>tabstop is checking that the screen reader can be heard.</p><button>${CHECK}</button></html>`);
    await browser.page.locator("p").click(); // gives the page, and not the address bar, the window's focus
    await quiet(reader);
    heard = await reader.hear(() => browser.page.keyboard.press("Tab"));
    if (heardName(CHECK, heard)) return;
  }
  throw new Error(`${reader.name} started, but did not read a test page in the browser window, so nothing can be said about yours. ` +
    `Make sure that the screen is unlocked and that no other window keeps the focus.${heard ? ` It said: "${heard.slice(0, 200)}".` : " It said nothing."}`);
}

async function listenToPage(reader: ScreenReader, page: TabbedPage, notes: string[], stopped: () => boolean): Promise<{ stops: SpokenStop[]; complete: boolean }> {
  const stops: SpokenStop[] = [];
  let last = "", repeats = 0;
  while (!stopped()) {
    let speech = await reader.hear(() => page.tab());
    const focus = await page.focused();
    if (!focus) return { stops, complete: true }; // on to the browser's own controls
    if (focus.seen) {
      if (focus.opaque && ++repeats <= MAX_REPEATS) continue;
      if (!focus.opaque) notes.push(`Tab went back to ${focus.selector} without leaving the page, as in an open dialog or a focus trap, so nothing else can be reached with it. tabstop audit says which of the two it is.`);
      else notes.push(`Focus stayed inside ${focus.selector}, so later controls were not reached.`);
      return { stops, complete: !focus.opaque };
    }
    if (stops.length >= MAX_STOPS) { notes.push(`Only the first ${MAX_STOPS} tab stops were listened to.`); return { stops, complete: false }; }
    repeats = 0;
    const named = () => heardName(focus.name ?? "", speech);
    // The last phrase over again can be silence, or the next control being announced in the same words, as unnamed buttons are.
    const again = () => !!reader.repeats && !!speech && speech === last && named() !== true;
    const silent = () => named() !== true && (saysNothing(speech) || (again() && named() === false));
    const missing = () => !silent() && named() === false;
    // A busy computer can be late to speak. Listen once more before calling anything a problem.
    if (silent() || missing()) {
      const more = await reader.hear(() => wait(LISTEN));
      if (more && more !== speech) speech = [speech, more].filter(s => s).join(" ");
    }
    const nothing = silent(), problem = nothing ? "silent" : missing() ? "name-missing" : undefined;
    if (!nothing && again()) notes.push(`At stop ${stops.length + 1} the screen reader gave the same words as at the stop before. It said them again or said nothing: ${reader.name} does not tell which.`);
    last = speech;
    const { selector, tag, role, name, exposed } = focus;
    stops.push({ index: stops.length + 1, selector, tag, role, name, ...(exposed ? { exposed } : {}), spoken: nothing ? "" : focus.typed && withoutTyped(speech, focus.typed, name ?? ""), ...(problem ? { problem } : {}) });
  }
  return { stops, complete: false };
}

class Interrupted extends Error {}

export interface AnnounceOptions extends PageSetup {
  /** What the report calls the page. */
  target?: string;
  /** For tests: a browser without a window, which no real screen reader can read. */
  headless?: boolean;
}

/** Starts the screen reader, listens, and always stops it again: after an error and on Ctrl+C too. */
export async function announce(reader: ScreenReader, url: string, { target = url, headless = false, ...setup }: AnnounceOptions = {}): Promise<AnnounceReport> {
  const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  let stopped = false, interrupt = () => {};
  const interrupted = new Promise<never>((_, reject) => { interrupt = () => {
    if (stopped) console.error(`tabstop: still turning ${reader.name} off, so that this computer is left as it was. Please wait.`);
    stopped = true; reject(new Interrupted("Stopped before the end.")); }; });
  interrupted.catch(() => {});
  for (const s of SIGNALS) process.on(s, interrupt); // not once: a second Ctrl+C would end the process with the screen reader still on
  let running = false, opening: Promise<SpokenBrowser> | undefined;
  const notes: string[] = [];
  try {
    await reader.start(); // cleans up after itself when it fails
    running = true;
    const work = async () => {
      if (stopped) throw new Interrupted("Stopped before the end.");
      const browser = await (opening = openSpokenBrowser(setup, headless));
      await soundCheck(reader, browser);
      const page = await browser.open(url, setup);
      await quiet(reader);
      if (page.startsMidPage) notes.push("The page starts with focus (or a #fragment target) part-way through, so the stops are listed from there.");
      const environment = { screenReader: reader.name, screenReaderVersion: reader.version, os: await describeOs(), browser: page.browser };
      return { environment, ...await listenToPage(reader, page, notes, () => stopped) };
    };
    const working = work();
    working.catch(() => {}); // it may fail after an interruption, when nobody waits for it any more
    const { environment, stops, complete } = await Promise.race([working, interrupted]);
    const unread = stops.filter(s => s.name === null).length;
    if (unread) notes.push(`At ${unread} stop(s) the browser's accessibility tree could not be read, so the name was not compared with the speech.`);
    return { tool: "tabstop", version: VERSION, target, timestamp: new Date().toISOString(), environment, stops, problems: stops.filter(s => s.problem).length, complete,
      ...(setup.viewport || setup.waitFor || setup.click?.length ? { setup } : {}), notes };
  } catch (e) {
    throw stopped ? new Interrupted("Stopped before the end.") : e; // whatever failed did so because everything was being shut down
  } finally {
    // The screen reader first: if the rest goes wrong, the person must not be left with it talking, or without their own.
    try { if (running) await reader.stop(); }
    catch (e) { console.error(`tabstop: ${reader.name} may still be running, because stopping it failed: ${(e as Error).message}\nTurn it off by hand: ${HOW_TO_STOP[process.platform] ?? "see its manual"}.`); }
    await opening?.then(b => b.close(), () => {});
    for (const s of SIGNALS) process.off(s, interrupt);
  }
}

const HOW_TO_STOP: Partial<Record<NodeJS.Platform, string>> = { win32: "press Insert+Q", darwin: "press Command+F5", linux: "press Super+Alt+S, or run `pkill orca`" };
export const wasInterrupted = (e: unknown) => e instanceof Interrupted;

async function describeOs(): Promise<string> {
  if (process.platform === "darwin") return `macOS ${(await promisify(execFile)("sw_vers", ["-productVersion"]).catch(() => ({ stdout: os.release() }))).stdout.trim()}`;
  if (process.platform === "win32") return `${os.version()} (${os.release()})`;
  const release = await readFile("/etc/os-release", "utf8").catch(() => "");
  return /^PRETTY_NAME="?([^"\n]+)/m.exec(release)?.[1] ?? `${os.type()} ${os.release()}`;
}

// ---------------------------------------------------------------- Guidepup

/** The part of Guidepup used here. It is not a dependency, so its own types are not there to import. */
interface Guidepup {
  name: string; version: string;
  start(options: object): Promise<void>; stop(): Promise<void>;
  capture(action: () => Promise<unknown>, options: object): Promise<{ spokenPhrase: string }>;
}
const INSTALL = "npm install @guidepup/guidepup@0.41";

/** An error's message and those of what caused it. Guidepup says only in the last one what is missing. */
function reasons(e: unknown): string[] {
  return e instanceof Error ? [...new Set([e.message.trim(), ...reasons(e.cause)])] : [];
}

/** The screen reader of this computer: NVDA on Windows, VoiceOver on macOS, Orca on Linux. */
export async function loadScreenReader(): Promise<ScreenReader> {
  const name: string = "@guidepup/guidepup"; // typed as any string, so that compiling does not need it installed
  // Earlier versions do not bring back the Orca that was running before.
  const version: string | undefined = await import(`${name}/package.json`, { with: { type: "json" } }).then(m => m.default.version, () => undefined);
  if (!version) throw new Error(`tabstop announce drives a real screen reader through Guidepup, which is not installed. It needs Node 24 or later. Install it next to tabstop:\n  ${INSTALL}\n` +
    "Then prepare this computer as https://www.guidepup.dev/docs/guides/automated-environment-setup says. Read it first: it changes system settings so that programs can control the screen reader.");
  if (/^0\.([0-9]|[1-3]\d|40)\./.test(version)) throw new Error(`tabstop announce needs Guidepup 0.41 or later, and ${version} is installed. Run ${INSTALL} (with Node 24 or later).`);
  if (process.platform === "linux" && !(process.env.DISPLAY && process.env.DBUS_SESSION_BUS_ADDRESS))
    throw new Error("Orca and the browser have to share a desktop session, and there is none here (DISPLAY or DBUS_SESSION_BUS_ADDRESS is not set). Run this from a desktop, or under dbus-run-session and xvfb-run.");
  const module = await import(name);
  const reader: Guidepup = module.screenReader ?? module.default.screenReader;
  return {
    name: reader.name, version: process.platform === "darwin" ? "the one built into this macOS" : reader.version.replace(/^[^-]*-/, ""), repeats: process.platform === "darwin",
    start: () => {
      const start = () => reader.start({ capture: true, captureOptions: { initialTimeout: 3000 } });
      // The first start after a boot can take longer than Guidepup waits.
      return start().catch(start).catch(e => { throw new Error(reasons(e).join("\n")); });
    },
    stop: () => reader.stop(),
    hear: async action => (await reader.capture(action, { capture: true })).spokenPhrase.replace(/\s+/g, " ").trim(),
  };
}

// ---------------------------------------------------------------- the report

const PROBLEMS = { silent: "**nothing was said**", "name-missing": "**the name was not said**" };

export function toAnnounceMarkdown(r: AnnounceReport): string {
  const e = r.environment;
  return [`# tabstop announce — ${inline(r.target)}`, "",
    `${r.problems ? `**${r.problems} of ${r.stops.length} tab stops have a problem**` : `No problems at ${r.stops.length} tab stop(s)`} · ${r.timestamp}`, "",
    `Heard from ${inline(e.screenReader)} (${inline(e.screenReaderVersion)}) with ${inline(e.browser)} on ${inline(e.os)}, using Guidepup's settings for the screen reader. ` +
    "Another screen reader, version, browser or setting says things differently, so read the speech as an example and not as the wording everyone hears.", "",
    ...(r.setup ? [`Checked ${describeSetup(r.setup)}.`, ""] : []),
    ...(r.complete ? [] : ["**Incomplete:** the end of the page was not reached.", ""]),
    ...(r.stops.length ? ["| # | Element | The browser exposes | The screen reader said | Problem |", "|---|---|---|---|---|",
      ...r.stops.map(s => `| ${s.index} | ${tableCode(s.selector)} | ${inline([s.name === null ? "(could not be read)" : s.name ? `"${s.name}"` : "(no name)", s.role ?? `<${s.tag}>`, s.exposed ? exposedText(s.exposed) : ""].filter(x => x).join(", "))} | ` +
        `${s.spoken === null ? "_left out, because it may repeat what is in a field_" : inline(s.spoken) || "—"} | ${s.problem ? PROBLEMS[s.problem] : "—"} |`), ""] : ["Tab reached no control.", ""]),
    ...(r.notes.length ? ["**Limits of this run:**", "", ...r.notes.map(n => `- ${inline(n)}`), ""] : []),
    "_Only silence and missing names are flagged. This does not replace testing by people who use a screen reader._"].join("\n");
}
