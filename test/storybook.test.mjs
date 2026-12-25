import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFile, cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { auditUrlBrowser } from "../dist/browser.js";
import { countAudits, countJobs, Limits } from "../dist/limits.js";
import { buildServer, createHttpServer } from "../dist/mcp.js";
import { serve } from "../dist/static.js";
import { auditStorybook, includeFilter, nameStoryComponents, parseIndex, storyCauses, storybookResult, toStorybookMarkdown } from "../dist/storybook.js";
import { skipReason } from "./chromium.mjs";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const FIXTURE = join(cwd, "test/fixtures/storybook");
let dir, skip = false;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "tabstop-sb-test-"));
  await auditStorybook(FIXTURE, { include: ["fx-button--clean"] }).catch(e => { skip = skipReason(e); });
});
after(() => rm(dir, { recursive: true, force: true }));
/** A test that needs a browser. */
const browserTest = (name, fn) => test(name, async t => (skip ? t.skip(skip) : fn(t)));

const cli = (...args) => new Promise(done => execFile(process.execPath, ["dist/cli.js", ...args], { cwd, maxBuffer: 1 << 26 },
  (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr })));

// ---------------------------------------------------------------- the index

const entry = (id, tags = ["dev", "test"], extra = {}) => ({ type: "story", id, title: "T", name: id, importPath: "./a.stories.js", tags, ...extra });

test("index: docs are counted apart, and !test stories are skipped", () => {
  const index = parseIndex({ v: 5, entries: { a: entry("a"), b: entry("b", ["dev"]), d: { type: "docs", id: "d" } } });
  assert.deepEqual([index.stories.map(s => s.id), index.optedOut, index.docs], [["a"], ["b"], 1]);
  // Storybook 7 gives no story the "test" tag, so its absence means nothing there.
  const old = parseIndex({ v: 4, entries: { a: entry("a", ["story"]), b: entry("b", ["!test"]) } });
  assert.deepEqual([old.stories.map(s => s.id), old.optedOut], [["a"], ["b"]]);
});

test("index: an older or foreign format is refused in words that say what is needed", () => {
  for (const json of [{ v: 3, stories: {} }, { v: 3, entries: {} }, {}, null, "x"]) assert.throws(() => parseIndex(json), /Storybook 7 or later/);
});

test("include: globs and regular expressions against id, title, name and files", () => {
  const story = { id: "forms-button--primary", title: "Forms/Button", name: "Primary", importPath: "./src/Button.stories.tsx", componentPath: "./src/Button.tsx" };
  for (const p of ["forms-*", "Forms/*", "forms/button", "Forms/Button/Primary", "src/Button.tsx", "./src/Button.tsx", "src/*.stories.tsx", "/butt(on)?/i", "/^Forms\\//g"])
    assert.ok(includeFilter([p])(story), p);
  for (const p of ["Button", "src/Card.tsx", "Forms/Butto", "/card/", "/BUTTON/"]) assert.ok(!includeFilter([p])(story), p);
  assert.ok(includeFilter([])(story));
  assert.ok(includeFilter(["nothing", "forms-*"])(story));
  const start = performance.now();
  assert.ok(!includeFilter([`${"*a".repeat(30)}x`])({ id: "a".repeat(5000), title: "t", name: "n" }));
  assert.ok(performance.now() - start < 1000, "no glob is slow");
  assert.throws(() => includeFilter(["/(/"]), /not a valid regular expression/);
});

// ---------------------------------------------------------------- shared causes

const found = (id, file, html, selector, component) => ({ id, title: id, name: "N", importPath: `./${file}.stories.js`, status: "audited",
  report: { issues: [{ rule: "button-name", severity: "critical", html, selector, component, message: "m", wcag: "4.1.2", fix: "f" }] } });

test("causes: a classed element is one cause across components, a plain one only within its component", () => {
  const classed = storyCauses([found("a", "A", '<button class="icon">', "#storybook-root > div > .icon"), found("b", "B", '<button class="icon">', "section > .icon")]);
  assert.deepEqual(classed.map(c => [c.count, c.stories, c.component]), [[2, ["a", "b"], undefined]]);
  assert.deepEqual(classed[0].files, ["A.stories.js", "B.stories.js"]);
  const plain = storyCauses([found("a", "A", "<button>", "div > button"), found("a2", "A", "<button>", "section > button"), found("b", "B", "<button>", "div > button")]);
  assert.deepEqual(plain.map(c => c.stories), [["a", "a2"], ["b"]]);
});

