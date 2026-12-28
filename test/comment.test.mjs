import { after as afterAll, before as beforeAll, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildComment, commentOnPullRequest, createClient, markerFor, neutralize, takeToken } from "../scripts/comment.mjs";
import { diffKeyboard } from "../dist/diff.js";
import { auditUrlBrowser } from "../dist/browser.js";
import { skipReason } from "./chromium.mjs";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const BOT = "github-actions[bot]";
const TOKEN = "ghs_secretsecretsecret123";
const marker = markerFor({ workflow: "Keyboard diff", job: "keyboard" });

// ---------------------------------------------------------------- a fake GitHub

/** Answers the three endpoints and the viewer query. `fail` answers the next matching requests itself. */
async function fakeGitHub() {
  const state = { login: BOT, comments: [], requests: [], fail: [], readOnly: false, nextId: 1000 };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, state.url), body = raw ? JSON.parse(raw) : undefined;
    state.requests.push({ method: req.method, path: url.pathname, page: url.searchParams.get("page"), body, headers: req.headers });
    const send = (status, value, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(value)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: "Bad credentials" });
    const failure = url.pathname !== "/graphql" && state.fail.find(f => f.method === req.method && f.times > 0);
    if (failure) {
      failure.times--;
      if (failure.apply) state.comments.push({ id: state.nextId++, body: body.body, user: { login: state.login } });
      return send(failure.status, { message: failure.message ?? "Server Error" }, failure.headers);
    }
    if (url.pathname === "/graphql") return send(200, { data: { viewer: { login: state.login } } });
    if (state.readOnly && req.method !== "GET") return send(403, { message: "Resource not accessible by integration" });
    if (req.method === "GET" && url.pathname === "/repos/o/r/issues/7/comments") {
      const page = Number(url.searchParams.get("page") ?? 1), per = Number(url.searchParams.get("per_page") ?? 30);
      const next = page * per < state.comments.length ? { link: `<${state.url}/repos/o/r/issues/7/comments?per_page=${per}&page=${page + 1}>; rel="next"` } : {};
      return send(200, state.comments.slice((page - 1) * per, page * per), next);
    }
    if (req.method === "POST" && url.pathname === "/repos/o/r/issues/7/comments") {
      const comment = { id: state.nextId++, body: body.body, user: { login: state.login } };
      state.comments.push(comment);
      return send(201, comment);
    }
    const id = req.method === "PATCH" && /^\/repos\/o\/r\/issues\/comments\/(\d+)$/.exec(url.pathname)?.[1];
    const found = id && state.comments.find(c => c.id === Number(id));
    if (found) { found.body = body.body; return send(200, found); }
    send(404, { message: "Not Found" });
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  state.url = `http://127.0.0.1:${server.address().port}`;
  state.close = () => { server.closeAllConnections(); server.close(); };
  return state;
}

/** Runs `work` with a fake GitHub and a client for it that does not really wait between tries. */
async function withGitHub(work) {
  const github = await fakeGitHub(), waits = [];
  try {
    const client = createClient({ apiUrl: github.url, graphqlUrl: `${github.url}/graphql`, repo: "o/r", token: TOKEN, sleep: async ms => { waits.push(ms); } });
    await work(github, client, waits);
  } finally { github.close(); }
}
const post = (client, body = () => `${marker}\nhello`) => commentOnPullRequest(client, { issue: 7, marker, body });
const writes = github => github.requests.filter(r => r.method !== "GET" && r.path !== "/graphql");

// ---------------------------------------------------------------- the sticky comment

test("the first run creates the comment and later runs update it in place", () => withGitHub(async (github, client) => {
  assert.equal(await post(client), "created");
  assert.equal(await post(client, () => `${marker}\nagain`), "updated");
  assert.deepEqual(github.comments.map(c => c.body), [`${marker}\nagain`]);
  assert.equal(github.requests.at(-1).headers["x-github-api-version"], "2022-11-28");
}));

test("nothing is written when there is nothing to say and no comment yet", () => withGitHub(async (github, client) => {
  assert.equal(await post(client, existing => (existing ? "resolved" : null)), "none");
  assert.deepEqual(writes(github), []);
  github.comments.push({ id: 1, body: `${marker}\nfailed`, user: { login: BOT } });
  assert.equal(await post(client, existing => (existing ? `${marker}\nresolved` : null)), "updated");
  assert.equal(github.comments[0].body, `${marker}\nresolved`);
}));

