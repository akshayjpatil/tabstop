import { test, after } from "node:test";
import assert from "node:assert";
import http from "node:http";
import net from "node:net";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createNetwork, egressProxy, fetchPage, isOwnAddress, isPublicAddress, startGuardProxy } from "../dist/net.js";

const servers = [];
async function serve(handler, host = "127.0.0.1") {
  const s = http.createServer(handler);
  s.hits = 0; s.on("request", () => s.hits++);
  s.listen(0, host); await once(s, "listening");
  servers.push(s);
  s.url = `http://${host.includes(":") ? `[${host}]` : host}:${s.address().port}`;
  return s;
}
after(() => servers.forEach(s => { s.closeAllConnections(); s.close(); }));
const html = (res, body = "<title>ok</title>", headers = {}) => { res.writeHead(200, { "content-type": "text/html", ...headers }); res.end(body); };
// Request data echoed back for a test to read: escaped in an HTML page, or sent as plain text.
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const text = (res, body) => { res.writeHead(200, { "content-type": "text/plain" }); res.end(body); };
const guarded = { allowPrivateNetwork: false };
// Stand-in policy so the guarded path can be exercised against a local server: only 127.0.0.1 counts as public.
const only127001 = ip => ip === "127.0.0.1";

test("isPublicAddress refuses every non-public range and embedded form", () => {
  for (const ip of ["0.0.0.0", "0.1.2.3", "10.0.0.1", "100.64.0.1", "100.100.100.200", "127.0.0.1", "127.255.0.9", "169.254.169.254",
    "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.19.9.9", "198.51.100.1", "203.0.113.1",
    "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255", "168.63.129.16",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:a9fe:a9fe", "::127.0.0.1", "64:ff9b::10.0.0.1", "64:ff9b::a9fe:a9fe", "64:ff9b:1::1",
    "2002:7f00:1::", "2002:a00:1::1", "2001::1", "2001:db8::1", "3fff::1", "fc00::1", "fd00:ec2::254", "fe80::1", "fe80::1%eth0", "fec0::1", "ff02::1", "100::1",
    "", "localhost", "127.1", "2130706433"])
    assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["1.1.1.1", "8.8.8.8", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "192.169.0.1", "198.20.0.1", "223.255.255.255",
    "2606:4700:4700::1111", "2a00:1450::1", "::ffff:8.8.8.8", "64:ff9b::8.8.8.8"])
    assert.equal(isPublicAddress(ip), true, ip);
});

test("this machine's own public address is recognised in every spelling", () => {
  const own = { eth0: [{ address: "8.8.4.4", family: "IPv4" }, { address: "2606:4700::5", family: "IPv6" }] };
  for (const ip of ["8.8.4.4", "::ffff:8.8.4.4", "::ffff:808:404", "2606:4700::5", "2606:4700:0:0:0:0:0:5"]) assert.equal(isOwnAddress(ip, own), true, ip);
  for (const ip of ["8.8.8.8", "2606:4700::6"]) assert.equal(isOwnAddress(ip, own), false, ip);
  assert.equal(isOwnAddress("127.0.0.1"), true);
});

test("guarded fetchPage refuses loopback and odd literals without connecting", async () => {
  const s = await serve((_q, r) => html(r));
  const port = s.address().port;
  for (const host of ["127.0.0.1", "localhost", "2130706433", "0x7f.1", "0177.0.0.1", "127.1", "0", "[::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::]", "[64:ff9b::7f00:1]"])
    await assert.rejects(fetchPage(`http://${host}:${port}/`, guarded), /not a public address/, host);
  assert.equal(s.hits, 0);
  assert.match((await fetchPage(s.url)).html, /ok/);
});