test("causes: React's component and source are kept, and tell causes apart", () => {
  const at = (file, line) => ({ name: "Icon", source: { file, line } });
  const causes = storyCauses([found("a", "A", "<button>", "x", at("Icon.jsx", 3)), found("b", "B", "<button>", "y", at("Icon.jsx", 3)), found("c", "C", "<button>", "z", at("Other.jsx", 1))]);
  assert.deepEqual(causes.map(c => [c.count, c.component.source.file]), [[2, "Icon.jsx"], [1, "Other.jsx"]]);
});

test("Storybook's own wrappers are not named as components", () => {
  const report = { issues: [{ component: { name: "hookified", path: ["unboundStoryFn"] } }, {}], tabOrder: [{ component: { name: "Icon", path: ["hookified", "Card"] } }] };
  nameStoryComponents(report);
  assert.deepEqual([report.issues[0].component, report.tabOrder[0].component], [{ name: "story render function" }, { name: "Icon", path: ["Card"] }]);
});

// ---------------------------------------------------------------- the static server

test("static server: dotfiles, links that leave the directory and paths above it are not served", async () => {
  const root = join(dir, "site");
  await mkdir(join(root, ".git"), { recursive: true });
  await writeFile(join(dir, "outside.txt"), "secret");
  await writeFile(join(root, ".git/config"), "token");
  await writeFile(join(root, ".env"), "token");
  await writeFile(join(root, "index.html"), "<p>hi</p>");
  await writeFile(join(root, "index.json"), "{}");
  await symlink(join(dir, "outside.txt"), join(root, "link.txt"));
  const server = await serve(root);
  try {
    const get = async path => (await fetch(server.origin + path)).status;
    for (const path of ["/", "/index.html", "/index.json?x=1"]) assert.equal(await get(path), 200, path);
    for (const path of ["/.env", "/.git/config", "/%2egit/config", "/link.txt", "/..%2foutside.txt", "/%2e%2e%2foutside.txt", "/nope"]) assert.equal(await get(path), 404, path);
    assert.match((await fetch(`${server.origin}/index.json`)).headers.get("content-type"), /json/);
  } finally { server.close(); }
});

// ---------------------------------------------------------------- where the stories come from

test("a directory that is no Storybook 7 build is refused, and says why", async () => {
  const empty = join(dir, "empty"), old = join(dir, "old");
  await mkdir(empty); await mkdir(old);
  await writeFile(join(old, "stories.json"), '{"v":3,"stories":{}}');
  await assert.rejects(auditStorybook(empty), /no index\.json/);
  await assert.rejects(auditStorybook(old), /Storybook 6 or older/);
  await assert.rejects(auditStorybook(join(dir, "missing")), /not a directory/);
  const server = await serve(old);
  try { await assert.rejects(auditStorybook(server.origin), /Storybook 6 or older/); } finally { server.close(); }
});

test("guarded: no local directory, and no private address", async () => {
  await assert.rejects(auditStorybook(FIXTURE, { allowPrivateNetwork: false }), /Local directories are not accepted/);
  const server = await serve(FIXTURE);
  try { await assert.rejects(auditStorybook(server.origin, { allowPrivateNetwork: false }), /Blocked/); } finally { server.close(); }
});

// ---------------------------------------------------------------- auditing

