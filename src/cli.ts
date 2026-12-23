#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { auditHtml, auditUrl, VERSION } from "./engine.js";
import { fixHtml } from "./fix.js";
import { toMarkdown } from "./report.js";

const HELP = `tabstop ${VERSION} — the accessibility agent that tabs through your page.
Scanners check your DOM. tabstop checks your tab order.

Usage:
  tabstop audit <url|file.html> [--json] [--md] [--fix] [--min-score N]
  tabstop mcp [--http] [--port N]     Start the MCP server (stdio default)
  tabstop --help | --version

Options:
  --json        Print the structured JSON report
  --md          Print the markdown report (default)
  --fix         Apply safe deterministic fixes to a local file (writes in place, prints what changed)
  --min-score   Exit 1 if score is below N (CI gate; default: exit 1 on any critical/serious)`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h") { console.log(HELP); return; }
  if (cmd === "--version") { console.log(VERSION); return; }
  if (cmd === "mcp") {
    const { startMcp } = await import("./mcp.js");
    const port = rest.includes("--port") ? parseInt(rest[rest.indexOf("--port") + 1]) : undefined;
    await startMcp(rest.includes("--http") ? "http" : "stdio", port);
    return;
  }
  if (cmd !== "audit" || !rest[0]) { console.error(HELP); process.exit(2); }
  const target = rest[0];
  const isUrl = /^https?:\/\//.test(target);
  if (rest.includes("--fix")) {
    if (isUrl) { console.error("--fix works on local files only."); process.exit(2); }
    const src = await readFile(target, "utf8");
    const { output, applied, todos } = fixHtml(src);
    if (output !== src) await writeFile(target, output);
    console.log(applied.length ? applied.map(a => `✓ ${a}`).join("\n") : "No safe automatic fixes applied.");
    todos.forEach(t => console.log(`TODO: ${t}`));
  }
  const report = isUrl ? await auditUrl(target)
    : await auditHtml(await readFile(target, "utf8"), target);
  console.log(rest.includes("--json") ? JSON.stringify(report, null, 2) : toMarkdown(report));
  const minScore = rest.includes("--min-score") ? parseInt(rest[rest.indexOf("--min-score") + 1]) : null;
  if (minScore !== null ? report.score < minScore : report.summary.critical + report.summary.serious > 0)
    process.exit(1);
}
main().catch(e => { console.error(`tabstop: ${e.message}`); process.exit(2); });
