/** Real React 18 and 19, bundled as a development server would, and audited in a real browser. */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { auditHtmlBrowser, auditUrlBrowser } from "../dist/browser.js";
import { readComponent } from "../dist/components.js";
import * as net from "../dist/net.js";
import { toMarkdown } from "../dist/report.js";
import { skipReason } from "./chromium.mjs";

const modules = fileURLToPath(new URL("../node_modules/", import.meta.url));
const FILES = {
  "src/main.jsx": `import { createRoot } from "react-dom/client";
import { App } from "./App.jsx";
createRoot(document.getElementById("root")).render(<App />);`,
  "src/App.jsx": `import { memo } from "react";
import { IconButton } from "ui-kit";
import { CardButton } from "./cards/CardButton.jsx";
const Card = memo(function Card({ n }) { return <li><h2>Card {n}</h2><CardButton /></li>; });
export function App() {
  return <main><h1>Shop</h1>
    <ul>{[1, 2, 3, 4].map(n => <Card key={n} n={n} />)}</ul>
    <IconButton icon="cart" />
    <IconButton icon="help" />
    <div onClick={() => alert(1)} style={{ cursor: "pointer" }}>Only a mouse</div>
    <button>Fine</button>
  </main>;
}`,
  "src/cards/CardButton.jsx": `export function CardButton() {
  return (
    <button className="buy" style={{ width: 40, height: 40 }} />
  );
}`,
  "node_modules/ui-kit/package.json": '{"name":"ui-kit","main":"index.js"}',
  "node_modules/ui-kit/index.js": `const React = require("react"), { jsx } = require("react/jsx-runtime");
const Base = React.forwardRef(function Base(props, ref) { return jsx("button", { ref, className: "icon " + props.icon, style: { width: 40, height: 40 } }); });
Base.displayName = "KitBase";
exports.IconButton = React.forwardRef(function IconButton(props, ref) { return jsx(Base, { ref, icon: props.icon }); });
exports.IconButton.displayName = "IconButton";`,
};
const line = (file, text) => FILES[file].split("\n").findIndex(l => l.includes(text)) + 1;
const shell = (script, extra = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test</title></head><body><div id="root"></div>${script}${extra}</body></html>`;

let dir, server, origin, unavailable = null;
const served = new Map(), requested = [];
/** Bundles the app and serves it, with its source map beside it. */
async function bundle(name, { react = 19, dev = true, sourcemap = "linked", minify = false } = {}) {
  const { outputFiles } = await build({ absWorkingDir: dir, entryPoints: { [name]: "src/main.jsx" }, outdir: "public", bundle: true, write: false, jsx: "automatic", jsxDev: dev, sourcemap, minify, keepNames: !minify,
    define: { "process.env.NODE_ENV": dev ? '"development"' : '"production"' }, logLevel: "silent",
    alias: { react: join(modules, react === 18 ? "react-18" : "react"), "react-dom": join(modules, react === 18 ? "react-dom-18" : "react-dom"), scheduler: join(modules, react === 18 ? "react-dom-18/node_modules/scheduler" : "scheduler") } });
  for (const f of outputFiles) served.set("/" + f.path.split("/").pop(), f.text);
  served.set(`/${name}`, shell(`<script src="/${name}.js"></script>`));
  return outputFiles.find(f => f.path.endsWith(".js")).text;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "tabstop-react-"));
  for (const [path, text] of Object.entries(FILES)) { await mkdir(dirname(join(dir, path)), { recursive: true }); await writeFile(join(dir, path), text); }
  server = http.createServer((req, res) => {
    requested.push(req.url);
    if (req.url === "/never.map") return;
    const body = served.get(req.url);
    res.writeHead(body === undefined ? 404 : 200, { "content-type": /\.js$/.test(req.url) ? "text/javascript" : /\.map$/.test(req.url) ? "application/json" : "text/html", "access-control-allow-origin": "*" }).end(body);
  });
  await new Promise(r => server.listen(0, r));
  origin = `http://127.0.0.1:${server.address().port}`;
  served.set("/plain", shell("<main><h1>x</h1><button></button><button></button></main>"));
  try { await auditUrlBrowser(`${origin}/plain`); } catch (e) { unavailable = skipReason(e); }
});
after(async () => { server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); });
const browserTest = (name, fn) => test(name, { timeout: 90_000 }, async t => unavailable ? t.skip(unavailable) : fn(t));
const audit = path => auditUrlBrowser(`${origin}/${path}`);
const place = c => c && `${c.name} ${c.source ? `${c.source.file}:${c.source.line}` : "?"}`;
const of = (report, rule) => report.issues.filter(i => i.rule === rule).map(i => place(i.component));
const CARD = `CardButton src/cards/CardButton.jsx:${line("src/cards/CardButton.jsx", "<button")}`;

