import { test } from "node:test";
import assert from "node:assert";
import { STANDARDS, getStandard, criterionInScope, viewByStandard } from "../dist/standards.js";

const issue = wcag => ({ id: wcag, rule: "r", severity: "serious", wcag, message: "m", selector: "html", fix: "f", source: "tabstop" });

test("every standard is complete and uniquely identified", () => {
  assert.equal(new Set(STANDARDS.map(s => s.id)).size, STANDARDS.length);
  for (const s of STANDARDS) {
    assert.equal(s.id, s.id.toLowerCase());
    for (const k of ["name", "region", "appliesTo", "citation"]) assert.ok(s[k], `${s.id}.${k}`);
    assert.match(s.source, /^https:\/\//, s.id);
    assert.match(s.lastChecked, /^\d{4}-\d{2}-\d{2}$/, s.id);
    for (const m of s.milestones) assert.match(m.date, /^\d{4}-\d{2}-\d{2}$/, s.id);
  }
});

test("criteria are scoped by WCAG version and exclusions", () => {
  const s508 = getStandard("us-section-508"), ada = getStandard("us-ada-title-ii"), w22 = getStandard("wcag22-aa");
  assert.ok(criterionInScope("1.4.3", s508));
  assert.ok(!criterionInScope("1.4.11", s508));
  assert.ok(criterionInScope("1.4.11", ada));
  assert.ok(!criterionInScope("2.5.8", ada));
  assert.ok(criterionInScope("2.5.8", w22));
  assert.ok(criterionInScope("4.1.1", ada));
  assert.ok(!criterionInScope("4.1.1", w22));
  assert.ok(!criterionInScope("1.2.4", getStandard("ca-ontario-aoda")));
});

test("findings are split into relevant and beyond, never dropped", () => {
  const issues = [issue("2.4.7 Focus Visible"), issue("2.5.8 Target Size (Minimum)"), issue("WCAG 1.4.11"), issue("WCAG")];
  const v = viewByStandard(issues, "US-Section-508");
  assert.deepEqual(v.relevant.map(i => i.id), ["2.4.7 Focus Visible", "WCAG"]);
  assert.equal(v.relevant.length + v.beyond.length, issues.length);
});

test("milestones are dated relative to today and no compliance verdict is given", () => {
  const v = viewByStandard([], "us-ada-title-ii", new Date("2027-06-01T00:00:00Z"));
  assert.deepEqual(v.milestones.map(m => m.upcoming), [false, true]);
  assert.match(v.note, /not a compliance determination/);
  assert.doesNotMatch(JSON.stringify(v), /\b(compliant|passes|certified)\b/i);
});

test("unknown standard names the valid ids", () => {
  assert.throws(() => getStandard("nope"), /us-ada-title-ii/);
});
