import { test } from "node:test";
import assert from "node:assert";
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkManifests, MANIFESTS } from "../scripts/check-manifests.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("manifests agree on versions, tools and referenced paths", () => {
  assert.deepEqual(checkManifests(root), []);
});

test("manifest check reports version, tool and path drift", () => {
  const copy = mkdtempSync(join(tmpdir(), "tabstop-drift-"));
  try {
    for (const f of [...MANIFESTS, "src", "dist", "skills", "agents", "README.md", "LICENSE", "package-lock.json"])
      cpSync(join(root, f), join(copy, f), { recursive: true });
    const edit = (f, change) => {
      const data = JSON.parse(readFileSync(join(copy, f), "utf8"));
      change(data);
      writeFileSync(join(copy, f), JSON.stringify(data));
    };
    edit("gemini-extension.json", d => { d.version = "9.9.9"; });
    edit("manifest.json", d => { d.tools.push({ name: "no_such_tool" }); });
    rmSync(join(copy, "mcp.json"));
    const found = checkManifests(copy).join("\n");
    assert.match(found, /gemini-extension\.json: version 9\.9\.9/);
    assert.match(found, /no_such_tool/);
    assert.match(found, /referenced path does not exist: \.\/mcp\.json/);
  } finally { rmSync(copy, { recursive: true, force: true }); }
});

test("the build needs no shell command that Windows lacks", { skip: process.platform === "win32" && "file modes" }, () => {
  const [compile, ...rest] = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.build.split(" && ");
  assert.equal(compile, "tsc");
  const dir = mkdtempSync(join(tmpdir(), "tabstop-build-"));
  try {
    // Only node on the PATH: anything else would have to come from the system.
    mkdirSync(join(dir, "bin")); mkdirSync(join(dir, "dist"));
    symlinkSync(process.execPath, join(dir, "bin/node"));
    writeFileSync(join(dir, "dist/cli.js"), "", { mode: 0o644 });
    for (const command of rest) execSync(command, { cwd: dir, env: { PATH: join(dir, "bin") }, stdio: "pipe" });
    assert.equal(statSync(join(dir, "dist/cli.js")).mode & 0o111, 0o111, "the CLI can be run directly");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
