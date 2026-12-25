import { after as afterAll, before as beforeAll, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { diffFailures, diffKeyboard, toDiffMarkdown } from "../dist/diff.js";
import { auditUrlBrowser } from "../dist/browser.js";
import { skipReason } from "./chromium.mjs";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const MENU = join(cwd, "examples/menu");

// ---------------------------------------------------------------- comparing two walks

const stop = (name, extra = {}) => ({ tag: "a", role: "link", name, selector: `#${name.toLowerCase()}`, tabindex: null, focusVisible: true, ...extra });
const report = (stops, extra = {}) => ({ target: "page", walkEnd: "complete", issues: [], notes: [],
  tabOrder: stops.map((s, i) => ({ index: i + 1, ...(typeof s === "string" ? stop(s) : s) })), ...extra });
const issue = (rule, selector, extra = {}) => ({ rule, selector, severity: "critical", message: `${rule} at ${selector}`, ...extra });
const names = list => list.map(s => s.name);
const compare = (a, b, opts) => diffKeyboard(report(a), report(b), opts);

test("identical walks have no differences and pass", () => {
  const d = compare(["A", "B"], ["A", "B"]);
  assert.deepEqual([d.lost, d.added, d.moved, d.renamed, d.focusLost, d.trapped, d.unreachable], [[], [], [], [], [], [], []]);
  assert.deepEqual(diffFailures(d), []);
  assert.match(toDiffMarkdown(d), /✅/);
});

test("a removed stop is lost, even when later selectors shift into its place", () => {
  const link = (name, n) => stop(name, { selector: `a:nth-of-type(${n})` });
  const d = compare([link("Home", 1), link("Docs", 2), link("Blog", 3)], [link("Home", 1), link("Blog", 2)]);
  assert.deepEqual(names(d.lost), ["Docs"]);
  assert.deepEqual([d.added, d.moved, d.renamed], [[], [], []]);
  assert.deepEqual(diffFailures(d), ["lost"]);
});

test("an added stop is listed and passes by default", () => {
  const d = compare(["A"], ["A", "B"]);
  assert.deepEqual(names(d.added), ["B"]);
  assert.deepEqual(diffFailures(d), []);
  assert.deepEqual(diffFailures(d, ["added"]), ["added"]);
});

test("moving one stop reports that stop only", () => {
  const d = compare(["A", "B", "C", "D"], ["D", "A", "B", "C"]);
  assert.deepEqual(d.moved.map(m => [m.name, m.from, m.to]), [["D", 4, 1]]);
  assert.deepEqual([d.lost, d.added], [[], []]);
  assert.deepEqual(diffFailures(d), ["reordered"]);
});

test("new text on the same element is a rename, not a loss", () => {
  const d = compare([stop("Sign in", { selector: "#login" })], [stop("Log in", { selector: "#login" })]);
  assert.deepEqual(d.renamed.map(r => [r.from, r.to]), [["Sign in", "Log in"]]);
  assert.deepEqual([d.lost, d.added], [[], []]);
});

test("a link that became a button with the same name is still the same stop", () => {
  const d = compare([stop("Buy", { selector: "a.buy" })], [stop("Buy", { tag: "button", role: "button", selector: "button.buy" })]);
  assert.deepEqual([d.lost, d.added], [[], []]);
});

test("visible focus that disappears fails; a stop that never had it does not", () => {
  const off = name => stop(name, { focusVisible: false });
  const d = compare(["A", off("B")], [off("A"), off("B"), off("C")]);
  assert.deepEqual(names(d.focusLost), ["A", "C"]);
  assert.deepEqual(diffFailures(d), ["focus"]);
});

test("a new trap fails and explains the stops behind it", () => {
  const d = diffKeyboard(report(["A", "B", "C"]), report(["A", "B"], { walkEnd: "trap", issues: [issue("keyboard-trap", "#b")] }));
  assert.equal(d.trapped.length, 1);
  assert.deepEqual(names(d.lost), ["C"]);
  assert.deepEqual(diffFailures(d), ["lost", "trapped", "incomplete"]);
  assert.match(toDiffMarkdown(d), /trap/i);
});

test("problems that the page already had are not reported again", () => {
  const issues = [issue("keyboard-trap", "#b"), issue("keyboard-unreachable", "div.x", { html: '<div class="x">' })];
  const d = diffKeyboard(report(["A", "B"], { walkEnd: "trap", issues }), report(["A", "B"], { walkEnd: "trap", issues }));
  assert.deepEqual(diffFailures(d), ["incomplete"]);
  assert.match(toDiffMarkdown(d), /not compared/i);
});

test("a new mouse-only control fails", () => {
  const d = diffKeyboard(report(["A"]), report(["A"], { issues: [issue("keyboard-unreachable", "div.menu")] }));
  assert.equal(d.unreachable.length, 1);
  assert.deepEqual(diffFailures(d), ["unreachable"]);
});

const mouseOnly = (name, selector, html = "<div>") => issue("keyboard-unreachable", selector, { name, html });
const unreachableNames = (before, after) =>
  diffKeyboard(report(["A"], { issues: before }), report(["A"], { issues: after })).unreachable.map(i => i.name);

test("a different mouse-only control in the same place is new", () => {
  const share = at => mouseOnly("Share it", at), checkout = mouseOnly("Checkout", "div:nth-of-type(1)");
  assert.deepEqual(unreachableNames([share("div:nth-of-type(1)")], [checkout]), ["Checkout"]);
  // Inserted in front, the new control takes the old one's selector. The new one is still the one named.
  assert.deepEqual(unreachableNames([share("div:nth-of-type(1)")], [checkout, share("div:nth-of-type(2)")]), ["Checkout"]);
});

test("a mouse-only control that only moved, or kept its id, is not new", () => {
  assert.deepEqual(unreachableNames([mouseOnly("Share", "div:nth-of-type(1)")], [mouseOnly("Share", "div:nth-of-type(2)")]), []);
  assert.deepEqual(unreachableNames([mouseOnly("Share", "#cta")], [mouseOnly("Share this", "#cta")]), []);
  assert.deepEqual(unreachableNames([mouseOnly("", "div.a", '<div class="a">')], [mouseOnly("", "div.b", '<div class="a">')]), []);
});

test("a mouse-only check that did not finish is not a pass", () => {
  for (const [before, after] of [[{}, { mouseOnlyChecked: false }], [{ mouseOnlyChecked: false }, {}]]) {
    const d = diffKeyboard(report(["A"], before), report(["A"], after));
    assert.equal(d.complete, false);
    assert.deepEqual(diffFailures(d), ["incomplete"]);
    assert.match(toDiffMarkdown(d), /mouse-only/i);
    assert.doesNotMatch(toDiffMarkdown(d), /✅/);
  }
});

test("the headline says what changed, and the gate is stated apart from it", () => {
  const d = compare(["A", "B"], ["A"]);
  const left = toDiffMarkdown(d, { failOn: [] });
  assert.match(left, /^## ❌/);
  assert.doesNotMatch(left, /No keyboard regressions/);
  assert.match(left, /Check: passed.*not counted: lost/);
  assert.match(toDiffMarkdown(d, { failOn: ["trapped"] }), /^## ❌[^]*Check: passed.*not counted: lost/);
  assert.match(toDiffMarkdown(d), /Check: failed on lost\./);
  // An added stop is not a regression, even for someone who chose to fail on it.
  assert.match(toDiffMarkdown(compare(["A"], ["A", "B"]), { failOn: ["added"] }), /^## ✅[^]*Check: failed on added\./);
  const partly = toDiffMarkdown(diffKeyboard(report(["A"]), report(["A"], { walkEnd: "modal" })), { failOn: ["lost"] });
  assert.match(partly, /^## ⚠️[^]*Check: passed.*not counted: incomplete/);
});

const dark = name => stop(name, { focusVisible: false });
test("problems the old walk could not have seen are listed as not compared, not as new", () => {
  const issues = [mouseOnly("Share", "#share")];
  const d = diffKeyboard(report(["OK"], { walkEnd: "modal" }), report(["A", dark("B")], { issues }));
  assert.deepEqual([d.unreachable, d.focusLost], [[], []]);
  assert.deepEqual([names(d.notCompared.focus), names(d.notCompared.unreachable)], [["B"], ["Share"]]);
  assert.match(toDiffMarkdown(d), /Not compared[^]*#share/);
  // Trapped: the old walk saw every clickable element, but not every stop.
  const held = diffKeyboard(report(["A"], { walkEnd: "trap" }), report(["A", dark("B")], { issues: [...issues, { ...mouseOnly("Skipped", "#s"), fullWalkOnly: true }] }));
  assert.deepEqual([names(held.unreachable), names(held.notCompared.unreachable), names(held.notCompared.focus)], [["Share"], ["Skipped"], ["B"]]);
  const lost = diffKeyboard(report(["A"], { walkEnd: "lost" }), report(["A"], { issues }));
  assert.deepEqual([lost.unreachable, names(lost.notCompared.unreachable)], [[], ["Share"]]);
});

test("problems the old walk did rule out are still new", () => {
  const issues = [mouseOnly("Share", "#share")];
  for (const walkEnd of ["complete", "modal"]) { // the same dialog was walked in full both times
    const d = diffKeyboard(report(["A"], { walkEnd }), report(["A", dark("B")], { walkEnd, issues }));
    assert.deepEqual([names(d.focusLost), names(d.unreachable), d.notCompared], [["B"], ["Share"], { focus: [], unreachable: [], inoperable: [] }], walkEnd);
  }
  // A stop the old walk did reach is compared however that walk ended.
  assert.deepEqual(names(diffKeyboard(report(["A"], { walkEnd: "trap" }), report([dark("A")])).focusLost), ["A"]);
});

test("a walk that gave up never counts as a pass, nor as proof of loss", () => {
  const d = diffKeyboard(report(["A", "B"]), report(["A"], { walkEnd: "capped" }));
  assert.equal(d.complete, false);
  assert.deepEqual([d.lost, names(d.notChecked)], [[], ["B"]]);
  const md = toDiffMarkdown(d);
  assert.doesNotMatch(md, /✅/);
  assert.match(md, /incomplete/i);
});

test("page text cannot break out of the report", () => {
  const d = compare([stop("<img src=x> | [a](http://evil)", { selector: "#a" })], []);
  const md = toDiffMarkdown(d, { label: "a`|<b>" });
  assert.doesNotMatch(md, /(?<!\\)<img|(?<!\\)\[a\]\(|(?<!\\)<b>/);
});

test("a different control in the same place is a loss, not a rename", () => {
  const at = name => stop(name, { tag: "button", role: "button", selector: "button" });
  const d = compare([at("Checkout")], [at("Dismiss banner")]);
  assert.deepEqual([names(d.lost), names(d.added), d.renamed], [["Checkout"], ["Dismiss banner"], []]);
});

test("the same link target in the same place is a rename", () => {
  const at = name => stop(name, { selector: "nav > a", hint: "href=/pricing" });
  const d = compare([at("Pricing")], [at("Plans")]);
  assert.deepEqual([d.lost, d.added, d.renamed.length], [[], [], 1]);
});

test("a new card with the same link names does not reorder the old ones", () => {
  const card = (title, n) => [stop(title, { selector: `li:nth-of-type(${n}) > a.title` }), stop("Read more", { selector: `li:nth-of-type(${n}) > a.more` })];
  const d = compare([...card("Alpha", 1), ...card("Beta", 2)], [...card("Gamma", 1), ...card("Alpha", 2), ...card("Beta", 3)]);
  assert.deepEqual([d.lost, d.moved, names(d.added)], [[], [], ["Gamma", "Read more"]]);
});

test("autofocus rotates where the walk starts without reordering anything", () => {
  const d = diffKeyboard(report(["A", "B", "C", "D"]), report(["C", "D", "A", "B"], { startsMidPage: true }));
  assert.deepEqual([d.moved, d.lost, d.added], [[], [], []]);
  assert.deepEqual(compare(["A", "B", "C", "D"], ["C", "D", "A", "B"]).moved.length, 2);
});

const trapOn = (cycle, extra) => issue("keyboard-trap", cycle.at(-1), { cycle, ...extra });
const trapped = (stops, t) => report(stops, { walkEnd: "trap", issues: [t] });

test("a control added inside an existing trap is not a new trap", () => {
  const d = diffKeyboard(trapped(["A", "B"], trapOn(["#a", "#b"])), trapped(["A", "B", "C"], trapOn(["#a", "#b", "#c"])));
  assert.deepEqual(d.trapped, []);
});

test("a trap that gets worse is reported", () => {
  const d = diffKeyboard(trapped(["A"], trapOn(["#a"], { severity: "serious" })), trapped(["A"], trapOn(["#a"])));
  assert.equal(d.trapped.length, 1);
});

test("a page only partly walked in both versions is not a pass", () => {
  for (const walkEnd of ["trap", "modal"]) {
    const d = diffKeyboard(report(["OK"], { walkEnd }), report(["OK"], { walkEnd }));
    assert.equal(d.complete, false);
    assert.deepEqual(diffFailures(d), ["incomplete"]);
    assert.doesNotMatch(toDiffMarkdown(d), /✅/);
  }
  const fixed = diffKeyboard(report(["A"], { walkEnd: "trap" }), report(["A", "B"]));
  assert.deepEqual(diffFailures(fixed), []);
});

// ---------------------------------------------------------------- real pages

let unavailable = null;
beforeAll(async () => {
  try { await auditUrlBrowser(pathToFileURL(join(MENU, "before.html")).href); }
  catch (e) { unavailable = skipReason(e); }
});
const browserTest = (name, fn) => test(name, { timeout: 150_000 }, async t => unavailable ? t.skip(unavailable) : fn(t));

function run(script, args, opts = {}) {
  return new Promise(resolve => execFile("node", [join(cwd, script), ...args], { cwd, ...opts },
    (error, out, err) => resolve({ code: error ? error.code : 0, out, err })));
}
const cli = (...args) => run("dist/cli.js", ["diff", ...args]);

browserTest("diff fails the sample change that breaks a menu, naming what was lost", async () => {
  const r = await cli(join(MENU, "before.html"), join(MENU, "after.html"), "--json");
  assert.equal(r.code, 1, r.err);
  const d = JSON.parse(r.out);
  assert.deepEqual(names(d.lost), ["Products", "Widgets", "Gadgets"]);
  assert.ok(d.unreachable.some(i => /Products/.test(i.message)), "says the trigger is now mouse only");
  assert.deepEqual([d.added, d.moved], [[], []]);
});

browserTest("diff passes a page against itself, and --fail-on picks what counts", async () => {
  const same = await cli(join(MENU, "before.html"), join(MENU, "before.html"));
  assert.equal(same.code, 0, same.out + same.err);
  assert.match(same.out, /✅/);
  const only = await cli(join(MENU, "before.html"), join(MENU, "after.html"), "--fail-on", "trapped");
  assert.equal(only.code, 0, only.out + only.err);
  assert.match(only.out, /Gadgets/);
  assert.doesNotMatch(only.out, /No keyboard regressions/);
});

browserTest("the walk records what a diff needs: link targets, trap members and a mid-page start", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tabstop-walk-"));
  await writeFile(join(dir, "p.html"), `<!doctype html><html lang="en"><head><title>T</title></head><body><main><h1>T</h1>
    <a href="/pricing">Pricing</a> <input name="q" aria-label="Search" autofocus> <a href="/next">Next</a>
    <div id="w"><button id="one">One</button> <button id="two">Two</button></div>
    <script>w.addEventListener("keydown", e => { if (e.key === "Tab") { e.preventDefault(); (document.activeElement === one ? two : one).focus(); } });</script></main></body></html>`);
  try {
    const r = await auditUrlBrowser(pathToFileURL(join(dir, "p.html")).href);
    assert.equal(r.startsMidPage, true);
    assert.equal(r.tabOrder.find(s => s.name === "Next").hint, "href=/next");
    assert.deepEqual(r.issues.find(i => i.rule === "keyboard-trap").cycle, ["#one", "#two"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

const onPages = async (before, after) => {
  const dir = await mkdtemp(join(tmpdir(), "tabstop-pages-"));
  const page = body => `<!doctype html><html lang="en"><head><title>T</title></head><body><main><h1>T</h1><a href="/a">A</a>${body}</main></body></html>`;
  try {
    const reports = [];
    for (const [i, body] of [before, after].entries()) {
      await writeFile(join(dir, `${i}.html`), page(body));
      reports.push(await auditUrlBrowser(pathToFileURL(join(dir, `${i}.html`)).href));
    }
    return diffKeyboard(...reports);
  } finally { await rm(dir, { recursive: true, force: true }); }
};

browserTest("a real mouse-only div swapped for another one fails the diff", async () => {
  const div = text => `<div onclick="go()" style="cursor:pointer">${text}</div>`;
  const d = await onPages(div("Share it"), div("Checkout"));
  assert.deepEqual(diffFailures(d), ["unreachable"]);
  assert.match(d.unreachable[0].message, /Checkout/);
});

browserTest("removing a dialog does not make the problems behind it new", async () => {
  const behind = '<button style="outline:none" id="plain">Plain</button><div onclick="go()" style="cursor:pointer">Share it</div>';
  const d = await onPages(`${behind}<dialog id="d"><button>OK</button></dialog><script>d.showModal()</script>`, behind);
  assert.deepEqual([d.unreachable, d.focusLost], [[], []]);
  assert.deepEqual([names(d.notCompared.unreachable), names(d.notCompared.focus)], [["Share it"], ["Plain"]]);
});

browserTest("a real page whose click listeners could not all be read is not a pass", async () => {
  const many = `<script>for (let i = 0; i < 3001; i++) { const s = document.createElement("span"); s.hidden = true; s.addEventListener("click", () => i); document.body.append(s); }</script>`;
  const d = await onPages("", many);
  assert.equal(d.complete, false);
  assert.deepEqual(diffFailures(d), ["incomplete"]);
});

test("diff usage errors exit 2", async () => {
  for (const args of [[], ["one.html"], ["a", "b", "c"], ["a.html", "b.html", "--fail-on", "nonsense"], ["a.html", "b.html", "--fix"]]) {
    const r = await cli(...args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.err, /^tabstop: /);
  }
});

// ---------------------------------------------------------------- the GitHub Action's script

let repo, base;
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).toString().trim();
const action = env => run("scripts/action.mjs", [], { env: { ...process.env, GITHUB_WORKSPACE: repo, GITHUB_STEP_SUMMARY: join(repo, "..summary"),
  INPUT_PAGES: "", INPUT_BEFORE: "", INPUT_AFTER: "", INPUT_ROOT: "", INPUT_BASE: "", INPUT_FAIL_ON: "", GITHUB_OUTPUT: join(repo, "..output"), GITHUB_EVENT_PATH: "", ...env } });

beforeAll(async () => {
  repo = await mkdtemp(join(tmpdir(), "tabstop-action-"));
  await mkdir(join(repo, "site"));
  await copyFile(join(MENU, "before.html"), join(repo, "site/index.html"));
  git("init", "-q"); git("add", "."); git("commit", "-qm", "base");
  base = git("rev-parse", "HEAD");
  await copyFile(join(MENU, "after.html"), join(repo, "site/index.html"));
  await writeFile(join(repo, "site/new.html"), await readFile(join(MENU, "before.html")));
});
afterAll(() => rm(repo, { recursive: true, force: true }));

browserTest("the action compares each page with its base version and writes the job summary", async () => {
  const r = await action({ INPUT_PAGES: "site/index.html\nsite/new.html\n", INPUT_ROOT: "site", INPUT_BASE: base });
  assert.equal(r.code, 1, r.out + r.err);
  const summary = await readFile(join(repo, "..summary"), "utf8");
  assert.match(summary, /site\/index\.html/);
  assert.match(summary, /Gadgets/);
  assert.match(summary, /site\/new\.html.*new in this change/i);
  assert.match(await readFile(join(repo, "..output"), "utf8"), /^failed=lost,unreachable$/m);
  assert.equal(git("worktree", "list").split("\n").length, 1, "the base checkout is removed");
});

browserTest("a page under review cannot read dotfiles such as .git/config from the served checkout", async () => {
  const probe = `<!doctype html><html lang="en"><head><title>T</title></head><body><main><h1>T</h1><button id="b">blocked</button>
    <script>const x = new XMLHttpRequest(); x.open("GET", "/.git/config", false); x.send(); if (x.status === 200) b.textContent = "leaked";</script></main></body></html>`;
  await writeFile(join(repo, "probe.html"), probe.replace(/<script>[^]*<\/script>/, ""));
  git("add", "probe.html"); git("commit", "-qm", "probe");
  const sha = git("rev-parse", "HEAD");
  await writeFile(join(repo, "probe.html"), probe);
  const r = await action({ INPUT_PAGES: "probe.html", INPUT_BASE: sha });
  assert.doesNotMatch(r.out, /leaked/);
  assert.equal(r.code, 0, r.out + r.err);
});

browserTest("on a pull request's merge commit the action compares with the base it was merged into", async () => {
  const start = repo;
  repo = await mkdtemp(join(tmpdir(), "tabstop-merge-"));
  try {
    const page = links => `<!doctype html><html lang="en"><head><title>T</title></head><body><main><h1>T</h1>${links.map(l => `<a href="/${l}">${l}</a> `).join("")}</main></body></html>`;
    git("init", "-q", "-b", "main");
    await writeFile(join(repo, "p.html"), page(["One", "Two"])); git("add", "."); git("commit", "-qm", "a");
    const stale = git("rev-parse", "HEAD");
    git("checkout", "-q", "-b", "pr"); await writeFile(join(repo, "other.txt"), "x"); git("add", "."); git("commit", "-qm", "pr");
    const head = git("rev-parse", "HEAD");
    git("checkout", "-q", "main"); await writeFile(join(repo, "p.html"), page(["One"])); git("commit", "-qam", "main drops a link");
    git("merge", "-q", "--no-ff", "-m", "merge", "pr");
    await writeFile(join(repo, "..event"), JSON.stringify({ pull_request: { base: { sha: stale }, head: { sha: head } } }));
    const r = await action({ INPUT_PAGES: "p.html", GITHUB_EVENT_PATH: join(repo, "..event") });
    assert.equal(r.code, 0, r.out + r.err);
  } finally { await rm(repo, { recursive: true, force: true }); repo = start; }
});

/** A remote whose main moved on (it dropped a link) after the pull request branched off, and `clone` of the pull request's head. */
async function headCheckout(...cloneOptions) {
  const dir = await mkdtemp(join(tmpdir(), "tabstop-head-")), origin = join(dir, "origin"), start = repo;
  const page = links => `<!doctype html><html lang="en"><head><title>T</title></head><body><main><h1>T</h1>${links.map(l => `<a href="/${l}">${l}</a> `).join("")}</main></body></html>`;
  await mkdir(origin);
  repo = origin;
  git("init", "-q", "-b", "main");
  await writeFile(join(origin, "p.html"), page(["One"])); git("add", "."); git("commit", "-qm", "a");
  git("checkout", "-q", "-b", "pr"); await writeFile(join(origin, "other.txt"), "x"); git("add", "."); git("commit", "-qm", "pr");
  const head = git("rev-parse", "HEAD");
  git("checkout", "-q", "main"); await writeFile(join(origin, "p.html"), page(["One", "Two"])); git("commit", "-qam", "main adds a link");
  const tip = git("rev-parse", "HEAD");
  repo = join(dir, "clone");
  execFileSync("git", ["clone", "-q", ...cloneOptions, "--branch", "pr", pathToFileURL(origin).href, repo]);
  git("checkout", "-q", "--detach"); // as actions/checkout leaves it
  await writeFile(join(repo, "..event"), JSON.stringify({ pull_request: { base: { sha: tip, ref: "main" }, head: { sha: head } } }));
  return { origin, async done() { repo = start; await rm(dir, { recursive: true, force: true }); } };
}

for (const [kind, ...options] of [["full"], ["shallow", "--depth=1", "--single-branch"]]) {
  browserTest(`with the pull request's head checked out (${kind}), changes made on the base branch are not blamed on it`, async () => {
    const at = await headCheckout(...options);
    try {
      const r = await action({ INPUT_PAGES: "p.html", GITHUB_EVENT_PATH: join(repo, "..event") });
      assert.equal(r.code, 0, r.out + r.err);
      assert.match(r.out, /Tab stops: 1 before, 1 after/);
    } finally { await at.done(); }
  });

  browserTest(`the base input takes a branch name on a ${kind} checkout`, async () => {
    const at = await headCheckout(...options);
    try {
      const r = await action({ INPUT_PAGES: "p.html", INPUT_BASE: "main" });
      assert.equal(r.code, 1, r.out + r.err);
      assert.match(r.out, /Tab stops: 2 before, 1 after/);
      assert.equal(git("rev-parse", "--is-shallow-repository"), String(kind === "shallow"), "a full checkout stays full");
    } finally { await at.done(); }
  });
}

browserTest("without a merge base to be found, the action says what it compared with instead", async () => {
  const at = await headCheckout("--depth=1", "--single-branch");
  try {
    git("fetch", "-q", "--depth=1", "origin", "main"); // the base commit is there, the history between them is not
    await rm(at.origin, { recursive: true });
    const r = await action({ INPUT_PAGES: "p.html", GITHUB_EVENT_PATH: join(repo, "..event") });
    assert.match(r.out, /::warning[^\n]*merge base/);
    assert.match(r.out, /Tab stops: 2 before, 1 after/);
  } finally { await at.done(); }
});

test("the action refuses a missing page, a page outside the root, and no input", async () => {
  for (const env of [{}, { INPUT_PAGES: "site/nope.html", INPUT_BASE: base }, { INPUT_PAGES: "../x.html", INPUT_BASE: base },
    { INPUT_PAGES: "site/index.html" }]) {
    const r = await action(env);
    assert.equal(r.code, 2, JSON.stringify(env) + r.out + r.err);
  }
});
