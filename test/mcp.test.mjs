import { test } from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { isolatedRunner } from "../dist/jobs.js";
import { buildServer } from "../dist/mcp.js";
import "./chromium.mjs";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const TOOLS = ["audit_html", "audit_storybook", "audit_url", "keyboard_diff", "keyboard_walkthrough", "list_standards", "suggest_fixes"];
const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } } };
const call = (name, args, id = 1) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

function rpc(proc, msg) {
  return new Promise(resolve => {
    let buf = "";
    const onData = d => { buf += d;
      for (const line of buf.split("\n")) { if (!line.trim()) continue;
        try { const j = JSON.parse(line); if (j.id === msg.id) { proc.stdout.off("data", onData); resolve(j); } } catch {} } };
    proc.stdout.on("data", onData);
    proc.stdin.write(JSON.stringify(msg) + "\n");
  });
}

async function startHttp(env = {}) {
  const proc = spawn("node", ["dist/cli.js", "mcp", "--http", "--port", "0"], { cwd, env: { ...process.env, ...env } });
  let log = "";
  const port = await new Promise((resolve, reject) => {
    proc.stderr.on("data", d => { log += d; const m = /listening on :(\d+)/.exec(log); if (m) resolve(+m[1]); });
    proc.on("exit", () => reject(new Error("server exited: " + log)));
  });
  const url = `http://127.0.0.1:${port}/mcp`;
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  return { proc, port, url, post: (body, h = {}) => fetch(url, { method: "POST", headers: { ...headers, ...h }, body: typeof body === "string" ? body : JSON.stringify(body) }),
    healthy: async () => (await fetch(`http://127.0.0.1:${port}/health`)).ok, stop: () => proc.kill("SIGKILL") };
}

const report = over => ({ tool: "tabstop", version: "0", target: "t", mode: "dom", timestamp: "", score: 1, summary: { critical: 0, serious: 0, moderate: 0, minor: 0, total: 0, causes: 0 },
  byRule: [], causes: [], issues: [], tabOrder: [], structure: { headings: [], landmarks: [] }, notes: [], ...over });
/** In-memory client against buildServer with the audit work stubbed out. */
async function connect(options) {
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([buildServer(options).connect(a), client.connect(b)]);
  return { client, call: (name, args) => client.callTool({ name, arguments: args }) };
}

test("MCP server initializes, lists tools, and audits HTML", async () => {
  const proc = spawn("node", ["dist/cli.js", "mcp"], { cwd });
  try {
    const res = await rpc(proc, init);
    assert.equal(res.result.serverInfo.name, "tabstop");
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const list = await rpc(proc, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.deepEqual(list.result.tools.map(t => t.name).sort(), TOOLS);
    const res2 = await rpc(proc, call("audit_html", { html: "<html><body><img src='x.png'></body></html>" }, 3));
    assert.match(res2.result.content[0].text, /image-alt|Score/);
  } finally { proc.kill(); }
});

const HEAVY = '<a href="x">a</a>'.repeat(20000);
/** Processes started by `pid`, read from /proc. */
const childrenOf = async pid => (await readFile(`/proc/${pid}/task/${pid}/children`, "utf8")).split(" ").filter(Boolean);

test("stdio: the server answers while it audits a heavy page, and a cancel stops the audit", { skip: process.platform !== "linux" && "reads /proc" }, async () => {
  const proc = spawn("node", ["dist/cli.js", "mcp"], { cwd });
  try {
    await rpc(proc, init);
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n" + JSON.stringify(call("audit_html", { html: HEAVY }, 7)) + "\n");
    await new Promise(r => setTimeout(r, 800));
    const t = Date.now();
    await rpc(proc, { jsonrpc: "2.0", id: 8, method: "ping" });
    assert.ok(Date.now() - t < 500, `ping took ${Date.now() - t} ms`);
    assert.equal((await childrenOf(proc.pid)).length, 1, "the audit runs in a process of its own");
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } }) + "\n");
    for (let i = 0; i < 50 && (await childrenOf(proc.pid)).length; i++) await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(await childrenOf(proc.pid), []);
  } finally { proc.kill(); }
});

