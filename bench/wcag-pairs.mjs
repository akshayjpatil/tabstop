// Runs tabstop on WCAG 2.2 HTML Fail and Pass Pairs by Veduis
// (https://huggingface.co/datasets/VeduisWeb/wcag-2-2-html-fail-pass-pairs, CC BY 4.0):
// 64 hand-written HTML snippets that fail one WCAG 2.2 success criterion, each with a corrected snippet, verified by
// its authors in Chromium with axe-core 4.14.0 and scripted checks.
//
//   npm run build && node bench/wcag-pairs.mjs [--mode dom|browser] [--revision main] [--data <folder with data/pairs.jsonl>] [--out bench/out]
//
// A failing snippet counts as caught when tabstop reports a rule on it that it does not report on the corrected one.
// expected_rule_reported says whether the axe rule the authors name for the pair is among them.
// A corrected snippet counts as still flagged when it has any critical or serious issue.
// The dataset's `detection` column says how its authors found each failure: axe, axe-review, custom (a scripted browser
// check) or manual (nothing automated found it). Results are grouped by it, so a low number for manual is expected.
// These are measurements of tabstop against one dataset, not a statement about conformance with any standard.
// Pass --revision <commit> to pin the dataset; the report records the commit the Hub served either way.
import { createServer } from "node:http";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { args, loadJsonl, pct, serious, rules } from "./data.mjs";

const opt = args();
const mode = opt.mode ?? "dom";
const outDir = opt.out ?? "bench/out";
if (!["dom", "browser"].includes(mode)) throw new Error("--mode must be dom or browser");
let { rows: pairs, commit } = await loadJsonl({ repo: "VeduisWeb/wcag-2-2-html-fail-pass-pairs", revision: opt.revision ?? "main", files: ["data/pairs.jsonl"], dir: opt.data, cache: join(outDir, "wcag-pairs") });
if (opt.limit) pairs = pairs.slice(0, Number(opt.limit));

// As the dataset card describes: a snippet goes inside <main> under an <h1> in a minimal page with lang="en" and a title,
// unless full_document is true. extra_head (or pass_extra_head) goes into <head>.
const pageFor = (p, which) => {
  const snippet = p[`${which}_html`];
  if (p.full_document) return snippet;
  const head = (which === "pass" ? p.pass_extra_head : "") || p.extra_head || "";
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${p.pair_id}</title>${head}</head>\n<body><main><h1>${p.sc_id} ${p.sc_name}</h1>\n${snippet}\n</main></body></html>\n`;
};

const { auditHtml, VERSION } = await import("../dist/engine.js");
let audit, done = async () => {};
if (mode === "dom") audit = (html, target) => auditHtml(html, target);
else {
  const { openBrowser } = await import("../dist/browser.js");
  const pages = new Map();
  const server = createServer((req, res) => { const body = pages.get(new URL(req.url, "http://x").pathname); res.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(body ?? ""); });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  let session;
  audit = async (html, target) => { if (!session) throw new Error("Browser session is not available"); pages.set(`/${target}.html`, html); return session.audit(`http://127.0.0.1:${server.address().port}/${target}.html`, { mode: "browser", pressKeys: true }); };
  done = async () => { await session?.close(); server.close(); };
  try { session = await openBrowser(false); } catch (error) { await done(); throw error; }
}

const perPair = [], groups = {}, ruleCounts = {};
let errors = 0;
try {
  for (const p of pairs) {
    let fail, pass;
    try { fail = await audit(pageFor(p, "fail"), `${p.pair_id}--fail`); pass = await audit(pageFor(p, "pass"), `${p.pair_id}--pass`); }
    catch (e) { errors++; perPair.push({ pair_id: p.pair_id, error: String(e.message ?? e).split("\n")[0] }); continue; }
    const passRules = rules(pass);
    const newRules = [...rules(fail)].filter((x) => !passRules.has(x));
    const caught = newRules.length > 0, expected = !!p.axe_rule && newRules.includes(p.axe_rule);
    const stillFlagged = [...new Set(serious(pass).map((i) => i.rule))];
    perPair.push({ pair_id: p.pair_id, sc_id: p.sc_id, level: p.level, detection: p.detection, axe_rule: p.axe_rule || null, caught, expected_rule_reported: expected, rules_only_on_fail: newRules, pass_still_flags: stillFlagged });
    for (const x of newRules) ruleCounts[x] = (ruleCounts[x] ?? 0) + 1;
    for (const key of ["all", `detection:${p.detection}`, `level:${p.level}`]) {
      const g = (groups[key] ??= { pairs: 0, caught: 0, expected_rule_reported: 0, pass_still_flagged: 0 });
      g.pairs++; g.caught += caught; g.expected_rule_reported += expected; g.pass_still_flagged += stillFlagged.length > 0;
    }
  }
} finally { await done(); }
for (const g of Object.values(groups)) { g.caught_pct = pct(g.caught, g.pairs); g.pass_still_flagged_pct = pct(g.pass_still_flagged, g.pairs); }

await mkdir(outDir, { recursive: true });
const file = join(outDir, `wcag-pairs-${mode}.json`);
await writeFile(file, JSON.stringify({ dataset: "VeduisWeb/wcag-2-2-html-fail-pass-pairs", license: "CC BY 4.0, by Veduis", revision: opt.data ? `local:${opt.data}` : (opt.revision ?? "main"), commit, tabstop: VERSION, mode, pairs_scored: perPair.length - errors, pairs_with_errors: errors, groups, rules_that_caught: ruleCounts, per_pair: perPair }, null, 1));
console.log(`tabstop ${VERSION}, ${mode} mode: scored ${perPair.length - errors} pairs (${errors} with errors)`);
for (const [k, g] of Object.entries(groups).sort()) console.log(`${k.padEnd(22)} caught ${String(g.caught).padStart(2)}/${String(g.pairs).padEnd(2)} (${g.caught_pct}%)  named rule ${g.expected_rule_reported}  corrected still flagged ${g.pass_still_flagged} (${g.pass_still_flagged_pct}%)`);
console.log(`wrote ${file}`);
