// Page state before a check (viewport, wait, click), HTML in a real browser, and controls that keys do not work.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { auditHtmlBrowser } from "../dist/browser.js";
import { compareTargets } from "../dist/compare.js";
import { diffFailures, toDiffMarkdown } from "../dist/diff.js";
import { auditSource } from "../dist/engine.js";
import { buildServer } from "../dist/mcp.js";
import { toMarkdown } from "../dist/report.js";
import { parseViewport } from "../dist/setup.js";
import { skipReason } from "./chromium.mjs";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const page = (body, head = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>T</title>${head}</head><body><main><h1>T</h1>${body}</main></body></html>`;
const of = (report, rule) => report.issues.filter(i => i.rule === rule).map(i => i.selector);
const focus = report => Object.fromEntries(report.tabOrder.map(s => [s.selector, s.focusVisible]));
const cli = (...args) => new Promise(resolve => execFile("node", ["dist/cli.js", ...args], { cwd }, (error, out, err) => resolve({ code: error ? error.code : 0, out, err })));

let unavailable = null, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "tabstop-setup-"));
  try { await auditHtmlBrowser(page("")); } catch (e) { unavailable = skipReason(e); }
});
after(() => rm(dir, { recursive: true, force: true }));
const browserTest = (name, fn) => test(name, { timeout: 90_000 }, async t => unavailable ? t.skip(unavailable) : fn(t));

// ---------------------------------------------------------------- Enter and Space

const custom = (id, attrs = "") => `<div id="${id}" role="button" tabindex="0" ${attrs}>${id}</div>`;

browserTest("a control that only a click works is reported although Tab reaches it", async () => {
  const r = await auditHtmlBrowser(page(`${custom("inline", 'onclick="go()"')}${custom("listener")}${custom("react")}
    <span id="plain" tabindex="0" onclick="go()" style="cursor:pointer">Plain</span>${custom("useless", 'onclick="go()" onkeydown="event.stopPropagation()"')}
    <script>listener.addEventListener("click", () => go()); react.__reactProps$x = { onClick: () => go() }; react.__reactFiber$x = { memoizedProps: { onClick() {} }, return: null };</script>`));
  assert.deepEqual(of(r, "keyboard-inoperable").sort(), ["#inline", "#listener", "#plain", "#react", "#useless"]);
  assert.match(r.issues.find(i => i.rule === "keyboard-inoperable").wcag, /^2\.1\.1/);
});

browserTest("React's own listeners on its root are told apart from the page's", async () => {
  const root = own => page(`<div id="root">${custom("save")}</div><script>root._reactListening1 = true; save.__reactProps$x = { onClick: () => go() };
    root.addEventListener("keydown", (function dispatch(name, flags, container, event) { route(event); }).bind(null, "keydown", 0, root)); ${own}</script>`);
  assert.deepEqual(of(await auditHtmlBrowser(root("")), "keyboard-inoperable"), ["#save"]);
  assert.deepEqual(of(await auditHtmlBrowser(root('root.addEventListener("keydown", e => keys(e));')), "keyboard-inoperable"), []);
});

browserTest("a control is not reported when anything could handle its keys, or when it does not act on a click", async () => {
  const r = await auditHtmlBrowser(page(`${custom("own", 'onclick="go()" onkeydown="go()"')}<div id="list">${custom("parent", 'onclick="go()"')}</div>
    ${custom("react")}${custom("focus", 'onclick="go()" onfocus="go()"')}${custom("idle")}${custom("off", 'onclick="go()" aria-disabled="true"')}
    <button onclick="go()">Native</button><a href="#x" onclick="go()">Link</a><div tabindex="0" onclick="go()" style="cursor:pointer">Card <a href="#y">Open</a></div>
    <script>list.addEventListener("keyup", () => go()); react.__reactProps$x = { onClick: () => go() };
      react.__reactFiber$x = { memoizedProps: {}, return: { memoizedProps: { onKeyDown() {} }, return: null } };</script>`));
  assert.deepEqual(of(r, "keyboard-inoperable"), []);
});

for (const target of ["document", "window"]) browserTest(`a key listener on the ${target} leaves the question open`, async () => {
  const r = await auditHtmlBrowser(page(`${custom("a", 'onclick="go()"')}<script>${target}.addEventListener("keydown", e => shortcuts(e))</script>`));
  assert.deepEqual(of(r, "keyboard-inoperable"), []);
});

browserTest("a button that became a clickable div with tabindex fails the diff", async () => {
  const d = await compareTargets({ html: page('<button id="save" onclick="go()">Save</button>') }, { html: page('<div id="save" role="button" tabindex="0" onclick="go()">Save</div>') });
  assert.deepEqual(diffFailures(d), ["inoperable"]);
  assert.match(toDiffMarkdown(d), /❌[\s\S]*No handler for Enter or Space was found on these \(1\)/);
  assert.deepEqual([d.lost, d.unreachable], [[], []]);
});

// ---------------------------------------------------------------- menus that close

/** A menu opened by a click. It closes, by script, when focus leaves it. Only the third item has a focus style. */
const MENU = page(`<button id="b" onclick="m.className = 'open'; i1.focus()">Menu</button><div id="m"><a id="i1" href="/1">One</a><a id="i2" href="/2">Two</a><a id="i3" href="/3">Three</a></div><p><a href="/after" id="after">After</a></p>
  <script>m.addEventListener("focusout", e => { if (!m.contains(e.relatedTarget)) m.className = ""; });</script>`,
"<style>#m{display:none} #m.open{display:block} #m a{outline:none;display:block;padding:8px;width:100px} #i3:focus-visible{outline:2px solid red}</style>");

browserTest("click opens a menu, whose items are walked from the first and judged by their own focus style", async () => {
  const r = await auditHtmlBrowser(MENU, { click: ["#b"] });
  assert.deepEqual(focus(r), { "#i1": false, "#i2": false, "#i3": true, "#after": true, "#b": true });
  assert.equal(r.walkEnd, "complete");
  assert.deepEqual(r.setup, { click: ["#b"] });
  assert.match(toMarkdown(r), /Checked after clicking `#b`\./);
  assert.deepEqual(focus(await auditHtmlBrowser(MENU)), { "#b": true, "#after": true });
});

