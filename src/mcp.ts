import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Auth, AuthError, readAuthConfig, RETRY_S } from "./auth.js";
import { egressProxy } from "./net.js";
import { diffFailures, toDiffMarkdown } from "./diff.js";
import { VERSION } from "./engine.js";
import { BusyError, runInProcess, isolatedRunner, type RunJob } from "./jobs.js";
import { clientAddress, countAudits, countJobs, DEFAULT_MCP_STORIES, Limits, MAX_MCP_STORIES } from "./limits.js";
import { describeComponent, describeSetup, toMarkdown } from "./report.js";
import { STANDARDS, standardsToMarkdown, withStandard } from "./standards.js";
import { toStorybookMarkdown, type StorybookReport } from "./storybook.js";
import { pageSetup, parseViewport } from "./setup.js";
import type { AuditReport, PageSetup } from "./types.js";

const KEYBOARD_RULES = new Set(["keyboard-trap", "keyboard-unreachable", "focus-obscured", "modal-focus-escape", "focus-visible", "positive-tabindex", "keyboard-inoperable"]);
const httpUrl = z.url({ protocol: /^https?$/, error: "url must be an absolute http:// or https:// URL" });
const format = z.enum(["markdown", "json"]).default("markdown");
const mode = z.enum(["auto", "dom", "browser"]).default("auto")
  .describe("auto: use a real browser when one is available, else static DOM analysis. dom: never start a browser. browser: fail if no browser is available.");
const standard = z.enum(STANDARDS.map(s => s.id) as [string, ...string[]]).optional()
  .describe("Mark which findings a standard or mandate references. See list_standards. Not a compliance verdict.");
const html = z.string().describe("HTML source: a whole page or a component. Relative stylesheets and scripts are not loaded, so inline what matters.");
/** What to do before the page is checked. Same names in every tool. */
const setupShape = {
  viewport: z.string().optional().describe("Browser window size as WIDTHxHEIGHT, e.g. 390x844 for a narrow layout. Does not emulate a phone; use device for that. Default 1280x800, or the size of the device. Needs a browser."),
  device: z.string().min(1).max(80).optional().describe("Device to emulate, from Playwright's list, e.g. iPhone 15, Pixel 7 or iPad Mini: size, pixel ratio, touch, mobile layout and user agent. Rendered by Chromium, so it does not show how Safari behaves. Needs a browser."),
  wait_for: z.string().min(1).optional().describe("CSS selector of an element to wait for, when content loads late. Needs a browser."),
  click: z.array(z.string().min(1)).max(10).optional().describe("CSS selectors of elements to click first, in order, e.g. to open a menu or dialog and check what is in it. Each must match exactly one element. Needs a browser."),
  press_keys: z.boolean().optional().describe("Default false. After the normal check, really press Enter and Space on custom controls such as <div role=button>, and click them, to see whether the keys work. This activates the controls. The requests, form submissions and navigations they start are blocked, but set it only for test or staging pages, or with the user's consent. Takes longer. Needs a browser."),
};
type SetupArgs = { viewport?: string; device?: string; wait_for?: string; click?: string[]; press_keys?: boolean };
const toSetup = ({ viewport, device, wait_for, click, press_keys }: SetupArgs): PageSetup =>
  pageSetup({ device, viewport: viewport ? parseViewport(viewport, "viewport") : undefined, waitFor: wait_for, click, pressKeys: press_keys }) ?? {};
/** Tool descriptions are often all that an assistant reads before it reports to its user. */
const LIMITS = "Covers only part of WCAG: no findings does not mean the page conforms, and it is no compliance verdict. Contrast, visible focus, target size and keyboard traps are measured only in a browser; the report says which mode ran. Does not simulate a screen reader.";
const render = (r: AuditReport, format: string, id?: string) => {
  const report = id ? withStandard(r, id) : r;
  return format === "json" ? JSON.stringify(report, null, 2) : toMarkdown(report);
};

