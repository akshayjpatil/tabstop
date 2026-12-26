# AGENTS.md — tabstop

Context for AI agents (and humans) working in this repo. Read this first.

## What tabstop is

**tabstop** is an accessibility agent: it tabs through a web page like a keyboard
user, audits it against WCAG, and suggests/applies deterministic fixes.

Tagline: *The accessibility agent that tabs through your page.*
Positioning: *Scanners check your DOM. tabstop checks your tab order.*

Author: Akshay Patil (github.com/akshayjpatil), Senior Full-Stack Engineer who
works on accessibility-compliant web apps and judges hackathons (incl. applying
to judge Knowbility's Accessibility Internet Rally 2027). License: MIT.

## Why it exists (the wedge)

"axe over MCP" is commoditized — Deque ships an official Axe MCP Server with a
free plan, plus 6+ community servers. Automated scanners cover only ~30–40% of
WCAG criteria. Free tools such as Telerik's Keylens already tab through pages in
a real browser, so a keyboard walk alone is not unique to tabstop. tabstop's
differentiators, in priority order:

1. **Keyboard-walkthrough evidence** — real Tab sequence, visible focus
   detection, focus traps/skips, positive-tabindex order, plus a
   before-and-after check of this walk on pull requests (`tabstop diff` and
   the GitHub Action).
2. **Deterministic applied fixes in the free core** — Deque paywalls remediation.
3. **Packaged for every AI platform** — one MCP server + one Agent Skill +
   thin manifests, not just registry-listed.

## Architecture: one core, every platform

- `src/engine.ts` — audit engine: axe-core (WCAG 2.0/2.1/2.2 A+AA) + own checks
  (heading order/h1, landmarks, lang, title, image alt, form labels, accessible
  names, link purpose, positive tabindex, `outline:none` focus heuristic) +
  keyboard tab-order walkthrough. Output: score, severity, WCAG criterion,
  selector, concrete fix per issue, and Notes on what was not measured; JSON +
  markdown reports (`src/report.ts`, shared shapes in `src/types.ts`).
- `src/browser.ts` — optional Playwright adapter: runs axe in the real page,
  presses Tab, and adds `keyboard-trap` (2.1.2), `keyboard-unreachable` and `keyboard-inoperable` (2.1.1),
  `focus-obscured` (2.4.11), `modal-focus-escape` (2.4.3), measured focus-visible and target-size.
  Playwright is an **optional dependency**; DOM mode (fetch + jsdom) is the
  always-working fallback. Never make Playwright required.
- `src/fix.ts` — deterministic fix mode only: lang copied from what
  the page already declares (never a default), image TODO flags (still
  reported until described), labels from placeholder text only (never `name`),
  positive-tabindex cleanup, `rel=noopener`. **Never invent alt text or content.**
  No LLM key required in the core.
- `src/fix-jsx.ts` — the same fixes for JSX/TSX, spliced into the source. Only
  intrinsic elements; anything decided at run time or elsewhere gets a TODO.
- `src/components.ts`, `src/causes.ts` — the React component and source line
  behind a finding, and grouping of findings by likely shared cause.
- `src/storybook.ts`, `src/static.ts` — audits of every story of a Storybook, and
  the static server for a built one. A story that was not fully checked is never a pass.
- `src/press-keys.ts` — opt-in pressing of Enter and Space in throwaway copies of
  the page. The copies must not be able to send anything (`startGate` in `src/net.ts`).
- `src/exposed.ts`, `src/announce.ts` — what the browser exposes at a tab stop, and
  `tabstop announce` with a real screen reader through Guidepup (optional peer
  dependency). `announce` takes over the machine's screen reader: never make it an MCP tool.
- `src/diff.ts`, `src/compare.ts` — before-and-after comparison of two browser
  keyboard walks. `action.yml` + `scripts/action.mjs` run it on pull requests.
- `src/mcp.ts` — MCP server, stdio + stateless Streamable HTTP (`$PORT/mcp`,
  `/health`). Tools: `audit_url`, `audit_html`, `keyboard_walkthrough`,
  `keyboard_diff`, `audit_storybook`, `suggest_fixes`, `list_standards`. HTTP binds to
  loopback unless `TABSTOP_HOST` is set (the Dockerfile sets it), and then refuses to start
  without authentication or `TABSTOP_ALLOW_UNAUTHENTICATED=1`. `compose.yaml` is the
  hardened way to run it, and CI starts it.
- `src/auth.ts` — who may use the HTTP server: OAuth resource server (never an
  authorization server) and hashed static tokens. Fails closed; never log a token.
- `src/limits.ts` — per-client request, concurrency and daily limits, in memory.
- `src/setup.ts` — page state options (`viewport`, `device`, `waitFor`, `click`, `pressKeys`; `PageSetup` in
  `src/types.ts`), shared by the CLI, MCP tools and Action. They need a browser: never
  fall back to DOM mode when one is set.
- `src/standards.ts` — standards and mandates, and which criteria each
  references. Update `lastChecked` and `docs/standards.md` with any change.
  Never turn the mapping into a pass/fail verdict.
- `src/net.ts` — page fetching and the guard that keeps the hosted server off
  private networks (checked at connect time, on every redirect).
- `src/jobs.ts` — runs the MCP server's audits (stdio and HTTP) in time- and memory-limited child
  processes that are fully cleaned up.
- `src/cli.ts` — `tabstop audit <url|file> [--mode auto|dom|browser] [--json]
  [--fix] [--min-score N] [--click S] [--wait-for S] [--viewport WxH]`, `tabstop diff <before> <after>`, `tabstop storybook <url|dir>`, `tabstop announce <url|file>`, `tabstop mcp [--http]`. URLs default to `auto`, local
  files to `dom`. Exit 0 pass, 1 gate failed, 2 usage/error.
- `src/net.ts` — network guard: the HTTP server refuses private-network
  addresses unless `TABSTOP_ALLOW_PRIVATE_NETWORK=1`; stdio and CLI allow them.
- `TABSTOP_CHROMIUM_PATH` — Chromium binary for browser mode. Its sandbox stays on;
  `TABSTOP_NO_SANDBOX=1` is the only opt-out (root, containers). Never drop it silently.
- `skills/tabstop/SKILL.md` — Agent Skill (agentskills.io spec).
- `agents/tabstop.agent.md` — GitHub Copilot custom agent.

### Platform manifests (keep all in sync when tools/metadata change)

| Surface | Files |
|---|---|
| OpenAI ChatGPT/Codex plugin | `plugin.json`, `mcp.json`, `.codex-plugin/plugin.json` |
| Claude plugin + marketplace | `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` |
| GitHub Copilot | `.github/plugin/marketplace.json`, `agents/tabstop.agent.md`, `.mcp.json` |
| Cursor | `.cursor-plugin/plugin.json` |
| Gemini CLI / Antigravity | `gemini-extension.json` (+ repo topic `gemini-cli-extension`) |
| Official MCP Registry | `server.json` (`io.github.akshayjpatil/tabstop`) |
| VS Code | `.vscode/mcp.json` |
| npm | `package.json` (`version`, `mcpName`, `files`) |
| Smithery / desktop bundle | `manifest.json` (MCPB), `scripts/build-mcpb.mjs` |
| Perplexity | custom MCP connector by URL — steps in `docs/platforms.md` |
| Windsurf/Zed/Cline/Continue/Goose/JetBrains | config snippets in `docs/platforms.md` |

`npm test` includes the drift check (`scripts/check-manifests.mjs`): versions,
`manifest.json` tool list, referenced paths, registry fields. It does not check
descriptions or README prose. Add any new manifest file to its `MANIFESTS` list.

Publishing plan (tiered: self-serve → reviewed → partner) is in
`PUBLISHING.md`. Read it before submitting anywhere. Publish to the Official
MCP Registry first — Glama/PulseMCP/GitHub sync from it.

## Hard rules

- **Never claim WCAG/ADA compliance.** Reports are evidence, not certification.
  Overlay widgets (accessiBe, UserWay) have FTC/lawsuit history — tabstop is
  the opposite: real fixes in code, honest limits, "does not replace manual
  testing or testing with disabled users."
- **Never invent** alt text, labels, metrics, users, or testimonials.
- **Deterministic fixes only** in core; anything judgment-based is a suggestion.
- **Free MIT core.** Charging for scanning is dead (Deque free tier). Hosted
  monitoring/PR automation may come later (~$10–20/user/mo benchmark).
- Keep the MCP tool surface stable; renaming tools breaks every platform
  listing. Add tools, don't rename.
- Manifest drift is the top maintenance risk: any change to name, description,
  version, or tools must update every manifest in the table above + README.
- Remote MCP hosting caution: `audit_url` fetches arbitrary URLs — SSRF egress
  controls required before public hosting (see PUBLISHING.md).

## Development

```bash
npm test                                        # build + all tests, must pass
npm run check:manifests                         # manifest drift (after a build)
npm run bundle:mcpb                             # MCPB bundle + staged-server smoke test
node dist/cli.js audit test/fixtures/inaccessible.html   # must report issues
node dist/cli.js audit test/fixtures/accessible.html     # score 100
node dist/cli.js audit https://example.com --json
```

- TypeScript; supported Node `^22.22.2 || ^24.15.0 || >=26.0.0`. Build before
  running the CLI from `dist/`.
- Fixtures: `test/fixtures/accessible.html` (score 100) and `inaccessible.html`
  (fails). New checks need fixture coverage in both directions (catches the bad,
  passes the good).
- CI (`.github/workflows/ci.yml`) tests on Node 22 and 24, dogfoods an audit,
  builds the bundle, and has a browser job that sets `TABSTOP_CHROMIUM_PATH`.
  Keep it green.
- `examples/pr-audit.yml` is the reusable PR-audit workflow for consumers.

## Roadmap (in order)

1. Publish v0.1: npm, MCP Registry, Gemini topic, Glama, cursor.directory.
2. v0.2: keyboard checks of menus, dialogs and phone layouts, controls that keys
   do not work, and `keyboard_diff` for agents. See `CHANGELOG.md`. The
   before-and-after check itself shipped in 0.1.0. Keylens is only used to
   compare results, not as a dependency.
3. Reviewed listings: OpenAI plugin directory, Claude directory, Cursor
   Marketplace, GitHub MCP Registry, Docker MCP Catalog, Cline.
4. Public HTTPS remote MCP host (Dockerfile ready) — unlocks ChatGPT,
   Perplexity, reviewers. Sign-in and limits are in place; client registration is
   up to the authorization server. Entra ID v2 tokens need `TABSTOP_OAUTH_AUDIENCE`
   and have not been tried against a real tenant.
5. Screen readers: try `announce` on real pages with each reader. JAWS is not
   supported.
6. PR fix automation (audit → fix branch → tests → PR), hosted tier.
7. Phase 2 platforms: Microsoft 365 Copilot (Partner Center), Poe, Grok.

## Launch assets (outside repo)

Show HN / Product Hunt / LinkedIn drafts, 60-second demo script, competitor
teardown, and EB1-A evidence plan live in the author's workspace
(`tabstop-launch/`). Drafts only — nothing publishes without Akshay's approval.

## Repo agents

Defined in `agents/` (Copilot custom-agent format, usable by any agent
platform that reads markdown agent definitions):

- `agents/tabstop.agent.md` — the product agent: audits pages for users.
- `agents/maintainer.agent.md` — issue triage, manifest sync, dependency
  hygiene, hard-rule guarding.
- `agents/builder.agent.md` — new checks/fixes/MCP tools with two-way
  fixture tests.
- `agents/reviewer.agent.md` — PR review: false positives, drift, claims.
- `agents/release-manager.agent.md` — release + platform submission prep;
  never publishes without Akshay's approval.
- `agents/dependency-reviewer.agent.md` — reviews Dependabot PRs; recommends,
  never merges.

Dependabot (`.github/dependabot.yml`) watches npm + GitHub Actions weekly.
`.github/workflows/dependabot-review.yml` comments on each of its PRs, and also
runs the dependency reviewer if `ANTHROPIC_API_KEY` is set as a Dependabot
secret. Rulesets let only the repository admin update `main`, or create, move
or delete `v*` tags.

Pushing a `vX.Y.Z` tag publishes to npm (`.github/workflows/publish.yml`; steps
in `PUBLISHING.md`).
