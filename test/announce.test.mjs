import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { announce, heardName, toAnnounceMarkdown, withoutTyped } from "../dist/announce.js";
import { auditHtmlBrowser } from "../dist/browser.js";
import { skipReason } from "./chromium.mjs";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const FIXTURE = pathToFileURL(join(cwd, "test/fixtures/screen-reader.html")).href;
let unavailable, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "tabstop-announce-"));
  try { await auditHtmlBrowser("<button>Go</button>"); } catch (e) { unavailable = skipReason(e); }
});
after(() => rm(dir, { recursive: true, force: true }));
const browserTest = (name, fn) => test(name, async t => (unavailable ? t.skip(unavailable) : fn(t)));

// ---------------------------------------------------------------- judging speech

test("a name counts as heard when any word of it is, however it is spelled out", () => {
  for (const [name, speech] of [["Save", "Save. button"], ["Terms & conditions", "terms and conditions, link"], ["Café", "cafe button"], ["Log in", "login. button"], ["Read our very long…", "Read our"], ["購入する", "購入する ボタン"]])
    assert.equal(heardName(name, speech), true, name);
  for (const [name, speech] of [["Save", "button"], ["Send order", "button, collapsed"], ["Menu", ""]]) assert.equal(heardName(name, speech), false, name);
  for (const name of ["", "×", "42", "+1"]) assert.equal(heardName(name, "button"), null, name);
});

test("the contents of fields are taken out of the speech, and nothing else is", () => {
  assert.equal(withoutTyped("City. entry. Pune. selected. Focus mode", ["Pune"], "City"), "City. entry. [field contents] selected. Focus mode");
  assert.equal(withoutTyped("Comments, edit, multi line, my dog, ate it", ["My dog, ate it all"], "Comments"), "Comments, edit, multi line, [field contents]");
  assert.equal(withoutTyped("Phone, edit, 90,210", ["90210"], "Phone"), "Phone, edit, [field contents]");
  assert.equal(withoutTyped("Mail, edit, joe at example dot com", ["joe@example.com"], "Mail"), "Mail, edit, [field contents]");
  assert.equal(withoutTyped("Email edit s3cret", ["s3cret"], "Email"), "Email [field contents]", "a phrase that mixes both goes as a whole, and the name is put back");
  assert.equal(withoutTyped("Delivery city Springfield edit text.", ["Springfield"], "Delivery city"), "Delivery city [field contents]");
  assert.equal(withoutTyped("Secret. password text. 7 • characters. selected", ["hunter2"], "Secret"), "Secret. password text. [field contents] selected");
  assert.equal(withoutTyped("Save. button", [], "Save"), "Save. button");
  assert.equal(withoutTyped("Email. entry", ["Email"], "Email"), "Email. entry");
});

// ---------------------------------------------------------------- the walk, with a stand-in for the screen reader

/** Says what `speak` makes of the focused element, as a well-behaved screen reader would. */
function fakeReader(speak = e => `${e.label}. ${e.tag}`, extra = {}) {
  const log = [];
  return { name: "Fake Reader", version: "1.2", log, start: async () => { log.push("start"); }, stop: async () => { log.push("stop"); },
    async hear(action) {
      await action();
      if (!/press|tab/i.test(String(action))) return extra.idle?.() ?? "";
      const e = await focusedElement();
      return e && e.label !== "Sound check" ? speak(e) : extra.deaf ? "Some other window" : "Sound check. button";
    }, ...extra };
}
// The stand-in has to see the page. It gets at it through the browser Playwright started for announce().
import { chromium } from "playwright-core";
let current;
const launch = chromium.launch.bind(chromium);
chromium.launch = async options => { current = await launch(options); return current; };
const focusedElement = () => current.contexts()[0].pages()[0].evaluate(() => {
  const e = document.activeElement;
  return e === document.body ? null : { tag: e.localName, id: e.id, label: (e.getAttribute("aria-label") ?? e.labels?.[0]?.innerText ?? e.innerText).trim(), value: e.value ?? "" };
});
const listen = (reader, options) => announce(reader, FIXTURE, { headless: true, target: "fixture", ...options });

browserTest("every stop is listed with what the browser exposes and what was said", async () => {
  const reader = fakeReader(e => `${e.label}. ${e.tag}. ${e.value}`);
  const r = await listen(reader);
  assert.deepEqual(r.stops.map(s => s.name), ["Home page", "Main menu", "Subscribe to newsletter", "Delivery city", "Send order"]);
  assert.deepEqual(r.stops[1].exposed.states, { expanded: false });
  assert.equal(r.stops[0].spoken, "Home page. a. ");
  assert.deepEqual([r.problems, r.complete, r.notes], [0, true, []]);
  assert.deepEqual([r.environment.screenReader, r.environment.screenReaderVersion], ["Fake Reader", "1.2"]);
  assert.match(r.environment.browser, /^Chromium \d+/);
  assert.ok(r.environment.os);
  assert.deepEqual(reader.log, ["start", "stop"]);
  // The city was filled in, and is not repeated.
  assert.match(r.stops[3].spoken, /Delivery city.*\[field contents\]/);
  assert.doesNotMatch(JSON.stringify(r), /Springfield/);
  const md = toAnnounceMarkdown(r);
  for (const part of [/No problems at 5/, /Fake Reader \(1\.2\) with Chromium/, /says things differently/, /"Main menu", button, not expanded/, /does not replace/]) assert.match(md, part);
});