test("guard checks the address actually connected to, so rebinding cannot bypass it", async () => {
  const s = await serve((_q, r) => html(r, "secret"));
  let calls = 0;
  const lookup = async () => (++calls === 1 ? [{ address: "8.8.8.8", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]);
  // First answer looks public; one resolution per connection means there is no second answer to race with.
  const seen = [];
  const n = createNetwork({ lookup, isAllowed: ip => { seen.push(ip); return false; } });
  await assert.rejects(n.fetchPage(`http://rebind.test:${s.address().port}/`, guarded), /not a public address/);
  assert.deepEqual(seen, ["8.8.8.8"]);
  assert.equal(calls, 1);
  await assert.rejects(createNetwork({ lookup }).fetchPage(`http://rebind.test:${s.address().port}/`, guarded), /not a public address/);
  assert.equal(s.hits, 0);
});

test("a name with public and private answers only ever connects to the public one", async () => {
  const s = await serve((_q, r) => html(r));
  const n = createNetwork({ lookup: async () => [{ address: "127.0.0.2", family: 4 }, { address: "127.0.0.1", family: 4 }], isAllowed: only127001 });
  assert.match((await n.fetchPage(`http://mixed.test:${s.address().port}/`, guarded)).html, /ok/);
});

test("guard applies at every redirect hop", async () => {
  const inner = await serve((_q, r) => html(r, "secret"), "::1");
  const outer = await serve((_q, r) => { r.writeHead(302, { location: inner.url + "/meta" }); r.end(); });
  await assert.rejects(createNetwork({ isAllowed: only127001 }).fetchPage(outer.url, guarded), /not a public address/);
  assert.equal(inner.hits, 0);
  assert.equal((await fetchPage(outer.url)).finalUrl, inner.url + "/meta");
});

test("fetchPage: schemes, credentials, status, redirects, content type", async () => {
  const s = await serve((q, r) => {
    if (q.url === "/loop") return r.writeHead(302, { location: "/loop" }).end();
    if (q.url === "/rel") return r.writeHead(301, { location: "sub/ok" }).end();
    if (q.url === "/file") return r.writeHead(302, { location: "file:///etc/passwd" }).end();
    if (q.url === "/pdf") return r.writeHead(200, { "content-type": "application/pdf" }).end("%PDF");
    if (q.url === "/404") return r.writeHead(404).end("no");
    html(r, escapeHtml(q.headers["user-agent"]));
  });
  for (const u of ["file:///etc/passwd", "ftp://x/", "data:text/html,x", "javascript:1"]) await assert.rejects(fetchPage(u), /http/i, u);
  await assert.rejects(fetchPage("nonsense"), /Invalid URL/);
  await assert.rejects(fetchPage(s.url.replace("//", "//u:p@")), /credentials/i);
  await assert.rejects(fetchPage(s.url + "/loop"), /redirects/i);
  await assert.rejects(fetchPage(s.url + "/file"), /http/i);
  await assert.rejects(fetchPage(s.url + "/404"), /404/);
  await assert.rejects(fetchPage(s.url + "/pdf"), /application\/pdf/);
  const ok = await fetchPage(s.url + "/rel");
  assert.equal(ok.finalUrl, s.url + "/sub/ok");
  assert.match(ok.html, /^tabstop\/\d/);
});

test("fetchPage caps size (also after decompression) and time", async () => {
  const big = "x".repeat(200_000);
  const s = await serve((q, r) => {
    if (q.url === "/hang") return;
    if (q.url === "/drip") { r.writeHead(200, { "content-type": "text/html" }); r.write("a"); return; }
    if (q.url === "/gz") return html(r, gzipSync(big), { "content-encoding": "gzip" });
    html(r, big);
  });
  const n = createNetwork({ maxBytes: 100_000, timeoutMs: 300 });
  await assert.rejects(n.fetchPage(s.url), /larger than/);
  await assert.rejects(n.fetchPage(s.url + "/gz"), /larger than/);
  await assert.rejects(n.fetchPage(s.url + "/hang"), /Timed out/);
  await assert.rejects(n.fetchPage(s.url + "/drip"), /Timed out/);
  assert.equal((await fetchPage(s.url + "/gz")).html, big);
});

test("fetchPage decodes charset from header, BOM and meta", async () => {
  const s = await serve((q, r) => {
    if (q.url === "/header") return html(r, Buffer.from([0xe9]), { "content-type": "text/html; charset=ISO-8859-1" });
    if (q.url === "/meta") return html(r, Buffer.concat([Buffer.from('<meta charset="shift_jis">'), Buffer.from([0x82, 0xa0])]));
    if (q.url === "/bom") return html(r, Buffer.from("\ufeffé", "utf16le"));
    if (q.url === "/bad") return html(r, "é", { "content-type": "text/html; charset=nope" });
    html(r, "é");
  });
  assert.equal((await fetchPage(s.url + "/header")).html, "é");
  assert.match((await fetchPage(s.url + "/meta")).html, /あ$/);
  assert.equal((await fetchPage(s.url + "/bom")).html, "é");
  assert.equal((await fetchPage(s.url + "/bad")).html, "é");
  assert.equal((await fetchPage(s.url)).html, "é");
});

/** Raw request to a proxy; resolves with everything received until close or `until` matches. */
function raw(proxyUrl, payload, until) {
  const { hostname, port } = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const c = net.connect(+port, hostname, () => c.write(payload));
    let buf = "";
    c.on("data", d => { buf += d; if (until?.test(buf)) { resolve(buf); c.destroy(); } });
    c.on("close", () => resolve(buf)); c.on("error", reject);
    setTimeout(() => { c.destroy(); reject(new Error("raw timeout: " + buf)); }, 5000).unref();
  });
}

