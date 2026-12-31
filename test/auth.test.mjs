import { mock, test } from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exportJWK, exportSPKI, generateKeyPair, SignJWT } from "jose";
import { Auth, readAuthConfig } from "../dist/auth.js";
import { Limits } from "../dist/limits.js";
import { createHttpServer } from "../dist/mcp.js";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const RESOURCE = "https://tabstop.example.com/mcp";
const META = "https://tabstop.example.com/.well-known/oauth-protected-resource/mcp";
const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
const sha = s => createHash("sha256").update(s).digest("hex");

/** An authorization server that only publishes: metadata at `metadataPath`, and the public halves of `keys`. */
async function authorizationServer({ path = "", metadataPath = `/.well-known/oauth-authorization-server${path}`, ...over } = {}) {
  const as = { keys: [], status: 200, hits: [] };
  const server = http.createServer((q, r) => {
    as.hits.push(q.url);
    const body = as.status !== 200 ? {} : q.url === metadataPath ? { issuer: as.issuer, jwks_uri: `${as.base}/jwks`, ...over } : q.url === "/jwks" ? { keys: as.keys.map(k => k.jwk) } : null;
    r.writeHead(body ? as.status : 404, { "content-type": "application/json" }).end(JSON.stringify(body));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  as.base = `http://127.0.0.1:${server.address().port}`; as.issuer = as.base + path;
  as.addKey = async (kid, alg = "RS256") => {
    const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true });
    const key = { kid, alg, publicKey, privateKey, jwk: { ...await exportJWK(publicKey), kid, alg, use: "sig" } };
    as.keys.push(key); return key;
  };
  as.token = (claims = {}, { key = as.keys[0], header = {} } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ iss: as.issuer, aud: RESOURCE, sub: "user-1", exp: now + 300, ...claims }).setProtectedHeader({ alg: key.alg, kid: key.kid, ...header }).sign(key.privateKey);
  };
  as.stop = () => { server.closeAllConnections(); server.close(); };
  await as.addKey("k1");
  return as;
}

async function serve(options) {
  const server = createHttpServer(options).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const post = (token, body = list, h = {}, path = "/mcp") => fetch(url + path, { method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...h } });
  return { url, post, stop: () => { server.closeAllConnections(); server.close(); } };
}
const oauth = (as, over = {}) => new Auth({ tokens: [], oauth: { issuer: as.issuer, resource: RESOURCE, scopes: [], ...over } });
/** Collects what is logged while `work` runs. */
async function logged(work) {
  const m = mock.method(console, "error", () => {});
  try { await work(); return m.mock.calls.map(c => c.arguments.join(" ")).join("\n"); } finally { m.mock.restore(); }
}

test("OAuth: a token for this server is accepted, anything else is refused without echoing it", async () => {
  const as = await authorizationServer(), other = await authorizationServer();
  const s = await serve({ auth: oauth(as) });
  const now = Math.floor(Date.now() / 1000);
  try {
    assert.equal((await s.post(await as.token())).status, 200);
    assert.equal((await s.post(await as.token({ aud: ["https://other.example", RESOURCE] }))).status, 200);
    assert.equal((await s.post(await as.token({ exp: now - 10, nbf: now + 10 }))).status, 200, "within the clock skew");
    assert.equal((await s.post(null, list, { authorization: `bearer ${await as.token()}` })).status, 200, "the scheme is not case-sensitive");
    for (const [why, token] of Object.entries({
      "wrong audience": await as.token({ aud: "https://other.example/mcp" }),
      "audience that only starts the same": await as.token({ aud: RESOURCE + "2" }),
      "no audience": await as.token({ aud: undefined }),
      "wrong issuer": await as.token({ iss: other.issuer }),
      "issuer with a slash added": await as.token({ iss: as.issuer + "/" }),
      expired: await as.token({ exp: now - 60 }),
      "no expiry": await as.token({ exp: undefined }),
      "not valid yet": await as.token({ nbf: now + 120 }),
      "no subject": await as.token({ sub: undefined }),
      "empty subject": await as.token({ sub: "" }),
      "signed by another server under our key's name": await other.token({ iss: as.issuer }),
      "a critical extension we do not know": await as.token({}, { header: { crit: ["exp"], exp: 1 } }).catch(() => "a.b.c"),
      "not a JWT": "x".repeat(40),
    })) {
      const r = await s.post(token), body = await r.text();
      assert.equal(r.status, 401, why);
      assert.match(r.headers.get("www-authenticate"), /^Bearer error="invalid_token", error_description="[^"]+", resource_metadata="https:\/\/tabstop\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"$/, why);
      assert.equal(JSON.parse(body).jsonrpc, "2.0"); assert.ok(!body.includes(token.slice(0, 20)), why);
    }
  } finally { s.stop(); as.stop(); other.stop(); }
});