test("a marker planted by someone else, or quoted by the bot, is not taken over", () => withGitHub(async (github, client) => {
  github.comments.push({ id: 1, body: `${marker}\nplanted`, user: { login: "mallory" } },
    { id: 2, body: `> quoting mallory: ${marker}`, user: { login: BOT } },
    { id: 3, body: `${markerFor({ workflow: "Keyboard diff", job: "other" })}\nother job`, user: { login: BOT } },
    { id: 4, body: null, user: null });
  assert.equal(await post(client), "created");
  assert.equal(github.comments[0].body, `${marker}\nplanted`);
  assert.equal(github.comments.length, 5);
}));

test("a custom token's own comment is the one updated, not the Actions bot's", () => withGitHub(async (github, client) => {
  github.login = "my-app[bot]";
  github.comments.push({ id: 1, body: `${marker}\nbot`, user: { login: BOT } }, { id: 2, body: `${marker}\napp`, user: { login: "my-app[bot]" } });
  assert.equal(await post(client), "updated");
  assert.deepEqual(github.comments.map(c => c.body), [`${marker}\nbot`, `${marker}\nhello`]);
}));

test("the comment is found on a later page", () => withGitHub(async (github, client) => {
  for (let i = 1; i <= 230; i++) github.comments.push({ id: i, body: `note ${i}`, user: { login: "someone" } });
  github.comments.push({ id: 231, body: `${marker}\nold`, user: { login: BOT } });
  assert.equal(await post(client), "updated");
  assert.deepEqual(github.requests.filter(r => r.method === "GET").map(r => r.page), [null, "2", "3"]);
  assert.equal(github.comments.length, 231);
}));

test("a next page on another host is not sent the token", () => withGitHub(async (github, client) => {
  github.fail.push({ method: "GET", times: 1, status: 200, headers: { link: '<http://example.invalid/x>; rel="next"' }, message: "x" });
  await assert.rejects(post(client), /another host/);
}));

test("markers differ by workflow, job and id, and no name can end the comment early", () => {
  const all = [["a", "b"], ["a", "c"], ["b", "b"], ["a", "b", "phone"]].map(([workflow, job, id]) => markerFor({ workflow, job, id }));
  assert.equal(new Set(all).size, 4);
  assert.equal(markerFor({ workflow: "a --> <b>", job: "j" }).indexOf("-->"), markerFor({ workflow: "a --> <b>", job: "j" }).length - 3);
});

// ---------------------------------------------------------------- failures

test("a 5xx is retried, honouring Retry-After", () => withGitHub(async (github, client, waits) => {
  github.fail.push({ method: "GET", times: 1, status: 502, headers: { "retry-after": "3" } }, { method: "GET", times: 1, status: 503 });
  assert.equal(await post(client), "created");
  assert.equal(waits[0], 3000);
  assert.equal(waits.length, 2);
}));

test("a secondary rate limit is waited out, but not an hour's wait", () => withGitHub(async (github, client, waits) => {
  github.fail.push({ method: "POST", times: 1, status: 403, message: "You have exceeded a secondary rate limit.", headers: { "retry-after": "5" } });
  github.requests.length = 0;
  assert.equal(await post(client), "created");
  assert.ok(waits.includes(5000));
  assert.equal(github.comments.length, 1);
  github.fail.push({ method: "PATCH", times: 1, status: 429, headers: { "retry-after": "3600" } });
  await assert.rejects(post(client), { status: 429 });
  assert.equal(waits.length, 1);
}));

test("a failed create that did create the comment is not repeated", () => withGitHub(async (github, client) => {
  github.fail.push({ method: "POST", times: 1, status: 502, apply: true });
  assert.equal(await post(client), "updated");
  assert.equal(github.comments.length, 1);
  github.comments.length = 0;
  github.fail.push({ method: "POST", times: 1, status: 502 });
  assert.equal(await post(client), "created");
  assert.equal(github.comments.length, 1);
}));

test("an API that stays down gives up after two retries", () => withGitHub(async (github, client) => {
  github.fail.push({ method: "GET", times: 99, status: 500 });
  await assert.rejects(post(client), { status: 500 });
  assert.equal(github.requests.filter(r => r.method === "GET").length, 3);
}));

test("a read-only token fails once, with its status, and the error does not carry the token", () => withGitHub(async (github, client, waits) => {
  github.readOnly = true;
  const error = await post(client).then(() => assert.fail("should not post"), e => e);
  assert.equal(error.status, 403);
  assert.ok(!`${error.message}\n${error.stack}`.includes(TOKEN));
  assert.deepEqual([writes(github).length, waits.length], [1, 0]);
}));

