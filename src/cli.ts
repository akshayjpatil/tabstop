#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { auditHtml, auditUrl, VERSION } from "./engine.js";
import { fixHtml } from "./fix.js";
import { decodeHtml } from "./net.js";
import { toMarkdown } from "./report.js";
import { getStandard, standardsToMarkdown, withStandard } from "./standards.js";
import type { AuditOptions } from "./types.js";

const HELP = `tabstop ${VERSION} — the accessibility agent that tabs through your page.
Scanners check your DOM. tabstop checks your tab order.

Usage:
  tabstop audit <url|file.html> [--json] [--md] [--fix] [--mode M] [--standard ID] [--min-score N]
  tabstop standards                   List the standards and mandates --standard accepts
  tabstop mcp [--http] [--port N]     Start the MCP server (stdio default)
  tabstop --help | --version

Options:
  --json        Print the structured JSON report
  --md          Print the markdown report (default)
  --fix         Apply safe deterministic fixes to a local file (writes in place, lists changes on stderr)
  --mode        auto | dom | browser. URLs default to auto: a real browser when available, else DOM.
                Local files use DOM analysis unless you pass --mode browser, so CI scores stay stable.
  --standard    Mark which findings a standard or mandate references (see tabstop standards).
                The default gate then counts only those; --min-score still counts everything.
  --min-score   Fail if the score is below N, 0-100 (CI gate; default: fail on any critical/serious)
  --port        Port for mcp --http (default: $PORT or 8080)

Exit codes:
  0  passed    1  gate failed (see --min-score)    2  usage error, or the audit could not run`;

const OPTIONS = {
  help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
  json: { type: "boolean" }, md: { type: "boolean" }, fix: { type: "boolean" }, mode: { type: "string" }, "min-score": { type: "string" }, standard: { type: "string" },
  http: { type: "boolean" }, port: { type: "string" },
} as const;
const COMMAND_FLAGS: Record<string, string[]> = { audit: ["json", "md", "fix", "mode", "min-score", "standard"], standards: [], mcp: ["http", "port"] };

/** A number option within a range, or undefined when not given. */
function numberOption(flag: string, value: string | undefined, max: number, integer: boolean): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!(integer ? /^\d+$/ : /^\d+(\.\d+)?$/).test(value) || n > max) throw new Error(`--${flag} must be a ${integer ? "whole " : ""}number from 0 to ${max}, not "${value}".`);
  return n;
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

const BOM = "\ufeff";
/** Apply fixes in place and return the new source. The file is rewritten as text, so any byte
 *  that is not valid UTF-8 would be lost for good: refuse such files instead. */
async function fixFile(path: string, bytes: Buffer): Promise<string> {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error(`${path} is not valid UTF-8, so --fix would damage its text. The file was not changed. Convert it to UTF-8 (and update its charset declaration) first.`); }
  const bom = text.startsWith(BOM) ? BOM : "";
  const source = text.slice(bom.length);
  const { output, applied, todos } = fixHtml(source);
  if (output !== source) await writeFile(path, bom + output);
  // stderr, so stdout holds nothing but the report.
  console.error(applied.length ? applied.map(a => `✓ ${a}`).join("\n") : "No safe automatic fixes applied.");
  todos.forEach(t => console.error(`TODO: ${t}`));
  return output;
}

async function main() {
  const { values, positionals: [cmd, ...args] } = parseArgs({ options: OPTIONS, allowPositionals: true });
  if (values.version) { console.log(VERSION); return; }
  if (values.help || (!cmd && !Object.keys(values).length)) { console.log(HELP); return; }
  if (!cmd) throw new Error("No command given. Use audit, standards or mcp; see tabstop --help.");
  if (!Object.hasOwn(COMMAND_FLAGS, cmd)) throw new Error(`Unknown command "${cmd}". Use audit, standards or mcp; see tabstop --help.`);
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

  if (args.length !== 1) throw new Error(args.length ? "Give one URL or file at a time." : "Give a URL or an HTML file to audit.");
  if (values.json && values.md) throw new Error("Use either --json or --md, not both.");
  const minScore = numberOption("min-score", values["min-score"], 100, false);
  if (values.standard !== undefined) getStandard(values.standard); // fail before any file is touched
  const mode = values.mode as AuditOptions["mode"];
  if (mode !== undefined && !["auto", "dom", "browser"].includes(mode)) throw new Error(`--mode must be auto, dom or browser, not "${mode}".`);
  const target = /^file:\/\//i.test(args[0]) ? fileURLToPath(args[0]) : args[0];
  const isUrl = /^https?:\/\//i.test(target);
  if (!isUrl && /^[a-z][a-z\d+.-]+:\/\//i.test(target)) throw new Error("Only http:// and https:// URLs, or local files, can be audited.");
  if (isUrl && values.fix) throw new Error("--fix works on local files only.");

  const bytes = isUrl ? null : await readTarget(target);
  const source = !bytes ? "" : values.fix ? await fixFile(target, bytes) : decodeHtml(bytes);
  const audited = isUrl ? await auditUrl(target, { mode })
    : mode === "browser" ? { ...await auditUrl(pathToFileURL(resolve(target)).href, { mode }), target }
    : await auditHtml(source, target);
  const report = values.standard === undefined ? audited : withStandard(audited, values.standard);
  console.log(values.json ? JSON.stringify(report, null, 2) : toMarkdown(report));
  // Set exitCode rather than calling process.exit(), which can cut off output still in the pipe.
  if (minScore !== undefined ? report.score < minScore : report.issues.some(i => !i.outsideStandard && (i.severity === "critical" || i.severity === "serious")))
    process.exitCode = 1;
}
// The reader closed the pipe early (e.g. `| head`): stop quietly.
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") throw e; process.exit(); });
main().catch(e => { console.error(`tabstop: ${e.message}`); process.exitCode = 2; });