test("stdio: stopping the server stops its audits; closing its input lets them finish", { skip: process.platform !== "linux" && "reads /proc" }, async () => {
  const start = html => { const proc = spawn("node", ["dist/cli.js", "mcp"], { cwd }); let out = ""; proc.stdout.on("data", d => { out += d; });
    proc.stdin.write([init, { jsonrpc: "2.0", method: "notifications/initialized" }, call("audit_html", { html }, 7)].map(m => JSON.stringify(m) + "\n").join("")); return { proc, out: () => out }; };
  const killed = start(HEAVY), piped = start("<img src=x>");
  try {
    let job;
    for (let i = 0; i < 100 && !job; i++) { await new Promise(r => setTimeout(r, 50)); [job] = await childrenOf(killed.proc.pid); }
    assert.ok(job);
    killed.proc.kill("SIGTERM"); await once(killed.proc, "exit");
    await new Promise(r => setTimeout(r, 200));
    const stat = await readFile(`/proc/${job}/stat`, "latin1").catch(() => "gone"); // or a zombie, where nothing reaps orphans
    assert.match(stat, /^gone$|\) Z /, "the job is stopped too");

    piped.proc.stdin.end();
    await once(piped.proc, "close");
    assert.match(piped.out(), /image-alt/);
  } finally { killed.proc.kill("SIGKILL"); piped.proc.kill("SIGKILL"); }
});

test("dist/mcp.js runs directly, also through a symlink in a path with spaces", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tab stop "));
  await symlink(join(cwd, "dist/mcp.js"), join(dir, "server.js"));
  const proc = spawn("node", [join(dir, "server.js")]);
  try { assert.equal((await rpc(proc, init)).result.serverInfo.name, "tabstop"); }
  finally { proc.kill(); await rm(dir, { recursive: true }); }
});

test("tools carry truthful annotations", async () => {
  const { client } = await connect();
  for (const t of (await client.listTools()).tools) {
    assert.equal(t.annotations.readOnlyHint, !("press_keys" in t.inputSchema.properties), t.name);
    assert.equal(t.annotations.destructiveHint, false, t.name);
    assert.equal(t.annotations.idempotentHint, !("press_keys" in t.inputSchema.properties), t.name);
    assert.equal(t.annotations.openWorldHint, ["audit_url", "audit_html", "keyboard_walkthrough", "keyboard_diff", "audit_storybook"].includes(t.name), t.name);
  }
});

test("url tools pass mode and network policy to the engine and refuse other schemes", async () => {
  const seen = [];
  const run = async (name, args) => { seen.push([name, ...args]); return report(); };
  const { call } = await connect({ allowPrivateNetwork: false, run });
  await call("audit_url", { url: "https://a.test/", mode: "dom" });
  await call("keyboard_walkthrough", { url: "http://a.test/" });
  assert.deepEqual(seen, [["auditUrl", "https://a.test/", { mode: "dom", allowPrivateNetwork: false }], ["auditUrl", "http://a.test/", { mode: "auto", allowPrivateNetwork: false }]]);
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "ftp://a.test/", "nope"]) for (const tool of ["audit_url", "keyboard_walkthrough"]) {
    const r = await call(tool, { url });
    assert.equal(r.isError, true); assert.match(r.content[0].text, /http/);
  }
  assert.equal(seen.length, 2);
  await (await connect({ run })).call("audit_url", { url: "http://localhost/" });
  assert.equal(seen[2][2].allowPrivateNetwork, true);
});

test("tool failures are isError with a readable reason", async () => {
  const { call } = await connect({ run: async () => { throw new Error("\u001b[31mnet::ERR_FAILED\u001b[0m at x\nCall log:\n secret"); } });
  for (const [name, args] of [["audit_url", { url: "https://a.test" }], ["audit_html", { html: "" }], ["suggest_fixes", { html: "" }], ["keyboard_walkthrough", { html: "" }]]) {
    const r = await call(name, args);
    assert.equal(r.isError, true, name);
    assert.match(r.content[0].text, /failed: net::ERR_FAILED at x$/);
  }
  for (const args of [{}, { url: "https://a.test", html: "<p>" }]) {
    const r = await call("keyboard_walkthrough", args);
    assert.equal(r.isError, true); assert.match(r.content[0].text, /exactly one/);
  }
});