test("a token that cannot be a header is refused without being quoted", () => {
  assert.throws(() => createClient({ apiUrl: "http://x", graphqlUrl: "http://x", repo: "o/r", token: "ab\ncd" }), e => !e.message.includes("cd"));
});

test("the token leaves the environment, under every name", () => {
  const env = { INPUT_GITHUB_TOKEN: ` ${TOKEN} `, GH_TOKEN: TOKEN, AUTH: `Bearer ${TOKEN}`, PATH: "/bin" };
  assert.equal(takeToken(env), TOKEN);
  assert.deepEqual(env, { PATH: "/bin" });
  const none = { INPUT_GITHUB_TOKEN: "", PATH: "/bin" };
  assert.equal(takeToken(none), "");
  assert.deepEqual(none, { PATH: "/bin" });
});

test("the action hands the token over on standard input, leaving it in no process's start-up environment", async () => {
  const given = { TABSTOP_TOKEN_STDIN: "1", PATH: "/bin" };
  assert.equal(takeToken(given, () => `${TOKEN}\n`), TOKEN);
  assert.deepEqual(given, { PATH: "/bin" });

  // The last command of the action's step, with a stand-in for node that shows what it was given.
  const step = (await readFile(join(cwd, "action.yml"), "utf8")).split("\n").map(l => l.trim()).find(l => l.startsWith("exec env"));
  const dir = await mkdtemp(join(tmpdir(), "tabstop-"));
  try {
    await writeFile(join(dir, "node"), '#!/bin/sh\necho "stdin=$(cat)"\n[ -r /proc/$$/environ ] && tr "\\0" "\\n" < /proc/$$/environ || env\necho "parent=$PPID"\n');
    await chmod(join(dir, "node"), 0o755);
    const out = await new Promise((done, fail) => execFile("bash", ["-c", `echo "shell=$PPID"; ${step}`], { env: { PATH: `${dir}:${process.env.PATH}`, ACTION_PATH: cwd, INPUT_GITHUB_TOKEN: TOKEN } }, (e, stdout) => (e ? fail(e) : done(stdout))));
    assert.ok(out.includes(`stdin=${TOKEN}\n`), out);
    assert.equal(out.split(TOKEN).length, 2, "the token is nowhere in the environment");
    assert.equal(/shell=(\d+)/.exec(out)[1], /parent=(\d+)/.exec(out)[1], "no shell is left in between");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("after reading the token from standard input, the action can still run git and other child processes", async () => {
  // Closing descriptor 0 left it free for the next pipe, and Node aborts when it closes a pipe on 0, 1 or 2.
  const script = `import { takeToken } from ${JSON.stringify(pathToFileURL(join(cwd, "scripts/comment.mjs")).href)};
import { execFileSync } from "node:child_process";
const token = takeToken(process.env);
execFileSync("git", ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
console.log(token === ${JSON.stringify(TOKEN)} ? "ok" : "wrong token");`;
  const out = await new Promise((done, fail) => {
    const child = execFile(process.execPath, ["--input-type=module", "-e", script], { env: { PATH: process.env.PATH, TABSTOP_TOKEN_STDIN: "1" } }, (e, stdout, stderr) => (e ? fail(new Error(`${e.message}\n${stderr}`)) : done(stdout)));
    child.stdin.end(`${TOKEN}\n`);
  });
  assert.equal(out.trim(), "ok");
});

// ---------------------------------------------------------------- what the comment says

const stop = (name, extra = {}) => ({ tag: "a", role: "link", name, selector: `#${name}`, tabindex: null, focusVisible: true, ...extra });
const report = stops => ({ target: "page", walkEnd: "complete", issues: [], notes: [], tabOrder: stops.map((s, i) => ({ index: i + 1, ...(typeof s === "string" ? stop(s) : s) })) });
const result = (page, before, after, reasons) => ({ page, diff: diffKeyboard(report(before), report(after)), reasons });
const failing = result("index.html", ["Home", "Docs"], ["Home"], ["lost"]);
const passing = result("about.html", ["Home"], ["Home"], []);
const body = (results, extra = {}) => buildComment({ marker, results, failOn: ["lost"], runUrl: "https://github.com/o/r/actions/runs/1", ...extra });

/** What GitHub would read as markdown text: the comment without its code spans and our own links. */
const prose = markdown => markdown.replace(/(`+)(?:(?!\1).)+?\1(?!`)/g, "").replace(/\]\(https:[^)]*\)/g, "]");

test("the comment leads with the outcome, shows what was lost and folds the rest away", () => {
  const text = body([passing, failing]);
  assert.ok(text.startsWith(`${marker}\n## ❌ Keyboard check failed: lost (1 of 2 pages)\n`));
  assert.ok(text.indexOf("index.html") < text.indexOf("about.html"), "failing pages come first");
  assert.match(text, /- Lost: Tab no longer reaches `#Docs` \(Docs\)/);
  assert.match(text, /<details><summary>Full comparison<\/summary>\n\n## /);
  assert.match(text, /\[Run log and job summary\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/1\)/);
  assert.equal(text.match(/\[tabstop\]\(https:\/\/github\.com\/akshayjpatil\/tabstop\)/g).length, 1);
});

test("a passing run says so, and says resolved when it updates a failing comment", () => {
  assert.match(body([passing]), /## ✅ Keyboard check passed: no regressions found/);
  assert.match(body([passing], { resolved: true }), /## ✅ Resolved: the keyboard check passes now/);
  assert.match(body([result("a.html", ["A"], ["A", "B"], [])]), /passed \(not counted: added\)/);
  assert.match(body([result("a.html", ["A"], ["A", "B"], [])], { resolved: true }), /passes now \(not counted: added\)/);
  assert.match(body([{ ...passing, diff: { ...passing.diff, renamed: [{ selector: "#a", from: "A", to: "B" }], restated: [1, 2].map(index => ({ index, name: "A", selector: "#a", from: "button", to: "link" })) } }]), /1 renamed, 2 changed role or state/);
  assert.match(body([{ page: "new.html", note: "new in this change, nothing to compare" }]), /nothing to compare/);
  assert.match(body([passing], { error: "boom @team" }), /❌ Keyboard check could not finish[\s\S]*`boom @team`/);
});

test("page text cannot mention, reference an issue, link or forge the marker", () => {
  const evil = `@octocat @org/team fixes #12 o/r#3 GH-4 https://github.com/o/r/issues/5 www.evil.test _www.evil.test <!-- x --> \\@a \`@b\` ${marker}`;
  const text = body([result("index.html", ["Home", { ...stop(evil), selector: "#e" }], ["Home"], ["lost"])], { error: undefined });
  const read = prose(text.slice(marker.length));
  assert.doesNotMatch(read, /@(?!\u200B)/);
  assert.doesNotMatch(read, /#\d/);
  assert.doesNotMatch(read, /GH-\d|:\/\/|www\./);
  assert.doesNotMatch(read.replace(/\\</g, ""), /<!--/);
  assert.match(text, /@\u200Boctocat/);
});

test("neutralising leaves code spans as they are", () => {
  assert.equal(neutralize("@a `#1 @b` #2 ``x ` @c`` \\` @d"), "@\u200Ba `#1 @b` #\u200B2 ``x ` @c`` \\` @\u200Bd");
});

test("a comment too long for GitHub is cut at line ends and points to the job summary", () => {
  const many = Array.from({ length: 900 }, (_, i) => `link-${i}-${"x".repeat(60)}`);
  const results = Array.from({ length: 120 }, (_, i) => result(`page-${i}.html`, many.slice(0, i ? 30 : 900), [], ["lost"]));
  for (const set of [results, results.slice(0, 1)]) {
    const text = body(set);
    assert.ok(text.length <= 65_536, String(text.length));
    assert.match(text, /job summary/);
    assert.equal(text.match(/<details>/g)?.length, text.match(/<\/details>/g)?.length);
    assert.equal(prose(text).includes("`"), false, "no code span is left open");
    assert.match(text, /\[Run log and job summary\]/);
  }
});

// ---------------------------------------------------------------- the action

let scratch, unavailable = "";
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "tabstop-comment-"));
  await auditUrlBrowser(pathToFileURL(join(cwd, "examples/menu/before.html")).href, {}).catch(e => { unavailable = skipReason(e); });
});
afterAll(() => rm(scratch, { recursive: true, force: true }));
const browserTest = (name, fn) => test(name, async t => (unavailable ? t.skip(unavailable) : fn(t)));

async function action(github, env = {}, event = { pull_request: { number: 7, head: { sha: "0123456789abcdef", repo: { full_name: "o/r" } }, base: { repo: { full_name: "o/r" } } } }) {
  await writeFile(join(scratch, "event.json"), JSON.stringify(event));
  await writeFile(join(scratch, "output"), "");
  await writeFile(join(scratch, "github-env"), "");
  return new Promise(done => execFile(process.execPath, ["scripts/action.mjs"], { cwd, timeout: 90_000, env: { ...process.env,
    GITHUB_WORKSPACE: cwd, GITHUB_EVENT_PATH: join(scratch, "event.json"), GITHUB_OUTPUT: join(scratch, "output"), GITHUB_STEP_SUMMARY: join(scratch, "summary"),
    GITHUB_ENV: join(scratch, "github-env"), GITHUB_API_URL: github.url, GITHUB_GRAPHQL_URL: `${github.url}/graphql`, GITHUB_REPOSITORY: "o/r",
    GITHUB_SERVER_URL: "https://github.com", GITHUB_RUN_ID: "5", GITHUB_RUN_ATTEMPT: "1", GITHUB_WORKFLOW: "Keyboard diff", GITHUB_JOB: "keyboard",
    INPUT_PAGES: "", INPUT_ROOT: "", INPUT_BASE: "", INPUT_FAIL_ON: "", INPUT_CLICK: "", INPUT_WAIT_FOR: "", INPUT_VIEWPORT: "", INPUT_COMMENT_ID: "",
    INPUT_BEFORE: "examples/menu/before.html", INPUT_AFTER: "examples/menu/after.html", INPUT_COMMENT: "true", INPUT_GITHUB_TOKEN: TOKEN, GH_TOKEN: TOKEN, ...env } },
  (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr })));
}

