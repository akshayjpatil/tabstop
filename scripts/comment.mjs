// The pull request comment of the GitHub Action: what it says, which comment is ours, and the few
// REST calls it takes. Page text is untrusted, and a comment can notify people and link issues.
import { closeSync, openSync, readFileSync } from "node:fs";
import { diffFailures, FAIL_KINDS, toDiffMarkdown } from "../dist/diff.js";
import { code, inline } from "../dist/report.js";

/** GitHub refuses a comment over 65,536 characters. */
const LIMIT = 65_000;
const FOOTER = "_Automated keyboard comparison by [tabstop](https://github.com/akshayjpatil/tabstop). It does not replace testing with a keyboard and a screen reader._";
const MAX_PAGES_LISTED = 50, MAX_EXAMPLES = 5;

/** Reads standard input and closes it: an old bash gives it as a deleted file, which could be opened again through /proc.
 *  /dev/null then takes descriptor 0, since the lowest free one goes to the next file opened: left free, it went to the
 *  next child process's pipe, and Node aborts when it closes a pipe on 0, 1 or 2. */
function readOnce() {
  try { return readFileSync(0, "utf8"); } finally { closeSync(0); openSync("/dev/null", "r"); }
}

/** Takes the token out of the environment, so that no browser or other child process inherits it. A job
 *  that also exports it under another name has that removed too. */
export function takeToken(env, stdin = readOnce) {
  // The action passes it on standard input: what a process is started with stays readable in /proc for as long as it runs.
  const token = ((env.TABSTOP_TOKEN_STDIN ? stdin() : env.INPUT_GITHUB_TOKEN) ?? "").trim();
  delete env.TABSTOP_TOKEN_STDIN;
  delete env.INPUT_GITHUB_TOKEN;
  if (token) for (const [name, value] of Object.entries(env)) if (value.includes(token)) delete env[name];
  return token;
}

/** The hidden first line that says which comment belongs to this use of the action. Encoded, so no name can end it early. */
export const markerFor = ({ workflow = "", job = "", id = "" }) =>
  `<!-- tabstop-keyboard-diff ${[workflow, job, id].map(encodeURIComponent).join("/")} -->`;

// ---------------------------------------------------------------- the text

