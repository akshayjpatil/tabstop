import { test } from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const good = "test/fixtures/accessible.html", bad = "test/fixtures/inaccessible.html";
/** As on a machine without the optional playwright-core, whatever browsers this one has. */
const HIDE_PLAYWRIGHT = "data:text/javascript," + encodeURIComponent(`import { registerHooks } from "node:module";
  registerHooks({ resolve(name, context, next) { if (name === "playwright-core") throw new Error("hidden"); return next(name, context); } });`);
const cli = (...args) => cliWith({}, ...args);
function cliWith(env, ...args) {
  return new Promise(resolve => {
    const p = spawn("node", ["dist/cli.js", ...args], { cwd, env: { ...process.env, ...env } });
    let out = "", err = "";
    p.stdout.on("data", d => { out += d; }); p.stderr.on("data", d => { err += d; });
    p.on("close", code => resolve({ code, out, err }));
  });
}

test("help and version", async () => {
  for (const a of [[], ["--help"], ["-h"], ["audit", "--help"]]) {
    const r = await cli(...a); assert.equal(r.code, 0); assert.match(r.out, /Usage:/); assert.match(r.out, /Exit codes:/);
  }
  const { version } = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
  assert.equal((await cli("--version")).out.trim(), version);
});

test("exit codes: 0 pass, 1 gate failed", async () => {
  assert.equal((await cli("audit", good)).code, 0);
  assert.equal((await cli("audit", bad)).code, 1);
  assert.equal((await cli("audit", good, "--min-score", "90")).code, 0);
  assert.equal((await cli("audit", bad, "--min-score", "90")).code, 1);
  assert.equal((await cli("audit", bad, "--min-score=0")).code, 0);
});

test("flags work before or after the target", async () => {
  for (const a of [["audit", "--json", good], ["audit", good, "--json"], ["--json", "audit", good], ["audit", "--min-score", "90", "--json", good]]) {
    const r = await cli(...a); assert.equal(r.code, 0, a.join(" ")); assert.equal(JSON.parse(r.out).score, 100);
  }
});

test("usage errors exit 2, print to stderr only", async () => {
  for (const [args, message] of [
    [["audit"], /url|file/i], [["frobnicate"], /Unknown command/], [["audit", good, bad], /one/i],
    [["audit", good, "--nope"], /--nope/], [["audit", good, "--min-score"], /min-score/], [["audit", good, "--json", "--md"], /--json/],
    ...["abc", "101", "", "5x", "NaN", "Infinity"].map(v => [["audit", good, "--min-score", v], /0 to 100/]),
    [["audit", good, "--min-score=-1"], /0 to 100/],
    [["audit", good, "--mode", "fast"], /auto, dom or browser/],
    [["audit", "ftp://a.test/"], /http/], [["audit", "https://a.test/", "--fix"], /local files/],
    [["audit", good, "--port", "1"], /--port/], [["mcp", "--json"], /--json/], [["mcp", "extra"], /extra/],
    ...["abc", "70000", "-1", "1.5"].map(v => [["mcp", "--http", `--port=${v}`], /0 to 65535/]),
    [["mcp", "--port", "1"], /--http/],
    [["audit", "no/such.html"], /File not found: no\/such\.html/], [["audit", "test"], /directory/],
  ]) {
    const r = await cli(...args);
    assert.equal(r.code, 2, args.join(" ")); assert.match(r.err, message, args.join(" ")); assert.equal(r.out, "");
    assert.doesNotMatch(r.err, /\n\s+at /, "no stack trace");
  }
});

