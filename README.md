# tabstop

[![npm version](https://img.shields.io/npm/v/tabstop.svg)](https://www.npmjs.com/package/tabstop) [![M8ven Score](https://m8ven.ai/badge/mcp/akshayjpatil/tabstop)](https://m8ven.ai/mcp/akshayjpatil/tabstop?s=readme)

**The accessibility agent that tabs through your page.**
*Scanners check your DOM. tabstop checks your tab order.*

tabstop opens your page in a real Chromium, presses Tab, and reports what a
keyboard user actually meets: the order of the stops, controls Tab never
reaches, keyboard traps, focus you cannot see and focus hidden behind other
content. It also runs axe-core for WCAG 2.0/2.1/2.2 A+AA rules and its own
structure checks. Every issue has a severity, WCAG criterion, element selector
and suggested fix. A deterministic fix mode repairs a small safe set without an
LLM; it never invents alt text or labels.

These are automated findings, not a compliance verdict. They cover only part of
WCAG and do not replace manual testing or testing with disabled users.

It ships as **one MCP server + one Agent Skill** with thin manifests for
individual AI platforms.

## Quick start

Needs Node `^22.22.2 || ^24.15.0 || >=26.0.0`.

`playwright-core` is a runtime dependency on purpose: browser mode drives a
real Chromium to press Tab through the page (and `tabstop announce` uses it
for real screen-reader checks). It is an optional adapter at run time — with
no Chromium available, tabstop falls back to static DOM analysis and says so
in the report.

```bash
# Browser mode needs a Chromium. Point at one you have...
export TABSTOP_CHROMIUM_PATH=/path/to/chrome-or-chromium
# ...or download Playwright's: npx playwright-core install chromium

npx -y tabstop audit https://example.com                     # markdown report
npx -y tabstop audit page.html --mode browser                # measure a local file
npx -y tabstop audit page.html --json                        # structured JSON
npx -y tabstop audit page.html --fix                         # safe fixes, in place
npx -y tabstop audit https://example.com --mode browser --min-score 90   # CI gate
npx -y tabstop audit https://example.com --click "#menu"     # open a menu first, then check
npx -y tabstop audit https://example.com --device "iPhone 15"  # a phone layout
npx -y tabstop storybook http://localhost:6006               # every story of a Storybook
```

MCP client config:

```json
{ "mcpServers": { "tabstop": { "command": "npx", "args": ["-y", "tabstop", "mcp"] } } }
```

To work from source instead (this also gets you the `examples/` and test
fixtures), clone and build, then use `node dist/cli.js` in place of
`npx -y tabstop`:

```bash
git clone https://github.com/akshayjpatil/tabstop && cd tabstop
npm ci && npm run build
node dist/cli.js audit test/fixtures/inaccessible.html --mode browser   # demo
```

## Modes

`--mode auto|dom|browser` on the CLI, or the `mode` argument of `audit_url` and
`keyboard_walkthrough`. URLs default to `auto`, local files to `dom`.

| | DOM mode | Browser mode |
|---|---|---|
| Needs Chromium | No | Yes |
| Tab order | Predicted from the markup | Measured by pressing Tab |
| Contrast | Not measured | axe-core, on the rendered page |
| Keyboard trap (2.1.2), control Tab cannot reach or has no key handler (2.1.1), obscured focus (2.4.11) | Not measured | Checked |
| Focus visibility, target size (2.5.8) | Source heuristic for `outline:none` only | Measured |

HTML passed to the MCP tools can be checked in either mode too. In a browser it
is loaded on its own, without its relative stylesheets and scripts.

**In CI, pass `--mode browser`.** `auto` falls back to DOM mode when no browser
starts. It warns on stderr, but the gate still runs on the smaller set of checks.
With `--mode browser` the run exits `2` instead.

Tab order, names, roles and states come from Chromium. `tabstop audit` does not run a
screen reader: it shows what the browser hands to one, not what is said. See
[`tabstop announce`](#hear-a-real-screen-reader-optional) for that.

Each report has a Notes section saying what was not measured. Check the report's
mode before reading anything into a missing finding.

### Menus, dialogs and phone layouts

A page is checked as it loads. To check another state, bring it there first:

```bash
npx -y tabstop audit https://example.com --click "#menu-button"             # what the menu holds
npx -y tabstop audit https://example.com --viewport 390x844 --click "#nav"  # the phone layout's menu
npx -y tabstop audit https://example.com --wait-for ".results"              # content that loads late
```

`--click` can be repeated and clicks in the order given; each selector must match
one element. `--viewport` changes the window size only. These options need a browser, and
`tabstop diff` applies them to both versions. If a step cannot be done, the run stops with
exit code `2`.

`--device "iPhone 15"` uses the device's size, pixel ratio, touch, mobile layout and user
agent, with names from Playwright's device list. Chromium renders the page, so this is not
a test in Safari. Add `--viewport` to change only the size.

### Check that Enter and Space really work

`--press-keys` presses Enter and Space on custom controls such as `<div role="button">`.
If neither works, it clicks the control to compare. **This activates the controls, so use
it on test or staging pages.** Each try runs in a throwaway copy of the page whose
connections are cut first, so requests, forms and navigations it starts are stopped.
Loading the copies repeats the page's GET requests, and whatever its workers send while
loading. At most 20 controls are tried (8 on a hosted server), effects
slower than half a second are missed, and the report says which controls could not be
settled.

Both options also work with `tabstop diff`, `tabstop storybook`, the MCP tools (`device`,
`press_keys`) and the GitHub Action (`device`, `press-keys`).

## Find the component, not just the element

In browser mode tabstop names the React component behind each finding and, on a
development build, its source file and line, such as `CardButton` in `src/Card.tsx:12`.
It then groups findings that likely share a cause, so many findings can turn out to be a
few things to fix. Without React, repeated markup such as list items and cards is grouped
instead. Production builds of React shorten component names, so check a development build
for these details.

## Storybook

`tabstop storybook <url | build directory>` tabs through every story of a running
Storybook or a `storybook build` output (Storybook 7 or later; needs a browser).

```bash
npx -y tabstop storybook http://localhost:6006
npx -y tabstop storybook ./storybook-static --include "Forms/*"
```

Stories are checked as components, so page title, language, `<h1>` and `<main>` are not
checked. Findings are grouped by likely shared cause across stories. Docs pages and
stories tagged `!test` are skipped. A story that does not render is reported as "could not
check", never as a pass. Options: `--include`, `--min-score`, `--json`, `--concurrency 1-4`
(default 1), and the page options. Exit codes: `0` passed; `1` critical or serious
findings, or a story under `--min-score`; `2` some story could not be checked in full. A
dev server gives component names and source files; a static build usually does not. MCP
clients get the same through `audit_storybook`, and
[`examples/storybook.yml`](examples/storybook.yml) runs it on a pull request. It was tried
on Storybook 11.

## Hear a real screen reader (optional)

`tabstop announce <url|file>` tabs through a page in a browser window and records what a
real screen reader says at each stop, next to what the browser exposes. It flags only
silence and names that are not spoken. It has been run on a test page with Orca on Linux,
NVDA on Windows and VoiceOver on macOS.

It needs Node 24 or later, a desktop, and [Guidepup](https://www.guidepup.dev) installed
beside tabstop: `npm install tabstop @guidepup/guidepup@0.41`, then follow
[its setup guide](https://www.guidepup.dev/docs/guides/automated-environment-setup), which
changes system settings. While it runs it replaces your screen reader and needs the window
focus. It stops when done or on Ctrl+C, and starts your own screen reader again. Speech
differs between screen readers, versions and settings. It does not replace testing by
people who use one.

## What it checks

- **Keyboard** — the table above, plus positive-`tabindex` hijacks and unnamed stops.
  A custom control that Tab reaches and a click works is reported when nothing from the
  control up to the window listens for keys. This reads the handlers; tabstop does not press
  Enter or Space unless you ask with `--press-keys`, because that activates controls. A
  page-wide key listener could be what handles them, so on such pages this is not reported
  without `--press-keys`.
- **axe-core** WCAG 2.0/2.1/2.2 A+AA rules (roles, ARIA, names, contrast in browser mode…).
- **Structure** — heading order, `<h1>`, landmarks, page title, `lang`. HTML without a doctype, `<html>`, `<head>` or `<body>`
  is audited as a component, so the page-level ones (title, `lang`, `<h1>`, `<main>`) are skipped, and the Notes say so.
- **Forms & media** — label association, image alt, link purpose, accessible names.

Score = 100 − 15·critical − 8·serious − 4·moderate − 1·minor (floor 0). It is a
triage number, not a measure of conformance. One mistake in a shared component counts
once per place it appears, so also read `byRule` (JSON) or the "Repeated" line, which
count the listed findings of each rule. (A keyboard rule lists at most 50; the Notes then give the total.)

## Keyboard diff

`tabstop diff <before> <after>` tabs through two versions of a page (URLs or
HTML files) in a real browser and reports tab stops that were lost, added,
reordered, trapped, or are without visible focus, and new controls only a mouse
can use: those Tab cannot reach, and those with no handler for Enter or Space. It exits `1` on any of these except added stops (`--fail-on` changes
that). It exits `2` if nothing was found but only part of the page could be
checked: the walk gave up, a trap or open dialog held it, or not every control
could be checked for mouse-only access. A site that always opens a dialog on load
needs `--fail-on` without `incomplete`, or a `--click` that dismisses it.
A dialog that `--click` opened in both versions counts as fully compared. The report's headline describes the page
whatever `--fail-on` leaves out; its `Check:` line gives the result. A problem in a
part the old version's walk did not reach is listed as not compared and does not fail.

```bash
node dist/cli.js diff examples/menu/before.html examples/menu/after.html
```

The sample turns a menu button into a clickable `div`; the report names the
three tab stops that are gone.

Controls are matched by name, id and position. A control whose text changed is
reported as renamed only if it keeps its id, link target or field name;
otherwise it shows as one lost and one added. A control in a menu that closes when focus
leaves is judged by moving focus to its neighbours; if it has none, its focus
visibility is reported as not measured.

## Standards and mandates

```bash
node dist/cli.js standards                                             # list them
node dist/cli.js audit https://example.com --standard us-ada-title-ii  # map findings
```

The report marks which findings the chosen standard references and lists its
dates and other duties. It is not a compliance determination or legal advice.
Sources and their strength: [`docs/standards.md`](docs/standards.md).

## Fix mode

`--fix` and `suggest_fixes` make deterministic edits to HTML and JSX/TSX:

- Fills a missing `lang` only from a language the page already declares, cleans up positive `tabindex`, hardens `target="_blank"` links.
- Labels a form control only from its placeholder text, never from `name`.
- Flags images that lack `alt` with a TODO; they stay reported until described.
- In JSX and TSX, changes only the bytes being fixed, and only on plain elements such as `<img>`, never on components
  such as `<Image>`. Where a `{...spread}` or an expression decides the value, or a label may live elsewhere, you get a
  TODO with the line number. Clickable `<div>`s with no keyboard handling are reported as suggestions. Source files are
  not scored: audit the running page or a Storybook story for that.
- Leaves HTML with template code inside tags untouched and returns a TODO.
- Refuses files that are not UTF-8 rather than damaging them.

## Exit codes and environment

Exit codes: `0` passed, `1` gate failed (a critical or serious issue, or a score
below `--min-score`), `2` usage or runtime error.

| Variable | Effect |
|---|---|
| `TABSTOP_CHROMIUM_PATH` | Chromium or Chrome binary for browser mode |
| `TABSTOP_NO_SANDBOX=1` | Start Chromium without its sandbox, which is on by default. Needed as root and in most containers (the Docker image sets it). Audited pages are untrusted, so use it only in a throwaway container or for pages you trust |
| `TABSTOP_ALLOW_PRIVATE_NETWORK=1` | Let the HTTP server audit private-network addresses. It refuses them by default; stdio and the CLI allow them |
| `PORT`, `TABSTOP_HOST` | HTTP server port (8080) and bind address. Default `127.0.0.1`: only this machine can connect. `0.0.0.0` accepts others over IPv4 (the Docker image sets it), `::` over IPv6 as well. Anything but loopback needs authentication or `TABSTOP_ALLOW_UNAUTHENTICATED=1` |
| `TABSTOP_ACCESS_TOKENS` | Static access tokens for the HTTP server: comma-separated `name:sha256hex` entries, or the absolute path of a file with one per line. [How to make one](PUBLISHING.md#who-may-use-it) |
| `TABSTOP_OAUTH_ISSUER`, `TABSTOP_OAUTH_RESOURCE` | Accept OAuth access tokens from this authorization server, issued for this public URL (e.g. `https://tabstop.example.com/mcp`). Set both |
| `TABSTOP_OAUTH_SCOPE`, `TABSTOP_OAUTH_JWKS_URL` | Optional: scopes a token must have; where the signing keys are, if the authorization server publishes no metadata |
| `TABSTOP_OAUTH_AUDIENCE`, `TABSTOP_OAUTH_ADVERTISED_SCOPE`, `TABSTOP_OAUTH_AUTHORIZATION_SERVER` | For authorization servers such as Microsoft Entra that name things differently. [How](PUBLISHING.md#who-may-use-it) |
| `TABSTOP_EGRESS_PROXY` | `http://host:port` of a tabstop egress proxy that the HTTP server's requests for audited pages go through, on a server with no route of its own. It must be tabstop's (`dist/egress.js`): tabstop leaves the check of what a host name resolves to to it. The CLI and the stdio server do not use it. [`compose.egress.yaml`](compose.egress.yaml) sets this up |
| `TABSTOP_ALLOW_UNAUTHENTICATED=1` | Let the HTTP server listen beyond this machine without authentication. It refuses to start otherwise |
| `TABSTOP_REQUESTS_PER_MINUTE`, `TABSTOP_MAX_AUDITS_PER_CLIENT`, `TABSTOP_AUDITS_PER_DAY` | HTTP limits per client (60, 3 running or queued, 200). Off on loopback without authentication unless one is set |
| `TABSTOP_TRUSTED_PROXY_HOPS` | How many proxies in front append to `X-Forwarded-For` (0). Set it behind a proxy, or all clients share one address |
| `TABSTOP_ALLOWED_HOSTS` | Comma-separated host names the HTTP server answers to. When set, requests with a browser `Origin` from elsewhere are refused too. A server on loopback always allows only loopback names and these |
| `TABSTOP_MAX_CONCURRENT_AUDITS` | MCP server audits running at once (2); 10 more queue |
| `TABSTOP_AUDIT_TIMEOUT_MS` | MCP server limit per audit (130000) |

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
  ENG -. browser mode .-> BR
  M --> FIX
```

Tools: `audit_url`, `audit_html`, `keyboard_walkthrough`, `keyboard_diff`,
`audit_storybook`, `suggest_fixes`, `list_standards`.

## Install per platform

**Any MCP client (local, stdio)** — the universal snippet:

```json
{ "mcpServers": { "tabstop": { "command": "npx", "args": ["-y", "tabstop", "mcp"] } } }
```

**Remote (ChatGPT, Perplexity, hosted connectors)** — deploy the Dockerfile
(it includes Chromium; `compose.yaml` runs it locked down) behind HTTPS, then add `https://<your-host>/mcp` as a
custom MCP connector. Perplexity: Settings → Connectors → Add custom connector →
paste the URL (Streamable HTTP). ChatGPT: Settings → Connectors → add the same
URL. No public instance is hosted. The server takes OAuth access tokens from your
authorization server or static tokens, and refuses to face other machines without one;
read the hosting notes in [`PUBLISHING.md`](PUBLISHING.md) first.

| Platform | How |
|---|---|
| ChatGPT / Codex | Plugin (`plugin.json` + `skills/` + `mcp.json`) or remote MCP URL (not submitted to the directory yet) |
| Claude | `/plugin marketplace add akshayjpatil/tabstop`, or `claude mcp add tabstop -- npx -y tabstop mcp` |
| GitHub Copilot | Plugin marketplace manifest in `.github/plugin/`, agent in `agents/tabstop.agent.md`, `.mcp.json` |
| Perplexity | Custom MCP connector by remote URL (no public store) |
| Cursor | `.cursor-plugin/` (not in the Marketplace yet), or deeplink: `cursor://anysphere.cursor-deeplink/mcp/install?name=tabstop&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInRhYnN0b3AiLCJtY3AiXX0=` |
| Gemini CLI / Antigravity | `gemini extensions install https://github.com/akshayjpatil/tabstop` (`gemini-extension.json`) |
| VS Code | `.vscode/mcp.json` (included), or via the GitHub MCP Registry |
| Windsurf / Devin, Zed, Cline, Continue, Goose, JetBrains | Paste the universal snippet into each client's MCP settings — see [`docs/platforms.md`](docs/platforms.md) |

## CI

[`examples/keyboard-diff.yml`](examples/keyboard-diff.yml) fails a PR that
breaks keyboard access, using this repo's GitHub Action (`action.yml`). The
report is written to the job summary. Its `click`, `wait-for` and `viewport` inputs
work like the command line options above. The action runs the page's scripts, so use
it on `pull_request`, not `pull_request_target`.

Set `comment: true` to post the result as one comment on the pull request, updated on every
push, or `comment: on-failure` to post only once the check has failed. The job needs
`contents: read` and `pull-requests: write`. Pull requests from forks and Dependabot get a
read-only token: you get a warning, the result is in the job summary, and the check's
outcome is unchanged. In matrix jobs, set `comment-id` to the matrix value so each job keeps
its own comment.

The action hands its token to tabstop on standard input and does not put it in the
environment tabstop is started with. An `env` of your own that holds a token still does.
`actions/checkout` still stores a token in `.git/config` unless you give it
`persist-credentials: false`, which is worth doing when the pages under test are not yours.

[`examples/pr-audit.yml`](examples/pr-audit.yml) fails a PR on a low score.
This repo runs its tests and audits its own fixture in
[`.github/workflows/ci.yml`](.github/workflows/ci.yml).

See [`CHANGELOG.md`](CHANGELOG.md) for what each version added.

## Roadmap

- Later: a hosted remote MCP instance, and a GitHub App for line-level review comments.

## Privacy

See the [privacy policy](docs/privacy.md) and [terms](docs/terms.md).

## License

MIT © 2026 Akshay Patil. Built on [axe-core](https://github.com/dequelabs/axe-core) (MPL-2.0).
