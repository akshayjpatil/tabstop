/** Compares the keyboard walk of two versions of a page: what a keyboard user lost, gained or
 *  can no longer see. Everything here is derived from two browser-mode audit reports. */
import { VERSION } from "./engine.js";
import { describeStates } from "./exposed.js";
import { code, describeComponent, describeSetup, inline, tableCode } from "./report.js";
import type { AuditReport, Issue, PageSetup, TabStop, WalkEnd } from "./types.js";

export const FAIL_KINDS = ["lost", "trapped", "focus", "unreachable", "inoperable", "reordered", "incomplete", "added"] as const;
export type FailKind = (typeof FAIL_KINDS)[number];
/** A new tab stop is normal in a change, so "added" is reported without failing unless asked for. */
export const DEFAULT_FAIL_ON: FailKind[] = ["lost", "trapped", "focus", "unreachable", "inoperable", "reordered", "incomplete"];

interface Side { target: string; stops: number; walkEnd: WalkEnd }
export interface KeyboardDiff {
  tool: "tabstop"; version: string; before: Side; after: Side;
  /** False when part of the page was not compared: a walk gave up, the new version's walk was held by a trap or
   *  dialog, or either version was not fully checked for mouse-only controls. */
  complete: boolean;
  lost: TabStop[];
  added: TabStop[];
  moved: { name: string; selector: string; from: number; to: number }[];
  renamed: { selector: string; from: string; to: string }[];
  /** Controls whose role or states changed, such as one that lost aria-expanded. For information: it never fails the check. */
  restated: { index: number; name: string; selector: string; from: string; to: string }[];
  focusLost: TabStop[];
  trapped: Issue[];
  unreachable: Issue[];
  /** Tab reaches these, but no handler for Enter or Space was found, or the keys were pressed and did nothing (`verified`). */
  inoperable: Issue[];
  /** The state both versions were checked in, when one was asked for. */
  setup?: PageSetup;
  /** Stops of the old version that the unfinished new walk never got far enough to check. */
  notChecked: TabStop[];
  /** Problems of the new version that may be old: the old version's walk never got to where they are. */
  notCompared: { focus: TabStop[]; unreachable: Issue[]; inoperable: Issue[] };
  notes: string[];
}

type Pair = [TabStop, TabStop];
const GAVE_UP: WalkEnd[] = ["capped", "stopped", "lost"];

const textKey = (s: TabStop) => JSON.stringify([s.tag, s.role, s.name, s.name ? "" : s.selector]);

/** Lines up the controls that keep their order (a longest common subsequence), preferring those that also
 *  keep their place. Without this, a new "Read more" link would be paired with an old one further down. */