test("guard proxy blocks non-public targets for HTTP and CONNECT", async () => {
  const s = await serve((_q, r) => html(r, "secret"));
  const port = s.address().port;
  const p = await startGuardProxy();
  try {
    assert.equal(new URL(p.url).hostname, "127.0.0.1");
    for (const h of ["127.0.0.1", "localhost", "127.1", "2130706433", "[::1]", "[::ffff:127.0.0.1]", "169.254.169.254"]) {
      assert.match(await raw(p.url, `CONNECT ${h}:${port} HTTP/1.1\r\nHost: x\r\n\r\n`), /^HTTP\/1.1 403/, h);
      const r = await raw(p.url, `GET http://${h}:${port}/ HTTP/1.1\r\nHost: public.example\r\nConnection: close\r\n\r\n`);
      assert.match(r, /^HTTP\/1.1 403/, h);
      assert.match(r, /x-tabstop-blocked: 1/i);
    }
    assert.equal(s.hits, 0);
  } finally { await p.close(); }
});

test("guard proxy forwards allowed HTTP and CONNECT, and applies the guard per hop", async () => {
  const s = await serve((q, r) => text(r, `${q.method} ${q.url} ${q.headers.host} pc=${q.headers["proxy-connection"]}`));
  const p = await createNetwork({ isAllowed: only127001, lookup: async h => [{ address: h === "good.test" ? "127.0.0.1" : "127.0.0.2", family: 4 }] }).startGuardProxy();
  const port = s.address().port;
  try {
    const r = await raw(p.url, `GET http://good.test:${port}/a?b HTTP/1.1\r\nHost: spoofed\r\nProxy-Connection: keep-alive\r\nConnection: close\r\n\r\n`);
    assert.match(r, new RegExp(`GET /a\\?b good.test:${port} pc=undefined`));
    assert.match(await raw(p.url, `CONNECT good.test:${port} HTTP/1.1\r\n\r\nGET /t HTTP/1.1\r\nHost: h\r\nConnection: close\r\n\r\n`), /200 Connection Established[\s\S]*GET \/t h/i);
    assert.match(await raw(p.url, `CONNECT bad.test:${port} HTTP/1.1\r\n\r\n`), /^HTTP\/1.1 403/);
  } finally { await p.close(); }
});

test("guard proxy survives junk, resets and dead upstreams; close drops open sockets", async () => {
  const dead = net.createServer(c => c.destroy()).listen(0, "127.0.0.1"); await once(dead, "listening");
  const hold = net.createServer(c => c.on("error", () => {})).listen(0, "127.0.0.1"); await once(hold, "listening");
  const p = await createNetwork({ isAllowed: only127001 }).startGuardProxy();
  const { port } = new URL(p.url);
  for (const junk of ["\0\0\0garbage\r\n\r\n", "GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n", "CONNECT nonsense HTTP/1.1\r\n\r\n",
    "CONNECT a@b:80 HTTP/1.1\r\n\r\n", "CONNECT x:99999 HTTP/1.1\r\n\r\n", "GET ftp://x/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
    `GET http://127.0.0.1:${dead.address().port}/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`])
    assert.match(await raw(p.url, junk), /^HTTP\/1.1 (4|5)\d\d/, junk);
  for (let i = 0; i < 5; i++) { const c = net.connect(+port, "127.0.0.1"); c.on("error", () => {}); await once(c, "connect"); c.write(`CONNECT 127.0.0.1:${hold.address().port} HTTP/1.1\r\n\r\n`); c.resetAndDestroy(); }
  const c = net.connect(+port, "127.0.0.1"); c.on("error", () => {});
  await once(c, "connect");
  c.write(`CONNECT 127.0.0.1:${hold.address().port} HTTP/1.1\r\n\r\n`);
  assert.match(String(await once(c, "data")), /200/);
  const closed = once(c, "close");
  await p.close(); await closed; await p.close();
  dead.close(); await new Promise(r => hold.close(r));
});

