// Runs tabstop on React A11y Repairs (https://huggingface.co/datasets/Akshayjp11/react-a11y-repairs, MIT):
// 535 React components, each with a buggy and a fixed version whose bug was verified with axe-core and keyboard tests.
//
//   npm run build && node bench/react-a11y-repairs.mjs [--mode dom|browser] [--split test|train|all]
//        [--revision v1.0] [--data <folder with data/*.jsonl>] [--limit N] [--out bench/out]
//
// This measures detection: whether tabstop reports each bug. It does not measure repair. The test split is for
// evaluation only and must never be used as a source of repair examples (docs/architecture/repair-integration.md §2.5).
//
// dom (default): renders each demo to static HTML with react-dom/server and audits it with tabstop's DOM engine.
//   No effects, clicks or key presses happen, so bugs that only show when the component is used cannot be seen.
// browser: renders each demo in Chromium (TABSTOP_CHROMIUM_PATH or Playwright's browser) and audits it with
//   press-keys, which activates custom controls with Enter, Space and a click.
//
// A buggy version counts as caught when tabstop reports a rule on it that it does not report on the fixed version.
// A fixed version counts as still flagged when it has any critical or serious issue.
// These are measurements of tabstop against one dataset, not a statement about conformance with any standard.
import { createServer } from "node:http";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { transformSync, buildSync } from "esbuild";
import { args, loadJsonl, pct, serious, rules } from "./data.mjs";

// Pinned, never a moving branch (docs/architecture/repair-integration.md §2.6). The report records the exact commit.
export const DATASET_REVISION = "v1.0";

const opt = args();
const mode = opt.mode ?? "dom";
const split = opt.split ?? "test";
const outDir = opt.out ?? "bench/out";
if (!["dom", "browser"].includes(mode)) throw new Error("--mode must be dom or browser");

const files = split === "all" ? ["data/train.jsonl", "data/test.jsonl"] : [`data/${split}.jsonl`];
const { rows: loadedRecords, commit, hashes } = await loadJsonl({ repo: "Akshayjp11/react-a11y-repairs", revision: opt.revision ?? DATASET_REVISION, files, dir: opt.data, cache: join(outDir, "react-a11y-repairs") });
let records = loadedRecords;
if (opt.limit) records = records.slice(0, Number(opt.limit));

// DOM mode evaluates dataset code in Node. Only run the pinned v1.0 files by default, and verify their bytes first.
// Other revisions and local copies need an explicit trust decision. Browser mode evaluates code inside Chromium.
if (mode === "dom" && !opt["trust-code"]) {
  const trusted = !opt.data && (!opt.revision || opt.revision === DATASET_REVISION);
  const expected = {
    "data/train.jsonl": "0d989e8d6c8527a5b1e3594c9f3c44cb21f8f7c388530cd14684e8787fbc9749",
    "data/test.jsonl": "2abb17d8ef02f846187362a03ef07b50b033ee6fde8d0ef42ad81aa8c4091464",
  };
  if (!trusted || files.some((file) => hashes[file] !== expected[file])) {
    throw new Error("DOM mode executes React dataset code in Node. Only the verified v1.0 files are trusted by default; pass --trust-code only for data you trust, or use --mode browser.");
  }
}

const { auditHtml } = await import("../dist/engine.js");
const require = createRequire(import.meta.url);
const cjs = (code) => transformSync(code, { loader: "tsx", format: "cjs", jsx: "automatic", target: "es2022" }).code;
const page = (title, body) => `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>\n<body><main><h1>${title}</h1>${body}</main></body></html>\n`;
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// DOM mode: a tiny require() that knows React and the record's own component, as in the dataset's verifier.
function staticHtml(record, version) {
  const React = require("react"), jsx = require("react/jsx-runtime"), server = require("react-dom/server");
  const modules = { react: React, "react/jsx-runtime": jsx };
  const load = (code, component) => {
    const module = { exports: {} };
    const req = (n) => { if (n === "./Component") return { default: component, __esModule: true }; if (modules[n]) return modules[n]; throw new Error(`import ${n}`); };
    new Function("require", "module", "exports", "spy", code)(req, module, module.exports, () => () => {});
    return module.exports.default ?? module.exports;
  };
  const Component = load(cjs(record[`${version}_code`]));
  const Demo = load(cjs(record.demo_code), Component);
  return page(escape(record.title), `<div id="root">${server.renderToStaticMarkup(React.createElement(Demo))}</div>`);
}

// Browser mode: one shared React bundle, served with the pages from 127.0.0.1.
function browserPages() {
  const vendor = buildSync({
    stdin: { contents: `import * as React from "react"; import * as jsx from "react/jsx-runtime"; import * as Client from "react-dom/client";
      window.__vendor = { react: React, "react/jsx-runtime": jsx, "react-dom/client": Client };`, resolveDir: process.cwd() },
    bundle: true, minify: true, format: "iife", write: false, define: { "process.env.NODE_ENV": '"production"' },
  }).outputFiles[0].text;
  const js = (s) => JSON.stringify(s).replace(/</g, "\\u003c");
  const loader = `function load(code, extra) { const module = { exports: {} };
    const req = (n) => { if (n === "./Component") return { default: extra, __esModule: true }; if (window.__vendor[n]) return window.__vendor[n]; throw new Error("import " + n); };
    new Function("require", "module", "exports", "spy", code)(req, module, module.exports, () => () => {}); return module.exports.default ?? module.exports; }
    const Demo = load(window.__demo, load(window.__component));
    window.__vendor["react-dom/client"].createRoot(document.getElementById("root")).render(window.__vendor.react.createElement(Demo));`;
  const pages = new Map([["/vendor.js", vendor]]);
  for (const r of records) for (const version of ["buggy", "fixed"]) {
    pages.set(`/${r.id}--${version}.html`, page(escape(r.title), `<div id="root"></div><script src="/vendor.js"></script>
<script>window.__component = ${js(cjs(r[`${version}_code`]))}; window.__demo = ${js(cjs(r.demo_code))};</script><script>${loader}</script>`));
  }
  return pages;
}

