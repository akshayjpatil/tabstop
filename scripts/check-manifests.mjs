#!/usr/bin/env node
// Fail on manifest drift: versions, the MCP tool list, and referenced paths.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Every JSON manifest in the repo. A new manifest file has to be added here. */
export const MANIFESTS = [
  "package.json", "plugin.json", "mcp.json", ".mcp.json", ".vscode/mcp.json", "manifest.json", "server.json",
  "gemini-extension.json", ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json",
  ".codex-plugin/plugin.json", ".cursor-plugin/plugin.json", ".github/plugin/marketplace.json",
];

/** Visit every value in parsed JSON with its key. */
function walk(value, visit, key = "") {
  visit(key, value);
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) walk(v, visit, Array.isArray(value) ? key : k);
}

export function checkManifests(root) {
  const problems = [];
  const read = f => readFileSync(join(root, f), "utf8");
  const json = {};
  for (const f of MANIFESTS) {
    try { json[f] = JSON.parse(read(f)); } catch (e) { problems.push(`${f}: ${e.message}`); }
  }
  const pkg = json["package.json"];
  if (!pkg) return problems;

  // Versions
  const version = (where, found) => {
    if (found !== pkg.version) problems.push(`${where}: version ${found} differs from package.json ${pkg.version}`);
  };
  version("src/engine.ts VERSION", read("src/engine.ts").match(/export const VERSION\s*=\s*["']([^"']+)["']/)?.[1]);
  version("skills/tabstop/SKILL.md", read("skills/tabstop/SKILL.md").match(/^\s*version:\s*["']?([^"'\s]+)/m)?.[1]);
  for (const [f, data] of Object.entries(json))
    walk(data, (key, v) => { if (key === "version" && typeof v === "string") version(f, v); });

  const lock = JSON.parse(read("package-lock.json"));
  version("package-lock.json", lock.version);
  version('package-lock.json packages[""]', lock.packages?.[""]?.version);

  // MCP tools
  const registered = [...read("src/mcp.ts").matchAll(/\bregisterTool\(\s*["'`]([^"'`]+)["'`]/g)].map(m => m[1]);
  const listed = (json["manifest.json"]?.tools ?? []).map(t => t.name);
  for (const t of registered) if (!listed.includes(t)) problems.push(`manifest.json: missing tool "${t}" registered in src/mcp.ts`);
  for (const t of listed) if (!registered.includes(t)) problems.push(`manifest.json: lists tool "${t}" that src/mcp.ts does not register`);
  if (!registered.length) problems.push("src/mcp.ts: found no registerTool calls");

  // Referenced paths. Plugin manifests resolve from the plugin root, one level
  // above their dot-directory, so every path here is resolved from the repo root.
  const exists = (where, path) => {
    if (!existsSync(resolve(root, path))) problems.push(`${where}: referenced path does not exist: ${path}`);
  };
  for (const [f, data] of Object.entries(json))
    walk(data, (key, v) => {
      if (typeof v !== "string") return;
      const path = v.replace(/^\$\{__dirname\}\//, "./");
      if (/^\.\.?\//.test(path) || key === "entry_point") exists(f, path);
    });
  for (const p of [...(pkg.files ?? []), pkg.main, pkg.types, ...Object.values(pkg.bin ?? {})])
    if (p) exists("package.json", p);

  // MCP Registry requirements
  const server = json["server.json"];
  if (server) {
    if (pkg.mcpName !== server.name) problems.push(`package.json: mcpName must equal server.json name "${server.name}"`);
    if ((server.description ?? "").length > 100) problems.push("server.json: description is over the registry's 100 characters");
    for (const p of server.packages ?? [])
      if (p.identifier !== pkg.name) problems.push(`server.json: package identifier "${p.identifier}" is not "${pkg.name}"`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkManifests(join(dirname(fileURLToPath(import.meta.url)), ".."));
  if (problems.length) {
    console.error(problems.join("\n") + "\n(Missing dist/ paths mean you need `npm run build`.)");
    process.exit(1);
  }
  console.log("Manifests are in sync.");
}