test("keyboard_walkthrough names the component of an issue that has one", async () => {
  const issue = over => ({ rule: "focus-visible", severity: "serious", selector: "#a", message: "M.", fix: "F.", ...over });
  const { call } = await connect({ run: async () => report({ issues: [issue(), issue({ selector: "#b", component: { name: "CardButton", source: { file: "src/Card.tsx", line: 12 } } })] }) });
  const t = (await call("keyboard_walkthrough", { html: "<p>" })).content[0].text;
  assert.match(t, /focus-visible at #a: M\./);
  assert.match(t, /focus-visible at #b \(component CardButton in src\/Card\.tsx:12\): M\./);
});

test("keyboard_walkthrough lists keyboard issues and notes", async () => {
  const issue = rule => ({ id: rule, rule, severity: "serious", wcag: "x", message: `msg ${rule}.`, selector: "#s", fix: "do it", source: "tabstop" });
  const rules = ["keyboard-trap", "keyboard-unreachable", "focus-obscured", "focus-visible", "positive-tabindex"];
  const { call } = await connect({ run: async () => report({ issues: [...rules, "image-alt"].map(issue), notes: ["Focus not measured."] }) });
  const t = (await call("keyboard_walkthrough", { html: "<p>" })).content[0].text;
  for (const r of rules) assert.match(t, new RegExp(`\\[serious\\] ${r} at #s: msg ${r}\\.`));
  assert.doesNotMatch(t, /image-alt/);
  assert.match(t, /found: 5/); assert.match(t, /Notes:\n- Focus not measured\./);
});

test("HTTP: protocol errors get proper responses and never kill the server", async () => {
  const s = await startHttp();
  try {
    for (const bad of ["{not json", "", "\0"]) {
      const r = await s.post(bad);
      assert.equal(r.status, 400); assert.equal((await r.json()).error.code, -32700);
    }
    for (const odd of ["null", "1", "[]", '"x"', "{}", '[{}]', '{"jsonrpc":"2.0","id":1,"method":"nope"}', '{"__proto__":1}']) { const r = await s.post(odd); await r.text(); assert.ok(r.status < 500, odd); }
    assert.equal((await s.post(Array(21).fill(init))).status, 400);
    const big = await s.post(JSON.stringify({ x: "a".repeat(5 << 20) })).catch(e => e);
    if (big instanceof Response) assert.equal(big.status, 413); // the upload may also be cut off mid-way
    for (const method of ["GET", "DELETE", "PUT", "OPTIONS"]) {
      const r = await fetch(s.url, { method, headers: { accept: "text/event-stream" } });
      assert.equal(r.status, 405); assert.equal(r.headers.get("allow"), "POST"); await r.text();
    }
    assert.equal((await fetch(s.url.replace("/mcp", "/other"))).status, 404);
    // Raw junk, a bad Host header, and clients that vanish mid-body.
    for (const payload of ["\0\0junk\r\n\r\n", "POST /mcp HTTP/1.1\r\nHost: a b[\r\nContent-Length: 2\r\n\r\n{}", "POST // HTTP/1.1\r\nHost: x\r\n\r\n", "POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{"]) {
      const c = net.connect(s.port, "127.0.0.1"); c.on("error", () => {}); await once(c, "connect");
      c.write(payload); await new Promise(r => setTimeout(r, 50)); c.resetAndDestroy();
    }
    assert.ok(await s.healthy());
    const ok = await fetch(s.url + "?key=1", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(init) });
    assert.equal((await ok.json()).result.serverInfo.name, "tabstop");
    assert.equal(s.proc.exitCode, null);
  } finally { s.stop(); }
});

test("HTTP: oversized chunked upload gets a 413", async () => {
  const s = await startHttp();
  try {
    const status = await new Promise((resolve, reject) => {
      const req = http.request(s.url, { method: "POST", headers: { "content-type": "application/json" } }, r => { resolve(r.statusCode); req.destroy(); });
      req.on("error", reject);
      for (let i = 0; i < 5; i++) req.write("a".repeat(1 << 20)); // never ended
    });
    assert.equal(status, 413);
    assert.ok(await s.healthy());
  } finally { s.stop(); }
});

test("HTTP: connections are capped, and accepted again once others close", async () => {
  const s = await startHttp();
  try {
    const open = Array.from({ length: 100 }, () => net.connect(s.port, "127.0.0.1").on("error", () => {}));
    await Promise.all(open.map(c => once(c, "connect")));
    await new Promise(r => setTimeout(r, 200));
    const extra = net.connect(s.port, "127.0.0.1").on("error", () => {});
    await Promise.race([once(extra, "close"), new Promise((_, no) => setTimeout(() => no(new Error("connection 101 stayed open")), 5000))]);
    open.forEach(c => c.destroy());
    await new Promise(r => setTimeout(r, 200));
    assert.ok(await s.healthy());
  } finally { s.stop(); }
});

test("HTTP: a page too heavy to audit times out without blocking other clients", async () => {
  const s = await startHttp({ TABSTOP_AUDIT_TIMEOUT_MS: "3000" });
  try {
    const heavy = s.post(call("audit_html", { html: '<a href="x">a</a>'.repeat(20000) }));
    await new Promise(r => setTimeout(r, 1500));
    const t = Date.now();
    assert.ok(await s.healthy());
    assert.ok(Date.now() - t < 1000, "health check stays responsive during an audit");
    const { result } = await (await heavy).json();
    assert.equal(result.isError, true); assert.match(result.content[0].text, /Gave up after 3s/);
    const small = await (await s.post(call("audit_html", { html: "<img src=x>" }))).json();
    assert.match(small.result.content[0].text, /image-alt/);
  } finally { s.stop(); }
});

test("HTTP: only this machine can connect unless TABSTOP_HOST says otherwise", async t => {
  const lan = Object.values(networkInterfaces()).flat().find(a => a.family === "IPv4" && !a.internal)?.address;
  if (!lan) return t.skip("no address besides loopback");
  const reachable = async env => {
    const s = await startHttp(env);
    try { return await fetch(`http://${lan}:${s.port}/health`).then(r => r.ok, () => false); } finally { s.stop(); }
  };
  assert.equal(await reachable({}), false);
  assert.equal(await reachable({ TABSTOP_HOST: "0.0.0.0", TABSTOP_ALLOW_UNAUTHENTICATED: "1" }), true);
});

test("HTTP: with a Host allowlist, a browser Origin outside it is refused", async () => {
  for (const [env, good, bad] of [
    [{}, ["http://localhost:6274", "http://127.0.0.1"], ["https://evil.example", "null", "http://localhost.evil.example"]],
    [{ TABSTOP_ALLOWED_HOSTS: "a.example" }, ["https://a.example"], ["https://b.example"]],
    [{ TABSTOP_HOST: "0.0.0.0", TABSTOP_ALLOW_UNAUTHENTICATED: "1" }, ["https://any.example"], []],
  ]) {
    const s = await startHttp(env);
    try {
      for (const origin of good) assert.equal((await s.post(init, { origin })).status, 200, origin);
      for (const origin of bad) assert.equal((await s.post(init, { origin })).status, 403, origin);
    } finally { s.stop(); }
  }
});

test("HTTP: Host allowlist is opt-in, and on by default for a loopback bind", async () => {
  // fetch() cannot set Host, so use http.request. Binding to localhost may mean ::1 only.
  const status = (port, host) => new Promise((resolve, reject) => {
    const req = http.request({ host: "localhost", port, path: "/mcp", method: "POST", headers: { host, "content-type": "application/json", accept: "application/json, text/event-stream" } }, r => { r.resume(); resolve(r.statusCode); });
    req.on("error", reject); req.end(JSON.stringify(init));
  });
  for (const [env, good, bad] of [
    [{}, ["localhost:1", "127.0.0.1"], ["evil.example"]],
    [{ TABSTOP_HOST: "LOCALHOST" }, ["localhost"], ["evil.example"]],
    [{ TABSTOP_HOST: "0.0.0.0", TABSTOP_ALLOW_UNAUTHENTICATED: "1" }, ["any.example", "x:1"], []],
    [{ TABSTOP_ALLOWED_HOSTS: "a.example, B.example" }, ["a.example", "b.example:443", "localhost"], ["evil.example", "a.example.evil"]],
  ]) {
    const s = await startHttp(env);
    try {
      for (const h of good) assert.equal(await status(s.port, h), 200, h);
      for (const h of bad) assert.equal(await status(s.port, h), 403, h);
    } finally { s.stop(); }
  }
});

test("HTTP: SIGTERM lets a running request finish, then exits 0", async () => {
  const s = await startHttp();
  try {
    const pending = s.post(call("audit_html", { html: "<img src=x>" }));
    await new Promise(r => setTimeout(r, 200));
    const exited = once(s.proc, "exit");
    s.proc.kill("SIGTERM");
    assert.match((await (await pending).json()).result.content[0].text, /image-alt/);
    assert.deepEqual(await exited, [0, null]);
  } finally { s.stop(); }
});

test("isolated jobs: limited concurrency, bounded queue, cancellable", async () => {
  const run = isolatedRunner({ max: 1, maxQueued: 1, timeoutMs: 20000 });
  const heavy = '<a href="x">a</a>'.repeat(20000);
  const ac = new AbortController();
  const first = run("auditSource", [heavy, { mode: "dom" }], ac.signal);
  const second = run("fixHtml", ["<img src=x>"]);
  await assert.rejects(run("fixHtml", [""]), /busy/);
  ac.abort();
  await assert.rejects(first, /cancelled/);
  assert.match((await second).output, /alt=""/); // the freed slot goes to the waiting job
  await run("fixHtml", [""]);
});

test("isolated jobs: a cancelled waiter leaves the queue at once", async () => {
  const run = isolatedRunner({ max: 1, maxQueued: 1, timeoutMs: 20000 });
  const running = new AbortController(), queued = new AbortController();
  const first = run("auditSource", ['<a href="x">a</a>'.repeat(20000), { mode: "dom" }], running.signal);
  const second = run("fixHtml", [""], queued.signal);
  queued.abort();
  const t = Date.now();
  await assert.rejects(second, /cancelled/);
  assert.ok(Date.now() - t < 500, "rejected without waiting for the running job");
  const third = run("fixHtml", ["<img src=x>"]); // would be "busy" if the place were still taken
  running.abort();
  await assert.rejects(first, /cancelled/);
  assert.match((await third).output, /alt=""/);
});

test("HTTP: clients that disconnect free their place in the queue", async () => {
  const s = await startHttp({ TABSTOP_MAX_CONCURRENT_AUDITS: "1", TABSTOP_AUDIT_TIMEOUT_MS: "8000" });
  try {
    const ac = new AbortController();
    const h = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const heavy = JSON.stringify(call("audit_html", { html: '<a href="x">a</a>'.repeat(20000) }));
    const post = signal => fetch(s.url, { method: "POST", headers: h, body: heavy, signal });
    const holder = post(); // keeps the only slot until it times out
    await new Promise(r => setTimeout(r, 300));
    const queued = Array.from({ length: 10 }, () => post(ac.signal).catch(() => {}));
    await new Promise(r => setTimeout(r, 1000));
    assert.match((await (await s.post(call("suggest_fixes", { html: "" }))).json()).result.content[0].text, /busy/);
    ac.abort(); await Promise.all(queued); await new Promise(r => setTimeout(r, 300));
    const { result } = await (await s.post(call("suggest_fixes", { html: "<img src=x>" }))).json();
    assert.equal(result.isError, undefined);
    await holder;
  } finally { s.stop(); }
});

test("isolated jobs: running out of memory is reported and contained", async () => {
  const run = isolatedRunner({ memoryMb: 40, timeoutMs: 60000 });
  await assert.rejects(run("auditSource", ["<b><i>x</i></b>".repeat(60000), { mode: "dom" }]), /too much memory/);
});

const chromium = process.env.TABSTOP_CHROMIUM_PATH;
test("cancelled and timed-out browser audits leave no processes or temp files", { skip: !chromium && "set TABSTOP_CHROMIUM_PATH" }, async () => {
  const page = http.createServer((q, r) => { page.hits++; r.setHeader("content-type", "text/html"); r.end(`<html lang=en><title>x</title><button>a</button>${q.url === "/spin" ? "<script>onkeydown=()=>{for(;;);};setTimeout(()=>{for(;;);},300)</script>" : ""}`); });
  page.hits = 0; page.listen(0, "127.0.0.1"); await once(page, "listening");
  const base = `http://127.0.0.1:${page.address().port}`;
  // Jobs inherit this directory, so leftovers are ours and not another test's.
  const dir = await mkdtemp(join(tmpdir(), "ts-")), before = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  const alive = async () => { // running (not zombie) processes started for a job in `dir`
    const found = [];
    for (const pid of await readdir("/proc")) if (/^\d+$/.test(pid)) try {
      const [environ, stat] = [await readFile(`/proc/${pid}/environ`, "latin1"), await readFile(`/proc/${pid}/stat`, "latin1")];
      if (environ.includes(`TMPDIR=${dir}/`) && !/\) Z /.test(stat)) found.push(pid);
    } catch {}
    return found;
  };
  try {
    const cancel = async (path, delay) => {
      const ac = new AbortController();
      const job = isolatedRunner()("auditUrl", [base + path, { mode: "browser" }], ac.signal);
      const seen = page.hits; job.catch(() => {});
      while (page.hits === seen) await new Promise(r => setTimeout(r, 20));
      await new Promise(r => setTimeout(r, delay));
      assert.ok((await alive()).length > 1, "a browser is running");
      ac.abort(); await assert.rejects(job, /cancelled/);
    };
    await Promise.all([cancel("/", 0), cancel("/", 200), cancel("/spin", 800), cancel("/spin", 1500)]);
    await Promise.all([2500, 4000].map(timeoutMs => assert.rejects(isolatedRunner({ timeoutMs })("auditUrl", [`${base}/spin`, { mode: "browser" }]), /Gave up/)));
    assert.equal((await isolatedRunner()("auditUrl", [`${base}/`, { mode: "browser" }])).mode, "browser");
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(await alive(), []);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before;
    page.closeAllConnections(); page.close(); await rm(dir, { recursive: true, force: true });
  }
});