browserTest("a menu that shows and hides with focus does not count as a focus indicator", async () => {
  const r = await auditHtmlBrowser(page('<div id="w"><button id="b">Menu</button><div id="m"><a id="i1" href="/1">One</a><a id="i2" href="/2">Two</a></div></div><button id="z">After</button>',
    "<style>#m{display:none} #w:focus-within #m{display:block} a{outline:none;display:block;padding:8px;width:100px} #i2:focus{background:#fd0}</style>"));
  assert.deepEqual(focus(r), { "#b": true, "#i1": false, "#i2": true, "#z": true });
});

browserTest("nothing is concluded about a lone item whose menu closes when focus moves", async () => {
  const r = await auditHtmlBrowser(MENU.replace(/<a id="i2".*?<\/a><a id="i3".*?<\/a>/, "").replace("; i1.focus()", ""), { click: ["#b"] });
  assert.equal(focus(r)["#i1"], null);
  assert.deepEqual(of(r, "focus-visible"), []);
});

browserTest("a dialog opened by request in both versions is a complete comparison", async () => {
  const dialog = inside => ({ html: page(`<button id="open" onclick="d.showModal()">Open</button><dialog id="d" aria-label="D">${inside}</dialog>`) });
  const same = await compareTargets(dialog("<button>OK</button><button>No</button>"), dialog("<button>OK</button><button>No</button>"), { click: ["#open"] });
  assert.deepEqual([same.complete, diffFailures(same)], [true, []]);
  const broken = await compareTargets(dialog("<button>OK</button><button>No</button>"), dialog("<button>OK</button>"), { click: ["#open"] });
  assert.deepEqual(diffFailures(broken), ["lost"]);
  assert.match(toDiffMarkdown(broken), /Checked after clicking `#open`/);
});

