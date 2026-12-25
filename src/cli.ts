#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { compareTargets } from "./compare.js";
import { DEFAULT_FAIL_ON, diffFailures, FAIL_KINDS, toDiffMarkdown, type FailKind } from "./diff.js";
import { auditHtml, auditUrl, VERSION } from "./engine.js";
import { fixHtml } from "./fix.js";
import { fixJsx } from "./fix-jsx.js";
import { decodeHtml } from "./net.js";
import { toMarkdown } from "./report.js";
import { auditStorybook, MAX_CONCURRENCY, storybookResult, toStorybookMarkdown } from "./storybook.js";
import { getStandard, standardsToMarkdown, withStandard } from "./standards.js";
import { checkDevice, pageSetup, parseViewport } from "./setup.js";
import type { AuditOptions, PageSetup } from "./types.js";

const HELP = `tabstop ${VERSION} — the accessibility agent that tabs through your page.
Scanners check your DOM. tabstop checks your tab order.

Usage:
  tabstop audit <url|file.html> [--json] [--md] [--fix] [--mode M] [--standard ID] [--min-score N]
                                      [page options]
  tabstop diff <before> <after> [--json] [--fail-on LIST] [--label TEXT] [page options]
                                      Compare the keyboard walk of two versions of a page (needs a browser)
  tabstop announce <url|file.html> [--json] [page options]
                                      Record what a real screen reader says at each tab stop. Needs Guidepup, Node 24
                                      and a desktop. It takes over this computer's screen reader until it is done
  tabstop storybook <url|dir> [--json] [--include P] [--min-score N] [--concurrency N] [page options]
                                      Audit every story of a running Storybook or a "storybook build" directory
                                      (needs a browser, Storybook 7 or later)
  tabstop standards                   List the standards and mandates --standard accepts
  tabstop mcp [--http] [--port N]     Start the MCP server (stdio default)
  tabstop --help | --version

Options:
  --json        Print the structured JSON report
  --md          Print the markdown report (default)
  --fix         Apply safe deterministic fixes to a local file (writes in place, lists changes on stderr)
                JSX/TSX files (.jsx .tsx .js .ts) are fixed but not scored: audit those rendered
  --mode        auto | dom | browser. URLs default to auto: a real browser when available, else DOM.
                Local files use DOM analysis unless you pass --mode browser, so CI scores stay stable.
                In CI, pass --mode browser: the run then fails if no browser starts, instead of checking less.
  --standard    Mark which findings a standard or mandate references (see tabstop standards).
                The default gate then counts only those; --min-score still counts everything.
  --min-score   Fail if the score is below N, 0-100 (CI gate; default: fail on any critical/serious)
  --fail-on     diff only. Comma-separated kinds that fail: ${FAIL_KINDS.join(", ")}, or none.
                Default: ${DEFAULT_FAIL_ON.join(",")}
  --label       diff only. A name for the page in the report heading
  --include     storybook only. Audit stories whose id, title, "title/name" or file matches this glob or
                /regex/, e.g. "Forms/*" or "src/Button.tsx". Repeat it to add more
  --concurrency storybook only. Stories audited at once, 1 to 4. Default 1; on a busy machine more can
                change what is measured
  --port        Port for mcp --http (default: $PORT or 8080). Only this machine can connect unless
                TABSTOP_HOST is set, for example to 0.0.0.0

Page options (these need a browser, so audit then uses browser mode; diff does the same to both versions):
  --click       Click the element this selector matches first, e.g. to open a menu. Repeat it for more clicks
  --wait-for    Wait until an element matching this selector is visible
  --viewport    Window size, such as 390x844 for a phone layout. Default: 1280x800, or that of --device
  --device      Emulate a device, such as "iPhone 15": size, pixel ratio, touch, mobile layout and user agent.
                Chromium renders the page whatever the device, so this is not a test in Safari
  --press-keys  Press Enter and Space on custom controls, and click them, to see if the keys work. This activates
                the controls. What they send is blocked, but use it on test and staging pages only

Exit codes:
  0  passed    1  gate failed (see --min-score)    2  usage error, or the audit could not run
                                                    (storybook: some story could not be checked in full)
  announce: 1 when a stop is silent or its name is not heard, 2 when not every stop was reached, 130 on Ctrl+C`;