for (const react of [18, 19]) browserTest(`React ${react} development build: findings name the component and its source line`, async () => {
  await bundle(`dev${react}`, { react });
  const r = await audit(`dev${react}`);
  assert.deepEqual(of(r, "button-name"), [CARD, CARD, CARD, CARD,
    // A library's element is traced to the component the app used, and where.
    `IconButton src/App.jsx:${line("src/App.jsx", 'icon="cart"')}`, `IconButton src/App.jsx:${line("src/App.jsx", 'icon="help"')}`]);
  const [card] = r.issues.filter(i => i.rule === "button-name");
  assert.deepEqual(card.component.path, ["Card", "App"]);
  assert.equal(card.component.source.column, FILES["src/cards/CardButton.jsx"].split("\n")[2].indexOf("<") + 1);
  assert.deepEqual(of(r, "keyboard-unreachable"), [`App src/App.jsx:${line("src/App.jsx", "Only a mouse")}`]);
  assert.deepEqual(r.tabOrder.map(s => place(s.component)).slice(0, 4), [CARD, CARD, CARD, CARD]);
  assert.deepEqual(r.causes.map(c => [c.rule, c.count]), [["button-name", 4], ["button-name", 1], ["button-name", 1], ["keyboard-unreachable", 1]]);
  assert.match(toMarkdown(r), /^- button-name ×4 \(critical\): `CardButton` in `src\/cards\/CardButton\.jsx:3`, e\.g\. /m);
  assert.doesNotMatch(r.notes.join(" "), /React/);
});

browserTest("components are found inside a same-origin iframe", async () => {
  await bundle("framed");
  served.set("/outer", shell("<main><h1>x</h1><iframe title='App' src='/framed' width='600' height='500'></iframe></main>"));
  assert.deepEqual(of(await audit("outer"), "button-name").slice(0, 4), [CARD, CARD, CARD, CARD]);
});

browserTest("source maps are read from inline scripts and from code run with eval", async () => {
  const js = await bundle("inline", { sourcemap: "inline" }), at = js.lastIndexOf("//# sourceMappingURL");
  assert.equal(of(await auditHtmlBrowser(shell(`<script>${js.replaceAll("</script", "<\\/script")}</script>`)), "button-name")[0], CARD);
  served.set("/evaled.js", `eval(${JSON.stringify(js.slice(0, at) + js.slice(at).trimEnd() + "\n//# sourceURL=webpack-internal:///(app-pages-browser)/./src/main.jsx")})`);
  served.set("/evaled", shell('<script src="/evaled.js"></script>'));
  assert.equal(of(await audit("evaled"), "button-name")[0]?.replace("./", ""), CARD);
});

