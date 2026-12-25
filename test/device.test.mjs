// Emulating a device: which one, and the same verdicts on a dense, zoomed or panned phone screen as on a desktop.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { devices } from "playwright-core";
import { auditHtmlBrowser } from "../dist/browser.js";
import { compareTargets } from "../dist/compare.js";
import { toDiffMarkdown } from "../dist/diff.js";
import { auditSource } from "../dist/engine.js";
import { describeSetup, toMarkdown } from "../dist/report.js";
import { checkDevice, deviceName } from "../dist/setup.js";
import { skipReason } from "./chromium.mjs";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const META = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const page = (body, head = META) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>T</title>${head}</head><body><main><h1>T</h1>${body}</main></body></html>`;
const of = (report, rule) => report.issues.filter(i => i.rule === rule).map(i => i.selector);
const focus = report => Object.fromEntries(report.tabOrder.map(s => [s.selector, s.focusVisible]));
const run = (file, args, env = {}) => new Promise(resolve => execFile("node", [join(cwd, file), ...args], { cwd, env: { ...process.env, ...env } }, (error, out, err) => resolve({ code: error ? error.code : 0, out, err })));

let unavailable = null, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "tabstop-device-"));
  try { await auditHtmlBrowser(page("")); } catch (e) { unavailable = skipReason(e); }
});
after(() => rm(dir, { recursive: true, force: true }));
const browserTest = (name, fn) => test(name, { timeout: 90_000 }, async t => unavailable ? t.skip(unavailable) : fn(t));

test("a device is found whatever its case, and a misspelt one gets suggestions", async () => {
  assert.equal(deviceName(devices, " iphone  15 "), "iPhone 15");
  assert.throws(() => deviceName(devices, "iPhone15"), /No device is called "iPhone15"\. Did you mean [^?]*iPhone 15\b/);
  assert.throws(() => deviceName(devices, "toaster"), /Examples: iPhone 15/);
  // The examples must exist.
  for (const name of ["iPhone 15", "Pixel 7", "Galaxy S24", "iPad Mini"]) assert.equal(deviceName(devices, name), name);
  await assert.rejects(checkDevice("Pixel77"), /Did you mean [^?]*Pixel 7/);
  await checkDevice(undefined);
});

test("reports say that Chromium only stands in for the device", () => {
  assert.equal(describeSetup({ device: "iPhone 15" }), "as iPhone 15 emulated in Chromium (not Safari on that device)");
  assert.match(describeSetup({ device: "Desktop Firefox", viewport: { width: 500, height: 600 } }), /\(not Firefox\), at 500×600px$/);
  assert.match(describeSetup({ device: "Pixel 7" }), /not the device itself/);
});

test("a device never falls back to DOM mode, and a wrong one stops the command before it changes a file", async () => {
  await assert.rejects(auditSource("<p>x</p>", { mode: "dom", device: "Pixel 7" }), /need browser mode/);
  const file = join(dir, "x.html");
  await writeFile(file, "<div>x</div>");
  for (const args of [["audit", file, "--fix", "--device", "iPhon 15"], ["diff", file, file, "--device", "iPhon 15"]]) {
    const r = await run("dist/cli.js", args);
    assert.equal(r.code, 2); assert.equal(r.out, ""); assert.match(r.err, /^tabstop: No device is called "iPhon 15"\. Did you mean/);
  }
});

browserTest("the page sees the device: size, pixel ratio, touch, user agent; viewport changes only the size", async () => {
  const html = page(`<button id="b"></button><script>b.textContent = [innerWidth, devicePixelRatio, matchMedia("(pointer: coarse)").matches, /iPhone/.test(navigator.userAgent)].join()</script>`);
  const r = await auditHtmlBrowser(html, { device: "iphone 15" });
  assert.equal(r.tabOrder[0].name, "393,3,true,true");
  assert.deepEqual(r.setup, { device: "iPhone 15" });
  assert.match(toMarkdown(r), /Checked as iPhone 15 emulated in Chromium \(not Safari on that device\)\./);
  const wide = await auditHtmlBrowser(html, { device: "iPhone 15", viewport: { width: 700, height: 390 } });
  assert.equal(wide.tabOrder[0].name, "700,3,true,true");
});

// ---------------------------------------------------------------- verdicts, both ways

const STYLE = `<style>button{display:block;margin:30px 0;padding:10px;font-size:16px;border:1px solid #777;border-radius:9px;background:#eee;outline:none}
  #ring:focus-visible{outline:1px solid #06c} #far:focus-visible ~ #mark{background:#06c} #mark{width:20px;height:20px;margin-top:200px}</style>`;
const FOCUS = '<button id="ring">Thin ring</button><button id="none">None</button><button id="far">Shown elsewhere</button><div id="mark"></div>';
const LAYOUTS = {
  "a layout made for phones": [META, ""],
  "a page zoomed out because it is not made for phones": ["", ""],
  "a page wider than the screen": [META, '<div style="width:900px;height:10px;background:#ccc"></div>'],
};
for (const [name, [meta, extra]] of Object.entries(LAYOUTS)) {
  browserTest(`dense phone screen, ${name}: visible focus`, async () => {
    const r = await auditHtmlBrowser(page(FOCUS + extra, meta + STYLE), { device: "iPhone 15" });
    assert.deepEqual(focus(r), { "#ring": true, "#none": false, "#far": true });
  });
  browserTest(`dense phone screen, ${name}: controls far right, in an iframe, and in a menu that closes`, async () => {
    const frame = `<iframe title="f" style="margin-left:200px;width:150px;height:200px" srcdoc="${`<!doctype html><style>button{margin:20px;outline:none}#in1:focus{outline:2px solid red}</style><button id=in1>A</button><button id=in2>B</button>`.replace(/"/g, "&quot;")}"></iframe>`;
    const menu = `<div id="w"><button id="open" style="outline:2px solid transparent">Menu</button><div id="m"><a id="i1" href="/1">One</a><a id="i2" href="/2">Two</a></div></div>`;
    const r = await auditHtmlBrowser(page(`<div style="padding-left:200px"><button id="ring">R</button><button id="none">N</button></div>${frame}${menu}${extra}`, meta + STYLE +
      "<style>#m{display:none} #w:focus-within #m{display:block} a{outline:none;display:block;padding:8px;width:100px} #i2:focus{background:#fd0}</style>"), { device: "iPhone 15" });
    const f = focus(r);
    assert.deepEqual([f["#ring"], f["#none"], f["#i1"], f["#i2"]], [true, false, false, true], JSON.stringify(f));
    assert.deepEqual(Object.entries(f).filter(([s]) => /#in/.test(s)).map(([, v]) => v), [true, false], JSON.stringify(f));
  });
  browserTest(`dense phone screen, ${name}: covered focus and small targets`, async () => {
    const under = space => page(`<div id="bar">Bar</div><button id="a" style="display:block;margin-top:${space}px">A</button>${extra}`,
      `${meta}<style>h1{margin:0;height:20px;font-size:16px} #bar{position:fixed;top:0;left:0;right:0;height:150px;background:#fff}</style>`);
    assert.deepEqual(of(await auditHtmlBrowser(under(20), { device: "iPhone 15" }), "focus-obscured"), ["#a"]);
    assert.deepEqual(of(await auditHtmlBrowser(under(200), { device: "iPhone 15" }), "focus-obscured"), []);
    const icons = size => page(`<div style="font-size:0">${["a", "b", "c"].map(i => `<button id="${i}" aria-label="${i}" style="width:${size}px;height:${size}px;padding:0;border:0;background:#246"></button>`).join("")}</div>${extra}`, meta);
    assert.deepEqual(of(await auditHtmlBrowser(icons(16), { device: "iPhone 15" }), "target-size").sort(), ["#a", "#b", "#c"]);
    assert.deepEqual(of(await auditHtmlBrowser(icons(24), { device: "iPhone 15" }), "target-size"), []);
  });
}

browserTest("diff, and the action, emulate the device for both versions", async () => {
  const nav = extra => page(`<button id="burger">Menu</button>${extra}`, `${META}<style>#x{display:none} @media (pointer:coarse){#x{display:block}}</style>`);
  const d = await compareTargets({ html: nav('<button id="x">Touch only</button>') }, { html: nav("") }, { device: "Pixel 7" });
  assert.deepEqual(d.lost.map(s => s.selector), ["#x"]);
  assert.match(toDiffMarkdown(d), /Checked as Pixel 7 emulated in Chromium/);
  await writeFile(join(dir, "a.html"), nav('<button id="x">Touch only</button>')); await writeFile(join(dir, "b.html"), nav(""));
  const env = { GITHUB_WORKSPACE: dir, GITHUB_STEP_SUMMARY: "", GITHUB_OUTPUT: "", INPUT_BEFORE: "a.html", INPUT_AFTER: "b.html" };
  const r = await run("scripts/action.mjs", [], { ...env, INPUT_DEVICE: "pixel 7" });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /Checked as Pixel 7 emulated[\s\S]*#x/);
  const wrong = await run("scripts/action.mjs", [], { ...env, INPUT_DEVICE: "Pixle 7" });
  assert.equal(wrong.code, 2); assert.match(wrong.out, /::error title=tabstop::No device is called "Pixle 7"/);
});