/** Everything the page tries to load is recorded; nothing should be. */
test("audit_html makes no network requests and runs no page script", async () => {
  const hits = [];
  const s = http.createServer((q, r) => { hits.push(q.url); r.setHeader("access-control-allow-origin", "*"); r.end(); }).listen(0, "127.0.0.1");
  await once(s, "listening");
  const b = `http://127.0.0.1:${s.address().port}`;
  try {
    const { call } = await connect();
    await call("audit_html", { html: `<html lang="en"><head><title>x</title><base href="${b}/"><link rel="stylesheet" href="link.css"><style>@import url("${b}/import.css");</style>
      <script src="s.js"></script><script>globalThis.PWNED=1;fetch("${b}/inline")</script><meta http-equiv="refresh" content="0;url=${b}/refresh"></head>
      <body onload="fetch('${b}/onload')"><img src="i.png" onerror="fetch('${b}/err')"><iframe src="frame"></iframe><iframe srcdoc="<img src='${b}/srcdoc'>"></iframe>
      <iframe src="javascript:fetch('${b}/js')"></iframe><object data="o"></object><svg><use href="${b}/use#a"/></svg></body></html>` });
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(hits, []); assert.equal(globalThis.PWNED, undefined);
  } finally { s.closeAllConnections(); s.close(); }
});

test("HTTP: audit_url refuses private addresses unless opted out", async () => {
  const page = http.createServer((_q, r) => { page.hits++; r.setHeader("content-type", "text/html"); r.end("<html lang=en><title>private</title>"); });
  page.hits = 0; page.listen(0, "127.0.0.1"); await once(page, "listening");
  const args = { url: `http://127.0.0.1:${page.address().port}/`, mode: "dom" };
  const hosted = await startHttp(), open = await startHttp({ TABSTOP_ALLOW_PRIVATE_NETWORK: "1" });
  try {
    const blocked = (await (await hosted.post(call("audit_url", args))).json()).result;
    assert.equal(blocked.isError, true); assert.match(blocked.content[0].text, /not a public address/); assert.equal(page.hits, 0);
    assert.equal((await (await open.post(call("audit_url", args))).json()).result.isError, undefined);
  } finally { hosted.stop(); open.stop(); page.closeAllConnections(); page.close(); }
});
