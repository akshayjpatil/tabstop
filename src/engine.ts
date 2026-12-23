import { JSDOM } from "jsdom";
import axe from "axe-core";
import type { AuditOptions, AuditReport, HtmlAuditOptions, Issue, Severity, TabStop } from "./types.js";

export const VERSION = "0.1.0";
const sev = (impact?: string | null): Severity =>
  impact === "critical" ? "critical" : impact === "serious" ? "serious" : impact === "moderate" ? "moderate" : "minor";

export function selectorFor(el: Element): string {
  if ((el as HTMLElement).id) return `#${(el as HTMLElement).id}`;
  const parts: string[] = []; let cur: Element | null = el;
  while (cur && cur.tagName !== "BODY" && parts.length < 4) {
    let p = cur.tagName.toLowerCase();
    const cls = (cur.getAttribute("class") || "").trim().split(/\s+/).filter(Boolean)[0];
    if (cls) p += `.${cls}`;
    const parent: Element | null = cur.parentElement;
    if (parent) { const sibs = [...parent.children].filter(c => c.tagName === cur!.tagName);
      if (sibs.length > 1) p += `:nth-of-type(${sibs.indexOf(cur) + 1})`; }
    parts.unshift(p); cur = parent;
  }
  return parts.join(" > ") || el.tagName.toLowerCase();
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex],[contenteditable="true"],audio[controls],video[controls],summary';
export function computeTabOrder(doc: Document): TabStop[] {
  const els = [...doc.querySelectorAll(FOCUSABLE)].filter(el => {
    const ti = el.getAttribute("tabindex");
    if (ti !== null && parseInt(ti) < 0) return false;
    if ((el as HTMLElement).hidden) return false;
    return true;
  });
  // Positive tabindex first (ascending), then document order — per HTML spec.
  const pos = els.filter(e => parseInt(e.getAttribute("tabindex") || "0") > 0)
    .sort((a, b) => parseInt(a.getAttribute("tabindex")!) - parseInt(b.getAttribute("tabindex")!));
  const rest = els.filter(e => !(parseInt(e.getAttribute("tabindex") || "0") > 0));
  return [...pos, ...rest].map((el, i) => ({
    index: i + 1, selector: selectorFor(el), tag: el.tagName.toLowerCase(),
    role: el.getAttribute("role"),
    name: (el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.getAttribute("value") || el.getAttribute("placeholder") || "").trim().slice(0, 60),
    tabindex: el.hasAttribute("tabindex") ? parseInt(el.getAttribute("tabindex")!) : null,
    focusVisible: null,
  }));
}