// ---------------------------------------------------------------- viewport, waiting, errors

browserTest("viewport decides which layout is walked", async () => {
  const html = page('<button id="burger">Menu</button><a id="wide" href="/a">Products</a>', "<style>#burger{display:none} @media (max-width:600px){#burger{display:inline-block} #wide{display:none}}</style>");
  assert.deepEqual(Object.keys(focus(await auditHtmlBrowser(html))), ["#wide"]);
  assert.deepEqual(Object.keys(focus(await auditHtmlBrowser(html, { viewport: { width: 390, height: 844 } }))), ["#burger"]);
});

browserTest("waitFor waits for late content; a step that cannot be done is an error, and says which version", async () => {
  const late = page('<button>A</button><script>setTimeout(() => document.querySelector("main").insertAdjacentHTML("beforeend", "<button id=late>Late</button>"), 2500)</script>');
  assert.ok("#late" in focus(await auditHtmlBrowser(late, { waitFor: "#late" })));
  const two = page('<button class="x">A</button><button class="x">B</button>');
  await assert.rejects(auditHtmlBrowser(two, { click: [".x"] }), /Could not click "\.x": 2 elements match/);
  await assert.rejects(compareTargets({ html: MENU }, { html: two }, { click: ["#b"] }), /^Error: New version: Could not click "#b": no matching element/);
});

test("a requested state is never silently dropped by falling back to DOM mode", async () => {
  await assert.rejects(auditSource("<p>x</p>", { mode: "dom", click: ["p"] }), /need browser mode/);
});

test("parseViewport takes WIDTHxHEIGHT only", () => {
  assert.deepEqual(parseViewport("390x844", "v"), { width: 390, height: 844 });
  for (const bad of ["", "390", "390x", "0x0", "199x800", "390x99999", "axb", "390x844x2"]) assert.throws(() => parseViewport(bad, "--viewport"), /--viewport must be WIDTHxHEIGHT/, bad);
});

// ---------------------------------------------------------------- HTML source

browserTest("HTML source runs its scripts, but reaches neither local files nor, when guarded, private addresses", async () => {
  let hits = 0;
  const server = http.createServer((_, res) => { hits++; res.writeHead(200, { "access-control-allow-origin": "*" }).end("ok"); });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  await writeFile(join(dir, "secret.html"), "<h2>secret</h2><button>secret</button>");
  try {
    const local = `http://127.0.0.1:${server.address().port}`;
    const html = page(`<div id="out"></div><iframe title="f" src="${pathToFileURL(join(dir, "secret.html"))}"></iframe><img alt="" src="${local}/i.png"><script src="${local}/s.js"></script>
      <script>fetch("${local}/").catch(() => {}); const b = document.createElement("button"); b.textContent = "made by script"; out.append(b);</script>`);
    const reports = [await auditHtmlBrowser(html, { allowPrivateNetwork: false })];
    assert.equal(hits, 0);
    reports.push(await auditHtmlBrowser(html));
    for (const r of reports) {
      assert.ok(r.tabOrder.some(s => s.name === "made by script"));
      assert.doesNotMatch(JSON.stringify(r.tabOrder), /secret/);
    }
  } finally { server.closeAllConnections(); server.close(); }
});

browserTest("a component is not blamed for lacking what a page has", async () => {
  const part = await auditHtmlBrowser("<button>Save</button>"), whole = await auditHtmlBrowser("<html><body><button>Save</button></body></html>");
  assert.deepEqual(part.issues, []);
  assert.match(part.notes.join(" "), /audited as a component/);
  assert.ok(of(whole, "heading-h1").length);
});

// ---------------------------------------------------------------- command line and MCP