const OPTIONS = {
  help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
  json: { type: "boolean" }, md: { type: "boolean" }, fix: { type: "boolean" }, mode: { type: "string" }, "min-score": { type: "string" }, standard: { type: "string" },
  "fail-on": { type: "string" }, label: { type: "string" }, http: { type: "boolean" }, port: { type: "string" },
  include: { type: "string", multiple: true }, concurrency: { type: "string" },
  click: { type: "string", multiple: true }, "wait-for": { type: "string" }, viewport: { type: "string" }, device: { type: "string" }, "press-keys": { type: "boolean" },
} as const;
const PAGE_FLAGS = ["click", "wait-for", "viewport", "device", "press-keys"];
const COMMAND_FLAGS: Record<string, string[]> = { audit: ["json", "md", "fix", "mode", "min-score", "standard", ...PAGE_FLAGS], diff: ["json", "md", "fail-on", "label", ...PAGE_FLAGS], announce: ["json", "md", "click", "wait-for", "viewport"], storybook: ["json", "md", "include", "min-score", "concurrency", ...PAGE_FLAGS], standards: [], mcp: ["http", "port"] };

/** A number option within a range, or undefined when not given. */
function numberOption(flag: string, value: string | undefined, max: number, integer: boolean): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!(integer ? /^\d+$/ : /^\d+(\.\d+)?$/).test(value) || n > max) throw new Error(`--${flag} must be a ${integer ? "whole " : ""}number from 0 to ${max}, not "${value}".`);
  return n;
}

function parseFailOn(value: string | undefined): FailKind[] {
  if (value === undefined) return DEFAULT_FAIL_ON;
  if (value.trim() === "none") return [];
  const kinds = value.split(",").map(s => s.trim()).filter(Boolean);
  const unknown = kinds.find(k => !(FAIL_KINDS as readonly string[]).includes(k));
  if (unknown !== undefined || !kinds.length) throw new Error(`--fail-on takes ${FAIL_KINDS.join(", ")} or none, not "${unknown ?? value}".`);
  return kinds as FailKind[];
}

async function readTarget(path: string): Promise<Buffer> {
  try { return await readFile(path); }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Error(`File not found: ${path} (for a web page, include http:// or https://)`);
    if (code === "EISDIR") throw new Error(`${path} is a directory; give an HTML file.`);
    throw e;
  }
}

/** Component source: by name, since it cannot be told from HTML reliably by content. */
const SOURCE_FILE = /\.[cm]?[jt]sx?$/i;
const RENDER_IT = "audit what it renders instead, e.g. your dev server or a Storybook story: tabstop audit http://localhost:3000";

const BOM = "\ufeff";
/** Apply fixes in place and return the new source. The file is rewritten as text, so any byte
 *  that is not valid UTF-8 would be lost for good: refuse such files instead. */
async function fixFile(path: string, bytes: Buffer, fix = fixHtml) {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error(`${path} is not valid UTF-8, so --fix would damage its text. The file was not changed. Convert it to UTF-8 (and update its charset declaration) first.`); }
  const bom = text.startsWith(BOM) ? BOM : "";
  const source = text.slice(bom.length);
  const { output, applied, todos } = fix(source);
  if (output !== source) await writeFile(path, bom + output);
  // stderr, so stdout holds nothing but the report.
  console.error(applied.length ? applied.map(a => `✓ ${a}`).join("\n") : "No safe automatic fixes applied.");
  todos.forEach(t => console.error(`TODO: ${t}`));
  return { output, applied, todos };
}

