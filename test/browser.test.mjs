import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerHooks } from "node:module";
import { readFile } from "node:fs/promises";
import { auditUrlBrowser } from "../dist/browser.js";
import * as net from "../dist/net.js";
import { skipReason } from "./chromium.mjs";

const FIXTURES = new URL("./fixtures/browser/", import.meta.url);

const page = (body, head = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title>${head}</head><body>${body}</body></html>`;
const element = (name, shadow) => `customElements.define("${name}", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = \`${shadow}\`; } });`;
const rows = (n, row) => page(`<main><h1>Rows</h1>${Array.from({ length: n }, (_, i) => `<div>${row(i)}</div>`).join("")}</main>`);
const BROKEN = "<h2>Drawer</h2><h5>Deep</h5><button></button><input><a href='/x'><i></i></a><img src='data:,'>";
/** Links without a focus style, beside a clock that ticks every `ms`, and one link that has a style. */
const clock = ms => page(`<main><h1>x</h1><div id="clock" style="position:fixed;right:20px;top:20px;font:60px monospace"></div>${Array.from({ length: 6 }, (_, i) => `<p><a href="/${i}">Link ${i}</a></p>`).join("")}
  <p><a href="/ok" id="ok">Styled</a></p></main><script>let n = 100000; const tick = () => { clock.textContent = n += 7; }; tick(); setInterval(tick, ${ms});</script>`, "<style>a{outline:none} #ok:focus{outline:3px solid red}</style>");
/** The same clock, `right` pixels from the edge and starting at `from`. It ticks as focus leaves, as it comes back and 900 ms
 *  later: how a clock that shows seconds can fall on a busy machine. Its place and digits decide what of it is judged together. */
const inStep = (right, from) => clock(1e9).replace("n = 100000", `n = ${from}`).replace("right:20px", `right:${right}px`).replace("</body>", `<script>let next; const step = () => { tick(); clearTimeout(next); next = setTimeout(tick, 900); };
  for (const a of document.querySelectorAll("a")) { a.onblur = step; a.onfocus = step; }</script></body>`);
/** Pages small enough to read here. Served as /<key>. */
const PAGES = {
  "hidden-by-link": page(`<div class="drawer">${BROKEN}</div><main><h1>Hi</h1></main>`, '<link rel="stylesheet" href="/drawer.css">'),
  "hidden-by-script": page(`<div class="drawer">${BROKEN}</div><main><h1>Hi</h1></main><script>const s = document.createElement("style"); document.head.append(s); s.sheet.insertRule(".drawer{display:none}");</script>`),
  "shadow-app": page(`<my-app></my-app><script>${element("my-app", '<main><h1>App</h1><my-title></my-title><h3>Third</h3><a href="/a">About us</a></main>')}${element("my-title", "<h2>Second</h2>")}</script>`),
  "slots": page(`<main style="display:contents"><h1>Hi</h1><x-card><h3 slot="b">Third</h3><h2 slot="a">Second</h2></x-card> <a href="/a"><x-icon></x-icon></a> <button><x-label></x-label></button></main><script>
    ${element("x-card", '<slot name="a"></slot><slot name="b"></slot>')}${element("x-icon", '<svg role="img" aria-label="Cart" width="30" height="30"></svg>')}${element("x-label", "<span>Send</span>")}</script>`),
  "noscript": page("<main><h1>Shop</h1></main>", '<noscript><img src="data:,pixel"></noscript><link rel="stylesheet" href="/drawer.css">'),
  "live-problems": `<!doctype html><html><body><my-part></my-part><input><img data-tabstop-todo alt="" src="data:,"><script>${element("my-part", '<h2>Two</h2><h4>Four</h4><a href="/a" tabindex="4">Click here</a>')}</script></body></html>`,
  "rows": rows(2500, i => `<span onclick="pick()">pick ${i}</span>`),
  "field-children": page('<main><h1>x</h1><form><p><label>Adults <input name="adults"></label></p><label>Kids <input name="children"></label><label>M <input name="matches"></label><label>R <input name="getRootNode"></label><button>Go</button></form></main>'),
  "field-parent-node": page('<main><h1>x</h1><form><label>A <input name="parentNode"></label><button>Go</button></form></main>'),
  "analytics": page(`<main><h1 id="h">Hi</h1><p id="p">Short text</p><img id="i" alt="Hero" src="data:," width="200" height="80"><button>Save</button></main>
    <script>for (const id of ["h", "p", "i"]) document.getElementById(id).addEventListener("click", () => window.dataLayer?.push(id));</script>`),
  "leaky-modal": page('<main><h1>x</h1><button id="behind">Behind</button></main><div id="d" role="dialog" aria-modal="true" aria-label="X" style="position:fixed;top:90px;background:#fff"><button>OK</button></div>'),
  "closed-drawer": page('<main><h1>x</h1><button>Open</button></main><div role="dialog" aria-modal="true" aria-label="X" style="position:fixed;top:0;width:200px;height:200px;transform:translateX(-300px)"><p>Closed</p></div>'),
  "placeholders": page('<main><h1>x</h1><input id="bad" placeholder="Name"><label>Mail <input placeholder="a@b.c"></label><input aria-label="City" placeholder="Pune"><input hidden placeholder="x"></main>'),
  "own-values": page(`<main><h1>x</h1><label>Item 1 quantity <input value="1"></label><label>Address <input value="d"></label><label>Email <input value="Email"></label>
    <label><input type="checkbox"> Remind me 1 day before, <input value="1" aria-label="Times"> times</label><label><input type="checkbox" aria-label="Plan 9"> <input value="9" aria-label="Seats"></label>
    <label><input type="checkbox"> Code <input value="s3cret" aria-label="Code"></label><span id="pin">Pin</span><input id="self" value="4321" aria-labelledby="pin self"></main>`),
  "clock-fast": clock(130), "clock-slow": clock(1000),
  "clock-in-step-20": inStep(20, 100000), "clock-in-step-29": inStep(29, 100014),
  "far-indicator": page(`<main><h1>x</h1><button id="b">Go</button><div id="far" style="position:fixed;right:20px;bottom:20px;width:60px;height:60px"></div></main>
    <script>b.onfocus = () => far.style.background = "red"; b.onblur = () => far.style.background = "";</script>`, "<style>button{outline:none}</style>"),
  "once-only": page(`<main><h1>x</h1><button id="b">Go</button><div id="far" style="position:fixed;right:20px;bottom:20px;width:60px;height:60px"></div></main>
    <script>onkeyup = () => far.style.background = "red"; b.onblur = () => far.style.background = "";</script>`, "<style>button{outline:none}</style>"),
  "freezes": page(`<h2>No h1</h2><button id="one">One</button><button onfocus="for(;;);">Two</button>`),
  "small-targets": page('<main><h1>x</h1><div style="font-size:0"><button class="t" aria-label="A"></button><button class="t" aria-label="B"></button></div></main>', "<style>.t{width:14px;height:14px;padding:0;border:0}</style>"),
};
let server, origin, unavailable = null, requests = 0;

before(async () => {
  server = http.createServer(async (req, res) => {
    requests++;
    const path = req.url.split("?")[0].slice(1);
    if (path === "hang") return; // never answers, so the network never goes idle
    if (path === "download") return res.writeHead(200, { "content-disposition": "attachment", "content-type": "application/zip" }).end("zip");
    if (path === "drawer.css") return res.writeHead(200, { "content-type": "text/css" }).end(".drawer{display:none}");
    if (Object.hasOwn(PAGES, path)) return res.writeHead(200, { "content-type": "text/html" }).end(PAGES[path]);
    if (path === "broken") return res.writeHead(503).end("<h1>Down</h1>");
    try {
      const html = (await readFile(new URL(path, FIXTURES), "utf8")).replace("__CROSS__", `http://localhost:${server.address().port}`);
      const headers = { "content-type": "text/html" };
      if (path === "csp.html") headers["content-security-policy"] = "default-src 'none'; style-src 'unsafe-inline'; require-trusted-types-for 'script'";
      res.writeHead(200, headers).end(html);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, r));
  origin = `http://127.0.0.1:${server.address().port}`;
  try { await auditUrlBrowser(`${origin}/csp.html`); }
  catch (e) { unavailable = skipReason(e); }
});
after(() => { server.closeAllConnections(); server.close(); });

function browserTest(name, fn) {
  test(name, { timeout: 90_000 }, async t => unavailable ? t.skip(unavailable) : fn(t));
}
const audit = page => auditUrlBrowser(`${origin}/${page}`);
const of = (report, rule) => report.issues.filter(i => i.rule === rule && i.source === "tabstop").map(i => i.selector);
const order = report => report.tabOrder.map(s => s.selector);

browserTest("walks every stop, even when links share a name, and describes each truthfully", async () => {
  const r = await audit("repeated-links.html");
  assert.equal(r.mode, "browser");
  assert.deepEqual(r.tabOrder.map(s => s.name), ["Edit", "Edit", "Edit", "Password", "City", "Save draft", "More", "Dark mode", "One", "Two"]);
  assert.equal(new Set(order(r)).size, r.tabOrder.length, "selectors are unique");
  assert.deepEqual(r.tabOrder.map(s => s.index), r.tabOrder.map((_, i) => i + 1));
  const toggle = r.tabOrder[7];
  assert.deepEqual([toggle.tag, toggle.role, toggle.tabindex], ["span", "switch", 0]);
  assert.deepEqual([r.tabOrder[0].tag, r.tabOrder[0].role, r.tabOrder[0].tabindex], ["a", "link", null]);
  assert.doesNotMatch(JSON.stringify([r.tabOrder, r.issues]), /hunter2secret|typed-city/);
  assert.deepEqual(of(r, "keyboard-trap"), []);
});

browserTest("accepts every kind of rendered focus indicator", async () => {
  const r = await audit("focus-good.html");
  assert.deepEqual(r.tabOrder.filter(s => s.focusVisible !== true), []);
  assert.ok(order(r).includes("#child"), "submenu shown by :focus-within is walked");
  assert.deepEqual(of(r, "focus-visible"), []);
});

browserTest("reports stops whose rendering does not change on focus", async () => {
  const r = await audit("focus-bad.html");
  assert.deepEqual(of(r, "focus-visible").sort(), ["#clipped", "#offscreen", "#shadow", "#transparent"]);
  assert.equal(r.tabOrder.find(s => s.selector === "#ok").focusVisible, true);
});

browserTest("draws no conclusion when something next to the control keeps moving", async () => {
  const r = await audit("noise.html");
  assert.deepEqual(r.tabOrder.map(s => s.focusVisible), [null, false]);
  assert.deepEqual(of(r, "focus-visible"), ["#still"]);
  assert.match(r.notes.join(" "), /could not be determined at 1 /);
});

for (const speed of ["fast", "slow"]) browserTest(`a ${speed} clock elsewhere on the page does not pass for a focus indicator`, async () => {
  const r = await audit(`clock-${speed}`);
  assert.deepEqual(r.tabOrder.map(s => s.focusVisible), [...Array(6).fill(false), true]);
});

for (const right of [20, 29]) browserTest(`a clock ${right}px from the edge that ticks both as focus leaves and as it comes back does not pass for a focus indicator`, async () => {
  const r = await audit(`clock-in-step-${right}`);
  assert.deepEqual(r.tabOrder.map(s => s.focusVisible), [...Array(6).fill(false), true]);
});

browserTest("an indicator drawn away from the control counts when it follows focus, and is left open when it does not come back", async () => {
  assert.deepEqual((await audit("far-indicator")).tabOrder.map(s => s.focusVisible), [true]);
  assert.deepEqual((await audit("once-only")).tabOrder.map(s => s.focusVisible), [null]);
});

browserTest("a field's name keeps text that matches its value, and still leaves out what other fields hold", async () => {
  const r = await audit("own-values");
  assert.deepEqual(r.tabOrder.map(s => s.name), ["Item 1 quantity", "Address", "Email", "Remind me 1 day before, times", "Times", "Plan 9", "Seats", "Code", "Code", "Pin"]);
  assert.doesNotMatch(JSON.stringify(r), /s3cret|4321/);
});

browserTest("an audit that runs out of time reports what it had, and says so", async () => {
  const r = await auditUrlBrowser(`${origin}/freezes`, {}, { runTimeoutMs: 5000 });
  assert.ok(r.issues.some(i => i.rule === "heading-h1"), "content findings are kept");
  assert.deepEqual(order(r), ["#one"]);
  assert.deepEqual([r.walkEnd, r.mouseOnlyChecked], ["capped", false]);
  assert.match(r.notes.join(" "), /ran out of time/);
  // With nothing collected yet there is no report to give.
  await assert.rejects(auditUrlBrowser(`${origin}/freezes`, {}, { runTimeoutMs: 20 }), /timed out/);
});

browserTest("recognises the wrap-around on a page that rebuilds its DOM on focus", async () => {
  assert.deepEqual((await audit("rerender.html")).tabOrder.map(s => s.name), ["A", "B", "C"]);
});

browserTest("measurement replaces the static outline:none heuristic", async () => {
  assert.deepEqual(of(await audit("heuristic-good.html"), "focus-visible"), []);
});

browserTest("finds a trap that Tab, Shift+Tab and Escape cannot leave", async () => {
  const r = await audit("trap.html");
  const [trap, ...rest] = r.issues.filter(i => i.rule === "keyboard-trap");
  assert.equal(rest.length, 0);
  assert.equal(trap.severity, "critical");
  assert.match(trap.wcag, /^2\.1\.2/);
  assert.match(trap.message, /#t1, #t2/);
  assert.deepEqual(of(r, "keyboard-unreachable"), ["#mouse"], "controls behind the trap are not separately blamed");
  assert.equal(r.issues[0].severity, "critical");
});

browserTest("finds a trap that refocuses one element on blur", async () => {
  const r = await audit("trap-blur.html");
  assert.deepEqual(of(r, "keyboard-trap"), ["#stuck"]);
});

browserTest("a loop only Shift+Tab can leave is serious, not critical", async () => {
  const r = await audit("trap-forward.html");
  assert.deepEqual(r.issues.filter(i => i.rule === "keyboard-trap").map(i => i.severity), ["serious"]);
});

browserTest("an editor released by Escape is noted, not reported, and the walk continues", async () => {
  const r = await audit("editor-escape.html");
  assert.deepEqual(of(r, "keyboard-trap"), []);
  assert.ok(order(r).includes("#after"));
  assert.match(r.notes.join(" "), /Escape/);
});

browserTest("open modals are not traps, and the page behind them is not blamed", async () => {
  for (const page of ["modal-aria.html", "modal-native.html"]) {
    const r = await audit(page);
    assert.deepEqual(order(r).sort(), ["#m1", "#m2"], page);
    assert.deepEqual(of(r, "keyboard-trap"), [], page);
    assert.deepEqual(of(r, "keyboard-unreachable"), [], page);
    assert.match(r.notes.join(" "), /dialog/, page);
  }
});

browserTest("reports controls a mouse can use but Tab never reaches", async () => {
  const r = await audit("mouse-only.html");
  assert.deepEqual(of(r, "keyboard-unreachable").sort(), ["#blurs", "#inline", "#listener", "#nohref", "#react", "#removed", "#role", "#tabs"]);
  assert.ok(order(r).includes("#last"), "an element that drops focus does not end the walk");
  for (const i of r.issues.filter(i => i.rule === "keyboard-unreachable")) { assert.match(i.wcag, /^2\.1\.1/); assert.ok(i.fix); }
});

browserTest("does not report composites, labels, delegated listeners or duplicates as unreachable", async () => {
  const r = await audit("mouse-ok.html");
  assert.deepEqual(r.issues.filter(i => i.rule === "keyboard-unreachable").map(i => i.html), []);
  assert.deepEqual(of(r, "keyboard-trap"), []);
});

browserTest("reports focus entirely hidden behind a fixed bar only", async () => {
  const r = await audit("obscured.html");
  assert.deepEqual(of(r, "focus-obscured"), ["#under"]);
  assert.match(r.issues.find(i => i.rule === "focus-obscured").message, /#banner/);
  assert.deepEqual(of(r, "focus-visible"), []);
});

browserTest("target size honours the exceptions and is reported once per element", async () => {
  const r = await audit("target-size.html");
  const small = r.issues.filter(i => i.rule === "target-size").map(i => i.selector).sort();
  assert.deepEqual(small, ["#crowd1", "#crowd2", "#crowd3"]);
});

browserTest("walks through iframes, shadow roots and multi-part fields", async () => {
  const r = await audit("frames.html"), stops = order(r);
  assert.equal(stops[0], "#before");
  assert.equal(stops.at(-1), "#end");
  for (const s of ["#same >>> #in1", "#same >>> #in2", "#cross >>> button", "#when"]) assert.ok(stops.includes(s), `${s} in ${stops}`);
  assert.equal(stops.filter(s => s.startsWith("x-open >>> ")).length, 2);
  assert.equal(stops.filter(s => s === "x-closed").length, 1);
  assert.deepEqual(of(r, "keyboard-trap"), []);
  assert.deepEqual(of(r, "focus-visible"), ["#same >>> #in1"]);
  assert.equal(of(r, "keyboard-unreachable").length, 1);
  assert.match(of(r, "keyboard-unreachable")[0], /^#same >>> div/);
  assert.match(r.notes.join(" "), /cross-origin/);
});

browserTest("runs axe-core in the live page under a strict CSP, so contrast is measured", async () => {
  const r = await audit("csp.html");
  assert.ok(r.issues.some(i => i.rule === "color-contrast" && i.source === "axe"));
  assert.equal(r.tabOrder.length, 1);
});

browserTest("dialogs, popups, downloads and endless requests do not hang the audit", async () => {
  const started = Date.now(), r = await audit("noisy.html");
  assert.deepEqual(order(r).sort(), ["#a", "#b", "#c", "#d", "#e"]);
  assert.ok(Date.now() - started < 30_000);
});

browserTest("says so when the walk is capped", async () => {
  const r = await audit("many.html");
  assert.ok(r.tabOrder.length <= 200 && r.tabOrder.length > 50, String(r.tabOrder.length));
  assert.match(r.notes.join(" "), /capped/);
});

browserTest("content that external CSS or insertRule hides is not reported", async () => {
  for (const path of ["hidden-by-link", "hidden-by-script", "noscript"]) assert.deepEqual((await audit(path)).issues.map(i => i.rule), [], path);
});

browserTest("headings, landmarks and names are read through shadow roots and slots, in rendered order", async () => {
  const app = await audit("shadow-app");
  assert.deepEqual(app.issues.map(i => i.rule), []);
  assert.deepEqual(app.structure, { landmarks: ["main"], headings: [{ level: 1, text: "App" }, { level: 2, text: "Second" }, { level: 3, text: "Third" }] });
  const slots = await audit("slots");
  assert.deepEqual(slots.issues.map(i => i.rule), []);
  assert.deepEqual(slots.structure.headings.map(h => h.text), ["Hi", "Second", "Third"]);
});

browserTest("structure problems in the live page are reported once each", async () => {
  const r = await audit("live-problems");
  assert.deepEqual(r.issues.map(i => i.rule).sort(), ["document-title", "heading-h1", "heading-order", "html-has-lang", "image-alt", "label", "landmark-main", "link-purpose", "positive-tabindex"]);
  assert.equal(r.issues.find(i => i.rule === "positive-tabindex").selector, "my-part >>> a");
  assert.match(r.issues.find(i => i.rule === "image-alt").message, /data-tabstop-todo/);
});

browserTest("thousands of mouse-only controls are reported quickly, and the list says it is cut short", async () => {
  const started = Date.now(), r = await audit("rows");
  assert.equal(of(r, "keyboard-unreachable").length, 50);
  assert.match(r.notes.join(" "), /2500 controls .* first 50/);
  assert.ok(Date.now() - started < 30_000, `${Date.now() - started} ms`);
});

browserTest("a mouse-only check that fails is said so, not passed as clean", async () => {
  // The page breaks a DOM method that the check relies on, once the walk has started.
  PAGES["breaks-check"] = page(`<main><h1>x</h1><button onfocus="Element.prototype.checkVisibility = () => { throw new Error('no') }">A</button></main>`);
  const r = await audit("breaks-check");
  assert.match(r.notes.join(" "), /[Mm]ouse-only controls were not checked/);
});

browserTest("form fields named after DOM properties do not break the audit", async () => {
  const r = await audit("field-children");
  assert.deepEqual(r.tabOrder.map(s => s.name), ["Adults", "Kids", "M", "R", "Go"]);
  assert.deepEqual(r.issues.map(i => i.rule), []);
  // axe itself never returns on this one: it is stopped, and the notes describe a browser run, not DOM mode.
  const frozen = await audit("field-parent-node");
  assert.deepEqual(frozen.tabOrder.map(s => s.name), ["A", "Go"]);
  assert.match(frozen.notes.join(" "), /axe-core could not run in the live page/);
  assert.doesNotMatch(frozen.notes.join(" "), /DOM mode|visible focus were not measured/);
});

browserTest("click listeners on things that do not look clickable are a note, not an issue", async () => {
  const r = await audit("analytics");
  assert.deepEqual(r.issues.map(i => i.rule), []);
  assert.match(r.notes.join(" "), /3 element\(s\).*#h, #p, #i/);
});

browserTest("a modal that lets focus out is reported as such; an off-screen drawer is no modal", async () => {
  const leaky = await audit("leaky-modal");
  const [escape] = leaky.issues.filter(i => i.rule === "modal-focus-escape");
  assert.deepEqual([escape.selector, escape.severity], ["#d", "moderate"]);
  assert.match(escape.message, /1 control\(s\).*#behind/);
  assert.doesNotMatch(leaky.notes.join(" "), /only its contents|Only the dialog/);
  const closed = await audit("closed-drawer");
  assert.deepEqual([closed.issues.map(i => i.rule), closed.notes], [[], []]);
});

browserTest("target-size has the same severity from axe and from the walk", async () => {
  const small = (await audit("small-targets")).issues.filter(i => i.rule === "target-size");
  assert.deepEqual(small.map(i => i.severity), ["serious", "serious"]);
  assert.doesNotMatch(await readFile(new URL("../src/browser.ts", import.meta.url), "utf8"), /"target-size", "moderate"/);
});

browserTest("a placeholder alone is not a label", async () => {
  assert.deepEqual(of(await audit("placeholders"), "form-label"), ["#bad"]);
});

browserTest("audits a local file", async () => {
  const r = await auditUrlBrowser(new URL("trap.html", FIXTURES).href);
  assert.deepEqual(of(r, "keyboard-trap"), ["#t2"]);
});

browserTest("failed loads throw ordinary errors", async () => {
  await assert.rejects(audit("broken"), e => /503/.test(e.message) && e.code !== "BROWSER_UNAVAILABLE");
  await assert.rejects(auditUrlBrowser("http://127.0.0.1:1/"), e => e.code !== "BROWSER_UNAVAILABLE");
});

browserTest("guarded mode never reaches a loopback server and says why", async () => {
  const seen = requests, port = server.address().port, guarded = { allowPrivateNetwork: false };
  for (const url of [`${origin}/csp.html`, `http://localhost:${port}/csp.html`, `http://[::1]:${port}/csp.html`, `https://127.0.0.1:${port}/`])
    await assert.rejects(auditUrlBrowser(url, guarded), e => /not a public address/.test(e.message) && e.code !== "BROWSER_UNAVAILABLE", url);
  assert.equal(requests, seen);
});

test("no playwright-core, or no browser that starts, is reported as BROWSER_UNAVAILABLE", async () => {
  globalThis.__launches = [];
  const broken = "data:text/javascript,export const chromium = { launch(o) { globalThis.__launches.push(o.executablePath || o.channel || 'default'); throw new Error('no'); } }";
  const hooks = registerHooks({ resolve: (specifier, context, next) => {
    if (specifier !== "playwright-core") return next(specifier, context);
    if (context.parentURL.endsWith("?no-playwright")) throw new Error("not installed");
    return { url: broken, shortCircuit: true };
  } });
  const before = process.env.TABSTOP_CHROMIUM_PATH;
  process.env.TABSTOP_CHROMIUM_PATH = "/custom/chromium";
  try {
    const missing = await import("../dist/browser.js?no-playwright"), unlaunchable = await import("../dist/browser.js?no-browser");
    await assert.rejects(missing.auditUrlBrowser("http://example.com/"), { code: "BROWSER_UNAVAILABLE", message: /npm install playwright-core/ });
    await assert.rejects(unlaunchable.auditUrlBrowser("http://example.com/"), { code: "BROWSER_UNAVAILABLE", message: /TABSTOP_CHROMIUM_PATH/ });
    assert.deepEqual(globalThis.__launches, ["/custom/chromium", "default", "chrome", "msedge"]);
  } finally {
    hooks.deregister(); delete globalThis.__launches;
    if (before === undefined) delete process.env.TABSTOP_CHROMIUM_PATH; else process.env.TABSTOP_CHROMIUM_PATH = before;
  }
});

/** Loads a copy of browser.js whose Playwright records how it was launched, and cannot start with the sandbox on. */
async function launchesWith(env) {
  const seen = globalThis.__sandboxes = [];
  const fake = `data:text/javascript,export const chromium = { launch(o) { globalThis.__sandboxes.push(o.chromiumSandbox);
    throw new Error(o.chromiumSandbox ? 'closed\\nBrowser logs:\\nChromium sandboxing failed!' : 'no'); } }`;
  const hooks = registerHooks({ resolve: (specifier, context, next) => specifier === "playwright-core" ? { url: fake, shortCircuit: true } : next(specifier, context) });
  const before = process.env.TABSTOP_NO_SANDBOX;
  if (env === undefined) delete process.env.TABSTOP_NO_SANDBOX; else process.env.TABSTOP_NO_SANDBOX = env;
  try {
    const { auditUrlBrowser: launch } = await import("../dist/browser.js?sandbox-test");
    const error = await launch("http://example.com/").then(() => null, e => e);
    return { sandboxes: [...new Set(seen)], error };
  } finally {
    hooks.deregister(); delete globalThis.__sandboxes;
    if (before === undefined) delete process.env.TABSTOP_NO_SANDBOX; else process.env.TABSTOP_NO_SANDBOX = before;
  }
}

test("Chromium's sandbox is on unless TABSTOP_NO_SANDBOX=1, and is never dropped silently", async () => {
  for (const env of [undefined, "", "0", "false"]) {
    const { sandboxes, error } = await launchesWith(env);
    assert.deepEqual(sandboxes, [true], String(env));
    assert.equal(error.code, "BROWSER_UNAVAILABLE");
    assert.match(error.message.split("\n")[0], /sandbox.*TABSTOP_NO_SANDBOX=1/, "the first line, which reports quote, names the cause");
  }
  assert.deepEqual((await launchesWith("1")).sandboxes, [false]);
});

test("guarded mode refuses other schemes", async () => {
  await assert.rejects(auditUrlBrowser("file:///etc/passwd", { allowPrivateNetwork: false }), /Only http/);
});

// Loads a second copy of browser.js whose guard is the real proxy with a test address policy: 127.0.0.2 stands in
// for the public internet, while 127.0.0.1 stays private.
browserTest("guarded mode blocks redirects, embeds and scripts that point at a private address", async t => {
  const pages = {
    "/ok": "<h1>Fine</h1><button>Go</button>",
    "/embed": `<h1>x</h1><iframe src="${origin}/csp.html"></iframe><img src="${origin}/img"><link rel="stylesheet" href="${origin}/css"><button>Go</button>
      <script>fetch("${origin}/fetch").catch(() => {}); new WebSocket("${origin.replace("http", "ws")}/ws"); navigator.sendBeacon("${origin}/beacon"); open("${origin}/popup")</script>`,
    "/script": `<script>location.href = "${origin}/csp.html"</script>`,
    "/meta": `<meta http-equiv="refresh" content="0;url=${origin}/csp.html">`,
    "/script-https": `<script>location.href = "https://127.0.0.1:${server.address().port}/"</script>`,
  };
  const open = http.createServer((req, res) => req.url === "/redirect" ? res.writeHead(302, { location: `${origin}/csp.html` }).end()
    : res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><html lang="en"><title>t</title>${pages[req.url]}`));
  const listening = await new Promise(r => { open.once("error", () => r(false)); open.listen(0, "127.0.0.2", () => r(true)); });
  if (!listening) return t.skip("127.0.0.2 is not available on this system");
  globalThis.__guardForTest = net.createNetwork({ isAllowed: ip => ip === "127.0.0.2" });
  const hooks = registerHooks({ resolve: (specifier, context, next) => specifier === "./net.js" && context.parentURL?.endsWith("browser.js?guard-test")
    ? { url: "data:text/javascript,export const { startGuardProxy, startGate } = globalThis.__guardForTest", shortCircuit: true } : next(specifier, context) });
  try {
    const { auditUrlBrowser: guardedAudit } = await import("../dist/browser.js?guard-test");
    const visit = path => guardedAudit(`http://127.0.0.2:${open.address().port}${path}`, { allowPrivateNetwork: false });
    const seen = requests;
    assert.equal((await visit("/ok")).tabOrder.length, 1, "allowed addresses still work through the proxy");
    assert.ok((await visit("/embed")).tabOrder.some(s => s.name === "Go"));
    for (const path of ["/redirect", "/script", "/meta", "/script-https"]) await assert.rejects(visit(path), /not a public address/, path);
    assert.equal(requests, seen, "the private server was never contacted");
  } finally { hooks.deregister(); delete globalThis.__guardForTest; open.closeAllConnections(); open.close(); }
});
