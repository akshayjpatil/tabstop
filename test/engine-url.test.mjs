import { test, before, after } from "node:test";
import assert from "node:assert";
import { registerHooks } from "node:module";
import { createServer } from "node:http";

// Replace the Playwright adapter so these tests decide how the "browser" behaves.
registerHooks({
  resolve: (specifier, context, next) => specifier === "./browser.js" ? { url: "stub:browser", shortCircuit: true } : next(specifier, context),
  load: (url, context, next) => url === "stub:browser"
    ? { format: "module", shortCircuit: true, source: "export const auditUrlBrowser = (...a) => globalThis.fakeBrowser(...a);" } : next(url, context),
});
const { auditHtml, auditUrl } = await import("../dist/engine.js");
const unavailable = () => { throw Object.assign(new Error("Chromium missing\nlong install banner"), { code: "BROWSER_UNAVAILABLE" }); };

let server, base, requests = [];
before(async () => {
  server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === "/old") return res.writeHead(302, { location: "/new" }).end();
    if (req.url === "/404") return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html" }).end('<html lang="en"><title>t</title><main><h1>Hi</h1></main>');
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("dom mode never touches the browser", async () => {
  globalThis.fakeBrowser = () => assert.fail("browser used");
  const r = await auditUrl(`${base}/old`, { mode: "dom" });
  assert.equal(r.mode, "dom");
  assert.equal(r.structure.headings[0].text, "Hi");
  assert.ok(!r.notes.some(n => /Browser mode was not used/.test(n)));
  await assert.rejects(auditUrl(`${base}/404`, { mode: "dom" }), /404/);
});

test("auto falls back with a note only when the browser is unavailable", async () => {
  globalThis.fakeBrowser = unavailable;
  const r = await auditUrl(base);
  assert.equal(r.mode, "dom");
  assert.match(r.notes[0], /Browser mode was not used.*Chromium missing$/);
  globalThis.fakeBrowser = () => { throw new Error("net::ERR_NAME_NOT_RESOLVED"); };
  await assert.rejects(auditUrl(base), /ERR_NAME_NOT_RESOLVED/);
});

test("browser mode fails clearly when no browser can run, and passes options through", async () => {
  globalThis.fakeBrowser = unavailable;
  await assert.rejects(auditUrl(base, { mode: "browser" }), /Browser mode was requested.*Chromium missing/);
  let seen; globalThis.fakeBrowser = async (...args) => { seen = args; return "report"; };
  const opts = { mode: "browser", allowPrivateNetwork: false };
  assert.equal(await auditUrl(base, opts), "report");
  assert.deepEqual(seen, [base, opts]);
});

test("auditing HTML makes no network requests", async () => {
  requests = [];
  const r = await auditHtml(`<html lang="en"><head><title>t</title><style>@import url(${base}/a.css);</style><link rel="stylesheet" href="${base}/b.css"></head>
    <body><main><h1>x</h1><img alt="" src="${base}/c.png"><iframe title="f" src="${base}/d"></iframe><script src="${base}/e.js"></script></main></body></html>`, "t", base);
  assert.equal(r.score, 100);
  await new Promise(done => setTimeout(done, 50));
  assert.deepEqual(requests, []);
});

test("a refused address is reported, never hidden by the DOM fallback", async () => {
  globalThis.fakeBrowser = () => { throw new Error("Blocked: 127.0.0.1 is not a public address."); };
  await assert.rejects(auditUrl(base, { allowPrivateNetwork: false }), /not a public address/);
});

test("the DOM fallback keeps the network guard on", async () => {
  requests = [];
  globalThis.fakeBrowser = unavailable;
  await assert.rejects(auditUrl(base, { allowPrivateNetwork: false }), /not a public address/);
  await assert.rejects(auditUrl(base, { allowPrivateNetwork: false, mode: "dom" }), /not a public address/);
  assert.deepEqual(requests, []);
});

test("file: URLs reach only an unguarded browser", async () => {
  let used = 0; globalThis.fakeBrowser = async () => { used++; return "report"; };
  assert.equal(await auditUrl("file:///tmp/x.html", { mode: "browser" }), "report");
  assert.equal(used, 1);
  await assert.rejects(auditUrl("file:///etc/passwd", { mode: "browser", allowPrivateNetwork: false }), /not a public address/);
  for (const mode of ["auto", "dom", undefined]) await assert.rejects(auditUrl(" FILE:///tmp/x.html", { mode }), /only be audited in browser mode/);
  assert.equal(used, 1);
});
