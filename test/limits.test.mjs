import { mock, test } from "node:test";
import assert from "node:assert";
import { createHash } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { Auth, readAuthConfig } from "../dist/auth.js";
import { BusyError } from "../dist/jobs.js";
import { addressKey, clientAddress, countAudits, Limits } from "../dist/limits.js";
import { createHttpServer } from "../dist/mcp.js";

const MINUTE = 60_000, DAY = 86_400_000;
const clock = () => { const c = { t: 1000, now: () => c.t }; return c; };
const call = (name, id = 1) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: name === "list_standards" ? {} : { html: "<p>" } } });
const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
const audits = n => Array.from({ length: n }, (_, i) => call("suggest_fixes", i + 1));
const TOKENS = { ada: "a".repeat(40), bob: "b".repeat(40) };
const auth = () => new Auth(readAuthConfig({ TABSTOP_ACCESS_TOKENS: Object.entries(TOKENS).map(([n, t]) => `${n}:${createHash("sha256").update(t).digest("hex")}`).join() }));

/** A server whose audits last until they are let go. */
async function serve({ limits, ...options }) {
  const jobs = [];
  const run = (_name, _args, signal) => new Promise((resolve, reject) => {
    const job = { finish: () => resolve({ output: "", applied: [], todos: [] }), fail: reject, aborted: false };
    jobs.push(job); signal?.addEventListener("abort", () => { job.aborted = true; });
  });
  const server = createHttpServer({ run, limits: limits && new Limits(limits), ...options }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const post = (body, h = {}, signal) => fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", signal, body: JSON.stringify(body), headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...h } });
  const status = async (...a) => { const r = await post(...a); await r.text(); return r.status; };
  const until = async cond => { for (let i = 0; i < 200 && !cond(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(cond()); };
  return { port, post, status, jobs, until, stop: () => { server.closeAllConnections(); server.close(); } };
}
const as = name => ({ authorization: `Bearer ${TOKENS[name]}` });

test("requests per minute: a burst, then a steady rate, for each client apart", () => {
  const c = clock(), l = new Limits({ perMinute: 6, now: c.now });
  assert.deepEqual(Array.from({ length: 7 }, () => l.take("a")), [0, 0, 0, 0, 0, 0, 10]);
  assert.equal(l.take("b"), 0);
  c.t += 9_000; assert.equal(l.take("a"), 1);
  c.t += 1_000; assert.equal(l.take("a"), 0); assert.equal(l.take("a"), 10);
  c.t += 60 * MINUTE; assert.deepEqual(Array.from({ length: 7 }, () => l.take("a")).filter(Boolean).length, 1, "waiting longer saves up no more than a minute's worth");
  l.charge("b", 20); assert.ok(l.take("b") > 100, "a batch counts in full");
});

test("audits: at most so many at once and a day", () => {
  const c = clock(), l = new Limits({ perMinute: 1000, concurrent: 2, daily: 3, now: c.now });
  const both = l.startAudits("a", 2);
  assert.match(l.startAudits("a", 1).message, /at once/);
  assert.ok("release" in l.startAudits("b", 1));
  both.release();
  c.t += 1000;
  const third = l.startAudits("a", 1); third.release();
  const refused = l.startAudits("a", 1);
  assert.match(refused.message, /Daily/); assert.equal(refused.retryAfter, DAY / 1000 - 1);
  third.refund();
  l.startAudits("a", 1).release();
  c.t += DAY; assert.ok("release" in l.startAudits("a", 2));
});

test("the number of clients remembered is bounded, and flooding it does not reset a limit", () => {
  const c = clock(), l = new Limits({ perMinute: 10, concurrent: 2, daily: 5, maxClients: 100, now: c.now });
  for (let i = 0; i < 10; i++) l.take("spent");
  const { release } = l.startAudits("busy", 1);
  for (let i = 0; i < 5; i++) l.startAudits("quota", 1).release();
  for (let i = 0; i < 5000; i++) l.take(`flood-${i}`);
  assert.ok(l.size <= 100, String(l.size));
  assert.ok(l.take("spent") > 0); assert.match(l.startAudits("quota", 1).message, /Daily/);
  release(); assert.ok("release" in l.startAudits("busy", 2));
});

test("addresses: IPv6 counts by /64, IPv4 in any spelling as itself", () => {
  assert.equal(addressKey("2001:db8:1:2:3:4:5:6"), addressKey("2001:0DB8:1:2::9"));
  assert.notEqual(addressKey("2001:db8:1:2::1"), addressKey("2001:db8:1:3::1"));
  for (const ip of ["192.0.2.1", "::ffff:192.0.2.1", "::ffff:c000:201", "0:0:0:0:0:ffff:192.0.2.1"]) assert.equal(addressKey(ip), "192.0.2.1");
  assert.equal(addressKey("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.notEqual(addressKey("::1"), addressKey("::ffff:0.0.0.1"));
});

test("X-Forwarded-For: only what the trusted proxies appended is believed", () => {
  const from = (xff, hops) => clientAddress({ socket: { remoteAddress: "10.0.0.9" }, headers: xff === undefined ? {} : { "x-forwarded-for": xff } }, hops);
  assert.equal(from("1.1.1.1", 0), "10.0.0.9");
  assert.equal(from("1.1.1.1", 1), "1.1.1.1");
  assert.equal(from("6.6.6.6, 1.1.1.1", 1), "1.1.1.1");
  assert.equal(from("6.6.6.6, 1.1.1.1, 10.0.0.8", 2), "1.1.1.1");
  assert.equal(from("6.6.6.6, 1.1.1.1:4711", 1), "1.1.1.1");
  assert.equal(from("[2001:db8::1]:99", 1), "2001:db8:0:0::/64"); assert.equal(from("2001:db8::1", 1), "2001:db8:0:0::/64");
  for (const [xff, hops] of [[undefined, 1], ["", 1], ["1.1.1.1", 2], ["1.1.1.1, unknown", 1], ["1.1.1.1,", 1], ["1.1.1.1, x:y", 1]]) assert.equal(from(xff, hops), "10.0.0.9", xff);
});

test("every audit in a batch counts", () => {
  assert.equal(countAudits(call("audit_url")), 1); assert.equal(countAudits(call("made_up")), 1);
  assert.equal(countAudits([call("audit_url"), call("list_standards"), list, call("audit_html"), null, 1, "x", [], {}, { method: "tools/call" }]), 3);
  for (const odd of [null, 1, "tools/call", [], {}, list]) assert.equal(countAudits(odd), 0);
});

test("HTTP: too many requests get a 429 with Retry-After, per client, and recover", async () => {
  const c = clock(), s = await serve({ auth: auth(), limits: { perMinute: 2, now: c.now } });
  try {
    assert.deepEqual([await s.status(list, as("ada")), await s.status(call("list_standards"), as("ada"))], [200, 200]);
    const r = await s.post(list, as("ada"));
    assert.equal(r.status, 429); assert.equal(r.headers.get("retry-after"), "30");
    const body = await r.json(); assert.equal(body.jsonrpc, "2.0"); assert.equal(body.id, null); assert.equal(typeof body.error.code, "number");
    assert.equal(await s.status(list, as("bob")), 200, "same address, another client");
    c.t += 30_000; assert.equal(await s.status(list, as("ada")), 200); assert.equal(await s.status(list, as("ada")), 429);
    c.t += MINUTE; assert.equal(await s.status([list, { ...list, id: 2 }, { ...list, id: 3 }, { ...list, id: 4 }], as("ada")), 200);
    c.t += MINUTE; assert.equal(await s.status(list, as("ada")), 429, "the batch counted as four");
  } finally { s.stop(); }
});

test("HTTP: one client's audits leave room for others, and cheap calls stay possible", async () => {
  const c = clock(), s = await serve({ auth: auth(), limits: { perMinute: 1000, concurrent: 2, daily: 4, now: c.now } });
  try {
    const running = s.status(audits(2), as("ada"));
    await s.until(() => s.jobs.length === 2);
    const r = await s.post(call("suggest_fixes"), as("ada"));
    assert.equal(r.status, 429); assert.ok(+r.headers.get("retry-after") > 0); assert.match((await r.json()).error.message, /at once/);
    assert.equal(await s.status([list, call("list_standards", 2)], as("ada")), 200);
    const bob = s.status(call("suggest_fixes"), as("bob"));
    await s.until(() => s.jobs.length === 3);
    s.jobs.forEach(j => j.finish()); assert.deepEqual(await Promise.all([running, bob]), [200, 200]);
    assert.equal(await s.status(audits(3), as("ada")), 400, "can never be allowed, so no Retry-After");

    // A place is free only when the audit has stopped, not when the client hangs up.
    const ac = new AbortController(), gone = s.post(call("suggest_fixes"), as("ada"), ac.signal).catch(() => {});
    await s.until(() => s.jobs.length === 4); ac.abort(); await gone; await s.until(() => s.jobs[3].aborted);
    assert.equal(await s.status(audits(2), as("ada")), 429);
    s.jobs[3].fail(new Error("cancelled")); await new Promise(r => setImmediate(r));
    // Being turned away by a full server costs none of the day's audits.
    const busy = s.status(call("suggest_fixes"), as("ada")); await s.until(() => s.jobs.length === 5);
    s.jobs[4].fail(new BusyError()); await busy;
    const last = s.status(call("suggest_fixes"), as("ada")); await s.until(() => s.jobs.length === 6);
    s.jobs[5].finish(); assert.equal(await last, 200);
    const spent = await s.post(call("suggest_fixes"), as("ada"));
    assert.equal(spent.status, 429); assert.equal(spent.headers.get("retry-after"), "86400");
    assert.equal(await s.status(call("list_standards"), as("ada")), 200);
    c.t += DAY; const next = s.status(call("suggest_fixes"), as("ada")); await s.until(() => s.jobs.length === 7); s.jobs[6].finish(); assert.equal(await next, 200);
  } finally { s.stop(); }
});

test("HTTP: requests queued behind one another on a dropped connection give their places back", async () => {
  const s = await serve({ limits: { perMinute: 1000, concurrent: 3 } });
  try {
    const body = JSON.stringify(call("suggest_fixes"));
    const c = net.connect(s.port, "127.0.0.1"); await once(c, "connect");
    c.write(`POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${body.length}\r\n\r\n${body}`.repeat(3));
    await s.until(() => s.jobs.length === 3);
    assert.equal(await s.status(call("suggest_fixes")), 429);
    c.destroy(); await s.until(() => s.jobs.every(j => j.aborted));
    s.jobs.forEach(j => j.fail(new Error("cancelled"))); await new Promise(r => setImmediate(r));
    const again = s.status(audits(3)); await s.until(() => s.jobs.length === 6);
    s.jobs.forEach(j => j.finish()); assert.equal(await again, 200);
  } finally { s.stop(); }
});

test("HTTP: failed sign-ins are held off by address, before the token is looked at", async () => {
  const c = clock(), a = auth(), seen = mock.method(a, "authenticate");
  const s = await serve({ auth: a, failures: new Limits({ perMinute: 3, now: c.now }), limits: { perMinute: 1000 }, proxyHops: 1 });
  try {
    const from = (xff, authorization) => s.status(list, { "x-forwarded-for": xff, ...(authorization ? { authorization } : {}) });
    for (let i = 0; i < 5; i++) assert.equal(await from("1.1.1.1"), 401, "asking without a token is not a failure");
    for (let i = 0; i < 5; i++) assert.equal(await from("1.1.1.1", as("ada").authorization), 200);
    for (let i = 0; i < 3; i++) assert.equal(await from(`${i}.6.6.6, 1.1.1.1`, "Bearer wrong"), 401);
    const looked = seen.mock.callCount();
    assert.equal(await from("9.6.6.6, 1.1.1.1", "Bearer wrong"), 429, "a made-up address on the left does not help");
    assert.equal(seen.mock.callCount(), looked);
    assert.equal(await from("1.1.1.1", as("ada").authorization), 200, "a right static token is not locked out with its address");
    assert.equal(await from("2.2.2.2", as("ada").authorization), 200);
    c.t += 20_000; assert.equal(await from("1.1.1.1", as("ada").authorization), 200);
  } finally { s.stop(); }
});

test("HTTP: without authentication clients are told apart by address, and by a forwarded one only when asked to", async () => {
  const log = mock.method(console, "error", () => {});
  const direct = await serve({ limits: { perMinute: 2 } }), proxied = await serve({ limits: { perMinute: 2 }, proxyHops: 1 }), none = await serve({});
  try {
    const xff = ip => ({ "x-forwarded-for": ip });
    assert.deepEqual([await direct.status(list, xff("1.1.1.1")), await direct.status(list, xff("2.2.2.2")), await direct.status(list, xff("3.3.3.3"))], [200, 200, 429]);
    assert.equal(log.mock.callCount(), 1); assert.match(log.mock.calls[0].arguments[0], /TABSTOP_TRUSTED_PROXY_HOPS/);
    assert.deepEqual([await proxied.status(list, xff("1.1.1.1")), await proxied.status(list, xff("1.1.1.1")), await proxied.status(list, xff("1.1.1.1")), await proxied.status(list, xff("2.2.2.2"))], [200, 200, 429, 200]);
    for (let i = 0; i < 80; i++) assert.equal(await none.status(list), 200);
  } finally { log.mock.restore(); for (const s of [direct, proxied, none]) s.stop(); }
});

test("HTTP: a refused request's body is not read into memory", async () => {
  const s = await serve({ auth: auth(), limits: { perMinute: 1000 } });
  try {
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: s.port, path: "/mcp", method: "POST" }, r => { resolve(r.statusCode); req.destroy(); });
      req.on("error", reject); req.write("{"); // never ended
    });
    assert.equal(status, 401);
  } finally { s.stop(); }
});
