import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerHooks } from "node:module";
import { readFile } from "node:fs/promises";
import { auditUrlBrowser } from "../dist/browser.js";
import * as net from "../dist/net.js";

const FIXTURES = new URL("./fixtures/browser/", import.meta.url);
let server, origin, unavailable = null, requests = 0;

before(async () => {
  server = http.createServer(async (req, res) => {
    requests++;
    const path = req.url.split("?")[0].slice(1);
    if (path === "hang") return; // never answers, so the network never goes idle
    if (path === "download") return res.writeHead(200, { "content-disposition": "attachment", "content-type": "application/zip" }).end("zip");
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
  catch (e) { if (e.code !== "BROWSER_UNAVAILABLE") throw e; unavailable = `no browser available: ${e.message}`; }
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
  globalThis.__guardForTest = net.createNetwork({ isAllowed: ip => ip === "127.0.0.2" }).startGuardProxy;
  const hooks = registerHooks({ resolve: (specifier, context, next) => specifier === "./net.js" && context.parentURL?.endsWith("browser.js?guard-test")
    ? { url: "data:text/javascript,export const startGuardProxy = globalThis.__guardForTest", shortCircuit: true } : next(specifier, context) });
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