test("page options are checked before anything runs", async () => {
  const file = "test/fixtures/accessible.html";
  await Promise.all([[["audit", file, "--viewport", "big"], /WIDTHxHEIGHT/], [["audit", file, "--click", "a", "--mode", "dom"], /--mode dom/], [["audit", file, "--click", " "], /needs a selector/],
    [["mcp", "--click", "a"], /does not apply/], [["diff", file, file, "--viewport", "1x1"], /200 to 4000/]].map(async ([args, message]) => {
    const r = await cli(...args);
    assert.equal(r.code, 2, args.join(" ")); assert.match(r.err, message); assert.equal(r.out, "");
  }));
});

browserTest("the command line uses a browser for page options, also on a local file", async () => {
  await writeFile(join(dir, "menu.html"), MENU);
  const r = await cli("audit", join(dir, "menu.html"), "--click", "#b", "--viewport", "390x844", "--json", "--min-score", "0");
  assert.equal(r.code, 0, r.err);
  const report = JSON.parse(r.out);
  assert.deepEqual([report.mode, report.setup], ["browser", { viewport: { width: 390, height: 844 }, click: ["#b"] }]);
  assert.ok("#i1" in focus(report));
});

browserTest("the action passes its page options on", async () => {
  await writeFile(join(dir, "a.html"), MENU); await writeFile(join(dir, "b.html"), MENU.replace(/<a id="i2".*?<\/a>/, ""));
  const env = { ...process.env, GITHUB_WORKSPACE: dir, GITHUB_STEP_SUMMARY: "", GITHUB_OUTPUT: "", INPUT_BEFORE: "a.html", INPUT_AFTER: "b.html", INPUT_CLICK: "#b\n", INPUT_VIEWPORT: "800x600" };
  const r = await new Promise(resolve => execFile("node", [join(cwd, "scripts/action.mjs")], { env }, (error, out) => resolve({ code: error?.code ?? 0, out })));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /at 800×600px, after clicking `#b`/);
  assert.match(r.out, /Lost: Tab no longer reaches these \(1\)[\s\S]*#i2/);
});

async function connect(options) {
  const client = new Client({ name: "test", version: "0" }), [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([buildServer(options).connect(a), client.connect(b)]);
  return (name, args) => client.callTool({ name, arguments: args });
}

test("MCP: keyboard_diff wants exactly one source for each version, and tools pass the page state on", async () => {
  const seen = [];
  const call = await connect({ allowPrivateNetwork: false, run: async (name, args) => { seen.push([name, args]); throw new Error("stub"); } });
  for (const args of [{}, { before_html: "a" }, { before_html: "a", before_url: "https://a.test", after_html: "b" }]) assert.match((await call("keyboard_diff", args)).content[0].text, /exactly one of/);
  assert.equal(seen.length, 0);
  await call("keyboard_diff", { before_url: "https://a.test", after_html: "b", click: ["#m"], viewport: "390x844", wait_for: "nav", device: "Pixel 7", press_keys: true });
  const setup = { device: "Pixel 7", viewport: { width: 390, height: 844 }, waitFor: "nav", click: ["#m"], pressKeys: true };
  await call("audit_html", { html: "x" }); await call("audit_html", { html: "x", click: ["#m"] }); await call("keyboard_walkthrough", { html: "x" });
  assert.deepEqual(seen, [["compareTargets", ["https://a.test", { html: "b" }, { allowPrivateNetwork: false, ...setup }]],
    ["auditSource", ["x", { mode: "dom", allowPrivateNetwork: false }]], ["auditSource", ["x", { mode: "browser", allowPrivateNetwork: false, click: ["#m"] }]],
    ["auditSource", ["x", { mode: "auto", allowPrivateNetwork: false }]]]);
  assert.match((await call("audit_url", { url: "https://a.test", viewport: "huge" })).content[0].text, /WIDTHxHEIGHT/);
});

browserTest("MCP: keyboard_diff compares two pieces of HTML", async () => {
  const call = await connect({ allowPrivateNetwork: false });
  const r = await call("keyboard_diff", { before_html: "<button>Save</button><button>Close</button>", after_html: '<button>Save</button><div onclick="close()" style="cursor:pointer">Close</div>', format: "json" });
  assert.deepEqual(JSON.parse(r.content[0].text).failed, ["lost", "unreachable"]);
});
