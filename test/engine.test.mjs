import { test } from "node:test";
import assert from "node:assert";
import { readFile } from "node:fs/promises";
import { auditHtml } from "../dist/engine.js";
import { fixHtml } from "../dist/fix.js";

const fixture = n => readFile(new URL(`./fixtures/${n}`, import.meta.url), "utf8");

test("accessible fixture scores high with no critical/serious", async () => {
  const r = await auditHtml(await fixture("accessible.html"), "accessible.html");
  assert.equal(r.summary.critical, 0, JSON.stringify(r.issues, null, 2));
  assert.equal(r.summary.serious, 0, JSON.stringify(r.issues, null, 2));
  assert.ok(r.score >= 90, `score ${r.score}`);
  assert.ok(r.tabOrder.length >= 4);
  assert.ok(r.structure.landmarks.includes("main"));
});

test("inaccessible fixture catches the known violations", async () => {
  const r = await auditHtml(await fixture("inaccessible.html"), "inaccessible.html");
  const rules = new Set(r.issues.map(i => i.rule));
  for (const expected of ["html-has-lang", "image-alt", "label", "positive-tabindex", "button-name", "heading-order", "landmark-main", "focus-visible", "link-purpose"])
    assert.ok(rules.has(expected), `missing ${expected}; got ${[...rules].join(",")}`);
  assert.ok(r.summary.critical >= 2);
  assert.ok(r.score < 60, `score ${r.score}`);
  // Positive tabindex hijack: tabindex=1 stop comes first.
  assert.equal(r.tabOrder[0].tabindex, 1);
  for (const i of r.issues) { assert.ok(i.fix.length > 10); assert.ok(i.wcag.length > 3); assert.ok(i.selector); }
});

test("fix mode applies safe deterministic fixes only", async () => {
  const src = await fixture("inaccessible.html");
  const { output, applied, todos } = fixHtml(src);
  assert.doesNotMatch(output, /<html lang/); // language is never guessed
  assert.match(output, /alt="" data-tabstop-todo/);
  assert.doesNotMatch(output, /tabindex="[1-9]/);
  assert.match(output, /aria-label="Your name"/);
  assert.ok(applied.length >= 2);
  assert.ok(todos.length >= 1); // alt text is never invented
});
