---
name: tabstop
description: Audit web pages and HTML for accessibility (WCAG 2.2 AA) — keyboard tab order, focus visibility, headings, landmarks, labels, alt text, contrast — and apply safe deterministic fixes. Use when the user asks to check accessibility/a11y, WCAG compliance, keyboard navigation, names and labels for screen readers, or to fix accessibility issues in a page, component, or PR.
license: MIT
metadata:
  author: Akshay Patil
  version: "0.2.0"
---

# tabstop — the accessibility agent that tabs through your page

Scanners check your DOM. tabstop checks your tab order. In browser mode it
presses Tab in a real Chromium and reports the sequence a keyboard user meets,
traps, unreachable controls and focus you cannot see, alongside axe-core
WCAG 2.2 AA rules, structure, form labels and image alt text. Every issue comes
with severity, WCAG criterion, element selector, and a suggested fix.

## Modes

- **browser** — measured: real Tab sequence, `keyboard-trap` (2.1.2),
  `keyboard-unreachable` and `keyboard-inoperable` (2.1.1), `focus-obscured` (2.4.11), focus visibility,
  target size, and contrast. Needs Chromium (`TABSTOP_CHROMIUM_PATH`).
- **dom** — no browser: tab order is predicted from markup, and contrast and
  the measured keyboard checks are absent.
- **auto** — the default for URLs. Local files default to `dom`.

Read the report's mode and Notes section, and tell the user what was not
measured. Never present an unmeasured check as passed. Use `browser` mode for
keyboard questions.

## Tools (MCP)

If the tabstop MCP server is connected, prefer its tools:

- `audit_url` — audit a live page. Args: `url`, optional `format` (`markdown` | `json`), `mode` (`auto` | `dom` | `browser`).
- `audit_html` — audit raw HTML (rendered component output, a file's contents). Static by default; `mode: "browser"` renders it and presses Tab.
- `keyboard_walkthrough` — the tab sequence only, for a `url` or `html`; optional `mode`.
- `keyboard_diff` — tab through two versions of a page (`before_url` or `before_html`,
  `after_url` or `after_html`) and list what keyboard users lost. Needs a browser.
- `audit_storybook` — audit every story of a running Storybook (`url`), grouped by shared
  cause. Each story counts against a hosted server's daily quota.
- `suggest_fixes` — apply safe deterministic fixes to HTML or JSX/TSX. Returns fixed source
  plus what changed and what still needs a human. Components are never edited.

- `list_standards` — standards and mandates you can pass as `standard` to
  `audit_url` / `audit_html` (CLI: `--standard`, `standards`). Ask where the
  user's organization operates and what kind it is before picking one. The
  report marks findings the standard references; it is not a compliance
  verdict or legal advice, so never say a page passes a law.

The tools that load a page also take `click` (selectors to click first, e.g. to open a
menu or dialog), `wait_for` and `viewport` (e.g. `390x844`). A page is otherwise checked
only as it loads, so use `click` for anything that starts closed. `device` (e.g.
`iPhone 15`) emulates a phone in Chromium. `press_keys` really presses Enter and Space on
custom controls, which activates them: set it only for test or staging pages, or with the
user's consent.

Findings name the React component, and its file and line on development builds. Fix each
entry under "Likely shared causes" once, in that component.

The HTTP server refuses private-network addresses unless
`TABSTOP_ALLOW_PRIVATE_NETWORK=1`; stdio and the CLI allow them.

## CLI fallback

If MCP is unavailable but a shell is:

```bash
npx -y tabstop audit https://example.com          # markdown report
npx -y tabstop audit page.html --mode browser      # measure a local file
npx -y tabstop audit page.html --json             # structured JSON
npx -y tabstop audit page.html --fix              # safe fixes in place
npx -y tabstop audit https://example.com --mode browser --min-score 90   # CI gate
npx -y tabstop audit https://example.com --click "#menu"  # open a menu first
npx -y tabstop diff before.html after.html                # what keyboard users lost
npx -y tabstop storybook http://localhost:6006            # every story
```

Exit codes: 0 passed, 1 gate failed, 2 usage or runtime error.

## Workflow

1. **Audit first.** Run `audit_url`/`audit_html` before changing anything.
   Report the score and group issues by severity (critical → minor). When a rule repeats
   (`byRule` in JSON), look for the shared component or style behind it and report it once,
   with the number of places affected. Lists stop at 50 per keyboard rule; the Notes give the total.
2. **Walk the tab order** with `keyboard_walkthrough` when the complaint is
   keyboard navigation, focus, or "can I use this without a mouse".
3. **Fix in severity order.** Use `suggest_fixes` for the deterministic set
   (lang, image TODO flags, labels taken from placeholder text only,
   positive-tabindex cleanup). Images stay reported until described. Then hand-fix the rest using each issue's `fix` guidance, in the shared component where there is one.
4. **Never invent content.** Alt text, labels, and link text need human
   meaning. tabstop flags them as TODO — ask the user or write descriptive
   text from visible context; never ship `alt="image"` or `aria-label="button"`.
5. **Re-audit** after fixes and report the before/after score. After changing markup,
   styles or scripts, run `keyboard_diff` to check that nothing was lost for keyboard users. Note honestly
   that automated checks cover only part of WCAG — recommend a
   manual keyboard + screen-reader pass for anything user-facing. tabstop does not run a
   screen reader, so never say how one would announce something.

## Rules

- Positive `tabindex` is almost always a bug: remove it and fix DOM order.
- Placeholder text is not a label. Icon-only buttons need an accessible name.
- `outline: none` without a `:focus-visible` replacement fails WCAG 2.4.7.
- Heading levels describe structure, not font size; never skip levels.
