# Publishing tabstop everywhere — tiered launch plan

Strategy: publish **once** to the Official MCP Registry + npm; most directories
(Glama, PulseMCP, mcp.directory, GitHub) copy from there. One MCP server + one
Agent Skill, thin manifests per platform — all already in this repo.

Legend: 🟢 done in repo · 👤 needs Akshay's account/identity · 🌐 needs hosting

## Tier 1 — self-serve, same day

1. **GitHub repo** 🟢👤 — repo exists (akshayjpatil/tabstop); push main, set
   topics: `mcp`, `accessibility`, `a11y`, `wcag`, `gemini-cli-extension`,
   `agent-skills`. The `gemini-cli-extension` topic alone enrolls it in
   Gemini CLI's daily crawler — no form.
2. **npm** 🟢👤 — `npm publish` (name `tabstop`, bin + files field ready,
   prepublishOnly runs tests). Needs Akshay's npm login + 2FA.
3. **Official MCP Registry** 🟢👤 — `server.json` ready
   (`io.github.akshayjpatil/tabstop`). Install `mcp-publisher`, run
   `mcp-publisher login github`, then `mcp-publisher publish`. Publish here
   FIRST — downstream directories sync from it. Publish to npm before this:
   the registry validates ownership by reading `mcpName` from the published
   package. server.json has no `remotes` entry; add one only once a real host
   exists.
4. **Glama** 👤 — claim/submit at glama.ai/mcp/servers (syncs from registry;
   claim to control the listing + get the score badge).
5. **cursor.directory** 👤 — submit repo URL for the Cursor listing.
6. **awesome lists** 👤 — PR to `github/awesome-copilot` (agent + skill) and
   `punkpeye/awesome-mcp-servers` (needs the Glama listing first).
7. **mcp.so / PulseMCP** — PulseMCP auto-imports the official registry;
   mcp.so accepts a submission form. Verify listings appear, claim if offered.

## Releasing to npm

`.github/workflows/publish.yml` publishes when a `vX.Y.Z` tag is pushed. It
uses npm trusted publishing, so no npm token is stored. npm can set that up only
for a package that already exists:

1. Publish the first version by hand: `npm login`, then `npm publish`. Do not
   push a tag for it; that version is already on npm.
2. Right before the next release, on npmjs.com open the package's Settings >
   Trusted publishing and add GitHub Actions: user `akshayjpatil`, repository
   `tabstop`, workflow `publish.yml`, and allow `npm publish` (it is off by
   default). npm drops the setting if nothing is published with it in 2 days.
3. For each release, set the new version in `package.json`,
   `package-lock.json` and every manifest (`npm run check:manifests` lists what
   is left), date its section in `CHANGELOG.md`, commit, then `git tag v0.2.0 && git push origin main v0.2.0`.

## Tier 2 — reviewed marketplaces (days–weeks)

8. **OpenAI plugin (ChatGPT + Codex universal directory)** 🟢👤🌐 — manifests
   ready (`plugin.json`, `.codex-plugin/`, `skills/`, `mcp.json`). Submit via
   the OpenAI plugin portal with: publisher identity verification, privacy
   policy URL, and test cases (e.g. "Audit https://example.com for
   accessibility" → audit_url; "Is this HTML keyboard accessible?" →
   keyboard_walkthrough; negative case: non-web request must not invoke).
   Remote MCP must be publicly hosted over HTTPS for review.
9. **Claude plugin directory** 🟢👤 — `.claude-plugin/` manifests ready;
   submit via Anthropic's plugin directory form. Until accepted, users can
   `/plugin marketplace add akshayjpatil/tabstop` directly.
10. **Cursor Marketplace** 🟢👤 — `.cursor-plugin/plugin.json` ready;
    hand-picked review, MIT ok, expect weeks. Deeplink + cursor.directory
    cover users meanwhile.
11. **GitHub MCP Registry** (github.com/mcp) 👤 — after official-registry
    listing, open the onboarding discussion; feeds VS Code + Copilot discovery.
12. **Docker MCP Catalog** 🟢👤 — PR to `docker/mcp-registry` with the repo
    Dockerfile; catalog builds/pins the image.
13. **Cline Marketplace** 👤 — issue submission on the Cline repo with repo URL
    + MCPB/logo assets.
14. **Smithery** 🟢👤 — `manifest.json` (MCPB) + `npm run bundle:mcpb`; publish
    via Smithery CLI/dashboard for one-click local install.

## Tier 3 — proposal / partner (phase 2)

15. **Perplexity managed listing** 🌐👤 — no public store. Users add the remote
    URL as a custom connector today; a managed/featured listing is a company
    proposal (partnerships outreach) once there's usage proof.
16. **Microsoft 365 Copilot** 👤 — declarative agent + MCP plugin through
    Partner Center; needs verified publisher + app review. Phase 2.
17. **Poe bot / Grok marketplace** — optional phase 2; Poe server bot can wrap
    the HTTP MCP trivially. Don't build until Tier 1–2 land.

## Hosting the remote MCP 🌐 (unlocks ChatGPT/Perplexity/reviewers)

```bash
TABSTOP_ALLOWED_HOSTS=tabstop.example.com docker compose up --build --detach
# → POST http://127.0.0.1:8080/mcp   ·   GET /health
```

[`compose.yaml`](compose.yaml) runs the container without capabilities, with a
read-only file system and with memory and process limits. It publishes the port
on loopback only, for an HTTPS proxy such as Caddy on the same machine. Hosts
that take an image instead (Fly.io, Render, Cloud Run) do not read that file:
set the same limits and `TABSTOP_ALLOWED_HOSTS` there. The memory limit matters
most: tabstop limits its own processes, but one page can make Chromium use several
gigabytes.

Before anyone else can reach it, also put these in front, because tabstop has none
of them: authentication, a rate limit per client, and egress rules that block
your private network, the cloud metadata address and the host's own public address
(tabstop refuses its own addresses, but a container cannot see the host's).

The image runs as a non-root user and includes Debian's Chromium. It sets
`TABSTOP_NO_SANDBOX=1`, because Chromium's own sandbox generally cannot start
under Docker's default seccomp profile, so the container is the isolation
boundary for untrusted pages. Mount no secrets in it.

`audit_url` fetches any URL it is given. The HTTP server refuses private-network
addresses unless `TABSTOP_ALLOW_PRIVATE_NETWORK=1`; the egress rules are the
second line of defence. Add OAuth (dynamic client registration) to tabstop itself
before any write-capable tool ships.

## Checklist split

- **Done (in repo):** engine, MCP stdio+HTTP, CLI, skill, every manifest,
  server.json, MCPB manifest, Dockerfile, CI, tests, sample report.
- **Needs Akshay:** npm login/publish, mcp-publisher GitHub login, directory
  claims/PRs, OpenAI/Claude/Cursor submissions + identity verification,
  privacy-policy URL, a public HTTPS host for the remote MCP.