export interface ServerOptions {
  /** false = refuse to audit loopback/private addresses (what the HTTP server uses). Default true. */
  allowPrivateNetwork?: boolean;
  /** Where the audit work runs. Default: in this process. */
  run?: RunJob;
  /** true = tools may read a directory of this machine, for a client that runs on it (stdio). Default false. */
  localFiles?: boolean;
  /** How long one job may run. */
  jobTimeoutMs?: number;
}

export function buildServer({ allowPrivateNetwork = true, run = runInProcess, localFiles = false, jobTimeoutMs = 130_000 }: ServerOptions = {}): McpServer {
  const server = new McpServer({ name: "tabstop", version: VERSION });
  const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  const failure = (t: string) => ({ ...text(t), isError: true });
  /** Turn a thrown error into a tool error the calling model can act on. */
  const attempt = async (what: string, work: () => Promise<string>) => {
    try { return text(await work()); }
    catch (e) {
      // Browser errors append a multi-line call log with terminal colours; the first line says what happened.
      const reason = String((e as Error)?.message || e).replace(/\u001b\[[\d;]*m/g, "").split("\n")[0].slice(0, 500);
      return failure(`${what} failed: ${reason}`);
    }
  };
  // Every tool returns text; only those that can load a page in a browser reach outside this process. Those that take press_keys
  // can activate a page's controls, so they are not promised to be read-only, and repeating them can change state again,
  // so they are not idempotent either. The rest are pure functions of their input.
  const annotations = (openWorldHint: boolean, pressesKeys = false) =>
    ({ readOnlyHint: !pressesKeys, destructiveHint: false, idempotentHint: !pressesKeys, openWorldHint });

  server.registerTool("audit_url", {
    title: "Audit a URL for accessibility",
    description: "Run automated checks on a live web page: axe-core rules for WCAG 2.0-2.2 A and AA, keyboard tab order, focus visibility, headings, landmarks, labels, alt text. " + LIMITS + " Returns a markdown report with score, severity, WCAG criterion, selector, and a concrete fix per issue. Set format=json for structured output.",
    inputSchema: { url: httpUrl, format, mode, standard, ...setupShape },
    annotations: annotations(true, true),
  }, ({ url, format, mode, standard, ...setup }, { signal }) => attempt(`Audit of ${url}`, async () => {
    const r = await run("auditUrl", [url, { mode, allowPrivateNetwork, ...toSetup(setup) }], signal);
    return render(r, format, standard);
  }));

  server.registerTool("audit_html", {
    title: "Audit an HTML string for accessibility",
    description: "Audit raw HTML (e.g. a component's rendered output or a file's contents) with automated checks: axe-core rules for WCAG 2.0-2.2 A and AA, structure, labels, alt text. mode=browser renders it, runs its scripts and presses Tab through it; the default is static analysis. " + LIMITS + " Returns markdown or JSON.",
    inputSchema: { html, format, standard, ...setupShape, mode: z.enum(["auto", "dom", "browser"]).optional()
      .describe("dom (the default): static analysis. browser: render it in a real browser; fail if none is available, and the default when an option that needs a browser is given, such as viewport or click. auto: a browser when one is available, else dom.") },
    annotations: annotations(true, true),
  }, ({ html, format, standard, mode, ...rest }, { signal }) => attempt("Audit", async () => {
    const setup = toSetup(rest);
    const r = await run("auditSource", [html, { mode: mode ?? (Object.keys(setup).length ? "browser" : "dom"), allowPrivateNetwork, ...setup }], signal);
    return render(r, format, standard);
  }));

  server.registerTool("list_standards", {
    title: "List accessibility standards and mandates",
    description: "List the standards and legal mandates that audit_url and audit_html accept as `standard`, with region, WCAG version, who they apply to and dates. Use it to pick one for the user's organization and location. Not legal advice.",
    inputSchema: {},
    annotations: annotations(false),
  }, () => text(standardsToMarkdown()));

  server.registerTool("keyboard_walkthrough", {
    title: "Keyboard tab-order walkthrough",
    description: "Return the exact sequence a keyboard user tabs through on a URL or HTML string (give exactly one), flagging positive tabindex, unnamed stops, and (in browser mode) stops with no visible focus indicator, followed by the keyboard issues found. Set click to open a menu or dialog first and walk that. Without a browser the sequence is predicted from the markup. Does not simulate a screen reader.",
    inputSchema: { url: httpUrl.optional(), html: html.optional(), mode, ...setupShape },
    annotations: annotations(true, true),
  }, async ({ url, html, mode, ...setup }, { signal }) => {
    if ((url === undefined) === (html === undefined)) return failure("Provide exactly one of url or html.");
    return attempt("Keyboard walkthrough", async () => {
      const opts = { mode, allowPrivateNetwork, ...toSetup(setup) };
      const r = url !== undefined ? await run("auditUrl", [url, opts], signal) : await run("auditSource", [html!, opts], signal);
      const stops = r.tabOrder.map(t => `${t.index}. ${t.selector}${t.name ? ` "${t.name}"` : " (no accessible name!)"}${t.tabindex !== null && t.tabindex > 0 ? ` tabindex=${t.tabindex} (positive — breaks order)` : ""}${t.focusVisible === false ? " — NO VISIBLE FOCUS" : ""}`);
      const issues = r.issues.filter(i => KEYBOARD_RULES.has(i.rule)).map(i => `- [${i.severity}] ${i.rule} at ${i.selector}${i.component ? ` (component ${describeComponent(i.component, s => s)})` : ""}: ${i.message} Fix: ${i.fix}`);
      return [
        `Tab order for ${r.target} (${r.mode} mode), ${r.tabOrder.length} stops:`,
        ...(r.setup ? [`Checked ${describeSetup(r.setup)}.`] : []),
        ...(stops.length ? stops : ["No focusable elements."]),
        "", `Keyboard issues found: ${issues.length}`, ...issues,
        ...(r.notes.length ? ["", "Notes:", ...r.notes.map(n => `- ${n}`)] : []),
      ].join("\n");
    });
  });

  server.registerTool("keyboard_diff", {
    title: "Compare keyboard access before and after a change",
    description: "Tab through two versions of a page in a real browser and report what a keyboard user lost: tab stops that are gone, reordered, trapped or without visible focus, and controls that now only a mouse can use. Use it after changing markup, styles or scripts, to check that the change did not break keyboard access. Give each version as a URL or as HTML source. Needs a browser.",
    inputSchema: { before_url: httpUrl.optional(), before_html: html.optional(), after_url: httpUrl.optional(), after_html: html.optional(), format, ...setupShape },
    annotations: annotations(true, true),
  }, async ({ before_url, before_html, after_url, after_html, format, ...setup }, { signal }) => {
    if ((before_url === undefined) === (before_html === undefined)) return failure("Provide exactly one of before_url or before_html.");
    if ((after_url === undefined) === (after_html === undefined)) return failure("Provide exactly one of after_url or after_html.");
    return attempt("Keyboard comparison", async () => {
      const diff = await run("compareTargets", [before_url ?? { html: before_html! }, after_url ?? { html: after_html! }, { allowPrivateNetwork, ...toSetup(setup) }], signal);
      return format === "json" ? JSON.stringify({ ...diff, failed: diffFailures(diff) }, null, 2) : toDiffMarkdown(diff);
    });
  });

  server.registerTool("audit_storybook", {
    title: "Audit the stories of a Storybook",
    description: "Audit components through their Storybook stories: every story (or those `include` matches, e.g. the component you just changed) is rendered in a real browser and checked like audit_url, as a component, so page title, language, <h1> and <main> are not checked. Findings are grouped by likely shared cause across stories, so one defect in a shared component is listed once. Stories that do not render are reported, never passed. Storybook 7 or later. Needs a browser. Stories not reached in the time limit are reported as not run. " + LIMITS,
    inputSchema: {
      url: httpUrl.optional().describe("URL of a running Storybook, e.g. http://localhost:6006."),
      ...(localFiles ? { directory: z.string().min(1).optional().describe("Absolute path of a `storybook build` output directory, instead of url.") } : {}),
      include: z.array(z.string().min(1).max(200)).max(20).optional().describe('Only stories whose id, title, "title/name" or file path matches one of these globs or /regular expressions/, e.g. "Forms/*" or "src/components/Button.tsx".'),
      max_stories: z.number().int().min(1).max(MAX_MCP_STORIES).default(DEFAULT_MCP_STORIES).describe("Audit at most this many stories. Each takes a few seconds."),
      format, ...setupShape,
    },
    annotations: annotations(true, true),
  }, async (args, { signal }) => {
    const { url, directory, include, max_stories, format, ...setup } = args as SetupArgs & { url?: string; directory?: string; include?: string[]; max_stories: number; format: string };
    if ((url === undefined) === (directory === undefined)) return failure(localFiles ? "Provide exactly one of url or directory." : "Provide the url of a Storybook.");
    return attempt("Storybook audit", async () => {
      const report = await run("auditStorybook", [url ?? directory!, { include, maxStories: max_stories, setup: toSetup(setup), allowPrivateNetwork: allowPrivateNetwork && (url !== undefined || localFiles),
        budgetMs: jobTimeoutMs - Math.min(30_000, jobTimeoutMs / 3) }], signal);
      return format === "json" ? JSON.stringify(report, null, 2) : toStorybookMarkdown(report);
    });
  });

  server.registerTool("suggest_fixes", {
    title: "Apply safe deterministic accessibility fixes",
    description: "Given HTML or JSX/TSX source, apply safe deterministic fixes (lang if the page already declares its language, alt placeholders flagged TODO, labels from placeholder text, positive-tabindex cleanup) and return the fixed source plus what changed and what still needs a human. Returns text only; no file is written. In JSX/TSX only intrinsic elements such as <img> are edited, never components or values decided at run time. Never invents alt text or labels.",
    inputSchema: { html: z.string() },
    annotations: annotations(false),
  }, ({ html }, { signal }) => attempt("Fixing", async () => {
    const { output, applied, todos } = await run("fixHtml", [html], signal);
    return JSON.stringify({ applied, todos, fixedHtml: output }, null, 2);
  }));
  return server;
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** Bodies are held in memory before a request can queue, so this also bounds what unfinished uploads can use. */
const MAX_CONNECTIONS = 100;
const MAX_BATCH = 20;
const SHUTDOWN_GRACE_MS = 10_000;
/** Failed sign-ins allowed per address and minute. */
const MAX_AUTH_FAILURES = 30;
const LOOPBACK_NAMES = ["localhost", "127.0.0.1", "[::1]"];

/** A whole number from the environment; unset or empty means the default. */
function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, not "${raw}".`);
  return n;
}

const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
  res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
const rpcError = (res: ServerResponse, status: number, code: number, message: string, headers?: Record<string, string>) =>
  sendJson(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);

/** The host name in an Origin header, or "" for an opaque or malformed one. */
function originHost(origin: string): string {
  try { return new URL(origin).hostname; } catch { return ""; }
}

/** The request body, or null once it exceeds the cap. */
async function readBody(req: IncomingMessage): Promise<string | null> {
  if (Number(req.headers["content-length"]) > MAX_BODY_BYTES) return null;
  const chunks: Buffer[] = []; let size = 0;
  // Leave the socket open on early exit, so the 413 can still be sent.
  for await (const c of req.iterator({ destroyOnReturn: false })) {
    if ((size += (c as Buffer).length) > MAX_BODY_BYTES) return null;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface HttpOptions extends ServerOptions {
  /** Host names to answer to; null = any. */
  allowedHosts?: string[] | null;
  auth?: Auth | null;
  /** Per client: the token's subject or name, else the address. Unset = none. */
  limits?: Limits;
  /** Failed sign-ins, per address. */
  failures?: Limits;
  /** How many proxies in front append to X-Forwarded-For. */
  proxyHops?: number;
}

/** Stateless Streamable HTTP — what ChatGPT, Perplexity, and remote connectors speak. */
export function createHttpServer({ allowedHosts = null, auth, limits, failures = new Limits({ perMinute: MAX_AUTH_FAILURES }), proxyHops = 0, ...options }: HttpOptions): Server {
  const tooMany = (res: ServerResponse, retryAfter: number, message: string) => rpcError(res, 429, -32000, message, { "retry-after": String(retryAfter) });
  let warnedOfProxy = false;
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? "").split("?")[0];
    if (path === "/health") return void sendJson(res, 200, { ok: true, name: "tabstop", version: VERSION });
    const metadata = auth?.metadata(path);
    if (path !== "/mcp" && !metadata) return void res.writeHead(404).end();
    if (allowedHosts) {
      const host = /^(\[[^\]]*\]|[^:]*)(:\d+)?$/.exec(req.headers.host ?? "")?.[1].toLowerCase();
      if (!host || !allowedHosts.includes(host)) return void rpcError(res, 403, -32000, "Host not allowed. Set TABSTOP_ALLOWED_HOSTS to the names this server is reached by.");
      // Only browsers send Origin. The MCP specification requires refusing unknown ones.
      if (req.headers.origin !== undefined && !allowedHosts.includes(originHost(req.headers.origin))) return void rpcError(res, 403, -32000, "Origin not allowed. Add its host name to TABSTOP_ALLOWED_HOSTS.");
    }
    if (metadata) return void (req.method === "GET" || req.method === "HEAD" ? sendJson(res, 200, metadata) : res.writeHead(405, { allow: "GET, HEAD" }).end());
    // Stateless: there is no session to stream to (GET) or end (DELETE).
    if (req.method !== "POST") return void rpcError(res, 405, -32000, "Method not allowed. Use POST.", { allow: "POST" });

    const address = clientAddress(req, proxyHops);
    if (!proxyHops && !warnedOfProxy && (auth || limits) && req.headers["x-forwarded-for"] !== undefined) {
      warnedOfProxy = true;
      console.error("tabstop: requests carry X-Forwarded-For, but TABSTOP_TRUSTED_PROXY_HOPS is not set, so everyone behind the same proxy counts as one address. If there is a proxy in front, set it to how many there are.");
    }
    let client = `ip:${address}`;
    if (auth) {
      // Counted before the token is looked at and taken back if it was fine, so that a burst sent at once is held off too.
      // Not for a right static token: whoever shares an address, behind a proxy say, must not be able to lock its owner out.
      const counted = !auth.knows(req.headersDistinct.authorization);
      const wait = counted ? failures.take(address) : 0;
      if (wait) return void tooMany(res, wait, "Too many failed sign-ins from your address. Try again later.");
      try { client = await auth.authenticate(req.headersDistinct.authorization); if (counted) failures.refund(address); }
      catch (e) {
        if (!(e instanceof AuthError)) throw e;
        // Clients ask without a token first, to learn where to get one; and an unreachable authorization server is not their fault.
        if (!e.code) failures.refund(address);
        return void rpcError(res, e.status, -32000, e.message, e.status === 503 ? { "retry-after": String(RETRY_S) } : { "www-authenticate": auth.challenge(e) });
      }
    }
    const wait = limits?.take(client);
    if (wait) return void tooMany(res, wait, "Too many requests. Try again later.");

    const raw = await readBody(req);
    if (raw === null) return void rpcError(res, 413, -32600, `Request body exceeds ${MAX_BODY_BYTES} bytes.`, { connection: "close" });
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return void rpcError(res, 400, -32700, "Parse error: the request body is not valid JSON."); }
    if (Array.isArray(body) && body.length > MAX_BATCH) return void rpcError(res, 400, -32600, `Batches are limited to ${MAX_BATCH} messages.`);

    let { run = runInProcess } = options, ended = () => {};
    if (limits) {
      if (Array.isArray(body)) limits.charge(client, Math.max(0, body.length - 1));
      const jobs = countJobs(body), audits = countAudits(body);
      if (jobs > limits.maxAtOnce) return void rpcError(res, 400, -32600, `This batch asks for ${jobs} audits. At most ${limits.maxAtOnce} are allowed at once.`);
      if (audits > limits.daily) return void rpcError(res, 400, -32600, `This asks for ${audits} audits, more than the ${limits.daily} allowed a day. Each story counts as one: set max_stories lower.`);
      const slots = limits.startAudits(client, jobs, audits);
      if ("retryAfter" in slots) return void tooMany(res, slots.retryAfter, slots.message);
      // The places are free again once the request is over and its audits have really stopped, which is not at the same time.
      const inner = run;
      let running = 0, over = false, released = false, started = false;
      const release = () => { if (over && !running && !released) { released = true; slots.release(); } };
      ended = () => {
        // Calls that were turned down before any audit began cost one each, however many stories they asked for.
        if (!started) slots.refund(audits - jobs);
        over = true; release();
      };
      run = (async (name, args, signal) => {
        running++;
        started = true;
        // A Storybook audit was counted for as many stories as it might check; what it did not check is given back.
        const stories = name === "auditStorybook" ? (args[1] as { maxStories: number }).maxStories : 0;
        try {
          const result = await inner(name, args, signal);
          if (stories) slots.refund(stories - Math.max(1, (result as StorybookReport).stories.filter(s => s.status !== "not-run").length));
          return result;
        } catch (e) {
          // A caller who leaves, or a job that is cut short, has had the work done: only a job that never got going is given back.
          const cut = signal?.aborted || /Gave up after|too much memory|stopped unexpectedly/.test((e as Error).message);
          if (e instanceof BusyError) slots.refund(stories || 1); else if (stories && !cut) slots.refund(stories - 1);
          throw e;
        }
        finally { running--; release(); }
      }) as RunJob;
    }

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = buildServer({ ...options, run, localFiles: false });
    // Closing the server closes its transport and aborts tool calls whose client has gone. A response still waiting
    // behind an earlier one on its connection gets no "close" of its own, so watch the connection too.
    const { socket } = req;
    const close = () => { res.off("close", close); socket.off("close", close); ended(); server.close().catch(() => {}); };
    res.on("close", close); socket.on("close", close);
    if (socket.destroyed) return close();
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  };
  const http = createServer((req, res) => {
    handle(req, res).catch(e => {
      if (req.destroyed && !req.complete) return; // the client hung up mid-request
      console.error(`tabstop: request failed: ${(e as Error)?.message}`);
      if (res.headersSent) res.destroy(); else rpcError(res, 500, -32603, "Internal error");
    });
  });
  http.requestTimeout = 30_000; // time allowed to send a request; does not limit the audit itself
  http.maxConnections = MAX_CONNECTIONS;
  return http;
}

export async function startMcp(mode: "stdio" | "http", port = envInt("PORT", 8080, 0, 65535)) {
  // Audits run in processes of their own, so that the server keeps answering and a cancelled audit really stops.
  const jobLimits = { max: envInt("TABSTOP_MAX_CONCURRENT_AUDITS", 2, 1, 100), timeoutMs: envInt("TABSTOP_AUDIT_TIMEOUT_MS", 130_000, 1000, 600_000) };
  if (mode === "stdio") {
    // The user's own machine and pages: allow large ones more memory than a shared server would.
    await buildServer({ run: isolatedRunner({ ...jobLimits, memoryMb: 2048 }), localFiles: true, jobTimeoutMs: jobLimits.timeoutMs }).connect(new StdioServerTransport());
    // Exiting, rather than dying of the signal, is what stops running audits.
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => process.exit());
    return;
  }

  const allowPrivateNetwork = process.env.TABSTOP_ALLOW_PRIVATE_NETWORK === "1";
  const run = isolatedRunner(jobLimits);
  const bind = process.env.TABSTOP_HOST?.trim().toLowerCase() || "127.0.0.1";
  const names = (process.env.TABSTOP_ALLOWED_HOSTS ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  // Host checks stop DNS rebinding from web pages. A public server can sit behind any domain, so they are
  // opt-in there; one bound to loopback defaults to loopback names, the same convention as the MCP SDK.
  const boundToLoopback = ["localhost", "127.0.0.1", "::1"].includes(bind);
  // Read now, so that a mistake in it stops the server instead of failing every audit.
  if (egressProxy() && allowPrivateNetwork) throw new Error("TABSTOP_EGRESS_PROXY reaches public addresses only, so it cannot be used with TABSTOP_ALLOW_PRIVATE_NETWORK=1.");
  const config = readAuthConfig(process.env), auth = config && new Auth(config);
  const allowedHosts = names.length || boundToLoopback ? [...names, ...(auth?.host ? [auth.host] : []), ...LOOPBACK_NAMES] : null;
  // Other machines get in without signing in only when that was asked for in so many words.
  if (!auth && !boundToLoopback && process.env.TABSTOP_ALLOW_UNAUTHENTICATED?.trim() !== "1")
    throw new Error(`refusing to listen on ${bind} without authentication, because anyone who can reach it could run audits. Set TABSTOP_ACCESS_TOKENS, or TABSTOP_OAUTH_ISSUER and TABSTOP_OAUTH_RESOURCE. If something else already keeps strangers out, set TABSTOP_ALLOW_UNAUTHENTICATED=1.`);
  const proxyHops = envInt("TABSTOP_TRUSTED_PROXY_HOPS", 0, 0, 10);
  const perMinute = envInt("TABSTOP_REQUESTS_PER_MINUTE", 60, 1, 100_000), concurrent = envInt("TABSTOP_MAX_AUDITS_PER_CLIENT", 3, 1, 1000), daily = envInt("TABSTOP_AUDITS_PER_DAY", 200, 1, 1_000_000);
  // Someone's own machine needs no limits; a server that signs people in, or that others can reach, does.
  const limited = auth || !boundToLoopback || ["TABSTOP_TRUSTED_PROXY_HOPS", "TABSTOP_REQUESTS_PER_MINUTE", "TABSTOP_MAX_AUDITS_PER_CLIENT", "TABSTOP_AUDITS_PER_DAY"].some(n => process.env[n]?.trim());
  await auth?.check();

  const http = createHttpServer({ allowPrivateNetwork, run, jobTimeoutMs: jobLimits.timeoutMs, allowedHosts, auth, proxyHops, limits: limited ? new Limits({ perMinute, concurrent, daily }) : undefined });
  await new Promise<void>((resolve, reject) => { http.once("error", reject); http.listen(port, bind, resolve); });
  http.on("error", e => console.error(`tabstop: ${e.message}`));
  console.error(`tabstop MCP (Streamable HTTP) listening on :${(http.address() as AddressInfo).port}/mcp`);
  console.error(boundToLoopback ? "tabstop: only this machine can connect. Set TABSTOP_HOST=0.0.0.0 to accept connections from others."
    : `tabstop: listening on ${bind} ${auth ? "for clients with an access token" : "without authentication. Anyone who can reach this port can run audits"}.` +
      (allowedHosts || auth ? "" : " Set TABSTOP_ALLOWED_HOSTS to the names it is reached by, so that web pages cannot use it through DNS rebinding."));
  if (limited) console.error(`tabstop: each client may send ${perMinute} requests a minute, have ${concurrent} audits running or queued, and start ${daily} audits a day.`);
  if (allowPrivateNetwork) console.error("tabstop: TABSTOP_ALLOW_PRIVATE_NETWORK=1 — callers can audit private addresses. Do not expose this server publicly.");

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    http.close(() => process.exit(0)); // stops accepting, closes idle connections, waits for running requests
    setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS).unref();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

/** True when this file is the script being run, however its path was written. */
function isMain(): boolean {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}
if (isMain()) {
  startMcp(process.argv.includes("--http") ? "http" : "stdio").catch(e => { console.error(`tabstop: ${e.message}`); process.exitCode = 2; });
}
