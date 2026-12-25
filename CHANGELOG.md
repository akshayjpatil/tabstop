# Changelog

## 0.2.0 (not released yet)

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