const defuse = text => text
  .replace(/@/g, "@\u200B") // users and teams
  .replace(/#(?=\d)|(?<=[A-Za-z]-)(?=\d)/g, "$&\u200B") // #12, owner/repo#12, GH-12 and custom references
  .replace(/:\/\//g, ":\u200B//").replace(/www(?=\.)/gi, "$&\u200B"); // bare links, which also back-reference issues

/** A zero-width space keeps GitHub from acting on text that looks like a mention or reference. Code spans
 *  are left alone, since GitHub does nothing inside them and their selectors are there to be copied. */
export function neutralize(markdown) {
  return markdown.split("\n").map(line => {
    let out = "", text = "";
    // An escaped character, a run of backticks, or anything else.
    const tokens = /\\[\s\S]|`+|[^\\`]+|\\/g;
    for (let token; (token = tokens.exec(line));) {
      if (token[0][0] === "`") {
        const closing = new RegExp(`(?<!\`)${token[0]}(?!\`)`, "g");
        closing.lastIndex = tokens.lastIndex;
        if (closing.exec(line)) {
          out += defuse(text) + line.slice(token.index, closing.lastIndex);
          text = "";
          tokens.lastIndex = closing.lastIndex;
          continue;
        }
      }
      text += token[0];
    }
    return out + defuse(text);
  }).join("\n");
}

const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const where = s => code(clip(s.selector, 120));
const named = s => (s.name ? ` (${inline(clip(s.name, 80))})` : "");
/** For each kind of failure: what it is called in the page list, and a line per case. */
const KINDS = {
  trapped: ["keyboard trap", d => d.trapped.map(i => `Keyboard trap at ${where(i)}`)],
  lost: ["lost", d => d.lost.map(s => `Lost: Tab no longer reaches ${where(s)}${named(s)}`)],
  unreachable: ["mouse only", d => d.unreachable.map(i => `Mouse only: Tab cannot reach ${where(i)}${named(i)}`)],
  inoperable: ["dead to Enter and Space", d => d.inoperable.map(i => `${i.verified ? "Enter and Space do nothing on" : "No handler for Enter or Space was found on"} ${where(i)}${named(i)}`)],
  focus: ["without visible focus", d => d.focusLost.map(s => `No visible focus on ${where(s)}${named(s)}`)],
  reordered: ["reordered", d => d.moved.map(m => `Moved from stop ${m.from} to ${m.to}: ${where(m)}${named(m)}`)],
  added: ["added", d => d.added.map(s => `Added: ${where(s)}${named(s)}`)],
};
const present = diff => diffFailures(diff, FAIL_KINDS);
const counts = diff => [...Object.entries(KINDS).map(([kind, [label, cases]]) => present(diff).includes(kind) && `${cases(diff).length} ${label}`),
  ...Object.entries({ renamed: diff.renamed, "changed role or state": diff.restated }).map(([label, found]) => found?.length && `${found.length} ${label}`),
  !diff.complete && "incomplete comparison"].filter(Boolean).join(", ");
const title = r => (r.page ? code(clip(r.page, 120)) : "Page");

function headline(results, failOn, { error, resolved }) {
  if (error !== undefined) return "❌ Keyboard check could not finish";
  const failed = results.filter(r => r.reasons?.length);
  if (failed.length) {
    const kinds = FAIL_KINDS.filter(k => failed.some(r => r.reasons.includes(k)));
    return `❌ Keyboard check failed: ${kinds.join(", ")}${results.length > 1 ? ` (${failed.length} of ${results.length} pages)` : ""}`;
  }
  const compared = results.filter(r => r.diff);
  if (!compared.length && !resolved) return "✅ Keyboard check passed: nothing to compare";
  const uncounted = FAIL_KINDS.filter(k => !failOn.includes(k) && compared.some(r => present(r.diff).includes(k)));
  const not = uncounted.length ? ` (not counted: ${uncounted.join(", ")})` : "";
  return resolved ? `✅ Resolved: the keyboard check passes now${not}` : `✅ Keyboard check passed${not || ": no regressions found"}`;
}

/** The first few cases of what failed: enough to start on without opening anything. */
function excerpt({ diff, reasons }) {
  const all = Object.keys(KINDS).filter(k => reasons.includes(k)).flatMap(k => KINDS[k][1](diff));
  const lines = all.slice(0, MAX_EXAMPLES).map(line => `- ${line}`);
  if (all.length > MAX_EXAMPLES) lines.push(`- and ${all.length - MAX_EXAMPLES} more`);
  if (reasons.includes("incomplete")) lines.push("- Only part of the page was compared; see the limits of the run below");
  return lines.join("\n");
}

const CUT = "_Cut to fit a comment. The job summary has all of it._";
const fold = text => `<details><summary>Full comparison</summary>\n\n${text}\n\n</details>`;

/** Every line of the report stands on its own, so a cut at a line end leaves no markup open. */
function folded(text, room) {
  if (fold(text).length <= room) return fold(text);
  const kept = [];
  let left = room - fold(`\n${CUT}`).length;
  for (const line of text.split("\n")) if ((left -= line.length + 1) >= 0) kept.push(line); else break;
  return kept.filter(Boolean).length > 3 ? fold(`${kept.join("\n")}\n\n${CUT}`) : CUT;
}

/** One comment for all pages: the outcome, a line per page, then each page, failing ones first. */
export function buildComment({ marker, results, failOn, runUrl, sha, error, resolved = false }) {
  const ordered = [...results].sort((a, b) => Number(!!b.reasons?.length) - Number(!!a.reasons?.length));
  const list = ordered.slice(0, MAX_PAGES_LISTED).map(r => `- ${r.reasons?.length ? "❌" : "✅"} ${title(r)}: ${r.diff ? counts(r.diff) || "no differences" : r.note}`);
  if (ordered.length > MAX_PAGES_LISTED) list.push(`- and ${ordered.length - MAX_PAGES_LISTED} more pages`);
  const head = neutralize([`## ${headline(results, failOn, { error, resolved })}`, "",
    ...(error !== undefined ? [code(clip(error, 1000)), ""] : []), ...list].join("\n"));
  const foot = [[...(runUrl ? [`[Run log and job summary](${runUrl})`] : []), ...(sha ? [`commit ${sha.slice(0, 7)}`] : [])].join(" · "), FOOTER].filter(Boolean).join("\n\n");

  // Room for the marker, head, foot and the closing note comes first, then the excerpts, then the details.
  let room = LIMIT - marker.length - head.length - foot.length - 200;
  const sections = [];
  let dropped = 0;
  for (const r of ordered.filter(r => r.diff)) {
    const top = neutralize([`### ${r.reasons.length ? "❌" : "✅"} ${title(r)}`, ...(r.reasons.length ? ["", excerpt(r)] : [])].join("\n"));
    if (top.length + CUT.length + 4 > room) { dropped++; continue; }
    room -= top.length + CUT.length + 4;
    sections.push({ top, r });
  }
  const body = sections.map(({ top, r }) => {
    const full = neutralize(toDiffMarkdown(r.diff, { label: r.page, failOn }).split("\n").filter(line => line !== FOOTER).join("\n").trim());
    room += CUT.length;
    const details = folded(full, room);
    room -= details.length;
    return `${top}\n\n${details}`;
  });
  if (dropped) body.push(`_${dropped} more page(s) not shown: see the job summary._`);
  return [`${marker}\n${head}`, ...body, foot].join("\n\n");
}

// ---------------------------------------------------------------- the API

const MAX_WAIT = 60_000, RETRIES = 2;

/** `fetch` against the REST API (GITHUB_API_URL, so GitHub Enterprise Server works), with timeouts and retries. */
export function createClient({ apiUrl, graphqlUrl, repo, token, fetch: send = fetch, sleep = ms => new Promise(done => setTimeout(done, ms)), timeout = 15_000 }) {
  // fetch quotes a header value it refuses in its error, which would print the token.
  if (!/^[\x21-\x7e]+$/.test(token)) throw new Error("github-token is empty or has characters a token cannot have.");

  async function request(method, url, body, repeatable = method !== "POST") {
    for (let attempt = 0; ; attempt++) {
      let response, data, error;
      try {
        response = await send(url, { method, signal: AbortSignal.timeout(timeout), body: body && JSON.stringify(body), headers: {
          accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "content-type": "application/json",
          "user-agent": "tabstop-action", "x-github-api-version": "2022-11-28",
        } });
        data = await response.json().catch(() => undefined);
        if (response.ok) return { data, headers: response.headers };
      } catch (e) {
        error = Object.assign(new Error(`GitHub API not reached: ${e.name === "TimeoutError" ? "timed out" : e.cause?.code ?? e.message}`), { ambiguous: true });
      }
      let wait = 1000 * 2 ** attempt, retry = repeatable;
      if (!error) {
        const { status, headers } = response, message = String(data?.message ?? "");
        const after = Number(headers.get("retry-after") ?? NaN), spent = headers.get("x-ratelimit-remaining") === "0";
        const limited = status === 429 || (status === 403 && (!Number.isNaN(after) || spent || /secondary rate limit|abuse/i.test(message)));
        error = Object.assign(new Error(`GitHub API answered ${status}${message ? `: ${clip(message, 200)}` : ""}`), { status, ambiguous: status >= 500 });
        // A rate-limited request was not carried out, so even a POST can be sent again.
        retry = limited || (status >= 500 && repeatable);
        if (!Number.isNaN(after)) wait = after * 1000;
        else if (limited) wait = spent ? Number(headers.get("x-ratelimit-reset")) * 1000 - Date.now() : MAX_WAIT;
      }
      if (!retry || attempt >= RETRIES || !(wait <= MAX_WAIT)) throw error;
      await sleep(Math.max(wait, 0));
    }
  }

  const root = `${apiUrl.replace(/\/$/, "")}/repos/${repo}/issues`;
  return {
    sleep,
    /** Who the token is. GET /user is refused to app tokens such as GITHUB_TOKEN; GraphQL answers them all. */
    async login() {
      const { data } = await request("POST", graphqlUrl, { query: "query { viewer { login } }" }, true);
      const login = data?.data?.viewer?.login;
      if (!login) throw new Error("GitHub did not say who the token belongs to.");
      return login;
    },
    async comments(issue) {
      const all = [];
      for (let url = `${root}/${issue}/comments?per_page=100`; url;) {
        const { data, headers } = await request("GET", url);
        if (Array.isArray(data)) all.push(...data);
        url = /<([^>]+)>;\s*rel="next"/.exec(headers.get("link") ?? "")?.[1];
        if (url && new URL(url).origin !== new URL(apiUrl).origin) throw new Error("The next page of comments is on another host.");
      }
      return all;
    },
    create: (issue, body) => request("POST", `${root}/${issue}/comments`, { body }),
    update: (id, body) => request("PATCH", `${root}/comments/${id}`, { body }),
  };
}

/** Creates or updates the one comment that starts with the marker and was written by this token, so that
 *  nobody else's comment is edited or counted as ours. `body` gets that comment, if any, and returns
 *  the new text, or null to leave things as they are. */
export async function commentOnPullRequest(client, { issue, marker, body }) {
  const login = (await client.login()).toLowerCase();
  // Only an app can have a "[bot]" login, so accepting the suffix lets no person in.
  const own = [login, `${login}[bot]`];
  for (let attempt = 0; ; attempt++) {
    const existing = (await client.comments(issue)).find(c => own.includes(c.user?.login?.toLowerCase()) && c.body?.startsWith(marker));
    const text = body(existing);
    if (text === null) return "none";
    if (existing) { await client.update(existing.id, text); return "updated"; }
    try { await client.create(issue, text); return "created"; }
    catch (e) {
      // The comment may exist although the answer was lost, so look again before posting again.
      if (!e.ambiguous || attempt >= RETRIES) throw e;
      await client.sleep(1000 * 2 ** attempt);
    }
  }
}