browserTest("silence and a missing name are flagged, each only where it happens", async () => {
  const r = await listen(fakeReader(e => (e.tag === "a" ? "" : e.id === "menu" ? "button. collapsed" : `${e.label}. ${e.tag}`)));
  assert.deepEqual(r.stops.map(s => s.problem), ["silent", "name-missing", undefined, undefined, undefined]);
  assert.equal(r.problems, 2);
  // Orca's own messages about its modes are not about the control, unless it is called that.
  const modes = await listen(fakeReader(e => (e.tag === "a" ? "Browse mode" : `${e.label}. Focus mode`)));
  assert.deepEqual(modes.stops.map(s => s.problem), ["silent", undefined, undefined, undefined, undefined]);
  const md = toAnnounceMarkdown(r);
  assert.match(md, /2 of 5 tab stops have a problem/);
  assert.match(md, /nothing was said/);
  assert.match(md, /the name was not said/);
});

browserTest("speech that comes late is waited for", async () => {
  let late = "";
  const r = await listen(fakeReader(e => { late = `${e.label}. ${e.tag}`; return e.tag === "a" ? "" : late; }, { idle: () => { const said = late; late = ""; return said; } }));
  assert.equal(r.problems, 0);
  assert.equal(r.stops[0].spoken, "Home page. a");
});

browserTest("an old phrase that is returned again is silence, for a screen reader that does that", async () => {
  const stuck = e => (e.id === "menu" ? "Home page. a" : `${e.label}. ${e.tag}`);
  assert.equal((await listen(fakeReader(stuck, { repeats: true }))).stops[1].problem, "silent");
  assert.equal((await listen(fakeReader(stuck))).stops[1].problem, "name-missing");
  const other = await listen(fakeReader(e => (e.id === "menu" ? "dialog trigger, button" : `${e.label}. ${e.tag}`), { repeats: true }));
  assert.deepEqual([other.stops[1].problem, other.stops[1].spoken], ["name-missing", "dialog trigger, button"]);
});

browserTest("two controls without a name can be announced in the same words, which is not silence", async () => {
  const file = join(dir, "unnamed.html");
  await writeFile(file, '<!doctype html><html lang="en"><title>T</title><button></button><button></button></html>');
  const r = await announce(fakeReader(e => `${e.label ?? ""} ${e.tag}`.trim(), { repeats: true }), pathToFileURL(file).href, { headless: true });
  assert.deepEqual([r.stops.map(s => s.spoken), r.problems], [["button", "button"], 0]);
  assert.match(r.notes.join(), /At stop 2 .*same words/);
});

browserTest("a screen reader that reads another window gives an error, not a report", async () => {
  const reader = fakeReader(undefined, { deaf: true });
  await assert.rejects(listen(reader), /did not read a test page.*Some other window/s);
  assert.deepEqual(reader.log, ["start", "stop"]);
  assert.equal(current.isConnected(), false);
});

browserTest("the screen reader and browser are stopped after an error", async () => {
  const reader = fakeReader(() => { throw new Error("lost it"); });
  await assert.rejects(listen(reader), /lost it/);
  assert.deepEqual(reader.log, ["start", "stop"]);
  assert.equal(current.isConnected(), false);
  const failing = { ...fakeReader(), start: async () => { throw new Error("no voice"); }, stop: () => assert.fail("never started") };
  await assert.rejects(listen(failing), /no voice/);
  assert.equal(process.listenerCount("SIGINT"), 0);
});