test("OAuth: unsigned tokens and tokens signed with the public key as a shared secret are refused", async () => {
  const as = await authorizationServer(), s = await serve({ auth: oauth(as) });
  try {
    const [, payload, signature] = (await as.token()).split(".");
    const enc = o => Buffer.from(JSON.stringify(o)).toString("base64url");
    for (const alg of ["none", "None", "NONE", ""]) for (const sig of ["", signature]) assert.equal((await s.post(`${enc({ alg, kid: "k1" })}.${payload}.${sig}`)).status, 401, alg);
    const { publicKey, jwk } = as.keys[0];
    for (const secret of [await exportSPKI(publicKey), (await exportSPKI(publicKey)).trim(), JSON.stringify(jwk), jwk.n])
      assert.equal((await s.post(await new SignJWT({ iss: as.issuer, aud: RESOURCE, sub: "x" }).setExpirationTime("5m").setProtectedHeader({ alg: "HS256", kid: "k1" }).sign(Buffer.from(secret)))).status, 401);
    // A key of the attacker's own, offered in the token.
    const mine = await generateKeyPair("RS256", { extractable: true });
    const token = await new SignJWT({ iss: as.issuer, aud: RESOURCE, sub: "x" }).setExpirationTime("5m").setProtectedHeader({ alg: "RS256", jwk: await exportJWK(mine.publicKey), jku: "http://127.0.0.1:1/jwks" }).sign(mine.privateKey);
    assert.equal((await s.post(token)).status, 401);
    // Even a shared secret that the server itself publishes is not used.
    as.keys.push({ jwk: { kty: "oct", kid: "hs", alg: "HS256", k: Buffer.alloc(32, 1).toString("base64url") } });
    const fresh = await serve({ auth: oauth(as) });
    try { assert.equal((await fresh.post(await new SignJWT({ iss: as.issuer, aud: RESOURCE, sub: "x" }).setExpirationTime("5m").setProtectedHeader({ alg: "HS256", kid: "hs" }).sign(Buffer.alloc(32, 1)))).status, 401); } finally { fresh.stop(); }
  } finally { s.stop(); as.stop(); }
});

test("OAuth: other public-key algorithms work, and rotated keys are picked up without hammering the server", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const as = await authorizationServer(), s = await serve({ auth: oauth(as) });
  try {
    await as.addKey("e1", "ES256"); await as.addKey("d1", "EdDSA");
    for (const key of as.keys) assert.equal((await s.post(await as.token({}, { key }))).status, 200, key.alg);
    const rotated = await as.addKey("k2");
    as.keys.shift();
    const fetches = () => as.hits.filter(u => u === "/jwks").length;
    for (let i = 0; i < 5; i++) assert.equal((await s.post(await as.token({}, { key: rotated }))).status, 401, "keys were fetched moments ago");
    assert.equal(fetches(), 1);
    mock.timers.tick(31_000);
    assert.equal((await s.post(await as.token({}, { key: rotated }))).status, 200);
    for (let i = 0; i < 5; i++) assert.equal((await s.post(await as.token({}, { header: { kid: `made-up-${i}` } }))).status, 401);
    assert.equal(fetches(), 2);
  } finally { mock.timers.reset(); s.stop(); as.stop(); }
});

