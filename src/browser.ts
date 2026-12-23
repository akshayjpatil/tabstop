import { chromium } from "playwright-core";
import { auditHtml } from "./engine.js";
import type { AuditOptions, AuditReport, Issue } from "./types.js";

/** Real-browser audit: renders the page, then physically tabs through it,
 *  recording focus sequence and whether each stop shows a visible indicator. */
export async function auditUrlBrowser(url: string, _opts: AuditOptions = {}): Promise<AuditReport> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(url, { waitUntil: "networkidle", timeout: 30000 }).catch(() => page.goto(url, { timeout: 30000 }));
    const html = await page.content();
    const report = await auditHtml(html, url, url);
    report.mode = "browser";

    // Keyboard walkthrough: press Tab up to 100 times, capture focused element + focus style.
    const stops: { selector: string; focusVisible: boolean; name: string }[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const cs = getComputedStyle(el);
        const sel = el.id ? `#${el.id}` : el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/)[0] : "");
        const visible = (cs.outlineStyle !== "none" && cs.outlineWidth !== "0px") || cs.boxShadow !== "none";
        return { selector: sel, focusVisible: visible, name: (el.getAttribute("aria-label") || el.innerText || "").trim().slice(0, 60),
                 w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height };
      });
      if (!info) break;
      if (seen.has(info.selector + info.name)) break; // wrapped around / trap
      seen.add(info.selector + info.name);
      stops.push(info);
      if (!info.focusVisible) {
        const issue: Issue = { id: `kb-${stops.length}`, rule: "focus-visible", severity: "serious",
          wcag: "2.4.7 Focus Visible", message: `Tab stop ${stops.length} (${info.selector}${info.name ? ` "${info.name}"` : ""}) shows no visible focus indicator (no outline/box-shadow when focused).`,
          selector: info.selector, fix: "Add a :focus-visible outline or box-shadow with at least 3:1 contrast against adjacent colors.", source: "tabstop" };
        report.issues.push(issue); report.summary.serious++; report.summary.total++;
      }
      if (info.w > 0 && (info.w < 24 || info.h < 24)) {
        report.issues.push({ id: `kb-t${stops.length}`, rule: "target-size", severity: "moderate", wcag: "2.5.8 Target Size (Minimum)",
          message: `Tab stop ${stops.length} (${info.selector}) is ${Math.round(info.w)}×${Math.round(info.h)}px — below the 24×24px WCAG 2.2 minimum.`,
          selector: info.selector, fix: "Increase the clickable area to at least 24×24px (44×44px recommended).", source: "tabstop" });
        report.summary.moderate++; report.summary.total++;
      }
    }
    report.tabOrder = stops.map((s, i) => ({ index: i + 1, selector: s.selector, tag: s.selector.split(/[.#]/)[0],
      role: null, name: s.name, tabindex: null, focusVisible: s.focusVisible }));
    report.score = Math.max(0, 100 - report.summary.critical * 15 - report.summary.serious * 8 - report.summary.moderate * 4 - report.summary.minor);
    return report;
  } finally { await browser.close(); }
}