browserTest("the action comments on the pull request, and the browser never sees the token", async () => {
  const github = await fakeGitHub();
  try {
    // Stands in for Chromium: records what it was started with, then becomes it.
    const wrapper = join(scratch, "chromium"), dump = join(scratch, "child-env");
    await writeFile(wrapper, `#!/bin/sh\nenv >> "${dump}"\nexec "${process.env.TABSTOP_CHROMIUM_PATH}" "$@"\n`);
    await chmod(wrapper, 0o755);
    const spy = process.env.TABSTOP_CHROMIUM_PATH ? { TABSTOP_CHROMIUM_PATH: wrapper } : {};
    const failed = await action(github, spy);
    assert.equal(failed.status, 1, failed.stderr + failed.stdout);
    assert.equal(github.comments.length, 1);
    assert.match(github.comments[0].body, /❌ Keyboard check failed/);
    assert.match(github.comments[0].body, /actions\/runs\/5\/attempts\/1/);
    assert.match(github.comments[0].body, /0123456/);
    assert.ok(!(failed.stdout + failed.stderr).includes(TOKEN));
    if (spy.TABSTOP_CHROMIUM_PATH) {
      const seen = await readFile(dump, "utf8");
      assert.match(seen, /GITHUB_RUN_ID=5/);
      assert.ok(!seen.includes(TOKEN));
    }

    // The fix: on-failure updates the comment it left, and creates none where there is none.
    const same = { INPUT_AFTER: "examples/menu/before.html", INPUT_COMMENT: "on-failure" };
    const fixed = await action(github, same);
    assert.equal(fixed.status, 0, fixed.stderr + fixed.stdout);
    assert.equal(github.comments.length, 1);
    assert.match(github.comments[0].body, /Resolved/);
    github.comments.length = 0;
    await action(github, same);
    assert.equal(github.comments.length, 0);

    // A second use in the same job gets a comment of its own.
    await action(github, { INPUT_AFTER: "examples/menu/before.html" });
    const used = (await readFile(join(scratch, "github-env"), "utf8")).trim().split("=").slice(1).join("=");
    await action(github, { INPUT_AFTER: "examples/menu/before.html", TABSTOP_COMMENT_KEYS: used });
    assert.equal(github.comments.length, 2);

    // Commenting that fails is a warning, and the result is the same as without it.
    github.readOnly = true;
    github.comments.length = 0;
    const fork = { pull_request: { number: 7, head: { repo: { full_name: "x/r" } }, base: { repo: { full_name: "o/r" } } } };
    const refused = await action(github, {}, fork);
    assert.equal(refused.status, 1);
    assert.match(refused.stdout, /::warning title=tabstop comment::.*fork/);
    const output = await readFile(join(scratch, "output"), "utf8");
    await action(github, { INPUT_COMMENT: "false" });
    assert.equal(await readFile(join(scratch, "output"), "utf8"), output, "failed is the same with and without commenting");
    const push = await action(github, { INPUT_AFTER: "examples/menu/before.html" }, {});
    assert.equal(push.status, 0);
    assert.match(push.stdout, /::warning title=tabstop comment::.*no pull request/);

    // Off by default: no request at all.
    const before = github.requests.length;
    await action(github, { INPUT_COMMENT: "", INPUT_GITHUB_TOKEN: "" });
    assert.equal(github.requests.length, before);
  } finally { github.close(); }
});