test("OAuth: a missing scope is a 403 that names it", async () => {
  const as = await authorizationServer(), s = await serve({ auth: oauth(as, { scopes: ["audit", "read"] }) });
  try {
    for (const claims of [{}, { scope: "audit" }, { scope: "audit readonly" }, { scp: ["read"] }, { scope: 7 }]) {
      const r = await s.post(await as.token(claims));
      assert.equal(r.status, 403);
      assert.equal(r.headers.get("www-authenticate"), `Bearer error="insufficient_scope", error_description="The access token lacks a required scope.", scope="audit read", resource_metadata="${META}"`);
    }
    for (const claims of [{ scope: "x read audit" }, { scp: "audit read" }, { scp: ["audit", "read"] }]) assert.equal((await s.post(await as.token(claims))).status, 200);
    assert.equal((await s.post()).headers.get("www-authenticate"), `Bearer scope="audit read", resource_metadata="${META}"`);
  } finally { s.stop(); as.stop(); }
});

test("OAuth: while the authorization server is down every token is refused, and it is asked only now and then", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const as = await authorizationServer(), auth = oauth(as), s = await serve({ auth, failures: new Limits({ perMinute: 3 }) });
  try {
    as.status = 500;
    const log = await logged(async () => {
      await auth.check(); // does not throw: it may come up later
      for (let i = 0; i < 6; i++) { // more than the failures allowed: these are not the client's
        const r = await s.post(await as.token());
        assert.equal(r.status, 503); assert.equal(r.headers.get("retry-after"), "10"); assert.equal((await r.json()).error.code, -32000);
      }
    });
    assert.equal(as.hits.length, 1); assert.equal(log.split("\n").length, 1); assert.match(log, /answered 500/);
    as.status = 200; mock.timers.tick(10_001);
    assert.equal((await s.post(await as.token())).status, 200);
    // Keys in the cache keep working, also while made-up key names ask for new ones. Old keys are not used for ever.
    as.status = 500; mock.timers.tick(60_000);
    await logged(async () => {
      assert.equal((await s.post(await as.token({}, { header: { kid: "made-up" } }))).status, 503);
      assert.equal((await s.post(await as.token())).status, 200);
      mock.timers.tick(600_000);
      assert.equal((await s.post(await as.token())).status, 503);
    });
  } finally { mock.timers.reset(); s.stop(); as.stop(); }
});

test("OAuth: finds the keys through each kind of metadata, and refuses a wrong issuer at start-up", async () => {
  for (const [path, metadataPath] of [["", "/.well-known/openid-configuration"], ["/t", "/.well-known/oauth-authorization-server/t"], ["/t", "/.well-known/openid-configuration/t"], ["/t/", "/t/.well-known/openid-configuration"]]) {
    const as = await authorizationServer({ path, metadataPath }), auth = oauth(as);
    try { await auth.check(); assert.match(await auth.authenticate([`Bearer ${await as.token()}`]), /^oauth:.* user-1$/); } finally { as.stop(); }
  }
  for (const [over, why] of [[{ issuer: "https://evil.example" }, /another issuer/], [{ jwks_uri: "http://evil.example/jwks" }, /https/], [{ jwks_uri: undefined }, /no metadata/], [{ metadataPath: "/elsewhere" }, /no metadata/]]) {
    const as = await authorizationServer(over);
    try { await logged(() => assert.rejects(oauth(as).check(), why)); } finally { as.stop(); }
  }
  const as = await authorizationServer({ metadataPath: "/elsewhere" }), auth = oauth(as, { jwksUrl: `${as.base}/jwks` });
  try { await auth.check(); await auth.authenticate([`Bearer ${await as.token()}`]); assert.deepEqual(as.hits, ["/jwks"]); } finally { as.stop(); }
});