async function main() {
  const { values, positionals: [cmd, ...args] } = parseArgs({ options: OPTIONS, allowPositionals: true });
  if (values.version) { console.log(VERSION); return; }
  if (values.help || (!cmd && !Object.keys(values).length)) { console.log(HELP); return; }
  if (!cmd) throw new Error("No command given. Use audit, diff, announce, storybook, standards or mcp; see tabstop --help.");
  if (!Object.hasOwn(COMMAND_FLAGS, cmd)) throw new Error(`Unknown command "${cmd}". Use audit, diff, announce, storybook, standards or mcp; see tabstop --help.`);
  const misplaced = Object.keys(values).find(f => !COMMAND_FLAGS[cmd].includes(f));
  if (misplaced) throw new Error(`--${misplaced} does not apply to tabstop ${cmd}.`);

  if (cmd === "standards") {
    if (args.length) throw new Error(`Unexpected argument "${args[0]}".`);
    console.log(standardsToMarkdown());
    return;
  }

  if (cmd === "mcp") {
    if (args.length) throw new Error(`Unexpected argument "${args[0]}".`);
    const port = numberOption("port", values.port, 65535, true);
    if (port !== undefined && !values.http) throw new Error("--port needs --http.");
    const { startMcp } = await import("./mcp.js");
    await startMcp(values.http ? "http" : "stdio", port);
    return;
  }

  if (values.json && values.md) throw new Error("Use either --json or --md, not both.");

  for (const f of ["click", "wait-for"] as const) if ([values[f]].flat().some(v => v !== undefined && !v.trim())) throw new Error(`--${f} needs a selector.`);
  await checkDevice(values.device);
  const setup: PageSetup = pageSetup({ device: values.device, viewport: values.viewport === undefined ? undefined : parseViewport(values.viewport, "--viewport"),
    waitFor: values["wait-for"], click: values.click, pressKeys: values["press-keys"] }) ?? {};

  if (cmd === "diff") {
    if (args.length !== 2) throw new Error("Give two versions of a page to compare: tabstop diff <before> <after>.");
    const failOn = parseFailOn(values["fail-on"]);
    const diff = await compareTargets(args[0], args[1], setup);
    const failed = diffFailures(diff, failOn);
    console.log(values.json ? JSON.stringify({ ...diff, failed }, null, 2) : toDiffMarkdown(diff, { label: values.label, failOn }));
    // An incomplete comparison is not a pass, but it is not a found regression either.
    if (failed.length) process.exitCode = failed.some(k => k !== "incomplete") ? 1 : 2;
    return;
  }

  if (cmd === "storybook") {
    if (args.length !== 1) throw new Error("Give one Storybook: the URL of a running one, or a `storybook build` output directory.");
    const minScore = numberOption("min-score", values["min-score"], 100, false);
    const concurrency = numberOption("concurrency", values.concurrency, MAX_CONCURRENCY, true);
    if (concurrency === 0) throw new Error("--concurrency must be at least 1.");
    if ((values.include ?? []).some(p => !p.trim())) throw new Error("--include needs a pattern.");
    const report = await auditStorybook(args[0], { include: values.include, concurrency, setup,
      onStory: (s, done, total) => console.error(`[${done}/${total}] ${s.title}/${s.name}: ${s.report ? `${s.report.issues.length} finding(s)${s.status === "incomplete" ? ", checked in part" : ""}` : s.error}`.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")) });
    const { failed, incomplete } = storybookResult(report, minScore);
    console.log(values.json ? JSON.stringify(report, null, 2) : toStorybookMarkdown(report));
    // As for diff: what could not be checked is not a pass, but it is not a finding either.
    if (failed || incomplete) process.exitCode = failed ? 1 : 2;
    return;
  }

  if (args.length !== 1) throw new Error(args.length ? "Give one URL or file at a time." : `Give a URL or an HTML file to ${cmd === "announce" ? "listen to" : "audit"}.`);
  const minScore = numberOption("min-score", values["min-score"], 100, false);
  if (values.standard !== undefined) getStandard(values.standard); // fail before any file is touched
  const needsBrowser = Object.keys(setup).length > 0;
  const mode = (values.mode ?? (needsBrowser ? "browser" : undefined)) as AuditOptions["mode"];
  if (mode !== undefined && !["auto", "dom", "browser"].includes(mode)) throw new Error(`--mode must be auto, dom or browser, not "${mode}".`);
  if (needsBrowser && mode === "dom") throw new Error("--click, --wait-for, --viewport, --device and --press-keys need a browser, so they do not work with --mode dom.");
  const target = /^file:\/\//i.test(args[0]) ? fileURLToPath(args[0]) : args[0];
  const isUrl = /^https?:\/\//i.test(target);
  if (!isUrl && /^[a-z][a-z\d+.-]+:\/\//i.test(target)) throw new Error(`Only http:// and https:// URLs, or local files, can be ${cmd === "announce" ? "opened" : "audited"}.`);
  if (isUrl && values.fix) throw new Error("--fix works on local files only.");

  if (cmd === "announce") {
    if (!isUrl && SOURCE_FILE.test(target)) throw new Error(`${target} is source code, not a page, so it cannot be opened: ${RENDER_IT}.`);
    if (!isUrl) await readTarget(target);
    const { announce, loadScreenReader, toAnnounceMarkdown, wasInterrupted } = await import("./announce.js");
    const reader = await loadScreenReader();
    console.error(`tabstop: starting ${reader.name} and a browser window. A screen reader that is already running is stopped first, and started again at the end. Leave the keyboard and mouse alone until this is done. Ctrl+C stops it.`);
    const heard = await announce(reader, isUrl ? target : pathToFileURL(resolve(target)).href, { target, ...setup }).catch(e => { if (wasInterrupted(e)) return null; throw e; });
    if (!heard) { console.error("tabstop: stopped before the end, so there is no report."); process.exitCode = 130; return; }
    console.log(values.json ? JSON.stringify(heard, null, 2) : toAnnounceMarkdown(heard));
    if (heard.problems) process.exitCode = 1;
    else if (!heard.complete) process.exitCode = 2;
    return;
  }

  if (!isUrl && SOURCE_FILE.test(target)) {
    if (!values.fix) throw new Error(`${target} is source code, not a page, so it cannot be audited: ${RENDER_IT}. Add --fix to apply safe fixes to the source.`);
    // A gate must not pass on a file nothing was measured in.
    const unused = ["min-score", "standard", "mode", ...PAGE_FLAGS].find(f => Object.hasOwn(values, f));
    if (unused) throw new Error(`--${unused} needs an audit, and source code is not audited: ${RENDER_IT}.`);
    const { applied, todos } = await fixFile(target, await readTarget(target), fixJsx);
    if (values.json) console.log(JSON.stringify({ target, applied, todos }, null, 2));
    console.error(`${target} is source code, so it was not audited or scored: ${RENDER_IT}.`);
    return;
  }

  const bytes = isUrl ? null : await readTarget(target);
  const source = !bytes ? "" : values.fix ? (await fixFile(target, bytes)).output : decodeHtml(bytes);
  const audited = isUrl ? await auditUrl(target, { mode, ...setup })
    : mode === "browser" || needsBrowser ? { ...await auditUrl(pathToFileURL(resolve(target)).href, { mode: "browser", ...setup }), target }
    : await auditHtml(source, target);
  // The report says so too, but a gate that got weaker must not go unnoticed in a CI log.
  if (isUrl && audited.mode === "dom" && mode !== "dom")
    console.error("tabstop: no browser could be started, so contrast, visible focus and keyboard traps were not checked. Use --mode browser to fail instead.");
  const report = values.standard === undefined ? audited : withStandard(audited, values.standard);
  console.log(values.json ? JSON.stringify(report, null, 2) : toMarkdown(report));
  // Set exitCode rather than calling process.exit(), which can cut off output still in the pipe.
  if (minScore !== undefined ? report.score < minScore : report.issues.some(i => !i.outsideStandard && (i.severity === "critical" || i.severity === "serious")))
    process.exitCode = 1;
}
// The reader closed the pipe early (e.g. `| head`): stop quietly.
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") throw e; process.exit(); });
main().catch(e => { console.error(`tabstop: ${e.message}`); process.exitCode = 2; });
