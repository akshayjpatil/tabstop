#!/usr/bin/env node
// Build an MCPB bundle (tabstop.mcpb) for Smithery / Claude Desktop one-click install.
// MCPB is a zip containing manifest.json + server files. Requires `zip` on PATH.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
if (!existsSync("dist/cli.js")) { console.error("Run `npm run build` first."); process.exit(1); }
execFileSync("zip", ["-r", "tabstop.mcpb", "manifest.json", "package.json", "dist", "skills", "LICENSE",
  "-x", "dist/*.map"], { stdio: "inherit" });
console.log("Wrote tabstop.mcpb — note: production node_modules must be bundled for a self-contained install; run `npm ci --omit=dev` in a staging copy if your target requires it.");