test("through an upstream proxy: HTTP and CONNECT go by way of it, its refusals stay refusals, and no other route is taken", async () => {
  const site = http.createServer((q, r) => r.end(`<title>${q.headers.host}</title>`)).listen(0, "127.0.0.1");
  await once(site, "listening");
  const port = site.address().port, asked = [];
  // The upstream one alone can resolve these names, so an answer proves the way through it was taken.
  const upstream = await createNetwork({ isAllowed: ip => ip === "127.0.0.1", lookup: async h => { asked.push(h); return [{ address: h === "good.test" ? "127.0.0.1" : "10.0.0.1", family: 4 }]; } }).startGuardProxy();
  const inner = createNetwork({ upstream: upstream.url, lookup: async () => { throw new Error("looked up here"); } });
  const guarded = { allowPrivateNetwork: false };
  const gate = await inner.startGuardProxy();
  try {
    assert.match((await inner.fetchPage(`http://good.test:${port}/`, guarded)).html, /good\.test/);
    await assert.rejects(inner.fetchPage(`http://bad.test:${port}/`, guarded), /not a public address/);
    await assert.rejects(inner.fetchPage(`https://bad.test:${port}/`, guarded), /not a public address/);
    await assert.rejects(inner.fetchPage(`http://10.1.2.3/`, guarded), /not a public address/);

    const through = path => new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: new URL(gate.url).port, path }, r => { let body = ""; r.on("data", c => body += c); r.on("end", () => resolve([r.statusCode, body])); }).on("error", reject);
    });
    assert.equal((await through(`http://good.test:${port}/`))[0], 200);
    assert.equal((await through(`http://bad.test:${port}/`))[0], 403);
    const connect = authority => new Promise((resolve, reject) => {
      http.request({ host: "127.0.0.1", port: new URL(gate.url).port, method: "CONNECT", path: authority }).on("connect", (r, socket) => {
        if (r.statusCode !== 200) { socket.destroy(); return resolve([r.statusCode]); }
        let body = ""; socket.on("data", c => body += c); socket.on("end", () => resolve([200, body]));
        socket.write(`GET / HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n\r\n`);
      }).on("error", reject).end();
    });
    assert.match((await connect(`good.test:${port}`))[1], /<title>good\.test/);
    assert.equal((await connect(`bad.test:${port}`))[0], 403);
    assert.ok(asked.includes("good.test"));
    await gate.cut();
    await assert.rejects(through(`http://good.test:${port}/`));
  } finally {
    await gate.close(); await upstream.close(); site.close();
  }
});

test("the egress proxy setting is a plain http address", () => {
  assert.deepEqual(egressProxy("http://egress:3128"), { host: "egress", port: 3128 });
  assert.equal(egressProxy(""), undefined);
  for (const bad of ["egress:3128", "https://egress:3128", "http://user:pw@egress:3128", "http://egress:3128/path"]) assert.throws(() => egressProxy(bad), /TABSTOP_EGRESS_PROXY/, bad);
});

test("egress.js refuses private addresses and forwards the way in", async () => {
  const site = http.createServer((q, r) => r.end("inside")).listen(0, "127.0.0.1");
  await once(site, "listening");
  const free = async () => { const s = net.createServer().listen(0, "127.0.0.1"); await once(s, "listening"); const p = s.address().port; s.close(); return p; };
  const proxy = await free(), inward = await free();
  const child = spawn(process.execPath, [fileURLToPath(new URL("../dist/egress.js", import.meta.url))], {
    env: { ...process.env, TABSTOP_EGRESS_HOST: "127.0.0.1", TABSTOP_EGRESS_PORT: String(proxy), TABSTOP_FORWARD: `${inward}=127.0.0.1:${site.address().port}`, TABSTOP_EGRESS_PROXY: "http://nowhere:1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    await once(child.stderr, "data");
    let body;
    for (let i = 0; i < 100 && body === undefined; i++) body = await fetch(`http://127.0.0.1:${inward}/`).then(r => r.text(), () => new Promise(r => setTimeout(r, 50)));
    assert.equal(body, "inside");
    const status = await new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port: proxy, path: `http://127.0.0.1:${site.address().port}/` }, r => { r.resume(); resolve(r.statusCode); }).on("error", reject));
    assert.equal(status, 403);
  } finally {
    child.kill(); site.close();
  }
});