let all;
browserTest("every story is audited: defects grouped, failures reported, nothing about whole pages", async () => {
  const seen = [];
  all = await auditStorybook(FIXTURE, { renderTimeoutMs: 4000, onStory: (s, done, total) => seen.push([s.id, done, total]) });
  const by = Object.fromEntries(all.stories.map(s => [s.id, s]));
  const rules = id => by[id].report.issues.map(i => i.rule).sort();
  assert.equal(seen.length, 12);
  assert.deepEqual(all.skipped, { docs: 1, optedOut: ["fx-button--untested"], overLimit: 0 });
  // A clean story passes, with none of Storybook's own hidden UI in its findings, and none of the page rules.
  for (const id of ["fx-button--clean", "fx-button--old", "fx-button--empty"]) assert.deepEqual([by[id].status, rules(id)], ["audited", []], id);
  assert.equal(by["fx-button--empty"].empty, true);
  assert.equal(by["fx-button--clean"].empty, undefined);
  assert.deepEqual(all.stories.flatMap(s => s.report?.issues ?? []).filter(i => /html-lang|html-has-lang|document-title|heading-h1|landmark-main|bypass/.test(i.rule)), []);
  // It waited for the slow one to finish.
  assert.deepEqual(rules("fx-button--slow"), ["image-alt"]);
  // Storybook's own key listener does not pass for the component's.
  assert.deepEqual(rules("fx-button--inert"), ["keyboard-inoperable"]);
  const failures = { "fx-button--boom": /boom on <render>/, "fx-button--play-fails": /play function failed: expected Stop/, "fx-button--forever": /did not finish rendering within 4 seconds/, "fx-gone--gone": /no story with this id/ };
  for (const [id, why] of Object.entries(failures)) {
    assert.equal(by[id].status, "error", id);
    assert.match(by[id].error, why);
    assert.equal(by[id].report, undefined);
  }
  // One defect in three stories of two components is one cause.
  for (const rule of ["button-name", "focus-visible"]) {
    const causes = all.causes.filter(c => c.rule === rule);
    assert.deepEqual(causes.map(c => [c.count, c.stories]), [[4, ["fx-toolbar--one", "fx-toolbar--two", "fx-card--with-icon"]]], rule);
    assert.deepEqual(causes[0].files, ["src/Toolbar.jsx", "src/Toolbar.stories.jsx", "src/Card.jsx", "src/Card.stories.jsx"]);
  }
  assert.deepEqual([all.totals.stories, all.totals.clean, all.totals.withFindings, all.totals.errors], [12, 3, 5, 4]);
  assert.deepEqual(storybookResult(all), { failed: true, incomplete: true });

  const md = toStorybookMarkdown(all);
  assert.match(md, /\*\*This run is incomplete, so it is not a pass\.\*\*/);
  assert.match(md, /## Likely shared causes/);
  assert.equal(md.match(/^### \d+\. \[\w+\] button-name/gm).length, 1);
  assert.equal(md.match(/\*\*Fix:\*\*/g).length, all.causes.length, "details once per cause");
  assert.ok(md.includes("boom on \\<render\\> \\| \\`tick\\`"), "page text is escaped");
});

browserTest("the same stories as a page would be reported for the missing language", async () => {
  const server = await serve(FIXTURE);
  try {
    const r = await auditUrlBrowser(`${server.origin}/iframe.html?id=fx-button--clean`);
    assert.ok(r.issues.some(i => /html-has-lang|html-lang/.test(i.rule)));
  } finally { server.close(); }
});

browserTest("stories at once give the same findings", async () => {
  const include = ["fx-toolbar--*", "fx-card--*", "fx-button--inert", "fx-button--clean"];
  const verdicts = async concurrency => (await auditStorybook(FIXTURE, { include, concurrency })).stories.map(s => [s.id, s.report.issues.map(i => `${i.rule} ${i.selector}`), s.report.tabOrder.map(t => t.focusVisible)]);
  assert.deepEqual(await verdicts(4), await verdicts(1));
});

browserTest("a running Storybook, a limit on stories, and a run that is out of time", async () => {
  const server = await serve(FIXTURE);
  try {
    const r = await auditStorybook(`${server.origin}/?path=/story/fx-button--clean`, { include: ["fx-toolbar--*"], maxStories: 1 });
    assert.deepEqual([r.stories.map(s => s.id), r.skipped.overLimit], [["fx-toolbar--one"], 1]);
    const late = await auditStorybook(`${server.origin}/index.html`, { include: ["fx-button--clean"], budgetMs: 1000 });
    assert.deepEqual([late.stories[0].status, late.totals.notRun, storybookResult(late)], ["not-run", 1, { failed: false, incomplete: true }]);
    assert.match(toStorybookMarkdown(late), /not a pass/);
  } finally { server.close(); }
});

browserTest("CLI: exit codes, JSON, progress on stderr", async () => {
  const pass = await cli("storybook", FIXTURE, "--include", "fx-button--clean");
  assert.equal(pass.code, 0, pass.stderr);
  assert.match(pass.stderr, /\[1\/1\] Fx\/Button\/Clean: 0 finding/);
  assert.match(pass.stdout, /No issues found/);
  const fail = await cli("storybook", FIXTURE, "--include", "fx-toolbar--one", "--json");
  assert.equal(fail.code, 1, fail.stderr);
  assert.equal(JSON.parse(fail.stdout).causes.length, 2);
  // Not rendering is not passing; a finding elsewhere counts for more.
  assert.equal((await cli("storybook", FIXTURE, "--include", "fx-button--boom", "--include", "fx-button--clean")).code, 2);
  assert.equal((await cli("storybook", FIXTURE, "--include", "fx-button--boom", "--include", "fx-toolbar--one")).code, 1);
  assert.equal((await cli("storybook", FIXTURE, "--include", "fx-toolbar--one", "--min-score", "10")).code, 0);
});

test("a story that reloads while it is checked is not reported as clean", async () => {
  const copy = join(dir, "reloading");
  await cp(FIXTURE, copy, { recursive: true });
  await appendFile(join(copy, "iframe.html"), '<script>addEventListener("keydown", () => location.reload())</script>');
  const [story] = (await auditStorybook(copy, { include: ["fx-button--clean"] })).stories;
  // Which of the two depends on whether the walk or the new document notices first.
  assert.ok(["error", "incomplete"].includes(story.status), story.status);
});

test("CLI: usage errors", async () => {
  for (const [args, why] of [[[], /Give one Storybook/], [[FIXTURE, "--include", "nope"], /No story matches nope/], [[FIXTURE, "--include", "fx-button--clean", "--include", "typo"], /No story matches typo/], [[FIXTURE, "--concurrency", "9"], /--concurrency/],
    [[FIXTURE, "--concurrency", "0"], /at least 1/], [[FIXTURE, "--mode", "dom"], /does not apply/]]) {
    const r = await cli("storybook", ...args);
    assert.equal(r.code, 2, String(args));
    assert.match(r.stderr, why);
  }
});

// ---------------------------------------------------------------- MCP and limits

async function connect(options) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await buildServer(options).connect(b);
  await client.connect(a);
  return { client, call: (args) => client.callTool({ name: "audit_storybook", arguments: args }) };
}

test("MCP: a directory only where the client is on this machine, and the network policy is passed on", async () => {
  const seen = [];
  const run = async (name, args) => { seen.push([name, ...args]); return { target: "t", totals: { stories: 0, clean: 0, withFindings: 0, errors: 0, notRun: 0, incomplete: 0 }, skipped: { docs: 0, optedOut: [] }, causes: [], stories: [] }; };
  const hosted = await connect({ run, allowPrivateNetwork: false });
  const schema = (await hosted.client.listTools()).tools.find(t => t.name === "audit_storybook").inputSchema;
  assert.equal(schema.properties.directory, undefined);
  assert.equal((await hosted.call({ directory: FIXTURE })).isError, true);
  assert.equal((await hosted.call({})).isError, true);
  assert.equal((await hosted.call({ url: "file:///etc" })).isError, true);
  assert.equal((await hosted.call({ url: "https://a.test/", max_stories: 41 })).isError, true);
  assert.deepEqual(seen, []);
  await hosted.call({ url: "https://a.test/", include: ["Forms/*"] });
  assert.deepEqual(seen.pop(), ["auditStorybook", "https://a.test/", { include: ["Forms/*"], maxStories: 20, setup: {}, allowPrivateNetwork: false, budgetMs: 100_000 }]);
  const local = await connect({ run, localFiles: true });
  await local.call({ directory: FIXTURE, max_stories: 3 });
  assert.equal(seen.pop()[2].maxStories, 3);
  assert.equal((await local.call({ directory: FIXTURE, url: "https://a.test/" })).isError, true);
});

const rpc = (args, name = "audit_storybook") => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

test("limits: a Storybook audit is one job, and one audit of the quota for each story", () => {
  assert.deepEqual([countJobs(rpc({})), countAudits(rpc({}))], [1, 20]);
  assert.deepEqual([countJobs([rpc({ max_stories: 3 }), rpc({}, "audit_url")]), countAudits([rpc({ max_stories: 3 }), rpc({}, "audit_url")])], [2, 4]);
  for (const odd of [0, 41, 2.5, "3"]) assert.equal(countAudits(rpc({ max_stories: odd })), 20);
  const limits = new Limits({ perMinute: 100, concurrent: 2, daily: 30 });
  const slots = limits.startAudits("a", 1, 20);
  assert.match(limits.startAudits("a", 1, 20).message, /Daily/);
  slots.refund(19); slots.release();
  assert.ok("release" in limits.startAudits("a", 1, 29));
});

test("HTTP: the quota is charged for the stories checked, and a request beyond it is refused", async () => {
  const run = async () => ({ target: "t", totals: { stories: 2, clean: 2, withFindings: 0, errors: 0, notRun: 0, incomplete: 0 }, skipped: { docs: 0, optedOut: [] }, causes: [], stories: [{}, {}] });
  const server = createHttpServer({ run, limits: new Limits({ perMinute: 100, concurrent: 3, daily: 25 }) }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const post = async args => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, { method: "POST", body: JSON.stringify(rpc(args)), headers: { "content-type": "application/json", accept: "application/json, text/event-stream" } });
    return [r.status, await r.text()];
  };
  try {
    assert.match((await post({ url: "https://a.test/", max_stories: 30 }))[1], /Each story counts as one/);
    // Each call reserves 20 and gets 18 back, so two fit where one reservation and no refund would allow one.
    for (let i = 0; i < 3; i++) assert.equal((await post({ url: "https://a.test/" }))[0], 200, `call ${i}`);
    assert.equal((await post({ url: "https://a.test/" }))[0], 429);
  } finally { server.closeAllConnections(); server.close(); }
});
