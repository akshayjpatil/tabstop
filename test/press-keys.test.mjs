// Pressing Enter and Space for real: what counts as working, and that nothing a control does gets out.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { auditHtmlBrowser, auditUrlBrowser } from "../dist/browser.js";
import { compareTargets } from "../dist/compare.js";
import { diffFailures, toDiffMarkdown } from "../dist/diff.js";
import { auditSource } from "../dist/engine.js";
import { startGate } from "../dist/net.js";
import { toMarkdown } from "../dist/report.js";
import { auditStorybook } from "../dist/storybook.js";
import { skipReason } from "./chromium.mjs";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const page = (body, head = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>T</title>${head}</head><body><main><h1>T</h1>${body}<p id="out"></p></main></body></html>`;
const custom = (id, role = "button", attrs = "") => `<div id="${id}"${role ? ` role="${role}"` : ""} tabindex="0" style="cursor:pointer" ${attrs}>${id}</div>`;
const SAY = "<script>const say = t => { out.textContent += t; }; const keys = (el, ...names) => el.addEventListener('keydown', e => { if (names.includes(e.key)) say(el.id); });</script>";
const dead = report => report.issues.filter(i => i.rule === "keyboard-inoperable");
const at = report => dead(report).map(i => i.selector).sort();
const keys = report => Object.fromEntries(report.tabOrder.filter(s => s.keys).map(s => [s.selector, s.keys]));
const press = (html, options = {}) => auditHtmlBrowser(html, { pressKeys: true, ...options });

let unavailable = null, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "tabstop-press-"));
  try { await auditHtmlBrowser(page("")); } catch (e) { unavailable = skipReason(e); }
});
after(() => rm(dir, { recursive: true, force: true }));
const browserTest = (name, fn) => test(name, { timeout: 170_000 }, async t => unavailable ? t.skip(unavailable) : fn(t));

/** A site that remembers every request it gets, WebSockets included. */
async function site(html) {
  const hits = [];
  const server = http.createServer((q, r) => {
    hits.push(`${q.method} ${q.url}`);
    const script = q.url.endsWith(".js");
    r.writeHead(200, { "content-type": script ? "text/javascript" : "text/html", "access-control-allow-origin": "*" });
    r.end(q.url === "/" ? html : script ? `const go = () => { fetch("/leak-worker", { method: "POST" }).catch(() => {}); new WebSocket("ws://" + location.host + "/leak-worker-socket"); }; onmessage = go; onconnect = e => { e.ports[0].onmessage = go; };` : "ok");
  });
  server.on("upgrade", (q, socket) => { hits.push(`UPGRADE ${q.url}`); socket.destroy(); });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { hits, url: `http://127.0.0.1:${server.address().port}/`, close: () => { server.closeAllConnections(); server.close(); } };
}

// ---------------------------------------------------------------- what counts as working

