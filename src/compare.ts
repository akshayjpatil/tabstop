/** Audits two versions of a page in a real browser and compares their keyboard walks. */
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { diffKeyboard, type KeyboardDiff } from "./diff.js";
import { auditUrl } from "./engine.js";

async function walk(target: string) {
  const isUrl = /^(https?|file):\/\//i.test(target);
  if (!isUrl && /^[a-z][a-z\d+.-]+:\/\//i.test(target)) throw new Error("Only http:// and https:// URLs, or local files, can be compared.");
  // The walk needs a real browser: a tab order predicted from markup would miss what scripts and CSS change.
  const report = await auditUrl(isUrl ? target : pathToFileURL(resolve(target)).href, { mode: "browser" });
  return { ...report, target: /^file:\/\//i.test(target) ? fileURLToPath(target) : target };
}

/** Both arguments are http(s) URLs or local HTML files. */
export async function compareTargets(before: string, after: string): Promise<KeyboardDiff> {
  // One at a time: two browsers competing for the machine make timing-sensitive pages differ by chance.
  const old = await walk(before);
  return diffKeyboard(old, await walk(after));
}