test("the metadata document is public, at both places clients look", async () => {
  const as = await authorizationServer(), s = await serve({ auth: oauth(as, { scopes: ["audit"] }), allowedHosts: ["127.0.0.1"] });
  const open = await serve({}), tokens = await serve({ auth: new Auth(readAuthConfig({ TABSTOP_ACCESS_TOKENS: `ci:${sha("x")}` })) });
  try {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const r = await fetch(s.url + path);
      assert.equal(r.headers.get("content-type"), "application/json");
      assert.deepEqual(await r.json(), { resource: RESOURCE, authorization_servers: [as.issuer], bearer_methods_supported: ["header"], resource_name: "tabstop", scopes_supported: ["audit"] });
      assert.equal((await fetch(s.url + path, { method: "POST" })).status, 405);
      assert.equal((await fetch(s.url + path, { headers: { origin: "https://evil.example" } })).status, 403);
      for (const without of [open, tokens]) assert.equal((await fetch(without.url + path)).status, 404);
    }
    assert.equal((await fetch(s.url + "/.well-known/oauth-protected-resource/other")).status, 404);
    assert.deepEqual(Object.keys(await (await fetch(s.url + "/health")).json()), ["ok", "name", "version"]);
    assert.equal((await tokens.post()).headers.get("www-authenticate"), "Bearer");
  } finally { for (const x of [s, open, tokens, as]) x.stop(); }
});

test("only one well-formed Authorization header counts, never the query string", async () => {
  const secret = randomBytes(32).toString("base64"), s = await serve({ auth: new Auth(readAuthConfig({ TABSTOP_ACCESS_TOKENS: `ci:${sha(secret)}` })) });
  try {
    assert.equal((await s.post(secret)).status, 200);
    assert.equal((await s.post(null, list, {}, `/mcp?access_token=${encodeURIComponent(secret)}`)).status, 401);
    assert.equal((await s.post(null, { ...list, access_token: secret })).status, 401);
    for (const authorization of ["Bearer", "Bearer ", secret, `Basic ${Buffer.from(`ci:${secret}`).toString("base64")}`, `Bearer ${secret} x`, `Bearer ${secret},`, `Bearer "${secret}"`, `Bearer\t${secret}`]) assert.equal((await s.post(null, list, { authorization })).status, 401, authorization);
    const twice = await new Promise((resolve, reject) => http.request(s.url + "/mcp", { method: "POST", headers: ["Host", "x", "Content-Length", "0", "Authorization", `Bearer ${secret}`, "Authorization", "Bearer other"] }, r => { r.resume(); resolve(r.statusCode); }).on("error", reject).end());
    assert.equal(twice, 401);
  } finally { s.stop(); }
});

test("static tokens: from a list or a file, several per name, and never short or unhashed", async () => {
  const [a, b, c] = [1, 2, 3].map(() => randomBytes(32).toString("base64")), short = "correct-horse";
  const auth = value => new Auth(readAuthConfig({ TABSTOP_ACCESS_TOKENS: value }));
  const dir = await mkdtemp(join(tmpdir(), "tabstop-"));
  try {
    const file = join(dir, "tokens");
    await writeFile(file, `# CI, being rotated\nci:${sha(a)}\r\nci:${sha(b).toUpperCase()}\n\nada@example.com:${sha(c)}\n`);
    for (const x of [auth(file), auth(`ci:${sha(a)}, ci:${sha(b)},ada@example.com:${sha(c)}`)]) {
      assert.deepEqual(await Promise.all([a, b, c].map(t => x.authenticate([`Bearer ${t}`]))), ["token:ci", "token:ci", "token:ada@example.com"]);
      await assert.rejects(x.authenticate([`Bearer ${sha(a)}`]), { status: 401 }); // the hash is not the token
    }
    await assert.rejects(auth(`ci:${sha(short)}`).authenticate([`Bearer ${short}`]), { status: 401 });
    await writeFile(file, "# nothing yet\n");
    for (const bad of [file, join(dir, "missing"), a, `/${a}`, `ci:${a}`, `ci:${sha("")}`, `a:${sha(a)},b:${sha(a)}`, sha(a), `:${sha(a)}`])
      assert.throws(() => auth(bad), e => /TABSTOP_ACCESS_TOKENS|contains no tokens/.test(e.message) && !e.message.includes(a), bad);
  } finally { await rm(dir, { recursive: true }); }
});

