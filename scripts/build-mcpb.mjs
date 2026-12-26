#!/usr/bin/env node
// Build an MCPB bundle (tabstop.mcpb) for Smithery / Claude Desktop one-click install.
// MCPB is a zip containing manifest.json + server files + production node_modules.
// Requires `npm` and `zip` on PATH.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
if (!existsSync(join(root, "dist/cli.js"))) { console.error("Run `npm run build` first."); process.exit(1); }

/** Start the staged server over stdio and require an answer to `initialize`. */
function smokeTest(dir) {
  return new Promise((done, fail) => {
    const proc = spawn(process.execPath, [join(dir, "dist/cli.js"), "mcp"], { cwd: dir });
    let out = "", err = "";
    const finish = e => { clearTimeout(timer); proc.kill(); e ? fail(e) : done(); };
    const timer = setTimeout(() => finish(new Error(`staged server did not answer initialize\n${err}`)), 20000);
    proc.stderr.on("data", d => { err += d; });
    proc.stdin.on("error", () => {}); // a server that dies early is reported by "exit"
    proc.on("exit", code => finish(new Error(`staged server exited (${code})\n${err}`)));
    proc.stdout.on("data", d => {
      out += d;
      for (const line of out.split("\n").slice(0, -1)) {
        try { const msg = JSON.parse(line); if (msg.id === 1 && msg.result?.serverInfo?.name === "tabstop") return finish(); } catch { /* not JSON-RPC */ }
      }
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "build-mcpb", version: "0" } } }) + "\n");
  });
}

// Stage outside the repo so the server cannot resolve modules from the dev checkout.
const stage = mkdtempSync(join(tmpdir(), "tabstop-mcpb-"));
try {
  for (const f of ["manifest.json", "package.json", "package-lock.json", "dist", "assets", "skills", "README.md", "LICENSE"])
    cpSync(join(root, f), join(stage, f), { recursive: true });
  execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
    { cwd: stage, stdio: "inherit", shell: process.platform === "win32" });
  await smokeTest(stage);
  const out = resolve(root, "tabstop.mcpb");
  rmSync(out, { force: true }); // zip would otherwise update the old archive and keep stale files
  execFileSync("zip", ["-qr", out, ".",
    "-x", "package-lock.json", "node_modules/.bin/*", "node_modules/.package-lock.json", "*.map", "*.d.ts", "*.d.mts", "*.d.cts"],
    { cwd: stage, stdio: "inherit" });
  console.log("Wrote tabstop.mcpb (production node_modules included; staged server answered MCP initialize).");
} finally {
  rmSync(stage, { recursive: true, force: true });
}