browserTest("a source map that is missing, broken, huge or slow leaves the component without a location", async () => {
  const js = (await bundle("maps")).replace(/\/\/# sourceMappingURL=.*\s*$/, "");
  served.set("/broken.map", "{oops"); served.set("/huge.map", JSON.stringify({ version: 3, sources: ["a"], names: [], mappings: "A,".repeat(3e6) }));
  for (const map of ["", "/absent.map", "/broken.map", "/huge.map", "/never.map", "file:///etc/passwd", "data:application/json,%%%"]) {
    served.set("/nomap.js", `${js}\n//# sourceMappingURL=${map}`); served.set("/nomap", shell('<script src="/nomap.js"></script>'));
    const r = await audit("nomap");
    assert.deepEqual(of(r, "button-name").slice(0, 5), [...Array(4).fill("CardButton ?"), "KitBase ?"], map);
    assert.equal(r.walkEnd, "complete");
    assert.equal(r.causes[0].count, 4);
  }
});

for (const react of [18, 19]) browserTest(`React ${react} production build: shortened names are not shown, and one note says why`, async () => {
  await bundle(`prod${react}`, { react, dev: false, minify: true });
  const r = await audit(`prod${react}`);
  // The library gave this one a displayName, which survives.
  assert.deepEqual(of(r, "button-name"), [undefined, undefined, undefined, undefined, "KitBase ?", "KitBase ?"]);
  assert.equal(r.notes.filter(n => /production build of React/.test(n)).length, 1);
  assert.equal(r.causes[0].count, 4); // by markup
});

browserTest("a page without React gets no component and no note", async () => {
  const r = await audit("plain");
  assert.equal(r.issues.length, 2);
  assert.doesNotMatch(JSON.stringify(r), /component|React/);
});

browserTest("the note about production builds is left out when no finding is on such an element", async () => {
  served.set("/elsewhere", shell("<main><h1>x</h1><button></button><button id='ok'>Fine</button></main>", "<script>function t() {} ok.__reactFiber$x = { tag: 5, return: { tag: 0, type: t } };</script>"));
  const r = await audit("elsewhere");
  assert.equal(r.issues.length, 1);
  assert.doesNotMatch(r.notes.join(), /React/);
});

browserTest("a hostile page cannot break the audit, run its getters or flood the report", async () => {
  served.set("/hostile", shell(`<main><h1>x</h1>${Array.from({ length: 8 }, (_, i) => `<button id="b${i}" style="width:40px;height:40px"></button>`).join("")}</main>`, `<script>
    window.ran = 0;
    const bad = { get() { document.title = "getter ran"; throw new Error("no"); }, enumerable: true }, set = (n, fiber) => { document.getElementById("b" + n)["__reactFiber$x"] = fiber; };
    function Loop() {} const loop = { tag: 0, type: Loop, _debugOwner: null }; loop._debugOwner = loop.return = loop;
    set(0, Object.defineProperties({}, Object.fromEntries(["_debugOwner", "_debugStack", "_debugSource", "return", "type", "tag"].map(k => [k, bad]))));
    set(1, loop);
    const cycle = { tag: 5, type: "div" }; cycle.return = cycle; set(2, cycle);
    const Huge = () => {}; Huge.displayName = "H".repeat(5e6) + "\\n## Injected";
    set(3, { tag: 5, type: "a", _debugOwner: { tag: 0, type: Huge, _debugOwner: null }, _debugSource: { fileName: "x\\n## Injected\\u202e" + "y".repeat(5e6), lineNumber: 1e400, columnNumber: {} } });
    set(4, new Proxy({}, { getOwnPropertyDescriptor() { throw new Error("no"); } }));
    set(5, { tag: 5, _debugOwner: { tag: 0, type: Loop, _debugOwner: null }, _debugStack: { stack: "Error\\n    at x (http://10.0.0.1/a.js:1:1)\\n    at y (file:///etc/passwd:1:1)" } });
    set(6, "text"); set(7, { tag: 5, _debugOwner: { tag: 0, type: Loop }, _debugStack: Object.defineProperty({}, "stack", bad), _debugSource: { fileName: "a.jsx", lineNumber: 1n, columnNumber: loop } });
  </script>`));
  const r = await audit("hostile"), names = Object.fromEntries(r.issues.filter(i => i.rule === "button-name").map(i => [i.selector, i.component]));
  assert.equal(r.walkEnd, "complete");
  assert.equal(r.tabOrder.length, 8);
  assert.doesNotMatch(await toMarkdown(r), /^## Injected|getter ran/m);
  assert.deepEqual(names["#b0"], undefined);
  assert.deepEqual(names["#b1"], { name: "Loop", path: ["Loop", "Loop", "Loop", "Loop"] });
  assert.deepEqual([names["#b2"], names["#b4"], names["#b6"]], [undefined, undefined, undefined]);
  assert.deepEqual(names["#b3"], { name: "H".repeat(80) });
  assert.deepEqual([names["#b5"], names["#b7"]], [{ name: "Loop" }, { name: "Loop" }]);
  assert.ok(JSON.stringify(r).length < 50_000);
});

browserTest("guarded mode fetches source maps through the network guard only", async t => {
  const js = (await bundle("guard")).replace(/\/\/# sourceMappingURL=.*\s*$/, ""), open = http.createServer((req, res) => {
    const map = new URL(req.url, "http://x").searchParams.get("map");
    if (req.url === "/guard.js.map") return res.end(served.get("/guard.js.map"));
    if (req.url.startsWith("/app.js")) return res.end(`${js}\n//# sourceMappingURL=${map}`);
    res.writeHead(200, { "content-type": "text/html" }).end(shell(`<script src="/app.js?map=${encodeURIComponent(map)}"></script>`));
  });
  try { await new Promise((resolve, reject) => open.once("error", reject).listen(0, "127.0.0.2", resolve)); }
  catch { return t.skip("this system has only one loopback address"); }
  globalThis.__guardForComponents = net.createNetwork({ isAllowed: ip => ip === "127.0.0.2" }).startGuardProxy;
  const hooks = registerHooks({ resolve: (specifier, context, next) => specifier === "./net.js" && context.parentURL?.endsWith("browser.js?guard-components")
    ? { url: "data:text/javascript,export const startGuardProxy = globalThis.__guardForComponents", shortCircuit: true } : next(specifier, context) });
  try {
    const { auditUrlBrowser: guarded } = await import("../dist/browser.js?guard-components");
    const visit = map => guarded(`http://127.0.0.2:${open.address().port}/?map=${encodeURIComponent(map)}`, { allowPrivateNetwork: false });
    assert.equal(of(await visit("/guard.js.map"), "button-name")[0], CARD);
    const seen = requested.length;
    assert.equal(of(await visit(`${origin}/guard.js.map`), "button-name")[0], "CardButton ?");
    assert.equal(requested.length, seen, "the private server was reached");
    // The same address works without the guard, so it is the guard that refused.
    assert.equal(of(await auditUrlBrowser(`http://127.0.0.2:${open.address().port}/?map=${encodeURIComponent(`${origin}/guard.js.map`)}`), "button-name")[0], CARD);
  } finally { hooks.deregister(); delete globalThis.__guardForComponents; open.closeAllConnections(); open.close(); }
});

test("readComponent is self-contained, because it is sent into the page as source", () => {
  assert.equal(new Function(`"use strict"; return (${readComponent})({})`)(), null);
});

test("once React stops recording where elements are written, no other place is given instead", () => {
  const Card = () => {}, App = () => {}, stack = lines => ({ stack: ["Error: react-stack-top-frame", ...lines, "Object.react_stack_bottom_frame (http://x/react.js:9:9)", "later (http://x/main.js:1:1)"].join("\n    at ") });
  const read = own => readComponent({ __reactFiber$x: { tag: 5, _debugStack: own, _debugOwner: { tag: 0, type: Card, _debugStack: stack(["exports.jsxDEV (http://x/react.js:1:1)", "App (http://x/app.js:7:8)"]), _debugOwner: { tag: 0, type: App } } } });
  assert.deepEqual(read(stack(["exports.jsxDEV (http://x/react.js:1:1)", "Card (http://x/card.js:3:4)"])), { name: "Card", path: ["App"],
    written: [{ frames: [["http://x/card.js", 3, 4]] }, { frames: [["http://x/app.js", 7, 8]] }, {}] });
  assert.deepEqual(read(stack(["UnknownOwner (http://x/react.js:2:2)"])).written[0], { frames: [] });
});
