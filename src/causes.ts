/** Groups findings that probably have one cause: the same component, or markup so alike that one template likely wrote it.
 *  A guess either way, so when in doubt findings stay apart. */
import type { Cause, Issue } from "./types.js";

/** What grouping needs of a finding. `origin` names the page or story it is from, when there are several. */
export type CausedIssue = Pick<Issue, "rule" | "severity" | "selector" | "html" | "component"> & { origin?: string };

const SEVERITIES = ["critical", "serious", "moderate", "minor"];
const MAX_EXAMPLES = 3;
/** Rules that ask for a text about the one element. */
const OWN_WORDS = /^label|-(?:name|alt)$/;

/** Tag, role, type and classes of the element, from its start tag, which a report may have cut short. */
function looks({ html = "", selector }: CausedIssue): { text: string; distinct: boolean } {
  const start = /^<([^\s/>]+)((?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^>"'])*)/.exec(html);
  if (!start) return { text: shape(selector.split(/ > | >>> /).pop()!), distinct: false };
  const attrs = new Map([...start[2].matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s"']+)))?/g)].map(m => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? ""]));
  const classes = (attrs.get("class") ?? "").split(/\s+/).filter(Boolean).sort(), role = attrs.get("role") ?? "";
  return { text: JSON.stringify([start[1].toLowerCase(), role, attrs.get("type") ?? "", classes]), distinct: classes.length > 0 || !!role };
}

/** A selector without what tells repeated items apart: positions, attribute values and the numbers in ids. */
const shape = (selector: string) => selector.replace(/:nth-(?:last-)?(?:of-type|child)\([^()]*\)|:(?:first|last)-(?:of-type|child)/g, "")
  .replace(/\[([^[\]=~|^$*]+)[~|^$*]?=(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^[\]]*)\]/g, "[$1]")
  .replace(/#(?:\\.|[^\s>.:[#])+/g, id => id.replace(/\d+/g, "0"));

/** The path to the element, without the element itself. Empty when the selector names it directly. */
function surroundings(selector: string): string {
  const steps = shape(selector).split(/(?<= > | >>> )/);
  return steps.slice(0, -1).join("");
}

/** The findings of each group, in the order given. */
function groups<T extends CausedIssue>(issues: T[]): T[][] {
  const byKey = new Map<string, T[]>();
  const put = (key: string, issue: T) => { const group = byKey.get(key); if (group) group.push(issue); else byKey.set(key, [issue]); };
  /** For each rule and look, the different paths such elements were found at. */
  const paths = new Map<string, Set<string>>();
  const bare: { issue: T; look: string; path: string; distinct: boolean }[] = [];
  for (const issue of issues) {
    const { component } = issue, { text, distinct } = looks(issue);
    if (component?.source) put(JSON.stringify([issue.rule, component.name, component.source]), issue);
    // One component can hold many different elements, so its name alone is not enough.
    else if (component) put(JSON.stringify([issue.rule, component.name, component.path, text]), issue);
    else {
      // Fields with ids of their own each need their own words, however alike they look.
      const id = OWN_WORDS.test(issue.rule) ? /#[^#]*$/.exec(shape(issue.selector).split(/ > | >>> /).pop()!)?.[0] : undefined;
      const look = JSON.stringify([issue.rule, text, id]), path = surroundings(issue.selector);
      paths.set(look, (paths.get(look) ?? new Set()).add(path));
      bare.push({ issue, look, path, distinct });
    }
  }
  for (const { issue, look, path, distinct } of bare) {
    // Two plain <img> or <a> elements with nothing known about where they are need not be related.
    if (!path && !distinct) { put(JSON.stringify([look, issue.selector, issue.html]), issue); continue; }
    // Selectors are as short as they can be, so items of one list can have paths of different lengths. A short one joins the
    // longer one it is the end of, if there is only one such.
    const longer = [...paths.get(look)!].filter(p => p !== path && p.endsWith(`> ${path}`)), longest = longer.filter(p => !longer.some(q => q !== p && q.endsWith(`> ${p}`)));
    put(JSON.stringify([look, longest.length === 1 ? longest[0] : path]), issue);
  }
  return [...byKey.values()];
}

/** Likely shared causes, worst first and then largest first. Every finding is in exactly one. */
export function groupCauses(issues: CausedIssue[]): Cause[] {
  return causeGroups(issues).map(g => g.cause);
}

/** The same with the findings of each cause. */
export function causeGroups<T extends CausedIssue>(issues: T[]): { cause: Cause; found: T[] }[] {
  return groups(issues).map(found => {
    const { rule, component } = found[0], origins = [...new Set(found.flatMap(i => i.origin ?? []))];
    const cause: Cause = { rule, severity: SEVERITIES[Math.min(...found.map(i => SEVERITIES.indexOf(i.severity)))] as Cause["severity"], count: found.length, ...(component ? { component } : {}),
      selectors: [...new Set(found.map(i => i.selector))].slice(0, MAX_EXAMPLES), ...(origins.length ? { origins } : {}) };
    return { cause, found };
  }).sort((a, b) => SEVERITIES.indexOf(a.cause.severity) - SEVERITIES.indexOf(b.cause.severity) || b.cause.count - a.cause.count);
}