test("both kinds of token can be used together", async () => {
  const as = await authorizationServer(), secret = randomBytes(32).toString("base64");
  const auth = new Auth({ ...readAuthConfig({ TABSTOP_ACCESS_TOKENS: `ci:${sha(secret)}` }), oauth: { issuer: as.issuer, resource: RESOURCE, scopes: ["audit"] } });
  try {
    assert.equal(await auth.authenticate([`Bearer ${secret}`]), "token:ci");
    assert.equal(await auth.authenticate([`Bearer ${await as.token({ scope: "audit" })}`]), `oauth:${as.issuer} user-1`);
    await assert.rejects(auth.authenticate([`Bearer ${await as.token()}`]), { status: 403 });
  } finally { as.stop(); }
});

test("half-configured or unsafe settings are refused", () => {
  const ok = { TABSTOP_OAUTH_ISSUER: "https://id.example/", TABSTOP_OAUTH_RESOURCE: RESOURCE };
  assert.equal(readAuthConfig({}), null); assert.equal(readAuthConfig({ TABSTOP_ACCESS_TOKENS: " ", TABSTOP_OAUTH_SCOPE: "" }), null);
  assert.equal(readAuthConfig(ok).oauth.issuer, "https://id.example/");
  for (const over of [{ TABSTOP_OAUTH_ISSUER: "" }, { TABSTOP_OAUTH_RESOURCE: "" }, { TABSTOP_OAUTH_ISSUER: "http://id.example" }, { TABSTOP_OAUTH_ISSUER: "id.example" }, { TABSTOP_OAUTH_ISSUER: "https://id.example?x" },
    { TABSTOP_OAUTH_RESOURCE: "http://tabstop.example.com/mcp" }, { TABSTOP_OAUTH_RESOURCE: RESOURCE + "#x" }, { TABSTOP_OAUTH_RESOURCE: RESOURCE + "?x" }, { TABSTOP_OAUTH_RESOURCE: "https://a:b@tabstop.example.com/mcp" },
    { TABSTOP_OAUTH_JWKS_URL: "ftp://id.example" }, { TABSTOP_OAUTH_SCOPE: 'a"b' }]) assert.throws(() => readAuthConfig({ ...ok, ...over }), /TABSTOP_OAUTH/, JSON.stringify(over));
  assert.throws(() => readAuthConfig({ TABSTOP_OAUTH_SCOPE: "audit" }), /TABSTOP_OAUTH_ISSUER/);
});

/** Runs the real command until it listens or exits. */
async function start(env) {
  const proc = spawn("node", ["dist/cli.js", "mcp", "--http", "--port", "0"], { cwd, env: { ...process.env, ...env } });
  let log = "";
  const code = await new Promise(resolve => { proc.stderr.on("data", d => { log += d; if (/a day\.|only this machine/.test(log)) resolve(null); }); proc.on("close", resolve); });
  return { code, log, url: `http://127.0.0.1:${/listening on :(\d+)/.exec(log)?.[1]}`, stop: () => proc.kill("SIGKILL"), text: () => log };
}