function structuralChecks(doc: Document): Issue[] {
  const issues: Issue[] = []; let n = 0;
  const add = (rule: string, severity: Severity, wcag: string, message: string, el: Element | null, fix: string) =>
    issues.push({ id: `ts-${++n}`, rule, severity, wcag, message, selector: el ? selectorFor(el) : "html", html: el?.outerHTML.slice(0, 200), fix, source: "tabstop" });

  if (!doc.documentElement.getAttribute("lang"))
    add("html-lang", "serious", "3.1.1 Language of Page", "<html> has no lang attribute; screen readers may use the wrong pronunciation.", doc.documentElement, 'Add lang="en" (or the page language) to <html>.');
  if (!doc.title.trim())
    add("document-title", "serious", "2.4.2 Page Titled", "Page has no <title>.", doc.head, "Add a descriptive <title>.");
  const headings = [...doc.querySelectorAll("h1,h2,h3,h4,h5,h6")];
  if (!headings.some(h => h.tagName === "H1"))
    add("heading-h1", "moderate", "1.3.1 Info and Relationships", "No <h1> on the page.", doc.body, "Add one <h1> naming the page's main topic.");
  let prev = 0;
  for (const h of headings) { const lvl = parseInt(h.tagName[1]);
    if (prev && lvl > prev + 1) add("heading-order", "moderate", "1.3.1 Info and Relationships", `Heading level skips from h${prev} to h${lvl}: "${h.textContent?.trim().slice(0, 50)}".`, h, `Use h${prev + 1} here, or restructure so levels increase by one.`);
    prev = lvl; }
  const landmarks = doc.querySelectorAll('main,[role="main"],nav,[role="navigation"],header,footer,[role="banner"],[role="contentinfo"]');
  if (!doc.querySelector('main,[role="main"]'))
    add("landmark-main", "moderate", "1.3.1 Info and Relationships", "No <main> landmark; screen-reader users cannot jump to the primary content.", doc.body, "Wrap the primary content in <main>.");
  void landmarks;
  doc.querySelectorAll("img:not([alt])").forEach(img =>
    add("image-alt", "critical", "1.1.1 Non-text Content", "Image has no alt attribute.", img, 'Add alt text describing the image, or alt="" if purely decorative.'));
  doc.querySelectorAll("input,select,textarea").forEach(el => {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (["hidden", "submit", "button", "reset", "image"].includes(type)) return;
    const id = el.getAttribute("id");
    const labelled = (id && doc.querySelector(`label[for="${id}"]`)) || el.closest("label") ||
      el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title");
    if (!labelled) add("form-label", "critical", "1.3.1 Info and Relationships / 4.1.2 Name Role Value",
      `Form control <${el.tagName.toLowerCase()}${type ? ` type="${type}"` : ""}> has no associated label.`, el,
      "Add a <label for> pointing at this control's id (placeholder text is not a label).");
  });
  doc.querySelectorAll("[tabindex]").forEach(el => { const ti = parseInt(el.getAttribute("tabindex")!);
    if (ti > 0) add("positive-tabindex", "serious", "2.4.3 Focus Order",
      `Positive tabindex="${ti}" hijacks the natural tab order and almost always breaks keyboard navigation.`, el,
      'Remove the tabindex (use tabindex="0" only if the element is not natively focusable) and fix the DOM order instead.'); });
  doc.querySelectorAll("a[href],button").forEach(el => {
    const name = (el.getAttribute("aria-label") || el.textContent || "").trim();
    if (!name && !el.querySelector("img[alt]:not([alt=''])"))
      add("accessible-name", "critical", "4.1.2 Name Role Value / 2.4.4 Link Purpose",
        `<${el.tagName.toLowerCase()}> has no accessible name; screen readers announce it as just "${el.tagName.toLowerCase()}".`, el,
        "Add visible text or an aria-label describing the action/destination.");
    else if (/^(click here|here|read more|more|link)$/i.test(name))
      add("link-purpose", "moderate", "2.4.4 Link Purpose (In Context)", `Link text "${name}" does not describe its destination.`, el,
        "Rewrite the link text to name the destination, e.g. \"Read the pricing guide\".");
  });
  // Focus-style heuristic (DOM mode): a global outline:none with no :focus replacement.
  const css = [...doc.querySelectorAll("style")].map(s => s.textContent || "").join("\n");
  if (/outline\s*:\s*(none|0)\b/.test(css) && !/:focus(-visible)?\b[^{]*\{[^}]*(outline|box-shadow|border)/.test(css))
    add("focus-visible", "serious", "2.4.7 Focus Visible", "CSS removes outlines (outline:none) with no :focus replacement — keyboard users cannot see where they are.", doc.body,
      "Add a visible :focus-visible style (outline or box-shadow with ≥3:1 contrast) instead of removing outlines.");
  return issues;
}

export const AXE_OPTIONS = {
  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
  resultTypes: ["violations"],
};

async function axeChecks(dom: JSDOM): Promise<Issue[]> {
  const { window } = dom;
  // axe-core runs inside the jsdom window.
  (window as any).eval(axe.source);
  const results = await (window as any).axe.run(window.document, AXE_OPTIONS);
  return axeToIssues(results);
}

/** Convert raw axe results (from jsdom or a real page) to tabstop issues. */
export function axeToIssues(results: any): Issue[] {
  const issues: Issue[] = []; let n = 0;
  for (const v of results.violations) {
    const wcagTag = v.tags.find((t: string) => /^wcag\d+$/.test(t));
    const wcag = wcagTag ? `WCAG ${wcagTag.replace("wcag", "").split("").join(".")}` : "WCAG";
    for (const node of v.nodes) {
      issues.push({ id: `axe-${++n}`, rule: v.id, severity: sev(node.impact || v.impact), wcag,
        message: `${v.help}. ${node.failureSummary?.replace(/\n+/g, " ") || ""}`.trim(),
        selector: node.target.join(" ") || "html", html: node.html?.slice(0, 200),
        fix: v.helpUrl ? `See ${v.helpUrl} — ${v.description}` : v.description, source: "axe" });
    }
  }
  return issues;
}

export function scoreIssues(issues: Issue[]): Pick<AuditReport, "score" | "summary"> {
  const summary = { critical: 0, serious: 0, moderate: 0, minor: 0, total: issues.length };
  issues.forEach(i => summary[i.severity]++);
  const score = Math.max(0, 100 - summary.critical * 15 - summary.serious * 8 - summary.moderate * 4 - summary.minor);
  return { score, summary };
}

export async function auditHtml(html: string, target = "inline-html", url?: string, opts: HtmlAuditOptions = {}): Promise<AuditReport> {
  const dom = new JSDOM(html, { url: url || "https://example.invalid/", runScripts: "outside-only", pretendToBeVisual: true });
  const doc = dom.window.document;
  const axeIssues = opts.axeIssues ?? await axeChecks(dom);
  // De-dupe: drop tabstop structural dupes that axe already covers for same selector+family.
  const axeKeys = new Set(axeIssues.map(i => `${i.rule}|${i.selector}`));
  const family: Record<string, string> = { "image-alt": "image-alt", "html-lang": "html-has-lang", "document-title": "document-title", "form-label": "label", "accessible-name": "button-name" };
  const structural = structuralChecks(doc).filter(i => !(family[i.rule] && [...axeKeys].some(k => k.startsWith(family[i.rule] + "|"))));
  const issues = [...structural, ...axeIssues].sort((a, b) =>
    ({ critical: 0, serious: 1, moderate: 2, minor: 3 }[a.severity] - { critical: 0, serious: 1, moderate: 2, minor: 3 }[b.severity]));
  const { score, summary } = scoreIssues(issues);
  return { tool: "tabstop", version: VERSION, target, mode: "dom", timestamp: new Date().toISOString(),
    score, summary, issues, notes: [], tabOrder: computeTabOrder(doc),
    structure: { headings: [...doc.querySelectorAll("h1,h2,h3,h4,h5,h6")].map(h => ({ level: parseInt(h.tagName[1]), text: h.textContent?.trim().slice(0, 80) || "" })),
      landmarks: [...doc.querySelectorAll('main,nav,header,footer,aside,[role="main"],[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"],[role="search"]')].map(e => e.getAttribute("role") || e.tagName.toLowerCase()) } };
}

export async function auditUrl(url: string, opts: AuditOptions = {}): Promise<AuditReport> {
  // Prefer the real-browser adapter (keyboard walkthrough); fall back to fetch+DOM.
  try {
    const { auditUrlBrowser } = await import("./browser.js");
    return await auditUrlBrowser(url, opts);
  } catch { /* fall through */ }
  const res = await fetch(url, { headers: { "user-agent": "tabstop/0.1 (+https://github.com/akshayjpatil/tabstop)" }, redirect: "follow" });
  if (!res.ok) throw new Error(`Fetch failed: ${res.status} ${res.statusText} for ${url}`);
  return auditHtml(await res.text(), url, url);
}
