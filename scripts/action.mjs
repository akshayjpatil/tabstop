#!/usr/bin/env node
// The GitHub Action (action.yml). Compares pages of this change with the same pages in the base commit,
// or two explicit files or URLs. Inputs arrive as INPUT_* variables, never through a shell.
import { execFileSync } from "node:child_process";
import { appendFileSync, createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { compareTargets } from "../dist/compare.js";
import { checkDevice, pageSetup as setupOf, parseViewport } from "../dist/setup.js";
import { DEFAULT_FAIL_ON, diffFailures, FAIL_KINDS, toDiffMarkdown } from "../dist/diff.js";
import { buildComment, commentOnPullRequest, createClient, markerFor, takeToken } from "./comment.mjs";

// First thing, before any browser or git is started.
const token = takeToken(process.env);

const input = name => (process.env[`INPUT_${name}`] ?? "").trim();
const workspace = resolve(process.env.GITHUB_WORKSPACE || ".");
const TYPES = { ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2" };

const inside = (root, path) => { const r = relative(root, path); return r !== ".." && !r.startsWith(`..${sep}`) && resolve(root, r) === path; };

/** Serves a checkout, so that root-relative stylesheets and scripts load as they would on the site. */
async function serve(root) {
  const real = realpathSync(root);
  const server = http.createServer((req, res) => {
    let file;
    try {
      file = join(real, decodeURIComponent(new URL(req.url, "http://x").pathname));
      if (statSync(file).isDirectory()) file = join(file, "index.html");
      file = realpathSync(file);
      // A symlink in a change must not expose files of the runner, and the page under review
      // must not read dotfiles: actions/checkout keeps the job's token in .git/config.
      if (!inside(real, file) || relative(real, file).split(sep).some(p => p.startsWith(".")) || !statSync(file).isFile()) throw new Error("not served");
    } catch { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream" });
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  return {
    url: page => `http://127.0.0.1:${server.address().port}/${relative(root, page).split(sep).map(encodeURIComponent).join("/")}`,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

function failOn() {
  const value = input("FAIL_ON");
  if (!value) return DEFAULT_FAIL_ON;
  if (value === "none") return [];
  const kinds = value.split(",").map(s => s.trim()).filter(Boolean);
  const unknown = kinds.find(k => !FAIL_KINDS.includes(k));
  if (unknown !== undefined || !kinds.length) throw new Error(`fail-on takes ${FAIL_KINDS.join(", ")} or none, not "${unknown ?? value}".`);
  return kinds;
}

const lines = name => input(name).split("\n").map(s => s.trim()).filter(Boolean);
/** The state to bring both versions of every page into before comparing them. */
function pageSetup() {
  const viewport = input("VIEWPORT"), press = input("PRESS_KEYS").toLowerCase();
  if (!["", "false", "true"].includes(press)) throw new Error(`press-keys takes true or false, not "${press}".`);
  return setupOf({ device: input("DEVICE"), viewport: viewport ? parseViewport(viewport, "viewport") : undefined, waitFor: input("WAIT_FOR"), click: lines("CLICK"), pressKeys: press === "true" }) ?? {};
}

const git = (...args) => execFileSync("git", ["-C", workspace, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
const attempt = work => { try { return work(); } catch { return undefined; } };
const isShallow = () => git("rev-parse", "--is-shallow-repository") === "true";
const commitOf = name => attempt(() => git("rev-parse", "--verify", "--quiet", `${name}^{commit}`));

/** The SHA of a commit, branch or tag, fetched if this checkout does not have it. A fetched branch has no local name, only a SHA. */
function resolveCommit(name) {
  if (!/^[\w./~^-]+$/.test(name) || name.startsWith("-")) throw new Error(`Not a commit: ${name}`);
  const known = commitOf(name);
  if (known) return known;
  // Limiting the depth in a full checkout would make it shallow for the rest of the job.
  git("fetch", "--no-tags", ...(isShallow() ? ["--depth=1"] : []), "origin", name);
  return git("rev-parse", "--verify", "FETCH_HEAD^{commit}");
}

/** Where the checked-out head of a pull request left its base branch. Undefined when the history needed cannot be had. */
function mergeBase(pr) {
  // base.sha can be older than what the branch has since merged in, so prefer the branch as it is now.
  const tip = pr.base?.ref && attempt(() => {
    git("fetch", "--no-tags", ...(isShallow() ? ["--unshallow"] : []), "origin", `refs/heads/${pr.base.ref}`, git("rev-parse", "HEAD"));
    return git("rev-parse", "--verify", "FETCH_HEAD^{commit}");
  });
  for (const base of [tip, pr.base?.sha]) {
    const found = base && attempt(() => git("merge-base", base, "HEAD"));
    if (found) return found;
  }
}

async function baseCommit() {
  if (input("BASE")) return input("BASE");
  const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8")) : {};
  const pr = event.pull_request;
  if (pr) {
    // The checkout is usually the merge of the pull request into a base that may be newer than
    // base.sha. Read the parents from the commit itself: a shallow clone hides them from rev-parse.
    const parents = [...git("cat-file", "-p", "HEAD").split("\n\n")[0].matchAll(/^parent (\w+)$/gm)].map(m => m[1]);
    if (parents.length === 2 && parents[1] === pr.head?.sha) return parents[0];
    // Otherwise it is the pull request's own head. What the base branch gained since is not this change's doing.
    const fork = mergeBase(pr);
    if (fork) return fork;
    if (pr.base?.sha) console.log("::warning title=tabstop::No merge base was found, so pages are compared with the base branch itself. Changes made there since may be listed as if this pull request undid them. Check out with fetch-depth: 0 to avoid this.");
  }
  const sha = pr?.base?.sha ?? (/^0+$/.test(event.before ?? "") ? undefined : event.before);
  if (!sha) throw new Error("No base commit to compare with. Run on pull_request or push, or set the base input.");
  return sha;
}

const failed = new Set();
/** What the pull request comment reports, when one was asked for. */
const results = [];
let commentMode = "false", checked = [];
function publish(markdown) {
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}
async function compare(before, after, label, kinds) {
  const diff = await compareTargets(before, after, pageSetup());
  // The local server's address means nothing to a reader.
  if (label) { diff.before.target = `${label} (base)`; diff.after.target = `${label} (this change)`; }
  publish(toDiffMarkdown(diff, { label, failOn: kinds }));
  const reasons = diffFailures(diff, kinds);
  results.push({ page: label, diff, reasons });
  reasons.forEach(r => failed.add(r));
  if (reasons.length) console.log(`::error title=Keyboard regression::${label || "page"}: ${reasons.join(", ")}`.replace(/[\r\n]+/g, " "));
}

async function comparePages(pages, kinds) {
  const base = await baseCommit();
  const root = resolve(workspace, input("ROOT") || ".");
  if (!inside(workspace, root)) throw new Error("root must be inside the repository.");
  for (const page of pages) {
    if (!inside(root, resolve(workspace, page))) throw new Error(`${page} is outside the site root.`);
  }
  const sha = resolveCommit(base);

  const scratch = await mkdtemp(join(tmpdir(), "tabstop-base-")), old = join(scratch, "tree");
  const servers = [];
  try {
    git("worktree", "add", "--detach", old, sha);
    const oldRoot = join(old, relative(workspace, root));
    let before, after;
    for (const page of pages) {
      const file = resolve(workspace, page), oldFile = join(old, relative(workspace, file));
      if (!existsSync(file)) {
        if (!existsSync(oldFile)) throw new Error(`Page not found in this change or its base: ${page}`);
        publish(`## ${page}: removed in this change, nothing to compare\n`);
        results.push({ page, note: "removed in this change, nothing to compare" });
        continue;
      }
      if (!existsSync(oldFile)) {
        publish(`## ${page}: new in this change, nothing to compare\n`);
        results.push({ page, note: "new in this change, nothing to compare" });
        continue;
      }
      if (!before) { servers.push(before = await serve(oldRoot)); servers.push(after = await serve(root)); }
      await compare(before.url(oldFile), after.url(file), page, kinds);
    }
  } finally {
    servers.forEach(s => s.close());
    try { git("worktree", "remove", "--force", old); } catch { /* never added */ }
    await rm(scratch, { recursive: true, force: true });
  }
}

const warn = message => console.log(`::warning title=tabstop comment::${message.replace(/%/g, "%25").replace(/[\r\n]+/g, " ")}`);

/** The marker of this use of the action. A second use in one job gets its own, so it cannot overwrite the first's. */
function commentMarker() {
  const use = { workflow: process.env.GITHUB_WORKFLOW, job: process.env.GITHUB_JOB, id: input("COMMENT_ID") };
  const key = markerFor(use).split(" ")[2];
  const used = (process.env.TABSTOP_COMMENT_KEYS ?? "").split(",").filter(Boolean);
  const earlier = used.filter(k => k === key).length;
  // GITHUB_ENV is how a step tells the later steps of its job.
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `TABSTOP_COMMENT_KEYS=${[...used, key].join(",")}\n`);
  return markerFor(earlier ? { ...use, id: `${use.id}~${earlier + 1}` } : use);
}

/** Says the result on the pull request. It never changes the result: whatever goes wrong here is a warning. */
async function comment(error) {
  if (commentMode === "false") return;
  let event = {};
  try {
    const marker = commentMarker();
    if (process.env.GITHUB_EVENT_PATH) event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"));
    const pr = event.pull_request;
    if (!pr?.number) return warn("Not commented: this run has no pull request. The result is in the job summary.");
    if (!token) return warn("Not commented: github-token is empty.");
    const env = process.env, quiet = commentMode === "on-failure" && !failed.size && error === undefined;
    const client = createClient({ apiUrl: env.GITHUB_API_URL || "https://api.github.com",
      graphqlUrl: env.GITHUB_GRAPHQL_URL || "https://api.github.com/graphql", repo: env.GITHUB_REPOSITORY, token });
    const runUrl = env.GITHUB_RUN_ID && `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` +
      (env.GITHUB_RUN_ATTEMPT ? `/attempts/${env.GITHUB_RUN_ATTEMPT}` : "");
    const done = await commentOnPullRequest(client, { issue: pr.number, marker, body: existing => (quiet && !existing ? null
      : buildComment({ marker, results, failOn: checked, runUrl, sha: pr.head?.sha, error, resolved: quiet })) });
    if (done !== "none") console.log(`Pull request comment ${done}.`);
  } catch (e) {
    const pr = event.pull_request;
    const readOnly = pr && (pr.head?.repo?.full_name !== pr.base?.repo?.full_name || pr.user?.login === "dependabot[bot]");
    const cause = e.status !== 403 && e.status !== 404 ? "" : readOnly
      ? " Pull requests from forks and from Dependabot get a read-only token; for those, GitHub documents posting from a separate workflow_run workflow."
      : " Give the job `permissions: pull-requests: write`.";
    warn(`Not commented. ${e.message}.${cause} The result is in the job summary.`);
  }
}

async function main() {
  const mode = input("COMMENT").toLowerCase() || "false";
  if (!["false", "true", "on-failure"].includes(mode)) throw new Error(`comment takes false, true or on-failure, not "${mode}".`);
  commentMode = mode;
  const kinds = checked = failOn();
  await checkDevice(pageSetup().device); // fail on a bad value before any work is done
  const pages = lines("PAGES");
  const before = input("BEFORE"), after = input("AFTER");
  if (pages.length ? before || after : !(before && after)) throw new Error("Give either pages, or both before and after.");
  if (pages.length) await comparePages(pages, kinds);
  else {
    const path = t => (/^[a-z][a-z\d+.-]+:\/\//i.test(t) ? t : resolve(workspace, t));
    await compare(path(before), path(after), "", kinds);
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `failed=${FAIL_KINDS.filter(k => failed.has(k)).join(",")}\n`);
  process.exitCode = !failed.size ? 0 : [...failed].some(k => k !== "incomplete") ? 1 : 2;
}
let failure;
main().catch(e => { failure = String(e.message); console.log(`::error title=tabstop::${failure.replace(/[\r\n]+/g, " ")}`); console.error(`tabstop: ${e.message}`); process.exitCode = 2; })
  .then(() => comment(failure));
