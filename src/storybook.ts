/** Audits every story of a Storybook, from a running one or a `storybook build` directory. A story is a component, so the
 *  rules about whole pages are off, and findings are grouped across stories: one defect in a shared component is one cause.
 *  Story names, file paths and errors come from the audited site, and are escaped like any page text. */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { openBrowser, type BrowserSession } from "./browser.js";
import { causeGroups } from "./causes.js";
import { VERSION } from "./engine.js";
import { fetchPage } from "./net.js";
import { code, describeComponent, describeSetup, inline } from "./report.js";
import { checkDevice } from "./setup.js";
import { serve } from "./static.js";
import type { AuditReport, Cause, Issue, PageSetup } from "./types.js";

const RENDER_TIMEOUT = 20_000;
/** For one story: waiting for it to render, and auditing it. */
const STORY_TIMEOUT = 60_000;
const MAX_ENTRIES = 20_000;
export const MAX_CONCURRENCY = 4;

export interface Story { id: string; title: string; name: string; importPath?: string; componentPath?: string }
export interface StoryIndex {
  stories: Story[];
  /** Documentation pages, which are not audited. */
  docs: number;
  /** Ids of the stories tagged `!test`, which are not audited. */
  optedOut: string[];
}

/** index.json as Storybook 7 (v4) and later (v5) write it. */
export function parseIndex(json: unknown): StoryIndex {
  const { v, entries } = (json ?? {}) as { v?: unknown; entries?: unknown };
  if (typeof v !== "number" || !entries || typeof entries !== "object") throw new Error("index.json is not a Storybook story index. Storybook 7 or later is needed.");
  if (v < 4) throw new Error(`This Storybook's index is version ${v}, from a prerelease of Storybook 7 or older. Storybook 7 or later is needed.`);
  const all = Object.values(entries as Record<string, any>);
  if (all.length > MAX_ENTRIES) throw new Error(`index.json lists more than ${MAX_ENTRIES} entries.`);
  const index: StoryIndex = { stories: [], docs: 0, optedOut: [] };
  const text = (s: unknown) => (typeof s === "string" ? s.slice(0, 300) : undefined);
  for (const e of all) {
    if (e?.type === "docs") { index.docs++; continue; }
    if (e?.type !== "story" || !text(e.id)) continue;
    // Since index v5 every story has the "test" tag unless it was taken off with "!test". v4 has no such default.
    const tags: unknown[] = Array.isArray(e.tags) ? e.tags : [];
    if (tags.includes("!test") || (v >= 5 && !tags.includes("test"))) { index.optedOut.push(text(e.id)!); continue; }
    const importPath = text(e.importPath), componentPath = text(e.componentPath);
    index.stories.push({ id: text(e.id)!, title: text(e.title) ?? "", name: text(e.name) ?? text(e.id)!, ...(importPath ? { importPath } : {}), ...(componentPath ? { componentPath } : {}) });
  }
  return index;
}