test("a URL audit that falls back to DOM mode warns on stderr; --mode browser fails instead", async () => {
  const page = createServer((_q, r) => { r.setHeader("content-type", "text/html"); r.end("<!doctype html><html lang=en><title>t</title><main><h1>Hi</h1></main>"); }).listen(0, "127.0.0.1");
  await once(page, "listening");
  const url = `http://127.0.0.1:${page.address().port}/`, noBrowser = { NODE_OPTIONS: `--import ${HIDE_PLAYWRIGHT}` };
  try {
    const auto = await cliWith(noBrowser, "audit", url, "--json");
    assert.equal(auto.code, 0); assert.equal(JSON.parse(auto.out).mode, "dom");
    assert.match(auto.err, /no browser could be started.*--mode browser/);
    assert.equal((await cliWith(noBrowser, "audit", url, "--mode", "dom")).err, "");
    const strict = await cliWith(noBrowser, "audit", url, "--mode", "browser", "--min-score", "0");
    assert.equal(strict.code, 2); assert.match(strict.err, /no browser could be started/);
  } finally { page.closeAllConnections(); page.close(); }
});

test("--fix writes the file and keeps --json stdout pure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tab stop "));
  try {
    const file = join(dir, "page.html");
    await copyFile(join(cwd, bad), file);
    const r = await cli("audit", file, "--fix", "--json", "--min-score", "0");
    assert.equal(r.code, 0); assert.equal(JSON.parse(r.out).tool, "tabstop"); assert.match(r.err, /✓/);
    assert.match(await readFile(file, "utf8"), /data-tabstop-todo/);
  } finally { await rm(dir, { recursive: true }); }
});

test("large output is not truncated when piped, even when the gate fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tabstop-"));
  try {
    const file = join(dir, "big.html");
    await writeFile(file, `<html><body>${`<img src="${"x".repeat(150)}.png">`.repeat(400)}</body></html>`);
    // A slow reader, so output backs up in the pipe.
    const p = spawn("node", ["dist/cli.js", "audit", file, "--json"], { cwd });
    p.stdout.pause(); setTimeout(() => p.stdout.resume(), 2500);
    let out = ""; p.stdout.on("data", d => { out += d; }); p.stdout.pause();
    const code = await new Promise(r => p.on("close", r));
    assert.equal(code, 1); assert.ok(out.length > 200_000); JSON.parse(out);
  } finally { await rm(dir, { recursive: true }); }
});

test("local files are audited in dom mode; file: URLs are accepted", async () => {
  assert.equal(JSON.parse((await cli("audit", good, "--json")).out).mode, "dom");
  const r = await cli("audit", pathToFileURL(join(cwd, good)).href, "--json", "--mode", "auto");
  assert.equal(r.code, 0); assert.equal(JSON.parse(r.out).mode, "dom");
});

test("--fix refuses a file that is not UTF-8 and leaves it untouched; auditing honours its charset", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tabstop-"));
  try {
    const file = join(dir, "latin1.html");
    const bytes = Buffer.from('<html><head><meta charset="iso-8859-1"><title>Café</title></head><body><h1>Café</h1><img src="x.png"></body></html>', "latin1");
    await writeFile(file, bytes);
    const r = await cli("audit", file, "--fix");
    assert.equal(r.code, 2); assert.match(r.err, /not valid UTF-8/); assert.equal(r.out, "");
    assert.deepEqual(await readFile(file), bytes);
    assert.equal(JSON.parse((await cli("audit", file, "--json")).out).structure.headings[0].text, "Café");
  } finally { await rm(dir, { recursive: true }); }
});

test("--fix changes only what it fixes: BOM, accents and CRLF survive", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tabstop-"));
  try {
    const file = join(dir, "bom.html");
    const page = img => Buffer.from(`\ufeff<!doctype html>\r\n<html lang="fr"><head><title>Café</title></head>\r\n<body><main><h1>日本</h1>${img}</main></body></html>\r\n`);
    await writeFile(file, page('<img src="x.png">'));
    const r = await cli("audit", file, "--fix");
    assert.match(r.err, /✓/);
    const after = (await readFile(file, "utf8"));
    assert.equal(after.lastIndexOf("\ufeff"), 0);
    assert.equal(after.replace(/<img[^>]*>/, ""), page("").toString("utf8"));
    assert.match(after, /<img[^>]*alt=""/);
  } finally { await rm(dir, { recursive: true }); }
});
