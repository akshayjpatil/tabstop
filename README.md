# tabstop

[![npm version](https://img.shields.io/npm/v/tabstop.svg)](https://www.npmjs.com/package/tabstop) [![M8ven Score](https://m8ven.ai/badge/mcp/akshayjpatil/tabstop)](https://m8ven.ai/mcp/akshayjpatil/tabstop?s=readme)

[![tabstop MCP server](https://mcprush.com/badge/tabstop-mcp/card.svg)](https://mcprush.com/to/tabstop-mcp?ref=badge)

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

**Contents:** [Quick start](#quick-start) · [Installation](#installation) · [Command reference](#command-reference) ·
[MCP tools](#mcp-tool-reference) · [HTTP server](#http-server) · [GitHub Action](#github-action-reference) ·
[Report output](#report-output) · [Troubleshooting](#troubleshooting) ·
[Environment](#exit-codes-and-environment) · [Install per platform](#install-per-platform) ·
[Agent Skill](#agent-skill) · [Library](#use-as-a-library) · [Docker](#run-in-docker) · [Development](#development) ·
[Getting help](#getting-help)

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

## Installation

| Way | Commands |
|---|---|
| Without installing | `npx -y tabstop <command>` (add `@0.3.2` to pin a version) |
| Global | `npm install -g tabstop`, then `tabstop <command>` |
| In a project | `npm install --save-dev tabstop`, then `npx tabstop <command>` |
| From source | `git clone https://github.com/akshayjpatil/tabstop && cd tabstop && npm ci && npm run build`, then `node dist/cli.js <command>` |
| Docker | See [Run in Docker](#run-in-docker) |

Check the install with `tabstop --version`.

### Set up a browser

Browser mode needs Chromium or Chrome. Use the one you have, or download Playwright's:

```bash
export TABSTOP_CHROMIUM_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"  # macOS
export TABSTOP_CHROMIUM_PATH="$(command -v chromium || command -v google-chrome)"            # Linux
$env:TABSTOP_CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"       # Windows PowerShell

npx playwright-core install chromium   # or download one
```

In a project, `npx tabstop audit <url> --mode browser` fails with the reason if no browser
starts, which makes it a quick check of the setup.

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

## Command reference

Every command also takes `--help` (`-h`) and `--version` (`-v`). An option that does not
belong to a command is an error. Examples use `tabstop`; without a global install
(`npm install -g tabstop`), write `npx -y tabstop`.

### `tabstop audit <url|file>`

Checks one page: an `http(s)` URL, a `file://` URL or an HTML file.

| Option | Effect |
|---|---|
| `--mode auto\|dom\|browser` | See [Modes](#modes). URLs default to `auto`, files to `dom` |
| `--md`, `--json` | Markdown (default) or JSON on stdout |
| `--min-score N` | Fail if the score is below `N` (0-100), instead of failing on any critical or serious issue |
| `--standard ID` | Mark the findings a [standard](#standards-and-mandates) references. The default gate then counts only those |
| `--fix` | Fix a local file in place, then audit it. See [Fix mode](#fix-mode) |
| page options | See below |

```bash
tabstop audit page.html                                   # static check of a file
tabstop audit page.html --mode browser --json > report.json
tabstop audit http://localhost:3000 --mode browser --min-score 90
tabstop audit page.html --fix                             # edits page.html
tabstop audit src/Card.tsx --fix                          # edits source; it is not scored
```

### Page options

For `audit`, `diff` and `storybook`; `announce` takes the first three. Any of them needs a
browser, so `audit` then runs in browser mode. See
[Menus, dialogs and phone layouts](#menus-dialogs-and-phone-layouts).

| Option | Effect |
|---|---|
| `--click SELECTOR` | Click an element first. Repeat for more clicks, in order. Each selector must match one element |
| `--wait-for SELECTOR` | Wait until a matching element is visible |
| `--viewport WxH` | Window size, such as `390x844`. Default 1280x800, or that of the device |
| `--device NAME` | Emulate a device from Playwright's list, such as `"iPhone 15"` |
| `--press-keys` | [Press Enter and Space](#check-that-enter-and-space-really-work) on custom controls. This activates them |

### `tabstop diff <before> <after>`

Compares the keyboard walk of two versions of a page. Each is a URL or an HTML file. Needs a
browser. Takes `--md`, `--json`, the page options, and:

| Option | Effect |
|---|---|
| `--fail-on LIST` | Comma-separated kinds that fail: `lost`, `trapped`, `focus`, `unreachable`, `inoperable`, `reordered`, `incomplete`, `added`, or `none`. Default: all but `added` |
| `--label TEXT` | A name for the page in the report heading |

```bash
tabstop diff old.html new.html
tabstop diff https://example.com https://preview.example.com --fail-on lost,trapped
tabstop diff old.html new.html --click "#menu-button" --json
```

See [Keyboard diff](#keyboard-diff) for how controls are matched and what exit `2` means.

### `tabstop storybook <url|dir>`

| Option | Effect |
|---|---|
| `--include PATTERN` | Only stories whose id, title, `title/name` or file matches this glob or `/regex/`. Repeat to add more |
| `--concurrency N` | Stories audited at once, 1-4. Default 1 |
| `--min-score N` | Fail if a story scores below `N` |
| `--md`, `--json` | Output format |
| page options | Applied to every story |

See [Storybook](#storybook).

### `tabstop announce <url|file>`

Takes `--md`, `--json`, `--click`, `--wait-for` and `--viewport`. It needs setup first: see
[Hear a real screen reader](#hear-a-real-screen-reader-optional). It exits `1` when a stop is
silent or its name is not heard, `2` when not every stop was reached, and `130` on Ctrl+C.

### `tabstop standards`

Lists the IDs that `--standard` and the MCP `standard` argument accept: `wcag22-aa`,
`us-ada-title-ii`, `us-hhs-504`, `us-section-508`, `eu-en-301-549`, `eu-eaa`,
`uk-public-sector`, `ca-ontario-aoda`, `ca-manitoba`, `ca-federal`, `in-sebi`, `il-si-5568`,
`au-dda` and `jp-jis-x-8341-3`.

### `tabstop mcp`

Starts the MCP server on stdio, which is what MCP clients run. `--http` serves Streamable
HTTP instead, on `--port` (default `$PORT` or 8080). See [HTTP server](#http-server).

## MCP tool reference

After adding the [client config](#quick-start), ask your assistant in plain words, for
example "Audit http://localhost:3000 for accessibility" or "Did my change break keyboard
access?". It picks the tool.

| Tool | Arguments (`?` = optional) |
|---|---|
| `audit_url` | `url`, `format?`, `mode?`, `standard?`, page arguments |
| `audit_html` | `html`, `format?`, `mode?`, `standard?`, page arguments. Static analysis unless `mode` or a page argument asks for a browser |
| `keyboard_walkthrough` | `url` or `html`, `mode?`, page arguments |
| `keyboard_diff` | `before_url` or `before_html`, `after_url` or `after_html`, `format?`, page arguments |
| `audit_storybook` | `url`, or `directory` (stdio only, absolute path), `include?` (list), `max_stories?` (1-40, default 20), `format?`, page arguments |
| `suggest_fixes` | `html`: HTML or JSX/TSX source. Returns the fixed text; writes no file |
| `list_standards` | none |

`format` is `markdown` (default) or `json`. The page arguments are `viewport`, `device`,
`wait_for`, `click` (a list of up to 10 selectors) and `press_keys`; they work like the
command line options.

## HTTP server

```bash
tabstop mcp --http --port 8080                 # this machine only
curl http://127.0.0.1:8080/health
```

The MCP endpoint is `POST /mcp`, stateless, with request bodies up to 4 MiB. It refuses to
audit private-network addresses unless `TABSTOP_ALLOW_PRIVATE_NETWORK=1`, so to check a page
on `localhost`, use the CLI or the stdio server.

To let other machines connect, set `TABSTOP_HOST=0.0.0.0` and configure sign-in. For a
private server, a static token is the simplest:

```bash
token="$(openssl rand -base64 32)"   # give this to the client
hash="$(printf %s "$token" | openssl dgst -sha256 -r | cut -d ' ' -f 1)"
TABSTOP_ACCESS_TOKENS="ci:$hash" TABSTOP_HOST=0.0.0.0 tabstop mcp --http
```

The client sends `Authorization: Bearer <token>`. Put HTTPS in front of it. For OAuth, Docker,
the egress proxy and the limits, see [Who may use it](PUBLISHING.md#who-may-use-it) and
[the environment variables](#exit-codes-and-environment).

### Run in Docker

The image includes Chromium. It listens beyond the container, so it needs sign-in (or
`TABSTOP_ALLOW_UNAUTHENTICATED=1`, only when nothing else can reach it).

```bash
git clone https://github.com/akshayjpatil/tabstop && cd tabstop
docker build -t tabstop .
docker run --rm -p 127.0.0.1:8080:8080 --memory 2g \
  -e TABSTOP_ACCESS_TOKENS="ci:<sha256 of the token>" tabstop
```

[`compose.yaml`](compose.yaml) runs it with no capabilities, a read-only file system and memory
and process limits. It starts without sign-in on loopback:

```bash
docker compose up --build --detach
curl http://127.0.0.1:8080/health
```

### Put it on the internet

1. Run it behind an HTTPS proxy, such as Caddy, that passes `/mcp` and everything below
   `/.well-known/oauth-protected-resource`.
2. Configure sign-in, and set `TABSTOP_ALLOW_UNAUTHENTICATED=0` so that a mistake stops the
   server instead of opening it.
3. Set `TABSTOP_ALLOWED_HOSTS` to the public host name, and `TABSTOP_TRUSTED_PROXY_HOPS` to the
   number of proxies (1 for Caddy alone).
4. Keep a memory limit: one page can make Chromium use several gigabytes.
5. Restrict outbound traffic.

```bash
export TABSTOP_ALLOWED_HOSTS=tabstop.example.com TABSTOP_TRUSTED_PROXY_HOPS=1 TABSTOP_ALLOW_UNAUTHENTICATED=0
export TABSTOP_OAUTH_ISSUER=https://id.example.com TABSTOP_OAUTH_RESOURCE=https://tabstop.example.com/mcp
docker compose up --build --detach
```

### OAuth

tabstop is only the resource server: your authorization server signs people in. Register the
public `/mcp` URL there as an API (audience). Access tokens must be JWTs signed with RSA, ECDSA
or EdDSA, with that URL in `aud`, and with `sub` and `exp`. MCP clients also need a way to
register with your authorization server.

For **Microsoft Entra** (v2.0 tokens), register an application, set its Application ID URI to
the `/mcp` URL, expose a scope such as `mcp.access`, set `requestedAccessTokenVersion` to 2, and:

```bash
TABSTOP_OAUTH_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
TABSTOP_OAUTH_RESOURCE=https://tabstop.example.com/mcp
TABSTOP_OAUTH_AUDIENCE=<the application's client ID>
TABSTOP_OAUTH_SCOPE=mcp.access
TABSTOP_OAUTH_ADVERTISED_SCOPE=https://tabstop.example.com/mcp/mcp.access
```

This follows Microsoft's documentation and has not been tried against a real tenant.

### Tokens and limits

Static tokens need at least 32 characters; only their SHA-256 hashes are configured. To replace
one, list the new hash under the same name beside the old one, restart, then remove the old one.

Each client may send 60 requests a minute, have 3 audits running or queued, and start 200 a day.
Over a limit the answer is `429` with `Retry-After`. Counts are kept in memory, per instance.

### Outbound network rules

`audit_url` fetches any URL it is given, and in a browser so does the page. The server refuses
private addresses, but add rules outside the container too: allow public addresses, your DNS
resolver and your authorization server, and refuse private ranges, link-local (including the
cloud metadata address `169.254.169.254`) and the host's own addresses. This does the main part
without firewall rules, giving the browser's container no route out:

```bash
docker compose -f compose.yaml -f compose.egress.yaml up --build --detach
```

Details are under [Outbound network rules](PUBLISHING.md#outbound-network-rules).

## GitHub Action reference

The Action runs `tabstop diff` on pull requests; see [CI](#ci) for how to use it safely.

```yaml
- uses: actions/checkout@v4
- uses: akshayjpatil/tabstop@v0.3.2
  with:
    pages: |
      public/index.html
    root: public
```

Give either `pages`, or both `before` and `after`.

| Input | Meaning |
|---|---|
| `pages` | HTML files in the repository, one per line, each compared with the base commit's version |
| `root` | Directory the site is served from. Default: the repository root |
| `before`, `after` | A file or URL for each version |
| `base` | Commit, branch or tag to compare `pages` with. Default: where the pull request left its base branch |
| `fail-on` | As `--fail-on` |
| `click` | Selectors to click first, one per line |
| `wait-for`, `viewport`, `device` | As the command line options |
| `press-keys` | `true` to press Enter and Space. Default `false` |
| `comment` | `false` (default), `true` or `on-failure` |
| `comment-id` | Keeps comments from matrix jobs apart |
| `github-token` | Token for the comment. Default `github.token` |

The output `failed` lists the kinds that failed the check, and is empty when it passed. To fail
on a score instead, run `tabstop audit` in a step, as
[`examples/pr-audit.yml`](examples/pr-audit.yml) does.

### Recipes

Fail a pull request on a low score (any CI system can run these two lines):

```bash
export TABSTOP_CHROMIUM_PATH="$(command -v google-chrome)"
npx -y tabstop audit ./dist/index.html --mode browser --min-score 90
```

Compare a preview deployment with production on GitHub:

```yaml
on: [pull_request]
permissions:
  contents: read
  pull-requests: write
jobs:
  keyboard:
    runs-on: ubuntu-latest
    steps:
      - uses: akshayjpatil/tabstop@v0.3.2
        with:
          before: https://example.com/
          after: https://preview.example.com/
          comment: on-failure
```

Audit every Storybook story: copy [`examples/storybook.yml`](examples/storybook.yml).

## Report output

The markdown report gives the score, the issue counts, what was not measured, and for each
issue its severity, WCAG criterion, element and fix. `audit --json` gives:

| Field | Content |
|---|---|
| `score`, `summary` | The score, and counts by severity |
| `mode` | `browser` or `dom`: check it before trusting a missing finding |
| `issues[]` | `rule`, `severity`, `wcag`, `message`, `selector`, `fix`, and in browser mode sometimes `component` |
| `byRule[]`, `causes[]` | Findings counted by rule, and grouped by likely shared cause |
| `tabOrder[]` | Each stop: `index`, `selector`, `role`, `name`, `tabindex`, `focusVisible` |
| `structure` | Headings and landmarks |
| `notes[]` | The limits of this run |

```bash
tabstop audit page.html --json | jq '.issues[] | select(.severity == "critical") | .selector'
```

A full example: [`examples/sample-report.md`](examples/sample-report.md).

## Troubleshooting

| Problem | What to do |
|---|---|
| The report says `mode: dom` for a URL | No browser started. Set `TABSTOP_CHROMIUM_PATH`, or run `npx playwright-core install chromium`. `--mode browser` shows the error |
| Chromium does not start as root or in a container | Its sandbox cannot start. Set `TABSTOP_NO_SANDBOX=1`, only in a throwaway container or for pages you trust |
| `File not found` for a web address | Include `http://` or `https://` |
| `... is source code, not a page` | Audit what it renders (dev server or Storybook), or add `--fix` to edit the source |
| A menu or dialog is not checked | Open it with `--click` |
| The HTTP server refuses to start | It listens beyond this machine without sign-in. See [HTTP server](#http-server) |
| The HTTP server will not audit `localhost` | Set `TABSTOP_ALLOW_PRIVATE_NETWORK=1` on a private server, or use the CLI |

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

### Client setup

Every local client runs the same command, `npx -y tabstop mcp`. To give it a browser, add
`"env": { "TABSTOP_CHROMIUM_PATH": "/path/to/chrome" }` beside `args`.

| Client | Steps |
|---|---|
| Claude Code | `claude mcp add tabstop -- npx -y tabstop mcp`, or `/plugin marketplace add akshayjpatil/tabstop` then `/plugin install tabstop@tabstop-marketplace` |
| Claude Desktop | Add the universal snippet to `claude_desktop_config.json`, or build a bundle with `npm run bundle:mcpb` |
| Cursor | Use the deeplink above, or add the universal snippet to `.cursor/mcp.json` |
| VS Code | Put the snippet below in `.vscode/mcp.json` |
| Windsurf / Devin | Settings → Cascade → MCP servers → add the universal snippet |
| Zed | Add the snippet below to `settings.json` |
| Cline | MCP Servers panel → Configure → universal snippet |
| Continue | `.continue/mcpServers/tabstop.yaml` with the name, command and args |
| Goose | `goose configure` → Add extension → Command-line → `npx -y tabstop mcp` |
| JetBrains | Settings → Tools → AI Assistant → MCP → universal snippet |
| Gemini CLI | `gemini extensions install https://github.com/akshayjpatil/tabstop` |

VS Code:

```json
{ "servers": { "tabstop": { "type": "stdio", "command": "npx", "args": ["-y", "tabstop", "mcp"] } } }
```

Zed:

```json
{ "context_servers": { "tabstop": { "command": "npx", "args": ["-y", "tabstop", "mcp"], "env": {} } } }
```

LangChain (JavaScript), after `npm i @langchain/mcp-adapters @langchain/core @langchain/langgraph`:

```js
import { MultiServerMCPClient } from "@langchain/mcp-adapters";

const client = new MultiServerMCPClient({
  mcpServers: { tabstop: { transport: "stdio", command: "npx", args: ["-y", "tabstop", "mcp"] } },
});
const tools = await client.getTools(); // pass these to your agent
await client.close();                  // when the agent has finished
```

## Agent Skill

[`skills/tabstop/SKILL.md`](skills/tabstop/SKILL.md) tells an assistant when to use tabstop and
how to report results honestly. The plugin manifests include it. To add it by hand, copy the
`skills/tabstop` folder into your assistant's skills folder, for Claude Code:

```bash
git clone --depth 1 https://github.com/akshayjpatil/tabstop /tmp/tabstop
mkdir -p ~/.claude/skills && cp -r /tmp/tabstop/skills/tabstop ~/.claude/skills/
```

A workflow that works with any assistant:

1. Audit first, and group findings by severity.
2. Walk the tab order when the complaint is about the keyboard or focus.
3. Apply `suggest_fixes`, then fix the rest by hand. Write alt text and labels yourself.
4. Audit again, and run a keyboard diff to check nothing was lost.
5. Test by hand with a keyboard and a screen reader before calling anything accessible.

## Use as a library

```bash
npm install tabstop
```

```js
import { auditHtml, auditUrl } from "tabstop";

const fromMarkup = await auditHtml('<img src="chart.png">', "snippet");
console.log(fromMarkup.score, fromMarkup.issues.map(i => i.rule));

const fromPage = await auditUrl("https://example.com", { mode: "browser" });
console.log(fromPage.tabOrder.map(stop => stop.name));
```

The report has the fields under [Report output](#report-output). `auditUrl` also takes
`viewport`, `device`, `waitFor`, `click`, `pressKeys` and `allowPrivateNetwork`. If the URL comes
from someone else, pass `allowPrivateNetwork: false`. `tabstop/mcp` exports the MCP server.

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

## Benchmarks

[`bench/`](bench/README.md) measures tabstop against public accessibility datasets on Hugging
Face: [React A11y Repairs](https://huggingface.co/datasets/Akshayjp11/react-a11y-repairs), 535
React components with a verified bug and fix each, and Veduis's
[WCAG 2.2 fail and pass pairs](https://huggingface.co/datasets/VeduisWeb/wcag-2-2-html-fail-pass-pairs).
A broken version counts as caught when tabstop reports a rule on it that it does not report on
the fixed one.

React A11y Repairs, tabstop 0.3.2, all 535 records:

| How the dataset's authors found the bug | DOM mode | Browser mode (Chrome) |
|---|---|---|
| axe-core alone | 67 of 75 | 67 of 75 |
| axe-core and a keyboard test | 103 of 127 | 101 of 124 |
| only by using the component | 12 of 333 | 21 of 330 |

The browser-mode run scored 529 records; the other 6 returned an error and were left out. It was
made before 6 records were corrected for the dataset's v1.0 release, and in it 52 fixed versions
still had a critical or serious finding, which are worth checking as possible false positives. DOM mode
renders each component to static HTML, so nothing it finds depends on a click or key press.
These numbers measure tabstop on this dataset only, not whether any page conforms to a standard.

```bash
npm run build && npm run bench:repairs -- --split all
TABSTOP_CHROMIUM_PATH=/path/to/chrome npm run bench:repairs -- --mode browser --split all
npm run bench:wcag-pairs
```

## Development

```bash
npm ci
npm run build
TABSTOP_CHROMIUM_PATH=/path/to/chrome npm test   # browser tests are skipped without a browser
npm run demo                                     # audit the sample page
npm run check:manifests                          # versions and tool lists agree
npm run bundle:mcpb                              # build the desktop bundle
```

Releases are described in [`PUBLISHING.md`](PUBLISHING.md#releasing-to-npm).

## Getting help

Open an issue at <https://github.com/akshayjpatil/tabstop/issues>. For a wrong finding, include
the command or tool, the mode the report says ran, the version, and the URL or a small piece of
HTML that shows it. Never include credentials or private source. See
[`docs/support.md`](docs/support.md).

## Roadmap

- Later: a hosted remote MCP instance, and a GitHub App for line-level review comments.

## Privacy

See the [privacy policy](docs/privacy.md) and [terms](docs/terms.md).

## License

MIT © 2026 Akshay Patil. Built on [axe-core](https://github.com/dequelabs/axe-core) (MPL-2.0).