const bare = (path: string) => path.replace(/^\.\//, "");

/** `*` is any run of characters and `?` any one. Never goes back further than the last `*`, so no pattern is slow. */
function globMatches(glob: string, text: string): boolean {
  let g = 0, t = 0, star = -1, from = 0;
  while (t < text.length) {
    if (glob[g] === "*") { star = g++; from = t; }
    else if (glob[g] === "?" || glob[g] === text[t]) { g++; t++; }
    else if (star >= 0) { g = star + 1; t = ++from; }
    else return false;
  }
  while (glob[g] === "*") g++;
  return g === glob.length;
}

/** `--include`: a /regular expression/ or a glob (* and ?), matched against a story's id, title, "title/name" and file paths. */
export function includeFilter(patterns: string[]): (story: Story) => boolean {
  const tests = patterns.map(pattern => {
    const regex = /^\/(.*)\/([a-z]*)$/s.exec(pattern);
    if (regex) {
      try { return new RegExp(regex[1], regex[2].replace(/[gy]/g, "")); }
      catch (e) { throw new Error(`--include ${pattern} is not a valid regular expression: ${(e as Error).message}`); }
    }
    const glob = bare(pattern).toLowerCase();
    return { test: (value: string) => globMatches(glob, value.toLowerCase()) };
  });
  return s => !tests.length || [s.id, s.title, `${s.title}/${s.name}`, s.importPath, s.componentPath]
    .some(value => value !== undefined && tests.some(t => t.test(bare(value))));
}

// ---------------------------------------------------------------- the Storybook

/** Where a Storybook is served, and its stories. */
async function openSite(source: string, allowPrivateNetwork: boolean): Promise<{ base: URL; index: StoryIndex; close(): void }> {
  const local = !/^https?:\/\//i.test(source);
  let server: Awaited<ReturnType<typeof serve>> | undefined;
  if (local) {
    if (!allowPrivateNetwork) throw new Error("Give the URL of a Storybook. Local directories are not accepted here.");
    if (!existsSync(source) || !statSync(source).isDirectory()) throw new Error(`${source} is not a directory. Give a \`storybook build\` output directory, or the http:// URL of a running Storybook.`);
    if (!existsSync(join(source, "index.json"))) throw new Error(existsSync(join(source, "stories.json"))
      ? `${source} was built by Storybook 6 or older (it has stories.json). Storybook 7 or later is needed.`
      : `${source} has no index.json, so it is not a \`storybook build\` output directory.`);
    server = await serve(source);
  }
  try {
    const base = new URL(server ? `${server.origin}/` : source);
    base.search = base.hash = "";
    // A Storybook may be served under a path. The last part of it names a file only if it has a dot.
    if (!base.pathname.endsWith("/")) base.pathname = /\.html?$|\.json$/i.test(base.pathname) ? base.pathname.replace(/[^/]*$/, "") : `${base.pathname}/`;
    const get = (file: string) => fetchPage(new URL(file, base).href, { allowPrivateNetwork, json: true });
    const { html: text, finalUrl } = await get("index.json").catch(async e => {
      if (await get("stories.json").then(() => true, () => false)) throw new Error(`${source} is Storybook 6 or older (it has stories.json only). Storybook 7 or later is needed.`);
      throw new Error(`Could not read the story index of ${source}: ${(e as Error).message}`);
    });
    let json: unknown;
    try { json = JSON.parse(text); } catch { throw new Error(`The index.json of ${source} is not valid JSON.`); }
    return { base: new URL("./", finalUrl), index: parseIndex(json), close: () => server?.close() };
  } catch (e) {
    server?.close();
    throw e;
  }
}

// ---------------------------------------------------------------- one story

/** Runs before the preview's own scripts and listens to what Storybook says about the story. */
function watchStory() {
  const state = { failed: null as string | null, finished: false, renderedAt: 0 };
  const say = (e: any) => String(e?.message ?? e?.title ?? e ?? "").slice(0, 2000);
  const fail = (reason: string) => { state.failed ??= reason; };
  let channel: any;
  Object.defineProperty(window, "__STORYBOOK_ADDONS_CHANNEL__", { configurable: true, get: () => channel, set(value) {
    channel = value;
    value?.on?.("storyThrewException", (e: any) => fail(say(e)));
    value?.on?.("storyErrored", (e: any) => fail(say(e)));
    value?.on?.("storyMissing", () => fail("Storybook found no story with this id."));
    value?.on?.("playFunctionThrewException", (e: any) => fail(`Its play function failed: ${say(e)}`));
    value?.on?.("unhandledErrorsWhilePlaying", (all: any[]) => fail(`Errors while its play function ran: ${say(all?.[0])}`));
    value?.on?.("storyRendered", () => { state.renderedAt = Date.now(); });
    value?.on?.("storyFinished", () => { state.finished = true; });
  } });
  /** Null while the story is still on its way. */
  (window as any).__tabstopStory = (): { error?: string; empty?: boolean } | null => {
    const body = document.body, shows = (mode: string) => !!body?.classList.contains(mode);
    // A play function failure is announced before the error display is up, and says more.
    if (state.failed) return { error: state.failed };
    if (shows("sb-show-errordisplay")) return { error: document.getElementById("error-message")?.textContent?.trim().slice(0, 2000) || "Storybook showed an error." };
    if (shows("sb-show-nopreview")) return { error: "Storybook had no preview for this story." };
    const phase = (window as any).__STORYBOOK_PREVIEW__?.currentRender?.phase;
    // Storybook before 8.5 has no "finished": then "rendered", which comes after the play function, has to do.
    const done = state.finished || (state.renderedAt ? Date.now() - state.renderedAt > 1000 && !["playing", "afterEach"].includes(phase)
      : !channel && shows("sb-show-main") && ["completed", "finished"].includes(phase));
    if (!done) return null;
    const shown = [...body.querySelectorAll("*")].some(el => !el.closest(".sb-wrapper,script,style,template,noscript,#storybook-docs,#storybook-highlights-root") && el.id !== "storybook-root" && el.checkVisibility());
    return { empty: !shown && !document.getElementById("storybook-root")?.textContent?.trim() };
  };
}

export type StoryStatus = "audited" | "incomplete" | "error" | "not-run";
export interface StoryResult extends Story {
  /** incomplete: audited only in part. error: it did not render, or could not be audited. not-run: the run's time was up. */
  status: StoryStatus;
  error?: string;
  /** The story rendered nothing that can be seen. */
  empty?: boolean;
  report?: AuditReport;
}

export const storyUrl = (base: URL, id: string) => `${new URL("iframe.html", base).href}?${new URLSearchParams({ id, viewMode: "story" })}`;

/** Why it failed, in one line and without terminal colours. */
const reason = (e: unknown) => String((e as Error)?.message ?? e).replace(/\u001b\[[\d;]*m/g, "").split("\n")[0].trim().slice(0, 500);

/** What Storybook's own wrappers around a story's render function are called in React. They mean nothing to a reader. */
const WRAPPERS = new Set(["hookified", "unboundStoryFn"]);

export function nameStoryComponents({ issues, tabOrder }: AuditReport): void {
  for (const { component } of [...issues, ...tabOrder]) {
    if (!component) continue;
    if (WRAPPERS.has(component.name)) component.name = "story render function";
    const path = component.path?.filter(name => !WRAPPERS.has(name));
    if (path?.length) component.path = path; else delete component.path;
  }
}

class Reloaded extends Error {}

export async function auditStory(session: BrowserSession, base: URL, story: Story, options: { setup?: PageSetup; allowPrivateNetwork?: boolean; renderTimeoutMs?: number; timeoutMs?: number } = {}): Promise<StoryResult> {
  const { setup = {}, allowPrivateNetwork, renderTimeoutMs = RENDER_TIMEOUT, timeoutMs = STORY_TIMEOUT } = options;
  const attempt = async (): Promise<StoryResult> => {
    let empty = false, moved = false, watching = false;
    const report = await session.audit(storyUrl(base, story.id), { ...setup, allowPrivateNetwork, component: true }, {
      runTimeoutMs: timeoutMs, init: `(${watchStory})();`,
      async ready(page: Page) {
        const handle = await page.waitForFunction(() => (window as any).__tabstopStory(), undefined, { timeout: Math.min(renderTimeoutMs, timeoutMs), polling: 100 })
          .catch(e => { throw /Timeout/.test(String(e)) ? new Error(`It did not finish rendering within ${Math.min(renderTimeoutMs, timeoutMs) / 1000} seconds.`) : e; });
        const state = await handle.jsonValue() as { error?: string; empty?: boolean };
        if (state.error !== undefined) throw new Error(state.error);
        empty = !!state.empty;
        // Storybook hands every key press on to its own UI. That listener would pass for the component's key handling,
        // and no control could then be reported as not working with keys.
        await page.evaluate(() => { if (window.onkeydown?.name === "bound onKeydown") window.onkeydown = null; });
        // A new document from here on is not the story that was waited for. Copies made to press keys are not watched.
        if (!watching) { watching = true; page.on("domcontentloaded", () => { moved = true; }); }
      },
    });
    if (moved) throw new Reloaded("The story reloaded or left the page while it was being checked.");
    nameStoryComponents(report);
    // A walk that gave up, or a run out of time, leaves controls unchecked.
    const partial = ["capped", "stopped", "lost"].includes(report.walkEnd!) || report.mouseOnlyChecked === false;
    return { ...story, status: partial ? "incomplete" : "audited", ...(empty ? { empty } : {}), report };
  };
  try {
    return await attempt().catch(e => {
      // A dev server reloads the page when it first meets a dependency. That is not the story's fault.
      if (e instanceof Reloaded || /Execution context was destroyed|because of a navigation/i.test(String(e))) return attempt();
      throw e;
    });
  } catch (e) { return { ...story, status: "error", error: reason(e) }; }
}

// ---------------------------------------------------------------- the whole Storybook

export interface StoryCause extends Cause {
  /** One finding of the cause, which stands for the others. */
  example: Issue;
  /** Ids of the stories it was found in; `origins` names them. */
  stories: string[];
  /** The stories' files and their components' files, as the index gives them. */
  files: string[];
}
export interface StorybookReport {
  tool: "tabstop"; version: string; target: string; timestamp: string;
  totals: { stories: number; clean: number; withFindings: number; incomplete: number; errors: number; notRun: number; findings: number; causes: number };
  skipped: { docs: number; optedOut: string[]; overLimit: number };
  causes: StoryCause[];
  stories: StoryResult[];
  setup?: PageSetup;
}

/** Groups the findings of all stories. Where React says nothing about an element, the markup around it is only the story's
 *  scaffolding, which differs from story to story: an element with classes is then told apart by itself, and a plain one
 *  only counts as the same among the stories of one component. */
export function storyCauses(results: StoryResult[]): StoryCause[] {
  const found = results.flatMap(story => (story.report?.issues ?? []).map(issue => {
    const { rule, severity, selector, html, component } = issue, origin = `${story.title}/${story.name}`;
    const classed = /^<[^>]*\sclass=["'](?!["'])/.test(html ?? "");
    return { rule, severity, html, origin, issue, story,
      selector: component || !classed ? selector : selector.split(/ > | >>> /).pop()!,
      component: component ?? (classed ? undefined : { name: story.componentPath ?? story.importPath ?? story.title }) };
  }));
  return causeGroups(found).map(({ cause, found }) => {
    const { component: _, selectors: __, ...rest } = cause, example = found[0].issue;
    return { ...rest, ...(example.component ? { component: example.component } : {}), example,
      selectors: [...new Set(found.map(f => f.issue.selector))].slice(0, 3), stories: [...new Set(found.map(f => f.story.id))],
      files: [...new Set(found.flatMap(f => [f.story.componentPath, f.story.importPath].flatMap(p => (p ? [bare(p)] : []))))] };
  });
}

export interface StorybookOptions {
  include?: string[];
  /** Audit at most this many stories, in the order of the index. */
  maxStories?: number;
  /** Stories audited at once. Default 1: focus is measured from what is on screen, which a busy machine delays. */
  concurrency?: number;
  setup?: PageSetup;
  /** false = refuse private addresses and local directories (hosted server). Default true. */
  allowPrivateNetwork?: boolean;
  /** Start no story after this long. */
  budgetMs?: number;
  renderTimeoutMs?: number;
  onStory?(result: StoryResult, done: number, total: number): void;
}

/** `source` is the URL of a running Storybook, or a `storybook build` output directory. */
export async function auditStorybook(source: string, options: StorybookOptions = {}): Promise<StorybookReport> {
  const { include = [], maxStories = Infinity, concurrency = 1, allowPrivateNetwork = true, budgetMs = Infinity, renderTimeoutMs, onStory } = options;
  const device = await checkDevice(options.setup?.device), setup: PageSetup = { ...options.setup, ...(device ? { device } : {}) };
  // A regular expression can take for ever on a story's title, which would hold a hosted server's worker.
  if (!allowPrivateNetwork && include.some(p => /^\/.*\/[a-z]*$/s.test(p))) throw new Error("Regular expressions are not accepted in include here. Use * and ?.");
  const wanted = includeFilter(include), deadline = Date.now() + budgetMs;
  const site = await openSite(source, allowPrivateNetwork);
  try {
    const matching = site.index.stories.filter(wanted), stories = matching.slice(0, maxStories);
    // A renamed component must not drop out of a check unnoticed.
    const unmatched = site.index.stories.length ? include.filter(p => !site.index.stories.some(includeFilter([p]))) : [];
    if (unmatched.length) throw new Error(`No story matches ${unmatched.join(", ")}.`);
    // Auditing nothing must not pass.
    if (!stories.length) throw new Error("This Storybook has no stories to audit.");
    const results: StoryResult[] = [];
    const session = await openBrowser(!allowPrivateNetwork);
    try {
      let next = 0, done = 0;
      await Promise.all(Array.from({ length: Math.min(concurrency, MAX_CONCURRENCY, stories.length) }, async () => {
        while (next < stories.length) {
          const at = next++, story = stories[at], left = deadline - Date.now();
          results[at] = left < 5_000 ? { ...story, status: "not-run", error: "Not audited: the time allowed for this run was used up." }
            : await auditStory(session, site.base, story, { setup, allowPrivateNetwork, renderTimeoutMs, timeoutMs: Math.min(STORY_TIMEOUT, left) });
          onStory?.(results[at], ++done, stories.length);
        }
      }));
    } finally { await session.close(); }

    const causes = storyCauses(results);
    const count = (test: (r: StoryResult) => boolean) => results.filter(test).length;
    return { tool: "tabstop", version: VERSION, target: source, timestamp: new Date().toISOString(),
      totals: { stories: results.length, clean: count(r => r.status === "audited" && !r.report!.issues.length), withFindings: count(r => !!r.report?.issues.length),
        incomplete: count(r => r.status === "incomplete"), errors: count(r => r.status === "error"), notRun: count(r => r.status === "not-run"),
        findings: results.reduce((n, r) => n + (r.report?.issues.length ?? 0), 0), causes: causes.length },
      skipped: { docs: site.index.docs, optedOut: site.index.optedOut, overLimit: matching.length - stories.length },
      causes, stories: results, ...(Object.keys(setup).length ? { setup } : {}) };
  } finally { site.close(); }
}

/** The same gate as for a page, over every story. Incomplete means some story was not checked in full, which is no pass either. */
export function storybookResult({ stories }: StorybookReport, minScore?: number): { failed: boolean; incomplete: boolean } {
  return {
    failed: stories.some(({ report }) => !!report && (minScore !== undefined ? report.score < minScore : report.issues.some(i => i.severity === "critical" || i.severity === "serious"))),
    incomplete: stories.some(s => s.status !== "audited"),
  };
}

const EXAMPLES = 5;
const STATUS: Record<StoryStatus, string> = { audited: "checked", incomplete: "**checked in part**", error: "**could not check**", "not-run": "**not run**" };

export function toStorybookMarkdown(r: StorybookReport): string {
  const t = r.totals, unchecked = t.errors + t.notRun;
  const nothing = r.stories.filter(s => s.empty).length;
  // What a story's audit could not measure is said here: without it the story would read as checked in full.
  const notes = new Map<string, string[]>();
  for (const s of r.stories) for (const note of s.report?.notes ?? []) {
    if (note.startsWith("Audited as a component") || note.startsWith("This is a component")) continue;
    notes.set(note, [...(notes.get(note) ?? []), `${s.title}/${s.name}`]);
  }
  const lines = [`# tabstop Storybook report — ${inline(r.target)}`, "",
    `**${t.stories} stories:** ${t.clean} with no findings, ${t.withFindings} with findings, ${unchecked} could not be checked${t.incomplete ? `, ${t.incomplete} checked only in part` : ""}. ` +
    `${t.findings} finding(s) from ${t.causes} likely cause(s).${nothing ? ` ${nothing} rendered nothing that can be seen.` : ""}`, "",
    `Not audited: ${r.skipped.docs} docs page(s), ${r.skipped.optedOut.length} story(ies) tagged \`!test\`${r.skipped.overLimit ? `, ${r.skipped.overLimit} over the limit on stories` : ""}.`,
    "Each story was checked in a browser as a component: page title, language, `<h1>` and `<main>` were not checked.", ""];
  if (r.setup) lines.push(`Every story was checked ${describeSetup(r.setup)}.`, "");
  if (unchecked || t.incomplete) lines.push("**This run is incomplete, so it is not a pass.**", "",
    ...r.stories.filter(s => s.status !== "audited").map(s => `- ${inline(`${s.title}/${s.name}`)}: ${s.error !== undefined ? inline(s.error) : "the check did not reach the end of the story, see its notes in the JSON report"}`), "");
  if (r.causes.length) lines.push("## Likely shared causes", "", "Worst first, then by how often. Fix a cause once and check again.", "");
  r.causes.forEach((c, n) => {
    const e = c.example, names = c.origins ?? [];
    lines.push(`### ${n + 1}. [${c.severity}] ${inline(c.rule)} ×${c.count} in ${c.stories.length} story(ies)`, "",
      c.component ? `- **Component:** ${describeComponent(c.component)}` : "",
      c.component?.source || !c.files.length ? "" : `- **Files:** ${c.files.slice(0, EXAMPLES).map(code).join(", ")}${c.files.length > EXAMPLES ? ", …" : ""}`,
      `- **Stories:** ${names.slice(0, EXAMPLES).map(inline).join(", ")}${names.length > EXAMPLES ? `, and ${names.length - EXAMPLES} more` : ""}`,
      `- **For example:** ${inline(e.message)}`, `- **Element:** ${code(e.selector)}`, e.html ? `- **HTML:** ${code(e.html)}` : "",
      `- **WCAG:** ${inline(e.wcag.replace(/^WCAG /, ""))}`, `- **Fix:** ${inline(e.fix)}`, "");
  });
  if (!r.causes.length && !unchecked && !t.incomplete) lines.push(`No issues found by these automated checks${notes.size ? ", but not everything could be measured: see the notes below" : ""}. Still test with a keyboard and a real screen reader.`, "");
  if (notes.size) lines.push("## Notes", "", ...[...notes].map(([note, stories]) => `- ${inline(note)} (${stories.slice(0, EXAMPLES).map(inline).join(", ")}${stories.length > EXAMPLES ? `, and ${stories.length - EXAMPLES} more` : ""})`), "");
  lines.push("## Stories", "", "| Story | Result | Score | Findings | Tab stops |", "|---|---|---|---|---|",
    ...r.stories.map(s => `| ${inline(`${s.title}/${s.name}`)} | ${STATUS[s.status]}${s.empty ? " (rendered nothing)" : ""} | ${s.report?.score ?? "—"} | ${s.report?.issues.length ?? "—"} | ${s.report?.tabOrder.length ?? "—"} |`),
    "", "_Generated by [tabstop](https://github.com/akshayjpatil/tabstop) — scanners check your DOM; tabstop checks your tab order._");
  return lines.filter((line, i) => line !== "" || lines[i - 1] !== "").join("\n");
}
