# tabstop — accessibility agent

tabstop tabs through a web page like a keyboard user and reports what it
meets: tab order, unreachable controls, keyboard traps, focus you cannot see,
plus axe-core WCAG 2.0/2.1/2.2 A+AA rules and structure checks (headings,
landmarks, labels, alt text). Scanners check your DOM; tabstop checks your
tab order.

These are automated findings, not a compliance verdict. They cover only part
of WCAG and do not replace manual testing or testing with disabled users.
Never tell a user their page is WCAG- or ADA-compliant based on a tabstop
report.

## When to use it

Use the tabstop MCP tools when the user asks to check accessibility / a11y,
keyboard navigation, focus order, or to fix accessibility issues in a page,
component, or PR:

- `audit_url` — audit a live page (`url`, optional `format`, `mode`).
- `audit_html` — audit raw HTML (rendered component output, a file's contents).
- `keyboard_walkthrough` — the tab sequence only, for a `url` or `html`.
- `keyboard_diff` — tab through two versions of a page (`before_url` or
  `before_html`, `after_url` or `after_html`) and list what keyboard users lost.
- `audit_storybook` — audit every story of a running Storybook (`url`).
- `suggest_fixes` — safe deterministic fixes to HTML or JSX/TSX. Returns fixed source,
  what changed, and what still needs a human.
- `list_standards` — standards/mandates for the `standard` argument. Ask where
  the user's organization operates and what kind it is before picking one;
  the report is not a compliance determination or legal advice.

The tools that load a page also take `click` (selectors to click first, e.g. to
open a menu), `wait_for`, `viewport` (e.g. `390x844`), `device` (e.g. `iPhone 15`)
and `press_keys` (activates custom controls; test or staging pages only). A page is otherwise
checked only as it loads.

## Modes

- `browser` — measured: real Tab sequence in Chromium, keyboard trap (2.1.2),
  unreachable control (2.1.1), obscured focus (2.4.11), focus visibility,
  target size, contrast. Needs Chromium (`TABSTOP_CHROMIUM_PATH`).
- `dom` — no browser: tab order predicted from markup; measured keyboard
  checks and contrast are absent.
- `auto` — default for URLs. Local files default to `dom`.

Read the report's mode and Notes section and tell the user what was not
measured. Never present an unmeasured check as passed.

## Workflow

1. Audit first, before changing anything. Report the score and group issues
   by severity (critical → minor).
2. For keyboard complaints, run `keyboard_walkthrough`.
3. Fix in severity order: `suggest_fixes` for the deterministic set (lang,
   image TODO flags, labels from placeholder text only, positive-tabindex
   cleanup), then hand-fix the rest using each issue's `fix` guidance.
4. Never invent content. Alt text, labels, and link text need human meaning —
   tabstop flags them as TODO. Never ship `alt="image"` or
   `aria-label="button"`.
5. Re-audit after fixes and report the before/after score. After changing
   markup, styles or scripts, run `keyboard_diff`.

## CLI fallback

If the MCP server is unavailable but a shell is:

```bash
npx -y tabstop audit https://example.com          # markdown report
npx -y tabstop audit page.html --mode browser      # measure a local file
npx -y tabstop audit page.html --json             # structured JSON
npx -y tabstop audit page.html --fix              # safe fixes, in place
```

Install this extension with:
`gemini extensions install https://github.com/akshayjpatil/tabstop`
