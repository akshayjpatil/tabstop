# tabstop on every platform — config snippets

**The `tabstop` npm package is not published yet.** Until it is, replace
`"command": "npx", "args": ["-y", "tabstop", "mcp"]` below with
`"command": "node", "args": ["/absolute/path/to/tabstop/dist/cli.js", "mcp"]`
after `npm ci && npm run build` in a clone.

For measured keyboard checks, give the server a Chromium
(`"env": { "TABSTOP_CHROMIUM_PATH": "/path/to/chrome" }`, or
`npx playwright-core install chromium`).

Local (stdio) everywhere Node runs:
`{ "mcpServers": { "tabstop": { "command": "npx", "args": ["-y", "tabstop", "mcp"] } } }`
Remote (Streamable HTTP): `https://<your-host>/mcp` (deploy the repo Dockerfile; it includes
Chromium, and refuses private-network targets unless
`TABSTOP_ALLOW_PRIVATE_NETWORK=1`).

- **ChatGPT / Codex** — plugin manifest `plugin.json` (+ `.codex-plugin/plugin.json`
  compat), skill in `skills/tabstop/`, servers in `mcp.json`. Or add the remote
  URL as a custom connector.
- **Claude Code / Claude.ai** — `.claude-plugin/plugin.json` + marketplace.json;
  `/plugin marketplace add akshayjpatil/tabstop`. Desktop: MCPB bundle
  (`npm run bundle:mcpb`, manifest.json; includes production dependencies, not a browser).
- **GitHub Copilot** — `agents/tabstop.agent.md`, `skills/`, `.mcp.json`,
  marketplace `.github/plugin/marketplace.json`.
- **Perplexity** — Settings → Connectors → Add custom connector → remote URL.
  No public store; managed listing is a company proposal (see PUBLISHING.md).
- **Cursor** — `.cursor-plugin/plugin.json` + `mcp.json`; deeplink in README;
  listing on cursor.directory.
- **Gemini CLI / Antigravity** — `gemini-extension.json`; repo topic
  `gemini-cli-extension` feeds the daily crawler.
- **VS Code** — `.vscode/mcp.json`:
  `{ "servers": { "tabstop": { "type": "stdio", "command": "npx", "args": ["-y", "tabstop", "mcp"] } } }`
  Also discoverable via the GitHub MCP Registry once listed.
- **Windsurf / Devin** — Settings → Cascade → MCP servers → add the universal snippet.
- **Zed** — `settings.json` → `"context_servers": { "tabstop": { "command": { "path": "npx", "args": ["-y", "tabstop", "mcp"] } } }`
- **Cline** — MCP Servers panel → Configure → universal snippet. Marketplace
  listing via issue on the Cline repo.
- **Continue** — `.continue/mcpServers/tabstop.yaml` with name/command/args.
- **Goose** — `goose configure` → Add extension → Command-line → `npx -y tabstop mcp`.
- **JetBrains** — Settings → Tools → AI Assistant → MCP → add the universal snippet.
- **Microsoft 365 Copilot** — phase 2: declarative agent + MCP plugin via
  Partner Center; needs a verified publisher identity.
- **Poe / Grok** — phase 2 optional: Poe server bot wrapping the HTTP MCP;
  Grok marketplace listing when it opens to MCP tools.
