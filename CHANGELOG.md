# Changelog

## 0.2.0 (not released yet)

### Added

- **Check menus, dialogs and phone layouts.** `--click`, `--wait-for` and `--viewport`
  bring a page into the state you want before it is checked. They work with
  `tabstop audit` and `tabstop diff`, as inputs of the GitHub Action, and as `click`,
  `wait_for` and `viewport` in the MCP tools.
- **`keyboard-inoperable` (WCAG 2.1.1):** reports a custom control that Tab reaches and a
  click works, but where nothing handles Enter or Space. `tabstop diff` reports new ones
  as `inoperable`.
- **`keyboard_diff` MCP tool:** an assistant can compare a page before and after its own
  change, from URLs or from HTML.
- **HTML in a real browser:** `audit_html` and `keyboard_walkthrough` can render HTML and
  press Tab through it, instead of only predicting the tab order.

### Changed

- `tabstop diff` and the Action now also fail on `inoperable` by default. If you set
  `--fail-on` or `fail-on` yourself, add it to your list.
- `keyboard_walkthrough` uses a real browser for `html` when one is available, as it
  already did for `url`. Pass `mode: "dom"` for the old behaviour. `audit_html` stays
  static unless you ask for a browser.

### Fixed

- A control in a menu that closes when focus leaves no longer counts as visibly focused
  just because the menu closed. The menu also stays open while its items are checked.
- A page that starts with focus inside something that then closes is no longer said to
  keep focus in a loop.

## 0.1.0 (2026-12-25)

First version on npm: audits in DOM and browser mode, the keyboard walk, `tabstop diff`
and the GitHub Action, fix mode, standards mapping, and the MCP server.
