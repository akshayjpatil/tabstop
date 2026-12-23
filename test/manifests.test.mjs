import { test } from "node:test";
import assert from "node:assert";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
