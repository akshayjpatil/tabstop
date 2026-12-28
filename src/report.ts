import { exposedText } from "./exposed.js";
import { describeWcag } from "./standards.js";
import type { AuditReport, PageSetup, SourceComponent } from "./types.js";

// Everything that came from the audited page goes through inline() or code(), so page text
// cannot start a heading, break the table or smuggle links and HTML into the report.

const oneLine = (s: string) => s.replace(/[\s\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ").trim();

export function inline(s: string): string {
  return oneLine(s)
    .replace(/[\\`*[\]<>|~]/g, "\\$&")
    .replace(/(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, "\\_") // underscores inside words are harmless
    .replace(/&(?=#?\w+;)/g, "\\&");
}

/** Code span fenced with more backticks than the text contains. */
export function code(s: string): string {
  const text = oneLine(s);
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(m => m[0].length));
  const fence = "`".repeat(longest + 1);
  return longest ? `${fence} ${text} ${fence}` : `${fence}${text || " "}${fence}`;
}

/** Tables split on pipes even inside code. The text is read as CSS, one escape at a time, so a backslash is never
 *  split from what it escapes: an escaped pipe becomes the equivalent CSS hex escape, any other escape stays as it is,
 *  and a bare pipe is escaped for the table. */
export const tableCode = (s: string) => code(s.replace(/\\[^]|\|/g, m => (m === "|" ? "\\|" : m === "\\|" ? "\\7c " : m)));

/** The state a page was checked in, as the end of "Checked ...". */
export function describeSetup({ device, viewport, waitFor, click = [], pressKeys }: PageSetup): string {
  // Whatever the device's own browser is, the page was rendered by Chromium, and its findings are Chromium's.
  const other = device && (/iPhone|iPad|iPod/i.test(device) ? "not Safari on that device" : /Safari/i.test(device) ? "not Safari" : /Firefox/i.test(device) ? "not Firefox" : "not the device itself");
  return [...(device ? [`as ${inline(device)} emulated in Chromium (${other})`] : []), ...(viewport ? [`at ${viewport.width}×${viewport.height}px`] : []), ...(waitFor ? [`once ${code(waitFor)} was visible`] : []),
    ...(click.length ? [`after clicking ${click.map(code).join(", then ")}`] : []),
    ...(pressKeys ? ["trying Enter, Space and a click on custom controls"] : [])].join(", ");
}

/** `CardButton` in `src/Card.tsx:12`. Give another `format` where backticks do not suit. */
export const describeComponent = ({ name, source }: SourceComponent, format: (s: string) => string = code): string =>
  format(name) + (source ? ` in ${format(`${source.file}:${source.line}`)}` : "");

const MAX_CAUSES = 10;
function sharedCauses({ causes, summary }: AuditReport): string[] {
  const shared = causes.filter(c => c.count > 1);
  if (!shared.length) return [];
  return ["**Likely shared causes:**", "", `The ${summary.total} findings have ${summary.causes} likely cause(s). Start with those behind more than one finding:`, "",
    ...shared.slice(0, MAX_CAUSES).map(c => `- ${inline(c.rule)} ×${c.count} (${c.severity}): ${c.component ? describeComponent(c.component) : "elements with the same kind of markup"}, e.g. ${c.selectors.map(code).join(", ")}`),
    ...(shared.length > MAX_CAUSES ? [`- and ${shared.length - MAX_CAUSES} more`] : []), ""];
}

export function toMarkdown(r: AuditReport): string {
  const lines: string[] = [];
  lines.push(`# tabstop report — ${inline(r.target)}`, "",
    `**Score: ${r.score}/100** · ${r.summary.total} issue(s) ` +
    `(${r.summary.critical} critical, ${r.summary.serious} serious, ${r.summary.moderate} moderate, ${r.summary.minor} minor) · ` +
    `mode: ${r.mode} · ${r.timestamp}`, "");
  const repeated = r.byRule.filter(g => g.count > 1);
  const shared = sharedCauses(r);
  if (repeated.length) lines.push(`Repeated: ${repeated.map(g => `${inline(g.rule)} ×${g.count} (${g.severity})`).join(", ")}.` +
    (shared.length ? "" : " Repeats of one rule often share a cause, such as one component."), "");
  lines.push(...shared);
  if (r.setup) lines.push(`Checked ${describeSetup(r.setup)}.`, "");
  if (r.notes.length) lines.push("**Limits of this run:**", "", ...r.notes.map(n => `- ${inline(n)}`), "");
  const std = r.standard;
  if (std) lines.push(`## Standard: ${std.name}`, "",
    `${std.region} · ${describeWcag(std)} · ${std.status} · applies to: ${std.appliesTo}`, "",
    ...(std.wcag ? [`${std.relevantCount} finding(s) on criteria it references, ${std.beyondCount} outside it. The score counts all findings.`, ""] : []),
    ...std.milestones.map(m => `- ${m.date} (${m.upcoming ? "upcoming" : "in effect"}): ${m.who}`),
    ...std.obligations.map(o => `- Also check: ${o}`), "", std.note, "");
  if (!r.issues.length) lines.push("No issues found by these automated checks. Still test with a keyboard and a real screen reader.", "");
  for (const i of r.issues) {
    lines.push(`## [${i.severity}] ${inline(i.rule)} — ${inline(i.wcag.startsWith("WCAG") ? i.wcag : "WCAG " + i.wcag)}${i.outsideStandard ? " (outside the chosen standard)" : ""}`, "",
      inline(i.message), "", `- **Element:** ${code(i.selector)}`);
    if (i.component) lines.push(`- **Component:** ${describeComponent(i.component)}`);
    if (i.html) lines.push(`- **HTML:** ${code(i.html)}`);
    lines.push(`- **Fix:** ${inline(i.fix)}`, "");
  }
  lines.push("## Keyboard tab order", "");
  if (!r.tabOrder.length) lines.push("No focusable elements found.", "");
  else {
    const unmeasured = r.mode === "dom" ? "not measured (DOM mode)" : "not measured";
    const exposed = r.tabOrder.map(t => (t.exposed ? exposedText(t.exposed) : "")), extra = exposed.some(e => e);
    lines.push(`| # | Element | Name | Focus visible |${extra ? " Also exposed by the browser |" : ""}`, `|---|---|---|---|${extra ? "---|" : ""}`);
    for (const [i, t] of r.tabOrder.entries())
      lines.push(`| ${t.index} | ${tableCode(t.selector)} | ${inline(t.name) || "—"} | ${t.focusVisible === null ? unmeasured : t.focusVisible ? "yes" : "**NO**"} |${extra ? ` ${inline(exposed[i]) || "—"} |` : ""}`);
    lines.push("");
  }
  lines.push("## Structure", "",
    `- Headings: ${r.structure.headings.map(h => `h${h.level} "${inline(h.text)}"`).join(" → ") || "none"}`,
    `- Landmarks: ${r.structure.landmarks.map(inline).join(", ") || "none"}`, "",
    "_Generated by [tabstop](https://github.com/akshayjpatil/tabstop) — scanners check your DOM; tabstop checks your tab order._");
  return lines.join("\n");
}