browserTest("a page-wide key listener keeps the default mode silent; pressing the keys settles it", async () => {
  const html = page(`${custom("bad", "button", 'onclick="say(1)"')}${custom("good", "button", 'onclick="say(2)"')}${custom("stops", "button", 'onclick="say(3)" onkeydown="event.stopPropagation(); if (event.key === \' \' || event.key === \'Enter\') say(3)"')}
    ${custom("half", "button", 'onclick="say(4)"')}<button id="native" onclick="say(5)">Native</button><p id="log"></p>
    <script>document.addEventListener("keydown", e => { log.textContent = e.key; }); keys(good, "Enter", " "); keys(half, "Enter");</script>`, SAY);
  assert.deepEqual(at(await auditHtmlBrowser(html)), []);
  const r = await press(html);
  assert.deepEqual(at(r), ["#bad"], JSON.stringify([keys(r), r.notes]));
  assert.deepEqual(keys(r), { "#bad": "fail", "#good": "work", "#stops": "work", "#half": "work" }); // and never the native one
  const [issue] = dead(r);
  assert.equal(issue.verified, true);
  assert.match(issue.message, /Pressing Enter and Space did nothing, while after a click something appeared in #out/);
  assert.match(r.notes.join("\n"), /\(#half "half"\) reacts to Enter but not to Space\. The ARIA Authoring Practices expect Space/);
  assert.match(toMarkdown(r), /trying Enter, Space and a click on custom controls/);
});

browserTest("each role is held to its own keys", async () => {
  const r = await press(page(`${custom("link", "link", 'onclick="location.href=\'/there\'"')}${custom("deadlink", "link", 'onclick="location.href=\'/there\'"')}${custom("switch", "switch", 'aria-checked="false" onclick="flip(this)"')}
    ${custom("deadbox", "checkbox", 'aria-checked="false" onclick="flip(this)"')}${custom("none", "", 'onclick="say(1)"')}${custom("tab", "tab", 'onclick="say(1)" onkeyup=";1"')}
    <script>const flip = el => el.setAttribute("aria-checked", el.getAttribute("aria-checked") !== "true");
      link.addEventListener("keydown", e => { if (e.key === "Enter") location.href = "/there"; }); window.addEventListener("keydown", e => { if (e.key === " " && document.activeElement === document.querySelector("[role=switch]")) flip(document.activeElement); });</script>`, SAY));
  assert.deepEqual(keys(r), { "#link": "work", "#deadlink": "fail", "#switch": "work", "#deadbox": "fail", "#none": "fail" }, r.notes.join("\n"));
  assert.doesNotMatch(r.notes.join("\n"), /but not to/);
  assert.match(dead(r).find(i => i.selector === "#deadlink").message, /it tried to open \/there/);
  assert.match(dead(r).find(i => i.selector === "#deadbox").message, /aria-checked of #deadbox changed/);
});

browserTest("what the page does by itself, on every key or on every click is not taken for an effect", async () => {
  const html = page(`<p id="clock">0</p><ul id="feed"></ul><div id="slide" class="a">Slide</div>${custom("idle", "button", 'onclick="void track()"')}${custom("ticking", "button", 'onclick="say(1)"')}
    ${custom("hovered", "button", 'onclick="void track()" onmouseover="tip.hidden = false" onmousedown="this.classList.add(\'ripple\')"')}<p id="tip" hidden>Tip</p><div style="height:3000px"></div>
    <script>const track = () => {}; setInterval(() => { clock.textContent = Date.now(); slide.className = slide.className === "a" ? "b" : "a"; }, 300); setInterval(() => feed.insertAdjacentHTML("beforeend", "<li><b>new</b></li>"), 1100);
      addEventListener("mousedown", () => document.documentElement.setAttribute("data-input", "mouse")); addEventListener("keydown", () => document.documentElement.setAttribute("data-input", "keyboard"));
      addEventListener("scroll", () => { document.body.classList.toggle("scrolled", scrollY > 50); });
      document.addEventListener("click", () => fetch("/collect", { method: "POST" }).catch(() => {})); </script>`, SAY);
  const r = await press(html);
  assert.deepEqual(keys(r), { "#idle": "unknown", "#ticking": "fail", "#hovered": "unknown" }, JSON.stringify([dead(r).map(i => i.message), r.notes], null, 1));
  assert.deepEqual(at(r), ["#ticking"]);
  assert.match(r.notes.join("\n"), /Neither Enter, Space nor a click had an effect that could be seen at Tab stop 1 \(#idle "idle"\), 3 \(#hovered "hovered"\)/);
});

browserTest("a control inside a menu that a click opens, in a shadow root and in an iframe", async () => {
  const frame = `<!doctype html><title>f</title>${custom("inner", "button", "onclick='this.textContent += 1'")}`.replace(/"/g, "&quot;");
  const r = await press(page(`<button id="open" onclick="menu.hidden = false">Open</button><div id="menu" role="menu" hidden><div id="item" role="menuitem" tabindex="0" onclick="menu.hidden = true">Item</div><div id="ok" role="menuitem" tabindex="0" onclick="menu.hidden = true" onkeydown="if (event.key === 'Enter') menu.hidden = true">Ok</div></div>
    <x-a></x-a><iframe title="f" srcdoc="${frame}"></iframe><script>const root = document.querySelector("x-a").attachShadow({ mode: "open" }); root.innerHTML = '<div role="button" tabindex="0" id="deep">Deep</div><i></i>'; root.querySelector("div").onclick = () => { root.querySelector("i").textContent = "x"; };</script>`), { click: ["#open"] });
  assert.deepEqual(keys(r), { "#item": "fail", "#ok": "work", "x-a >>> #deep": "fail", "iframe >>> #inner": "fail" }, r.notes.join("\n"));
});

browserTest("a real React control with only onClick, one with onKeyDown too, and their components", async () => {
  const { outputFiles: [{ text }] } = await build({ stdin: { resolveDir: cwd, loader: "jsx", contents: `import { useState } from "react"; import { createRoot } from "react-dom/client";
    function Save({ id, ...rest }) { const [n, set] = useState(0), act = () => set(n + 1); return <div id={id} role="button" tabIndex={0} onClick={act} {...(rest.keys ? { onKeyDown: e => { if (e.key === "Enter" || e.key === " ") act(); } } : {})}>{id} {n}</div>; }
    addEventListener("keydown", e => void e.key); createRoot(document.getElementById("root")).render(<><Save id="mouse" /><Save id="both" keys /></>);` },
    bundle: true, write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' }, logLevel: "silent" });
  const html = page(`<div id="root"></div><script>${text.replaceAll("</script", "<\\/script")}</script>`);
  assert.deepEqual(at(await auditHtmlBrowser(html)), []);
  const r = await press(html);
  assert.deepEqual(keys(r), { "#mouse": "fail", "#both": "work" }, r.notes.join("\n"));
  assert.equal(dead(r)[0].component?.name, "Save");
});

browserTest("a control that is not there the second time is skipped, and keeps what was concluded about it", async () => {
  const s = await site("");
  let loads = 0;
  s.close();
  const server = http.createServer((q, r) => { if (q.url === "/") loads++; r.writeHead(200, { "content-type": "text/html" }).end(page(loads > 1 ? "" : custom("once", "button", 'onclick="say(1)"'), SAY)); });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    const r = await auditUrlBrowser(`http://127.0.0.1:${server.address().port}/`, { pressKeys: true });
    assert.deepEqual([at(r), dead(r)[0].verified, keys(r)], [["#once"], undefined, { "#once": "unknown" }]);
    assert.match(r.notes.join("\n"), /not settled for Tab stop 1 \(#once "once"\): it was not there when the page was loaded again/);
  } finally { server.closeAllConnections(); server.close(); }
});

browserTest("a run that has no time left says so", async () => {
  const r = await auditUrlBrowser("data:,x", { pressKeys: true }).catch(e => e);
  assert.match(String(r), /Only http/);
  const s = await site(page(Array.from({ length: 6 }, (_, i) => custom(`c${i}`, "button", 'onclick="say(1)"')).join(""), SAY));
  try {
    const cut = await auditUrlBrowser(s.url, { pressKeys: true }, { runTimeoutMs: 20_000 });
    assert.match(cut.notes.join("\n"), /not settled for Tab stop [\s\S]*: time ran out|ran out of time/);
    assert.equal(at(cut).length, 6); // the rest is still concluded from the missing handlers
  } finally { s.close(); }
});

// ---------------------------------------------------------------- nothing gets out

const LEAKS = {
  post: 'fetch("/leak-post", { method: "POST" })', get: 'fetch("/leak-get")', keepalive: 'fetch("/leak-keepalive", { method: "POST", keepalive: true })', beacon: 'navigator.sendBeacon("/leak-beacon", "x")',
  image: 'new Image().src = "/leak-image"', events: 'new EventSource("/leak-events")', socket: 'socket.send("delete")', later: 'window.fetchLater?.("/leak-later", { method: "POST", activateAfter: 0 }); say(1)',
  form: "f1.submit()", blank: "f2.submit()", nav: 'location.href = "/leak-nav"', open: 'window.open("/leak-open")', download: "file.click()", worker: "worker.postMessage(1); say(1)", shared: "shared.port.postMessage(1); say(1)",
  prerender: `const s = document.createElement("script"); s.type = "speculationrules"; s.textContent = '{"prerender":[{"source":"list","urls":["/leak-prerender"],"eagerness":"immediate"}]}'; document.head.append(s); say(1)`,
  mail: 'location.href = "mailto:a@b.test"', unload: 'addEventListener("pagehide", () => navigator.sendBeacon("/leak-unload")); say(1)',
};
const names = Object.keys(LEAKS);
const leaky = some => page(`${some.map(id => custom(id)).join("")}<form id="f1" method="post" action="/leak-form"></form><form id="f2" method="post" target="_blank" action="/leak-blank"></form><a id="file" download href="/leak-download" hidden>d</a>
  <script>const worker = new Worker("/worker.js"), shared = new SharedWorker("/shared.js"), socket = new WebSocket("ws://" + location.host + "/live");
    const act = { ${some.map(id => `${JSON.stringify(id)}() { ${LEAKS[id]} }`).join(", ")} }; for (const id in act) document.getElementById(id).addEventListener("click", act[id]);</script>`, SAY);
// Two halves, for there is a limit to how many are tried.
for (const [part, some] of [["one", names.slice(0, 9)], ["two", names.slice(9)]])
  browserTest(`nothing a control sends reaches the server, and trying to counts as an effect (${part})`, async () => {
    const s = await site(leaky(some));
    try {
      const r = await auditUrlBrowser(s.url, { pressKeys: true });
      assert.deepEqual(keys(r), Object.fromEntries(some.map(id => [`#${id}`, "fail"])), r.notes.join("\n"));
      assert.deepEqual(s.hits.filter(h => /leak/.test(h)), []);
      // Only the page that was walked got a connection of its own.
      assert.equal(s.hits.filter(h => h === "UPGRADE /live").length, 1);
      if (part === "one") assert.match(dead(r).find(i => i.selector === "#post").message, /it tried to send POST http:\/\/127\.0\.0\.1:\d+\/leak-post/);
    } finally { s.close(); }
  });

browserTest("requests other than GET are refused while a copy of the page loads", async () => {
  const s = await site(page(`${custom("a", "button", 'onclick="say(1)"')}<script>fetch("/visit", { method: "POST" })</script>`, SAY));
  try {
    const r = await auditUrlBrowser(s.url, { pressKeys: true });
    assert.deepEqual(keys(r), { "#a": "fail" });
    assert.equal(s.hits.filter(h => h === "POST /visit").length, 1); // from the walk
    assert.ok(s.hits.filter(h => h === "GET /").length > 2);
  } finally { s.close(); }
});

browserTest("a hosted server's guard also holds for the copies", async () => {
  const s = await site("ok");
  try {
    const r = await press(page(`${custom("a", "button", 'onclick="say(1)"')}<img alt="" src="${s.url}i.png"><script>fetch("${s.url}").catch(() => {})</script>`, SAY), { allowPrivateNetwork: false });
    assert.deepEqual(keys(r), { "#a": "fail" }, r.notes.join("\n"));
    assert.deepEqual(s.hits, []);
  } finally { s.close(); }
});

test("a gate lets traffic through until it is cut, for good; a guarded one refuses private addresses", async () => {
  const s = await site("ok");
  const get = gate => new Promise(resolve => http.get(gate.url, { path: s.url, agent: false }, r => { r.resume(); resolve(r.statusCode); }).on("error", () => resolve("refused")));
  const open = await startGate({ guarded: false }), shut = await startGate({ guarded: true });
  try {
    assert.equal(await get(open), 200);
    await open.cut();
    assert.equal(await get(open), "refused");
    assert.equal(await get(shut), 403);
    assert.equal(s.hits.length, 1);
  } finally { await open.close(); await shut.close(); s.close(); }
});

// ---------------------------------------------------------------- options and comparisons

test("pressing keys is off by default and never falls back to DOM mode", async () => {
  await assert.rejects(auditSource("<p>x</p>", { mode: "dom", pressKeys: true }), /need browser mode/);
  const r = await new Promise(resolve => execFile("node", ["dist/cli.js", "audit", "test/fixtures/accessible.html", "--press-keys", "--mode", "dom"], { cwd }, (error, out, err) => resolve({ code: error?.code, err })));
  assert.equal(r.code, 2); assert.match(r.err, /--press-keys need a browser/);
});

browserTest("diff presses keys in both versions, matches old findings, and does not blame a change for what was open before", async () => {
  const shortcut = '<script>document.addEventListener("keydown", e => void e.key)</script>';
  const bad = custom("save", "button", 'onclick="say(1)"'), good = `${bad}<script>keys(save, "Enter", " ")</script>`;
  const v = body => ({ html: page(body + shortcut, SAY) }), diff = (a, b) => compareTargets(v(a), v(b), { pressKeys: true });
  const broken = await diff(good, bad);
  assert.deepEqual(diffFailures(broken), ["inoperable"]);
  assert.match(toDiffMarkdown(broken), /Enter and Space do nothing on these, which was tried \(1\)/);
  assert.deepEqual(diffFailures(await diff(bad, `<p>New text</p>${bad}`)), []);
  const before = await diff(custom("save", "button", 'onclick="void 1, void 0; idle()"') + "<script>const idle = () => {}</script>", bad);
  assert.deepEqual([diffFailures(before), before.notCompared.inoperable.length], [[], 1]);
});

browserTest("stories of a Storybook get their keys pressed, on a device", async () => {
  const r = await auditStorybook(join(cwd, "test/fixtures/storybook"), { include: ["fx-button--inert"], setup: { device: "pixel 7", pressKeys: true } });
  const [{ status, report }] = r.stories;
  assert.deepEqual([status, report.tabOrder[0].keys, dead(report)[0]?.verified, r.setup], ["audited", "fail", true, { device: "Pixel 7", pressKeys: true }], report.notes.join("\n"));
});

browserTest("the action passes the option on", async () => {
  const bad = custom("save", "button", 'onclick="say(1)"'), shortcut = '<script>document.addEventListener("keydown", e => void e.key)</script>';
  await writeFile(join(dir, "a.html"), page(`<button id="save">save</button>${shortcut}`, SAY)); await writeFile(join(dir, "b.html"), page(bad + shortcut, SAY));
  const run = value => new Promise(resolve => execFile("node", [join(cwd, "scripts/action.mjs")], { env: { ...process.env, GITHUB_WORKSPACE: dir, GITHUB_STEP_SUMMARY: "", GITHUB_OUTPUT: "", INPUT_BEFORE: "a.html", INPUT_AFTER: "b.html", INPUT_PRESS_KEYS: value } },
    (error, out) => resolve({ code: error?.code ?? 0, out })));
  const off = await run("false");
  assert.equal(off.code, 0, off.out);
  const on = await run("true");
  assert.equal(on.code, 1, on.out); assert.match(on.out, /::error title=Keyboard regression::page: inoperable/);
  assert.match((await run("yes")).out, /press-keys takes true or false/);
});
