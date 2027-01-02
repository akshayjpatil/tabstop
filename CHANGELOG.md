# Changelog

## Unreleased

### Fixed

- Nested tab panels: controls that Tab cannot reach were passed over when the tab panel around them was itself a
  tab stop (`tabindex="0"`), an inner tablist included. Where the panels are inside the tablist, as in an
  accordion, a reachable control in a panel no longer hides that the tabs themselves cannot be reached, and
  mouse-only controls in a panel are reported. A page with these problems can now score lower.
- Focus visibility: on a busy machine, a clock or other moving part of the page could pass for a focus
  indicator, so a control without one was not reported. Such places are now watched for longer, and a
  change is left out when what is beside it did not come back with focus.
- GitHub Action: comparing pages with the base commit on a pull request aborted Node with
  `uv__close: Assertion 'fd > STDERR_FILENO' failed`. Reading the token closed standard input, and the
  next git pipe was given descriptor 0. /dev/null now takes it.
- Markdown tables: a selector with an escaped backslash right before a pipe, such as `a\\|b`, now keeps its
  meaning. The pipe used to be read as escaped and turned into `\7c`, which changed the selector shown.

## 0.3.2 (2026-12-27)

### Changed

- README: installation, browser setup, client setup, the Agent Skill, library use, Docker and
  hosting, CI recipes, development and getting help. No change in behaviour.

## 0.3.1 (2026-12-27)

### Changed

- README: a full usage reference for every command and option, the MCP tools, the HTTP server,
  the GitHub Action, the report fields and troubleshooting. No change in behaviour.

## 0.3.0 (2026-12-27)

### Added

- **React component and source file** behind each finding and tab stop (React 18 and 19, browser
  mode; file and line on development builds).
- **Likely shared causes:** `causes` and `summary.causes` in JSON and a section in markdown.
  The score is unchanged.
- **`tabstop storybook`** and the `audit_storybook` MCP tool audit every story of a Storybook.
- **`--device`** emulates a phone or tablet from Playwright's list, rendered by Chromium.
- **`--press-keys`** (off by default) presses Enter and Space on custom controls in copies of the
  page that are cut off from the network. Confirmed findings are marked `verified`.
- **`tabstop announce`** records what a real screen reader says at each tab stop. Optional; needs
  Guidepup.
- Browser audits report the states, description, chosen value, level and position the browser
  exposes at each tab stop. `tabstop diff` lists controls whose role or states changed.
- **Deterministic fixes for JSX and TSX** (`--fix` and `suggest_fixes`).
- **Pull request comment** in the GitHub Action (`comment`, `comment-id`, `github-token`),
  updated in place.
- **The HTTP server can require sign-in:** OAuth access tokens from your authorization server,
  static tokens stored as hashes, or both, with limits per client on requests and audits.
  Microsoft Entra v2 tokens work through `TABSTOP_OAUTH_AUDIENCE` and
  `TABSTOP_OAUTH_ADVERTISED_SCOPE` (not tried against a real tenant).
- **Egress proxy** for a hosted server: `compose.egress.yaml` runs Chromium in a container with no
  route of its own (`TABSTOP_EGRESS_PROXY`, `dist/egress.js`).

### Changed

- **Breaking:** the HTTP server, and so the Docker image, refuses to listen beyond this machine
  without authentication. Configure it, or set `TABSTOP_ALLOW_UNAUTHENTICATED=1`.
- `tabstop audit` on a `.js`, `.jsx`, `.ts` or `.tsx` file without `--fix` is now an error instead
  of scoring source as HTML.

### Fixed

- A name that `aria-labelledby` takes from another field no longer includes what is typed there.

## 0.2.0 (2026-12-25)

### Added

- **Check menus, dialogs and phone layouts.** `--click`, `--wait-for` and `--viewport`
  (window size only, not device emulation) bring a page into the state you want before it is checked. They work with
  `tabstop audit` and `tabstop diff`, as inputs of the GitHub Action, and as `click`,
  `wait_for` and `viewport` in the MCP tools.
- **`keyboard-inoperable` (WCAG 2.1.1):** reports a custom control that Tab reaches and a
  click works, but where no handler for Enter or Space was found. `tabstop diff` reports new ones
  as `inoperable`.
- **`keyboard_diff` MCP tool:** an assistant can compare a page before and after its own
  change, from URLs or from HTML.
- **HTML in a real browser:** `audit_html` and `keyboard_walkthrough` can render HTML and
  press Tab through it, instead of only predicting the tab order.
- **Repeated findings:** reports count the findings of each rule (`byRule` in JSON, a
  "Repeated" line in markdown), because many of one kind often share a cause. The score is
  calculated as before.
- **`compose.yaml`** runs the HTTP server in a locked-down container. CI builds the image and
  audits a page in it.

### Changed

- **`tabstop mcp --http` accepts connections only from the same machine by default**, because it
  has no authentication. Set `TABSTOP_HOST=0.0.0.0` to accept others over IPv4, as the
  Docker image now does, or `::` for IPv6 as well.
- When the HTTP server checks host names (on loopback, or with `TABSTOP_ALLOWED_HOSTS`), it also
  refuses requests from web pages of other hosts, as the MCP specification requires.
- `tabstop audit <url>` warns on stderr when no browser starts and it falls back to DOM mode.
  Use `--mode browser` in CI to fail instead.
- `eu-en-301-549` now covers only the Web Accessibility Directive (public sector). The European
  Accessibility Act has its own entry, `eu-eaa`. It names no WCAG version, so no finding is left out.
- Standards: 13 of the 14 entries now cite the official publisher, and reports say when one does not.
  Israel no longer counts 1.2.4, 1.2.5 and 3.1.2, which its standard leaves out at AA; Manitoba and
  Ontario list their earlier dates for public bodies.
- `tabstop diff` and the Action now also fail on `inoperable` by default. If you set
  `--fail-on` or `fail-on` yourself, add it to your list.
- `keyboard_walkthrough` uses a real browser for `html` when one is available, as it
  already did for `url`. Pass `mode: "dom"` for the old behaviour. `audit_html` stays
  static unless you ask for a browser.

### Fixed

- The HTTP server no longer audits pages on its own machine's public address, which could
  reach services that a firewall hides. It also accepts at most 100 connections at once, so
  unfinished uploads cannot use up its memory.
- A control in a menu that closes when focus leaves no longer counts as visibly focused
  just because the menu closed. The menu also stays open while its items are checked.
- A page that starts with focus inside something that then closes is no longer said to
  keep focus in a loop.

## 0.1.0 (2026-12-25)

First version on npm: audits in DOM and browser mode, the keyboard walk, `tabstop diff`
and the GitHub Action, fix mode, standards mapping, and the MCP server.
