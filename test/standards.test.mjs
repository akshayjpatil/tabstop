import { test } from "node:test";
import assert from "node:assert";
import { STANDARDS, getStandard, criterionInScope, standardsToMarkdown, viewByStandard, withStandard } from "../dist/standards.js";
import { execFileSync, spawnSync } from "node:child_process";
import { auditHtml } from "../dist/engine.js";
import { toMarkdown } from "../dist/report.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../dist/mcp.js";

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
  assert.ok(!criterionInScope("3.1.2", getStandard("il-si-5568")));
});

test("the Accessibility Act names no WCAG version, so nothing is mapped to one or left out", async () => {
  const v = viewByStandard([issue("2.5.8 Target Size (Minimum)"), issue("1.4.11")], "eu-eaa");
  assert.equal(v.relevant.length, 2); assert.equal(v.beyond.length, 0);
  assert.match(v.note, /names no WCAG version/);
  const md = toMarkdown(withStandard(await auditHtml("<html><body><img src=x.png></body></html>"), "eu-eaa"));
  assert.match(md, /names no WCAG version/); assert.doesNotMatch(md, /WCAG null|criteria it references/);
  assert.doesNotMatch(standardsToMarkdown(), /WCAG null/);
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

test("a source that is not the official publisher is called that wherever dates are shown", () => {
  const list = standardsToMarkdown().split("\n");
  for (const s of STANDARDS) {
    const line = list.find(l => l.startsWith(`- \`${s.id}\``));
    assert.ok(line.includes(s.source) && line.includes(s.lastChecked), s.id);
    for (const text of [line, viewByStandard([], s.id).note]) assert.equal(/not the official publisher/.test(text), s.sourceType === "secondary", s.id);
  }
});

test("unknown standard names the valid ids", () => {
  assert.throws(() => getStandard("nope"), /us-ada-title-ii/);
});

test("a report keeps every finding and its score when a standard is chosen", async () => {
  const plain = await auditHtml("<html><body><img src=x.png><input></body></html>");
  const r = withStandard(plain, "us-section-508");
  assert.equal(r.score, plain.score);
  assert.equal(r.issues.length, plain.issues.length);
  assert.equal(r.standard.relevantCount + r.standard.beyondCount, r.issues.length);
  assert.match(toMarkdown(r), /## Standard: Revised Section 508 Standards/);
  assert.equal(plain.standard, undefined);
});

test("CLI lists standards and rejects an unknown one", () => {
  const cwd = new URL("..", import.meta.url);
  assert.match(execFileSync("node", ["dist/cli.js", "standards"], { cwd, encoding: "utf8" }), /us-ada-title-ii/);
  const bad = spawnSync("node", ["dist/cli.js", "audit", "test/fixtures/accessible.html", "--standard", "nope"], { cwd, encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /Unknown standard/);
});

test("MCP server lists standards and maps an HTML audit to one", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = buildServer(), client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const list = await client.callTool({ name: "list_standards", arguments: {} });
    assert.match(list.content[0].text, /eu-en-301-549/);
    const r = await client.callTool({ name: "audit_html", arguments: { html: "<html><body><img src=x.png></body></html>", standard: "uk-public-sector", format: "json" } });
    assert.equal(JSON.parse(r.content[0].text).standard.id, "uk-public-sector");
  } finally { await client.close(); }
});