const results = [];
if (mode === "dom") {
  for (const r of records) {
    const row = { id: r.id };
    for (const version of ["buggy", "fixed"]) {
      try { row[version] = await auditHtml(staticHtml(r, version), `${r.id}--${version}`); }
      catch (e) { row.error = String(e.message ?? e).split("\n")[0]; }
    }
    results.push([r, row]);
  }
} else {
  const { openBrowser } = await import("../dist/browser.js");
  const pages = browserPages();
  const server = createServer((req, res) => {
    const body = pages.get(new URL(req.url, "http://x").pathname);
    res.writeHead(body ? 200 : 404, { "content-type": req.url.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" }).end(body ?? "");
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  let session;
  try {
    session = await openBrowser(false);
    for (const r of records) {
      const row = { id: r.id };
      for (const version of ["buggy", "fixed"]) {
        try { row[version] = await session.audit(`${base}/${r.id}--${version}.html`, { mode: "browser", waitFor: "#root > *", pressKeys: true }); }
        catch (e) { row.error = String(e.message ?? e).split("\n")[0]; }
      }
      results.push([r, row]);
      if (results.length % 25 === 0) console.error(`${results.length}/${records.length}`);
    }
  } finally { await session?.close(); server.close(); }
}

const groups = {}, perRecord = [], ruleCounts = {};
let errors = 0;
for (const [r, { buggy, fixed, error }] of results) {
  if (error || !buggy || !fixed) { errors++; perRecord.push({ id: r.id, error }); continue; }
  const fixedRules = rules(fixed);
  const newRules = [...rules(buggy)].filter((x) => !fixedRules.has(x));
  const own = new Set(buggy.issues.filter((i) => i.source === "tabstop").map((i) => i.rule));
  const caught = newRules.length > 0, caughtOwn = newRules.some((x) => own.has(x));
  const stillFlagged = [...new Set(serious(fixed).map((i) => i.rule))];
  perRecord.push({ id: r.id, pattern: r.pattern, detected_by: r.detected_by, category: r.category, caught, caught_by_tabstop_rules: caughtOwn, rules_only_on_buggy: newRules, fixed_still_flags: stillFlagged });
  for (const x of newRules) ruleCounts[x] = (ruleCounts[x] ?? 0) + 1;
  for (const key of ["all", `detected_by:${r.detected_by}`, `category:${r.category}`]) {
    const g = (groups[key] ??= { records: 0, caught: 0, caught_by_tabstop_rules: 0, fixed_still_flagged: 0 });
    g.records++; g.caught += caught; g.caught_by_tabstop_rules += caughtOwn; g.fixed_still_flagged += stillFlagged.length > 0;
  }
}
for (const g of Object.values(groups)) { g.caught_pct = pct(g.caught, g.records); g.fixed_still_flagged_pct = pct(g.fixed_still_flagged, g.records); }

// Rule-to-pattern map: for each bug pattern, which rules told its buggy versions apart from the fixed ones, and how
// many of its variants were caught. This is the observed seed for the taxonomy map in the repair-integration plan (M1).
const patterns = {};
for (const r of perRecord) {
  if (r.error) continue;
  const p = (patterns[r.pattern] ??= { category: r.category, detected_by: r.detected_by, variants: 0, caught: 0, rules: {} });
  p.variants++; p.caught += r.caught;
  for (const x of r.rules_only_on_buggy) p.rules[x] = (p.rules[x] ?? 0) + 1;
}
const patternList = Object.values(patterns);
const coverage = { patterns: patternList.length, some_variant_caught: patternList.filter((p) => p.caught > 0).length, every_variant_caught: patternList.filter((p) => p.caught === p.variants).length };

await mkdir(outDir, { recursive: true });
const { VERSION } = await import("../dist/engine.js");
const file = join(outDir, `react-a11y-repairs-${mode}-${split}.json`);
await writeFile(file, JSON.stringify({ dataset: "Akshayjp11/react-a11y-repairs", revision: opt.data ? `local:${opt.data}` : (opt.revision ?? DATASET_REVISION), commit, tabstop: VERSION, mode, split, records_scored: perRecord.length - errors, records_with_errors: errors, groups, pattern_coverage: coverage, rules_that_caught: ruleCounts, patterns, per_record: perRecord }, null, 1));
console.log(`tabstop ${VERSION}, ${mode} mode, ${split} split: scored ${perRecord.length - errors} records (${errors} with errors)`);
for (const [k, g] of Object.entries(groups).sort()) console.log(`${k.padEnd(30)} caught ${String(g.caught).padStart(3)}/${String(g.records).padEnd(3)} (${g.caught_pct}%)  fixed still flagged ${g.fixed_still_flagged} (${g.fixed_still_flagged_pct}%)`);
console.log(`patterns: some variant caught in ${coverage.some_variant_caught} of ${coverage.patterns}, every variant caught in ${coverage.every_variant_caught}`);
console.log(`wrote ${file}`);
