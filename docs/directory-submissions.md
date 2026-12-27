# Directory submission pack — MCP Registry, Claude, ChatGPT/Codex

Prepared December 26, 2026 against the then-current directory docs. Nothing
here is submitted yet. Re-check each portal's live requirements at submission
time; fields and limits change.

## Already in place (verified on main)

- **Tools + annotations** (`src/mcp.ts`): 7 tools, each with `title` and
  explicit `readOnlyHint` / `destructiveHint` / `idempotentHint` /
  `openWorldHint` booleans (all four hints OpenAI's directory requires).
  Justification to paste into review forms:
  - `audit_url`, `audit_html`, `keyboard_walkthrough`, `keyboard_diff`,
    `audit_storybook`: `readOnlyHint=false` (optional `click`/`press_keys`
    can activate page controls, so read-only is not promised),
    `destructiveHint=false` (nothing is deleted; press-keys runs in copies
    of the page where nothing that pressing does can be sent, though loading
    each copy repeats the page's own requests), `idempotentHint=false`
    (repeating a call can activate controls again), `openWorldHint=true` (fetches arbitrary
    public URLs / loads page resources).
  - `list_standards`: read-only, non-destructive, idempotent, closed-world
    (built-in data).
  - `suggest_fixes`: read-only (returns text, writes no file),
    non-destructive, idempotent, closed-world (input is the supplied source).
- **Remote hardening**: SSRF guard checked at connect time on every redirect
  and for Chromium via a guard proxy (`src/net.ts`): private, loopback,
  link-local (incl. 169.254.169.254), CGNAT, documentation, multicast,
  IPv4-mapped/NAT64-embedded and own addresses refused; embedded-credential
  URLs refused; 20s fetch deadline; 10 MB page cap. HTTP server: `/health`,
  Host/Origin allowlist, 4 MB body cap, batch cap, per-client request /
  concurrency / daily limits with 429 + `Retry-After`, failed-sign-in limit,
  isolated time/memory-limited audit child processes. Auth: OAuth resource
  server (JWT validation, protected-resource metadata) and/or hashed static
  tokens; refuses unauthenticated non-loopback binds unless explicitly
  allowed. See `PUBLISHING.md` "Hosting the remote MCP".
- **Manifests**: `server.json` (name matches `package.json` `mcpName`,
  description ≤100 chars, npm package + stdio transport, website + icon),
  `plugin.json` / `.codex-plugin/plugin.json` (interface with ≤30-char short
  description, long description, developer, category, capabilities, website /
  support / privacy / terms URLs, 3 starter prompts, brand colors, logo +
  composer icon, review test cases, release notes), `.claude-plugin/plugin.json`
  (icon, documentation/support/privacy/terms URLs), `manifest.json` (MCPB,
  icon, `privacy_policies`), `gemini-extension.json`, `skills/tabstop/SKILL.md`.
  `npm run check:manifests` + `test/directory-readiness.test.mjs` guard these.
- **Assets**: `assets/logo.svg` (square). Portals that want PNG: render it at
  1024×1024 (`assets/logo.png` is not committed because snapshot pushes are
  text-only; generate from the SVG).

## Listing copy

- Name: **tabstop** · Short: **Check your tab order**
- One-liner: The accessibility agent that tabs through your page. Scanners
  check your DOM; tabstop checks your tab order.
- Long description: see `interface.longDescription` in `plugin.json` (single
  source of truth; reuse for Claude).
- Category: Developer Tools. Capabilities: audit a URL, walk the tab order,
  keyboard before/after diff, Storybook audits, deterministic fixes,
  standards mapping.
- Starter prompts: the 3 `defaultPrompt` entries in `plugin.json`.
- Honest limits (keep in every listing): automated checks cover only part of
  WCAG; not a compliance verdict; does not simulate a screen reader;
  `announce` (real screen readers via Guidepup) is a local CLI feature, not
  an MCP tool and not in npm v0.2.0.

## 1) Official MCP Registry (do first; others sync from it)

Prereq already met: npm `tabstop@0.2.0` published with matching `mcpName`.
Needs Akshay (GitHub device-flow login):

```bash
# install mcp-publisher per https://modelcontextprotocol.io/registry/quickstart
mcp-publisher login github
mcp-publisher publish        # from repo root; uses server.json
```

Then verify the listing, claim Glama, and request GitHub MCP Registry
onboarding. Do not add a `remotes` entry to `server.json` until a real HTTPS
endpoint exists; when it does, add
`{"type":"streamable-http","url":"https://<host>/mcp"}` and re-publish.
Note: registry version must track the npm version being pointed at — publish
a new npm version first if tools changed since 0.2.0 (they have: `announce`
is CLI-only, but audit behavior evolved on main; decide v0.3.0 before
registry publish so the listing matches what npx installs).

## 2) Claude Connectors Directory (+ plugin bundle)

Needs: paid Claude plan, submission at claude.ai/directory/manage, and a
**remote HTTPS MCP URL**. Submit both the plugin bundle and, if operating
the remote server, the MCP connector. Have ready: documentation URL,
privacy policy URL (`docs/privacy.md`), support contact (GitHub issues),
icon, 3+ example prompts (starter prompts above), annotation justification
(above). Auth choice: no-auth is acceptable for public data, or OAuth 2.0 —
see auth decision below. Local/MCPB listings are deprecated; do not submit
the bundle as a local connector.

## 3) ChatGPT / Codex Plugin Directory

Needs: OpenAI organization with Apps Management Write, verified developer
identity, plugin ZIP (root `plugin.json` + `mcp.json` + `skills/` + assets),
production HTTPS MCP URL in the ZIP with `extensions["com.openai"].auth.type`
(`none` / `mixed` / `oauth`; API keys / fixed bearer tokens are not
supported for public remote submissions), domain-verification challenge at
`https://<host>/.well-known/openai-apps-challenge`, tool scan, exactly
5 positive + 3 negative test cases (in `plugin.json` review block), demo
recording URL, release notes, policy attestations. Reviewer credentials only
if OAuth: dedicated test account, no MFA/magic links.

## Auth decision (make before hosting)

- **No-auth public endpoint**: simplest directory path for both Claude and
  ChatGPT; tabstop audits public pages and holds no user data. Cost: abuse
  surface — mitigated by SSRF guard, per-IP limits, concurrency caps, egress
  firewall, no cloud identity. Set `TABSTOP_ALLOW_UNAUTHENTICATED=1` only
  behind the HTTPS proxy, with tight limits (e.g. 30 req/min, 2 concurrent,
  100 audits/day per client) and monitor.
- **OAuth**: needed only if quotas per user or private use matter. tabstop is
  a resource server; you must also run/choose an authorization server with
  client registration (DCR/CIMD) issuing JWTs with the MCP URL as audience,
  plus reviewer test account. More moving parts; defer unless abuse appears.
- Static tokens: private/CI only — not usable for public directory listings.

Recommendation: launch directories no-auth with tight limits; add OAuth later
if abuse or per-user quotas demand it.

## Demo video script (~90 seconds)

1. (0:00) "Scanners check your DOM. tabstop checks your tab order."
2. (0:10) ChatGPT/Claude: "Audit https://example.com for accessibility" →
   show tool call + report (score, severity, WCAG criterion, fix).
3. (0:35) "Walk the keyboard tab order" → numbered stops, invisible-focus flag.
4. (0:55) Paste broken HTML → audit → `suggest_fixes` → TODO placeholders,
   "it never invents alt text."
5. (1:15) Keyboard diff before/after → lost control called out.
6. (1:25) Limits card: "Evidence, not a compliance verdict. Free, MIT,
   npx -y tabstop." Record at 1080p, captions on, no private data on screen.
   Host the recording at a stable public URL for the OpenAI form.

## Remaining steps only Akshay can do, in order

1. Decide version: cut v0.3.0 (announce + main changes) before registry
   publish, or publish registry at 0.2.0 as-is.
2. `mcp-publisher login github` + `publish`; claim Glama; GitHub registry
   onboarding request.
3. Pick host + domain/subdomain for remote MCP (see
   `docs/hosting-oracle-cloud.md`), deploy, verify `/health`, tool scan,
   SSRF refusals, and limits from outside.
4. Finalize privacy/terms operator details (host, region, log retention,
   contact) in `docs/privacy.md` / `docs/terms.md`; point listing URLs at
   the hosted domain if preferred over GitHub blob URLs.
5. Record demo video; put URL into OpenAI review block / form.
6. Claude: submit plugin bundle + connector at claude.ai/directory/manage.
7. OpenAI: verify identity, upload ZIP with remote URL + auth type, domain
   challenge, scan tools, submit for review; publish after approval.