function aligned(before: TabStop[], after: TabStop[]): Pair[] {
  const weight = (a: TabStop, b: TabStop) => (textKey(a) !== textKey(b) ? 0 : a.selector === b.selector ? 1.001 : 1);
  const best = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--) {
    const w = weight(before[i], after[j]);
    best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], w ? w + best[i + 1][j + 1] : 0);
  }
  const pairs: Pair[] = [];
  for (let i = 0, j = 0; i < before.length && j < after.length;) {
    const w = weight(before[i], after[j]);
    if (w && best[i][j] === w + best[i + 1][j + 1]) pairs.push([before[i++], after[j++]]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return pairs;
}

/** Says which stop of the old page is which stop of the new one. Selectors shift when siblings change,
 *  so what a control is called counts for more than where it sits. */
function match(before: TabStop[], after: TabStop[]): Pair[] {
  const pairs = aligned(before, after);
  const left = new Set(before), right = new Set(after);
  for (const [a, b] of pairs) { left.delete(a); right.delete(b); }
  const hasId = (s: TabStop) => /^#\S+$/.test(s.selector);
  // What is left over moved, or changed.
  const passes: ((s: TabStop) => string | null)[] = [
    s => (hasId(s) ? s.selector : null),
    s => (s.name ? JSON.stringify([s.tag, s.role, s.name]) : null),
    s => (s.name ? JSON.stringify([s.role, s.name]) : null),
    s => (s.name ? s.name : null),
    // Same place and same link target or field name, different text: renamed. Place alone is not
    // enough, or swapping one button for an unrelated one would pass as a rename.
    s => (s.hint ? JSON.stringify([s.tag, s.selector, s.hint]) : null),
  ];
  for (const keyOf of passes) {
    const waiting = new Map<string, TabStop[]>();
    for (const stop of right) {
      const key = keyOf(stop);
      if (key !== null) waiting.set(key, [...(waiting.get(key) ?? []), stop]);
    }
    for (const stop of left) {
      const key = keyOf(stop);
      const other = key === null ? undefined : waiting.get(key)?.shift();
      if (other) { pairs.push([stop, other]); left.delete(stop); right.delete(other); }
    }
  }
  return pairs;
}

/** The longest run of pairs, in the order given, whose old positions still increase. */
function longestRun(pairs: Pair[]): Pair[] {
  const best: Pair[][] = [];
  for (const pair of pairs) {
    let run: Pair[] = [];
    for (const earlier of best) if (earlier[earlier.length - 1][0].index < pair[0].index && earlier.length > run.length) run = earlier;
    best.push([...run, pair]);
  }
  return best.reduce((a, b) => (b.length > a.length ? b : a), [] as Pair[]);
}

/** The fewest pairs that have to move to turn the old order into the new one. When a walk started
 *  part-way through its page, only the order around the circle means anything. */
function movedPairs(pairs: Pair[], circular: boolean): Pair[] {
  const inNewOrder = [...pairs].sort((a, b) => a[1].index - b[1].index);
  let kept = longestRun(inNewOrder);
  for (let i = 1; circular && i < inNewOrder.length; i++) {
    const run = longestRun([...inNewOrder.slice(i), ...inNewOrder.slice(0, i)]);
    if (run.length > kept.length) kept = run;
  }
  const still = new Set(kept);
  return inNewOrder.filter(pair => !still.has(pair));
}

type Same = (a: Issue, b: Issue) => boolean;

/** The issues of the new page that the old page did not have, matched one for one. Each way of matching
 *  is tried on every issue before the next, looser one. */
function newIssues(before: Issue[], after: Issue[], ...passes: Same[]): Issue[] {
  const old = [...before];
  return passes.reduce((fresh, same) => fresh.filter(issue => {
    const i = old.findIndex(o => same(o, issue));
    if (i < 0) return true;
    old.splice(i, 1);
    return false;
  }), after);
}

const sameKey = (key: (i: Issue) => unknown[] | null): Same => (a, b) => {
  const k = key(a);
  return k !== null && JSON.stringify(k) === JSON.stringify(key(b));
};

/** A new mouse-only control often takes the selector of the one it replaces, so what a control is called
 *  comes first, then its markup. A selector is trusted on its own only when it is made of ids. */
const CONTROL_KEYS: ((i: Issue) => unknown[] | null)[] = [
  i => (i.name ? [i.name, i.html, i.selector] : null),
  i => (i.name ? [i.name, i.html] : null),
  i => (i.name ? [i.name, i.selector] : null),
  i => (i.name ? [i.name] : null),
  i => (/^#\S+( >>> #\S+)*$/.test(i.selector) ? [i.selector] : null),
  i => (!i.name && i.html ? [i.html] : null),
];
const SAME_CONTROL = CONTROL_KEYS.map(sameKey);

/** What only one version has of a control's role and states. Null when they match, or could not be read in either version. */
function restated([a, b]: Pair): KeyboardDiff["restated"][number] | null {
  if (!a.exposed || !b.exposed) return null;
  const [was, now] = [a, b].map(s => [s.role ? `role ${s.role}` : `<${s.tag}>`, ...describeStates(s.exposed!)]);
  // Without a role on either side there is only the tag, which says nothing about what is exposed.
  const only = (mine: string[], other: string[]) => mine.filter((s, i) => !other.includes(s) && (i > 0 || a.role || b.role)).join(", ");
  const from = only(was, now), to = only(now, was);
  return from || to ? { index: b.index, name: b.name, selector: b.selector, from, to } : null;
}

export function diffKeyboard(before: AuditReport, after: AuditReport): KeyboardDiff {
  const pairs = match(before.tabOrder, after.tabOrder);
  const matchedOld = new Set(pairs.map(p => p[0])), matchedNew = new Map(pairs.map(p => [p[1], p[0]]));
  const oldEnd = before.walkEnd ?? "complete", newEnd = after.walkEnd ?? "complete";
  const unseen = before.tabOrder.filter(s => !matchedOld.has(s));
  const newGaveUp = GAVE_UP.includes(newEnd);
  const added = after.tabOrder.filter(s => !matchedNew.has(s));

  const of = (report: AuditReport, rule: string) => report.issues.filter(i => i.rule === rule);
  // A trap is the same one if it holds any of the same controls; a worse one is new.
  const oldSelector = new Map(pairs.map(p => [p[1].selector, p[0].selector]));
  const trapped = newIssues(of(before, "keyboard-trap"), of(after, "keyboard-trap"),
    (a, b) => !(a.severity !== "critical" && b.severity === "critical") &&
      (b.cycle ?? [b.selector]).some(s => (a.cycle ?? [a.selector]).includes(oldSelector.get(s) ?? s)));

  // If only the old walk was held, everything it saw can still be checked against a full new walk.
  const sides = [["Before", before], ["After", after]] as const;
  const unchecked = sides.filter(([, report]) => report.mouseOnlyChecked === false);
  // Whoever clicks something first and then finds a dialog open in both versions asked for that dialog to be compared.
  const askedForDialog = oldEnd === "modal" && newEnd === "modal" && !!before.setup?.click?.length && !!after.setup?.click?.length;
  const complete = !GAVE_UP.includes(oldEnd) && !newGaveUp && newEnd !== "trap" && (newEnd !== "modal" || askedForDialog) && !unchecked.length;

  // The same dialog held both walks, so both saw all there was to see.
  const oldSawAll = oldEnd === "complete" || (oldEnd === "modal" && newEnd === "modal");
  // Clickable elements are searched for across the page however the walk ended, except behind a dialog.
  const oldSearched = before.mouseOnlyChecked !== false && oldEnd !== "lost" && (oldEnd !== "modal" || newEnd === "modal");
  const comparable = (i: Issue) => oldSearched && (oldSawAll || !i.fullWalkOnly);
  const unfocused = after.tabOrder.filter(s => s.focusVisible === false && matchedNew.get(s)?.focusVisible !== false);
  const mouseOnly = newIssues(of(before, "keyboard-unreachable"), of(after, "keyboard-unreachable"), ...SAME_CONTROL);

  const inoperable = newIssues(of(before, "keyboard-inoperable"), of(after, "keyboard-inoperable"), ...SAME_CONTROL);
  const oldStop = new Map([...matchedNew].map(([now, old]) => [now.selector, old]));
  // Pressing keys can fail to settle a control. If it did in the old version, this may be an old problem.
  const judged = (i: Issue) => (oldSawAll || oldStop.has(i.selector)) && oldStop.get(i.selector)?.keys !== "unknown";

  const notes: string[] = [];
  if (GAVE_UP.includes(oldEnd) || newGaveUp) notes.push("A keyboard walk gave up before the end of the page, so this comparison is incomplete.");
  if (oldEnd === "trap" && newEnd === "trap" && !trapped.length) notes.push("Both versions have a keyboard trap. Controls after it were not compared.");
  if (oldEnd === "modal" || newEnd === "modal") notes.push("An open dialog keeps keyboard focus inside it, so controls behind it were not compared.");
  for (const [side] of unchecked) notes.push(`${side}: not every control was checked for mouse-only access, so a new one may be missed.`);
  for (const [side, report] of sides)
    for (const note of report.notes) if (/focus|walk|Tab|dialog|iframe/i.test(note)) notes.push(`${side}: ${note}`);
  if (!before.tabOrder.length && !after.tabOrder.length) notes.push("Neither version has a tab stop. Check that the pages rendered.");

  return {
    tool: "tabstop", version: VERSION,
    before: { target: before.target, stops: before.tabOrder.length, walkEnd: oldEnd },
    after: { target: after.target, stops: after.tabOrder.length, walkEnd: newEnd },
    complete,
    lost: newGaveUp ? [] : unseen,
    added,
    moved: movedPairs(pairs, !!(before.startsMidPage || after.startsMidPage)).map(([a, b]) => ({ name: b.name, selector: b.selector, from: a.index, to: b.index })),
    renamed: pairs.filter(([a, b]) => a.name !== b.name).map(([a, b]) => ({ selector: b.selector, from: a.name, to: b.name })),
    restated: pairs.map(restated).filter(r => !!r).sort((a, b) => a.index - b.index),
    focusLost: unfocused.filter(s => oldSawAll || matchedNew.has(s)),
    trapped,
    unreachable: mouseOnly.filter(comparable),
    inoperable: inoperable.filter(judged),
    ...(after.setup ? { setup: after.setup } : {}),
    notChecked: newGaveUp ? unseen : [],
    notCompared: { focus: unfocused.filter(s => !oldSawAll && !matchedNew.has(s)), unreachable: mouseOnly.filter(i => !comparable(i)), inoperable: inoperable.filter(i => !judged(i)) },
    notes,
  };
}

const found: Record<FailKind, (d: KeyboardDiff) => unknown[]> = {
  lost: d => d.lost, trapped: d => d.trapped, focus: d => d.focusLost,
  unreachable: d => d.unreachable, inoperable: d => d.inoperable, reordered: d => d.moved, incomplete: d => (d.complete ? [] : [d]), added: d => d.added,
};

/** Which of the requested kinds of difference are present. */
export function diffFailures(diff: KeyboardDiff, failOn: readonly FailKind[] = DEFAULT_FAIL_ON): FailKind[] {
  return failOn.filter(kind => found[kind](diff).length > 0);
}

export function toDiffMarkdown(diff: KeyboardDiff, options: { label?: string; failOn?: readonly FailKind[] } = {}): string {
  // The headline describes the page. What the caller chose to fail on is a separate matter.
  const failed = diffFailures(diff, options.failOn), present = diffFailures(diff);
  const uncounted = present.filter(k => !failed.includes(k));
  const headline = present.some(k => k !== "incomplete") ? "❌ Keyboard access changed for the worse"
    : !diff.complete ? "⚠️ Incomplete comparison: only part of the page was checked" : "✅ No keyboard regressions found";
  const lines = [`## ${headline}${options.label ? `: ${inline(options.label)}` : ""}`, "",
    `Tab stops: ${diff.before.stops} before, ${diff.after.stops} after. Before: ${code(diff.before.target)} · After: ${code(diff.after.target)}`, "",
    `Check: ${failed.length ? `failed on ${failed.join(", ")}` : "passed"}${uncounted.length ? ` (not counted: ${uncounted.join(", ")})` : ""}.`, ""];

  if (diff.setup) lines.push(`Checked ${describeSetup(diff.setup)}.`, "");

  const table = (title: string, head: string[], rows: string[][]) => {
    if (!rows.length) return;
    lines.push(`### ${title} (${rows.length})`, "", `| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`,
      ...rows.map(r => `| ${r.join(" | ")} |`), "");
  };
  const list = (title: string, issues: Issue[]) => {
    if (issues.length) lines.push(`### ${title} (${issues.length})`, "", ...issues.map(i => `- ${inline(i.message)} ${code(i.selector)}${i.component ? `, component ${describeComponent(i.component)}` : ""}`), "");
  };
  const stops = (title: string, position: string, items: TabStop[]) => table(title, [position, "Control", "Name", "Element"],
    items.map(s => [String(s.index), inline(s.role || s.tag), inline(s.name) || "—", tableCode(s.selector) + (s.component ? `, component ${describeComponent(s.component, tableCode)}` : "")]));

  list("Keyboard traps", diff.trapped);
  stops("Lost: Tab no longer reaches these", "Was stop", diff.lost);
  list("Mouse only: new controls Tab cannot reach", diff.unreachable);
  list("Enter and Space do nothing on these, which was tried", diff.inoperable.filter(i => i.verified));
  list("No handler for Enter or Space was found on these", diff.inoperable.filter(i => !i.verified));
  stops("No visible focus", "Stop", diff.focusLost);
  table("Reordered", ["Name", "Element", "Was stop", "Now stop"],
    diff.moved.map(m => [inline(m.name) || "—", tableCode(m.selector), String(m.from), String(m.to)]));
  stops("Added", "Stop", diff.added);
  table("Renamed", ["Element", "Was", "Now"], diff.renamed.map(r => [tableCode(r.selector), inline(r.from) || "—", inline(r.to) || "—"]));
  table("Role or states changed, as the browser exposes them (for information)", ["Stop", "Name", "Element", "Was", "Now"],
    diff.restated.map(r => [String(r.index), inline(r.name) || "—", tableCode(r.selector), inline(r.from) || "—", inline(r.to) || "—"]));
  stops("Not checked: the walk ended early", "Was stop", diff.notChecked);
  stops("Not compared: no visible focus, but the old version's walk did not get here", "Stop", diff.notCompared.focus);
  list("Not compared: mouse only, but the old version was not checked here", diff.notCompared.unreachable);
  list("Not compared: Enter and Space seem to do nothing, but this was not settled in the old version", diff.notCompared.inoperable);
  if (diff.notes.length) lines.push("### Limits of this run", "", ...diff.notes.map(n => `- ${inline(n)}`), "");
  lines.push("_Automated keyboard comparison by [tabstop](https://github.com/akshayjpatil/tabstop). It does not replace testing with a keyboard and a screen reader._", "");
  return lines.join("\n");
}
