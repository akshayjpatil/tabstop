import { test } from "node:test";
import assert from "node:assert";
import { auditHtml } from "../dist/engine.js";
import { toMarkdown } from "../dist/report.js";

const row = md => md.split("\n").filter(l => /^\| \d/.test(l));

test("page content cannot inject markdown structure", async () => {
  const evil = "x | y\n\n## Injected `code` [link](http://evil) <img src=x> **bold**";
  const esc = evil.replace(/</g, "&lt;");
  const r = await auditHtml(`<html lang="en"><title>t</title><main><h1>${esc}</h1><h4>${esc}</h4><a href="/" id="a|b" tabindex="1">${esc}</a>
    <img src="x" class="\`\`" data-x="\`\`\n## Injected\n">`, evil);
  r.tabOrder.push({ ...r.tabOrder[0], index: 2, selector: 'a[href="x\\|y|z"]' });
  const md = toMarkdown(r);
  assert.doesNotMatch(md, /^## Injected/m);
  const prose = md.split("\n").filter(l => !l.startsWith("- **HTML:**")).join("\n"); // HTML sits in a code span
  assert.doesNotMatch(prose, /(?<!\\)\[link|(?<!\\)<img src=x>|(?<!\\)\*\*bold/);
  assert.equal(row(md).length, 2);
  for (const line of row(md)) assert.equal(line.match(/(?<!\\)\|/g).length, 5, line);
  assert.match(md, /- \*\*HTML:\*\* ``` <img/); // fence is longer than the content's backticks
});

test("ordinary content is left readable, and notes are rendered", async () => {
  const r = await auditHtml('<html lang="en"><title>t</title><main><h1>Hi</h1><a href="/">first_name & co. (v1.2)</a>', "https://x.test/a_b?c=1");
  const md = toMarkdown(r);
  assert.match(md, /^# tabstop report — https:\/\/x\.test\/a_b\?c=1$/m);
  assert.match(row(md)[0], /\| first_name & co\. \(v1\.2\) \|/);
  assert.ok(md.includes(`- ${r.notes[0]}`));
  assert.doesNotMatch(toMarkdown({ ...r, notes: [] }), /Limits of this run/);
});
