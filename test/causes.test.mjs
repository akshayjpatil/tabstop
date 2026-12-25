import { test } from "node:test";
import assert from "node:assert/strict";
import { groupCauses } from "../dist/causes.js";
import { auditHtml, buildReport } from "../dist/engine.js";
import { diffKeyboard, toDiffMarkdown } from "../dist/diff.js";
import { toMarkdown } from "../dist/report.js";

const issue = (over = {}) => ({ id: "x", rule: "button-name", severity: "critical", wcag: "WCAG 4.1.2", message: "No name.", fix: "Name it.", source: "axe", selector: "button", html: "<button>", ...over });
const counts = issues => groupCauses(issues).map(c => c.count);
const at = (line, name = "CardButton", file = "src/Card.tsx") => ({ name, source: { file, line, column: 5 } });
const report = issues => buildReport({ target: "t", mode: "browser", issues, tabOrder: [], structure: { headings: [], landmarks: [] }, notes: [] });

test("findings from one place in one component are one cause, whatever their markup", () => {
  const [cause, ...rest] = groupCauses([issue({ selector: "#a", component: at(12) }), issue({ selector: "main > p > button", html: '<button class="on">', component: at(12) })]);
  assert.deepEqual(rest, []);
  assert.deepEqual(cause, { rule: "button-name", severity: "critical", count: 2, component: at(12), selectors: ["#a", "main > p > button"] });
});

test("another rule, line, file or component is another cause", () => {
  assert.deepEqual(counts([issue({ component: at(12) }), issue({ component: at(12), rule: "color-contrast" }), issue({ component: at(13) }),
    issue({ component: at(12, "CardButton", "src/Other.tsx") }), issue({ component: at(12, "Row") })]), [1, 1, 1, 1, 1]);
});

test("a component without a source location groups only elements that look the same", () => {
  const component = { name: "App" };
  assert.deepEqual(counts([issue({ component, html: '<button class="x">' }), issue({ component, html: '<button id="q" class="x">' }), issue({ component, html: '<button class="y">' })]), [2, 1]);
});

test("repeated list items and cards are one cause without component information", () => {
  const items = [1, 2, 3].map(n => issue({ selector: `ul.cards > li:nth-of-type(${n}) > button.buy`, html: `<button class="buy" data-id="${n}">` }));
  assert.deepEqual(counts(items), [3]);
  assert.deepEqual(counts([1, 2].map(n => issue({ selector: `#card-${n} > a`, html: "<a>" }))), [2]); // numbered ids
  assert.deepEqual(counts([1, 2].map(n => issue({ selector: `li:nth-child(${n}) > a[href$="p/${n}"]`, html: `<a href="/p/${n}">` }))), [2]); // axe's selectors
  // The fourth item is the only fourth one on the page, so its selector is shorter.
  assert.deepEqual(counts([...items, issue({ selector: "li:nth-of-type(4) > button.buy", html: '<button class="buy">' })]), [4]);
});

test("unrelated elements stay apart without component information", () => {
  assert.deepEqual(counts([issue({ html: '<button class="buy">' }), issue({ html: '<button class="close">', selector: "dialog > button" })]), [1, 1]);
  assert.deepEqual(counts([issue({ selector: "nav > ul > li:nth-of-type(1) > a", html: "<a>" }), issue({ selector: "footer > ul > li:nth-of-type(1) > a", html: "<a>" })]), [1, 1]);
  // Nothing is known about where these two are, and any image looks like this.
  assert.deepEqual(counts([issue({ selector: 'img[src$="a.png"]', html: '<img src="a.png">' }), issue({ selector: 'img[src$="b.png"]', html: '<img src="b.png">' })]), [1, 1]);
  assert.deepEqual(counts([issue({ selector: "li > a", html: "<a>" }), issue({ selector: "main > ul > ul > li > a", html: "<a>" }), issue({ selector: "nav > li > a", html: "<a>" })]), [1, 1, 1]);
  assert.deepEqual(counts([issue({ selector: "i > a", html: "<a>" }), issue({ selector: "ul > li > a", html: "<a>" })]), [1, 1]); // "i" is not the end of "li"
  // Each field needs its own label, but what is wrong with their colours is one thing.
  const fields = rule => ["email", "phone", "zip"].map(id => issue({ rule, selector: `#${id}`, html: `<input class="form-control" id="${id}">` }));
  assert.deepEqual([counts(fields("label")), counts(fields("color-contrast"))], [[1, 1, 1], [3]]);
  // A selector can be any length, and the page chooses part of it.
  const start = performance.now();
  for (const part of [":nth-child(", "[a", "[a=", '[a="', "[a$"]) groupCauses([issue({ selector: `${part.repeat(50_000)} > a`, html: "" })]);
  assert.ok(performance.now() - start < 2000);
  assert.deepEqual(counts([issue({ selector: "form > input:nth-of-type(1)", html: '<input type="checkbox">' }), issue({ selector: "form > input:nth-of-type(2)", html: '<input type="text">' })]), [1, 1]);
});

