---
name: tabstop
description: Audit web pages and HTML for accessibility (WCAG 2.2 AA) — keyboard tab order, focus visibility, headings, landmarks, labels, alt text, contrast — and apply safe deterministic fixes. Use when the user asks to check accessibility/a11y, WCAG compliance, keyboard navigation, screen-reader readiness, or to fix accessibility issues in a page, component, or PR.
license: MIT
metadata:
  author: Akshay Patil
  version: "0.1.0"
---

# tabstop — the accessibility agent that tabs through your page

Scanners check your DOM. tabstop checks your tab order: the exact sequence a
keyboard user experiences, plus axe-core WCAG 2.2 AA violations, heading and
landmark structure, form labels, image alt text, and focus visibility. Every
issue comes with severity, WCAG criterion, element selector, and a concrete fix.

## Tools (MCP)

If the tabstop MCP server is connected, prefer its tools:

- `audit_url` — audit a live page. Args: `url`, optional `format` (`markdown` | `json`).
- `audit_html` — audit raw HTML (rendered component output, a file's contents).
- `keyboard_walkthrough` — the tab sequence only; flags positive `tabindex`,
  unnamed stops, and stops with no visible focus indicator.
- `suggest_fixes` — apply safe deterministic fixes to HTML/JSX source. Returns
  fixed source plus what changed and what still needs a human.

## CLI fallback

If MCP is unavailable but a shell is:

```bash
npx -y tabstop audit https://example.com          # markdown report
npx -y tabstop audit page.html --json             # structured JSON
npx -y tabstop audit page.html --fix              # safe fixes in place
npx -y tabstop audit https://example.com --min-score 90   # CI gate
```

## Workflow

1. **Audit first.** Run `audit_url`/`audit_html` before changing anything.
   Report the score and group issues by severity (critical → minor).
2. **Walk the tab order** with `keyboard_walkthrough` when the complaint is
   keyboard navigation, focus, or "can I use this without a mouse".
3. **Fix in severity order.** Use `suggest_fixes` for the deterministic set
   (lang, alt placeholders, label association, positive-tabindex cleanup),
   then hand-fix the rest using each issue's `fix` guidance.
4. **Never invent content.** Alt text, labels, and link text need human
   meaning. tabstop flags them as TODO — ask the user or write descriptive
   text from visible context; never ship `alt="image"` or `aria-label="button"`.
5. **Re-audit** after fixes and report the before/after score. Note honestly
   that automated checks catch roughly a third of WCAG issues — recommend a
   manual keyboard + screen-reader pass for anything user-facing.

## Rules

- Positive `tabindex` is almost always a bug: remove it and fix DOM order.
- Placeholder text is not a label. Icon-only buttons need an accessible name.
- `outline: none` without a `:focus-visible` replacement fails WCAG 2.4.7.
- Heading levels describe structure, not font size; never skip levels.
