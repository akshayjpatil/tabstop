# tabstop

**The accessibility agent that tabs through your page.**
*Scanners check your DOM. tabstop checks your tab order.*

tabstop audits any URL or HTML file for WCAG 2.2 AA issues — and, unlike a
static scanner, it walks the exact keyboard tab sequence, flags positive
`tabindex` hijacks, unnamed stops, and (with a real browser) stops that show
no visible focus indicator. Every issue ships with severity, WCAG criterion,
element selector, and a concrete fix. A deterministic fix mode repairs the
safe set without an LLM and flags the rest as TODO — it never invents alt text.

One core, every platform: tabstop is **one MCP server + one Agent Skill**,
packaged for ChatGPT/Codex, Claude, GitHub Copilot, Perplexity, Cursor,
Gemini CLI, VS Code, Windsurf, Zed, Cline, Continue, Goose, and JetBrains.

## Quick start

```bash
npx -y tabstop audit https://example.com        # markdown report
npx -y tabstop audit page.html --json           # structured JSON
npx -y tabstop audit page.html --fix            # safe fixes, in place
npx -y tabstop audit https://example.com --min-score 90   # CI gate
```

Demo against the bundled fixtures:

```bash
git clone https://github.com/akshayjpatil/tabstop && cd tabstop
npm ci && npm test
node dist/cli.js audit test/fixtures/inaccessible.html   # score 0, 14 issues
node dist/cli.js audit test/fixtures/accessible.html     # score 100
```

See [`examples/sample-report.md`](examples/sample-report.md) for a real report.

## What it checks

- **Keyboard tab order** — focusable sequence per HTML spec, positive-`tabindex`
  hijacks, unnamed stops; in browser mode (Playwright/Chromium installed) it
  physically presses Tab and measures focus visibility + target size (WCAG 2.5.8).
- **axe-core** WCAG 2.0/2.1/2.2 A+AA violations (contrast, roles, ARIA, names…).
- **Structure** — heading order, `<h1>`, landmarks, page title, `lang`.
- **Forms & media** — label association, image alt, link purpose, accessible names.
- **Focus style heuristic** — `outline:none` with no `:focus-visible` replacement.

Score = 100 − 15·critical − 8·serious − 4·moderate − 1·minor (floor 0).
Honest limit: automated checks catch roughly a third of WCAG. tabstop says so
in every report workflow; pair it with a manual screen-reader pass.

## Architecture

```mermaid
flowchart LR
  subgraph Hosts["AI platforms"]
    A[ChatGPT / Codex] & B[Claude] & C[GitHub Copilot] & D[Perplexity] & E[Cursor · Gemini · VS Code · Windsurf · Zed · Cline · …]
  end
  subgraph Pkg["tabstop package"]
    S["Agent Skill<br/>skills/tabstop/SKILL.md"]
    M["MCP server<br/>stdio + Streamable HTTP"]
    CLI[CLI]
    ENG["Core engine<br/>axe-core + tab-order + structure"]
    BR["Browser adapter<br/>Playwright (optional)"]
    FIX["Deterministic fixer"]
  end
  Hosts --> S --> M --> ENG
  Hosts -. remote HTTPS .-> M
  CLI --> ENG
  ENG -. if Chromium present .-> BR
  M --> FIX
```

Tools: `audit_url`, `audit_html`, `keyboard_walkthrough`, `suggest_fixes`.

## Install per platform

**Any MCP client (local, stdio)** — the universal snippet:

```json
{ "mcpServers": { "tabstop": { "command": "npx", "args": ["-y", "tabstop", "mcp"] } } }
```

**Remote (ChatGPT, Perplexity, hosted connectors)** — deploy the Dockerfile
anywhere with HTTPS, then add `https://<your-host>/mcp` as a custom MCP
connector. Perplexity: Settings → Connectors → Add custom connector → paste
the URL (Streamable HTTP; OAuth dynamic client registration preferred when
auth is enabled). ChatGPT: Settings → Connectors → add the same URL, or
install the published plugin.

| Platform | How |
|---|---|
| ChatGPT / Codex | Plugin (`plugin.json` + `skills/` + `mcp.json`) from the universal directory, or remote MCP URL |
| Claude | `/plugin marketplace add akshayjpatil/tabstop`, or `claude mcp add tabstop -- npx -y tabstop mcp` |
| GitHub Copilot | Plugin marketplace manifest in `.github/plugin/`, agent in `agents/tabstop.agent.md`, `.mcp.json` |
| Perplexity | Custom MCP connector by remote URL (no public store) |
| Cursor | Marketplace plugin, or deeplink: `cursor://anysphere.cursor-deeplink/mcp/install?name=tabstop&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInRhYnN0b3AiLCJtY3AiXX0=` |
| Gemini CLI / Antigravity | `gemini extensions install https://github.com/akshayjpatil/tabstop` (`gemini-extension.json`) |
| VS Code | `.vscode/mcp.json` (included), or via the GitHub MCP Registry |
| Windsurf / Devin, Zed, Cline, Continue, Goose, JetBrains | Paste the universal snippet into each client's MCP settings — see [`docs/platforms.md`](docs/platforms.md) |

## CI

[`examples/pr-audit.yml`](examples/pr-audit.yml) fails a PR below a score
threshold. This repo dogfoods it in [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Roadmap

- v0.2: hosted remote MCP with OAuth (DCR) for one-click ChatGPT/Perplexity;
  screen-reader announcement simulation; JSX/TSX source fixes with AST.
- v0.3: PR review comments (GitHub App), component-level Storybook audits,
  regression diffing of tab order between deploys.

## License

MIT © 2026 Akshay Patil. Built on [axe-core](https://github.com/dequelabs/axe-core) (MPL-2.0).
