import { test } from "node:test";
import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const json = f => JSON.parse(readFileSync(join(root, f), "utf8"));

test("directory listing metadata fits portal limits", () => {
  for (const i of [json("plugin.json").extensions["com.openai"].interface, json(".codex-plugin/plugin.json").interface]) {
    assert.ok(i.displayName.length <= 30);
    assert.ok(i.shortDescription.length <= 30, "short description over the 30-character directory limit");
    assert.ok(i.longDescription.length <= 4000);
    assert.ok(i.defaultPrompt.length >= 1 && i.defaultPrompt.length <= 3);
    for (const p of i.defaultPrompt) assert.ok(p.length <= 128 && !p.includes("@"));
    for (const k of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"])
      assert.ok(i[k].startsWith("https://"), `${k} must be https`);
    assert.ok(existsSync(join(root, i.logo)), "logo file missing");
    assert.ok(existsSync(join(root, i.composerIcon)), "composer icon file missing");
  }
});

test("review pack has exactly 5 positive and 3 negative cases", () => {
  const review = json("plugin.json").extensions["com.openai"].review;
  assert.equal(review.test_cases.positive.length, 5);
  assert.equal(review.test_cases.negative.length, 3);
  for (const c of review.test_cases.positive) {
    assert.ok(c.prompt && c.tools_triggered && c.expected_behavior);
  }
});

test("privacy, terms and support pages exist for listing URLs", () => {
  for (const f of ["docs/privacy.md", "docs/terms.md", "docs/support.md", "docs/directory-submissions.md", "docs/hosting-oracle-cloud.md"])
    assert.ok(existsSync(join(root, f)), `${f} missing`);
  const claude = json(".claude-plugin/plugin.json");
  for (const k of ["icon", "documentationUrl", "supportUrl", "privacyPolicyUrl", "termsOfServiceUrl"])
    assert.ok(claude[k], `.claude-plugin/plugin.json missing ${k}`);
  assert.ok(json("manifest.json").privacy_policies.length >= 1);
  assert.ok(json("server.json").websiteUrl && json("server.json").icons.length >= 1);
});