browserTest("an open dialog ends the walk where Tab goes round", async () => {
  const file = join(dir, "dialog.html");
  await writeFile(file, '<!doctype html><html lang="en"><title>T</title><button id="a">First</button><button id="b">Second</button><script>b.onkeydown = e => { if (e.key === "Tab") { e.preventDefault(); a.focus(); } }</script></html>');
  const r = await announce(fakeReader(), pathToFileURL(file).href, { headless: true });
  assert.deepEqual([r.stops.length, r.complete], [2, true]);
  assert.match(r.notes.join(), /went back to #a/);
});

// ---------------------------------------------------------------- stopping, and the command line

const run = (args, { env = {}, onLine } = {}) => new Promise(resolve => {
  const p = spawn("node", args, { cwd, env: { ...process.env, ...env } });
  let out = "", err = "";
  p.stdout.on("data", d => { out += d; onLine?.(out, p); }); p.stderr.on("data", d => { err += d; });
  p.on("close", (code, signal) => resolve({ code, signal, out, err }));
});

browserTest("Ctrl+C and a kill stop the screen reader and the browser before the process ends", async () => {
  const script = join(dir, "interrupted.mjs");
  await writeFile(script, `import { announce, wasInterrupted } from ${JSON.stringify(new URL("../dist/announce.js", import.meta.url).href)};
    let heard = 0;
    const reader = { name: "Fake", version: "1", start: async () => {}, stop: async () => { await new Promise(r => setTimeout(r, 300)); console.log("stopped"); },
      hear: async action => { await action(); if (++heard === 3) { console.log("listening"); await new Promise(r => setTimeout(r, 1000)); } return heard < 3 ? "" : "Sound check"; } };
    await announce(reader, ${JSON.stringify(FIXTURE)}, { headless: true }).catch(e => { console.log("interrupted", wasInterrupted(e)); });`);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    let sent = false;
    const r = await run([script], { onLine: (out, p) => { if (!sent && out.includes("listening")) { sent = true; p.kill(signal); setTimeout(() => p.kill(signal), 150); } } });
    assert.equal(r.out, "listening\nstopped\ninterrupted true\n", r.err);
    assert.deepEqual([r.code, r.signal], [0, null], signal);
  }
});

/** A stand-in for the optional package, or none at all, whatever this machine has installed. */
const withPackage = version => ["--import", "data:text/javascript," + encodeURIComponent(`import { registerHooks } from "node:module";
  registerHooks({ resolve(name, context, next) { if (!name.startsWith("@guidepup/guidepup")) return next(name, context);
    if (${!version}) throw new Error("hidden"); return { url: "fake:" + name, shortCircuit: true, importAttributes: context.importAttributes }; },
    load(url, context, next) { if (!url.startsWith("fake:")) return next(url, context);
      return url.endsWith(".json") ? { format: "json", source: ${JSON.stringify(JSON.stringify({ version }))}, shortCircuit: true }
        : { format: "module", source: 'export const screenReader = { name: "Fake", version: "9.9-1.0", start: async () => { throw new Error("Fake cannot be started", { cause: new Error("not set up") }); } };', shortCircuit: true }; } });`)];
const cli = (version, args, env) => run([...withPackage(version), "dist/cli.js", ...args], { env });
const PAGE = "test/fixtures/screen-reader.html", DESKTOP = { DISPLAY: ":1", DBUS_SESSION_BUS_ADDRESS: "unix:path=/none" };

test("without Guidepup, or with one too old, the command says what to install and exits 2", async () => {
  const none = await cli(null, ["announce", PAGE]);
  assert.deepEqual([none.code, none.out], [2, ""]);
  assert.match(none.err, /not installed.*Node 24.*npm install @guidepup\/guidepup@0\.41/s);
  const old = await cli("0.40.0", ["announce", PAGE]);
  assert.equal(old.code, 2);
  assert.match(old.err, /0\.40\.0 is installed/);
});

test("the command says what it takes over, and passes on why a screen reader did not start", async () => {
  const r = await cli("0.41.1", ["announce", PAGE], DESKTOP);
  assert.deepEqual([r.code, r.out], [2, ""]);
  assert.match(r.err, /starting Fake.*started again at the end.*Ctrl\+C/s);
  assert.match(r.err, /cannot be started\nnot set up/);
});

test("usage errors of announce exit 2 before anything is started", async () => {
  for (const [args, message] of [[["announce"], /listen to/], [["announce", "a.html", "b.html"], /one/], [["announce", "no/such.html"], /File not found/], [["announce", "ftp://a.test/"], /opened/], [["announce", PAGE, "--fix"], /--fix/], [["announce", "src/Card.tsx"], /source code, not a page/]]) {
    const r = await cli("0.41.1", args, DESKTOP);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.err, message);
    assert.doesNotMatch(r.err, /starting/);
  }
});

test("on Linux, a missing desktop session is explained", { skip: process.platform !== "linux" }, async () => {
  const r = await cli("0.41.1", ["announce", PAGE], { DISPLAY: "", DBUS_SESSION_BUS_ADDRESS: "" });
  assert.equal(r.code, 2);
  assert.match(r.err, /share a desktop session/);
});

test("the MCP server cannot start a screen reader", async () => {
  for (const file of ["mcp.ts", "jobs.ts", "engine.ts", "compare.ts"]) assert.doesNotMatch(await readFile(join(cwd, "src", file), "utf8"), /announce\.js|guidepup/i, file);
});