test("start-up: refuses to face other machines without authentication", async () => {
  const token = randomBytes(32).toString("base64url"), hashed = `ci:${sha(token)}`;
  for (const [env, why] of [[{ TABSTOP_HOST: "0.0.0.0" }, /refusing to listen on 0\.0\.0\.0 without authentication.*TABSTOP_ALLOW_UNAUTHENTICATED=1/], [{ TABSTOP_HOST: "::", TABSTOP_ALLOW_UNAUTHENTICATED: "0" }, /refusing/],
    [{ TABSTOP_HOST: "0.0.0.0", TABSTOP_ALLOW_UNAUTHENTICATED: "1", TABSTOP_OAUTH_ISSUER: "https://id.example" }, /TABSTOP_OAUTH_RESOURCE/], [{ TABSTOP_ACCESS_TOKENS: token }, /not name:sha256hex/], [{ TABSTOP_TRUSTED_PROXY_HOPS: "yes" }, /whole number/]]) {
    const s = await start(env);
    s.stop(); assert.equal(s.code, 2, JSON.stringify(env)); assert.match(s.log, why); assert.ok(!s.log.includes(token)); assert.doesNotMatch(s.log, /listening on :/);
  }
  const s = await start({ TABSTOP_HOST: "0.0.0.0", TABSTOP_ALLOW_UNAUTHENTICATED: "1", TABSTOP_ACCESS_TOKENS: hashed, TABSTOP_REQUESTS_PER_MINUTE: "2" });
  try {
    const status = async headers => (await fetch(s.url + "/mcp", { method: "POST", body: JSON.stringify(list), headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } })).status;
    assert.equal(await status({}), 401, "the flag does not switch configured authentication off");
    assert.deepEqual([await status({ authorization: `Bearer ${token}` }), await status({ authorization: `Bearer ${token}` }), await status({ authorization: `Bearer ${token}` })], [200, 200, 429]);
    assert.equal((await fetch(s.url + "/health")).status, 200);
    assert.ok(!s.text().includes(token));
  } finally { s.stop(); }
});

test("an audience and names of its own, as Microsoft Entra needs", async () => {
  const as = await authorizationServer();
  try {
    const auth = oauth(as, { audience: "1111-client-id", scopes: ["mcp.access"], advertisedScopes: [`${RESOURCE}/mcp.access`], authorizationServer: "https://login.example.com/t/oauth21" });
    const bearer = async claims => [`Bearer ${await new SignJWT({ scp: "mcp.access", ...claims }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(as.issuer).setSubject("u").setAudience(claims.aud ?? "1111-client-id").setExpirationTime("5m").sign(as.keys[0].privateKey)}`];
    assert.match(await auth.authenticate(await bearer({})), / u$/);
    await assert.rejects(auth.authenticate(await bearer({ aud: RESOURCE })), /not issued for this server/);
    await assert.rejects(auth.authenticate(await bearer({ scp: `${RESOURCE}/mcp.access` })), /required scope/);
    const metadata = auth.metadata("/.well-known/oauth-protected-resource");
    assert.deepEqual([metadata.resource, metadata.authorization_servers, metadata.scopes_supported], [RESOURCE, ["https://login.example.com/t/oauth21"], [`${RESOURCE}/mcp.access`]]);
    assert.ok(auth.challenge({ message: "x" }).includes(`scope="${RESOURCE}/mcp.access"`));
  } finally { as.stop(); }
  const env = { TABSTOP_OAUTH_ISSUER: "https://login.example.com/t/v2.0", TABSTOP_OAUTH_RESOURCE: RESOURCE };
  assert.equal(readAuthConfig({ ...env, TABSTOP_OAUTH_AUDIENCE: " abc ", TABSTOP_OAUTH_SCOPE: "mcp.access" }).oauth.audience, "abc");
  assert.throws(() => readAuthConfig({ ...env, TABSTOP_OAUTH_AUDIENCE: "abc" }), /TABSTOP_OAUTH_SCOPE/);
  assert.throws(() => readAuthConfig({ TABSTOP_OAUTH_AUDIENCE: "abc" }), /needs both/);
  assert.throws(() => readAuthConfig({ ...env, TABSTOP_OAUTH_AUDIENCE: "a b" }), /one value/);
  assert.throws(() => readAuthConfig({ ...env, TABSTOP_OAUTH_AUTHORIZATION_SERVER: "http://login.example.com" }), /https/);
  assert.throws(() => readAuthConfig({ ...env, TABSTOP_OAUTH_ADVERTISED_SCOPE: 'a"b' }), /scope names/);
});