test("the worst cause comes first, then the largest, and findings can be labelled with where they are from", () => {
  const causes = groupCauses([issue({ rule: "a", severity: "minor" }), issue({ rule: "b", severity: "serious", component: at(1), origin: "One" }),
    issue({ rule: "b", severity: "critical", component: at(1), origin: "Two" }), issue({ rule: "b", severity: "serious", component: at(1), origin: "Two" }), issue({ rule: "c" })]);
  assert.deepEqual(causes.map(c => [c.rule, c.severity, c.count, c.origins]), [["b", "critical", 3, ["One", "Two"]], ["c", "critical", 1, undefined], ["a", "minor", 1, undefined]]);
  assert.deepEqual(groupCauses([]), []);
});

test("a report counts elements and causes without changing the score or byRule", async () => {
  const card = '<div class="card"><h2>Card</h2><button class="buy"></button></div>';
  const r = await auditHtml(`<!doctype html><html lang="en"><title>t</title><main><h1>x</h1>${card.repeat(3)}<img src="a"></main>`);
  assert.equal(r.score, 100 - 4 * 15);
  assert.equal(r.byRule.find(g => g.rule === "button-name").count, 3);
  assert.deepEqual([r.summary.total, r.summary.causes, r.causes.length], [4, 2, 2]);
  assert.deepEqual(r.causes.map(c => [c.rule, c.count]), [["button-name", 3], ["image-alt", 1]]);
  const md = toMarkdown(r);
  assert.match(md, /^\*\*Likely shared causes:\*\*$/m);
  assert.match(md, /^- button-name ×3 \(critical\): elements with the same kind of markup, e\.g\. `/m);
  assert.ok(md.indexOf("Likely shared") < md.indexOf("## ["));
});

test("the section is left out when nothing is shared", () => {
  assert.doesNotMatch(toMarkdown(report([issue({ component: at(1) }), issue({ component: at(2) })])), /Likely shared/);
});

test("components are named on findings, and page text in them cannot break the report", () => {
  const evil = { name: "A`B|C <img src=x>", source: { file: "x|`y`.tsx\n\n## Injected", line: 3 } };
  const md = toMarkdown(report([issue({ component: at(12) }), issue({ component: evil }), issue({ component: evil })]));
  assert.match(md, /^- \*\*Component:\*\* `CardButton` in `src\/Card\.tsx:12`$/m);
  assert.match(md, /^- \*\*Component:\*\* `` A`B\|C <img src=x> `` in `` x\|`y`\.tsx ## Injected:3 ``$/m);
  assert.doesNotMatch(md, /^## Injected/m);

  const stop = { index: 1, selector: "#go", tag: "button", role: "button", name: "Go", tabindex: null, focusVisible: true, component: evil };
  const side = (tabOrder, issues) => ({ ...report(issues), tabOrder, walkEnd: "complete" });
  const diff = toDiffMarkdown(diffKeyboard(side([stop], []), side([], [issue({ rule: "keyboard-unreachable", component: at(12) })])));
  assert.match(diff, /^- No name\. `button`, component `CardButton` in `src\/Card\.tsx:12`$/m);
  const row = diff.split("\n").find(l => l.startsWith("| 1 |"));
  assert.match(row, /component/);
  assert.equal(row.match(/(?<!\\)\|/g).length, 5, row);
});
