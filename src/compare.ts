/** Audits two versions of a page in a real browser and compares their keyboard walks. */
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { diffKeyboard, type KeyboardDiff } from "./diff.js";
import { auditSource, auditUrl } from "./engine.js";
import { checkDevice } from "./setup.js";
import type { AuditOptions, AuditReport } from "./types.js";

/** One version of a page: an http(s) URL or local file, or its HTML source. */
export type Version = string | { html: string };
export type CompareOptions = Omit<AuditOptions, "mode">;

async function walk(version: Version, options: CompareOptions, side: "before" | "after"): Promise<AuditReport> {
  // The walk needs a real browser: a tab order predicted from markup would miss what scripts and CSS change.
  const opts: AuditOptions = { ...options, mode: "browser" };
  if (typeof version !== "string") return auditSource(version.html, opts, `inline-html (${side})`);
  const isUrl = /^(https?|file):\/\//i.test(version);
  if (!isUrl && /^[a-z][a-z\d+.-]+:\/\//i.test(version)) throw new Error("Only http:// and https:// URLs, or local files, can be compared.");
  const report = await auditUrl(isUrl ? version : pathToFileURL(resolve(version)).href, opts);
  return { ...report, target: /^file:\/\//i.test(version) ? fileURLToPath(version) : version };
}

/** Both versions are brought into the same state first, if one is asked for. */
export async function compareTargets(before: Version, after: Version, options: CompareOptions = {}): Promise<KeyboardDiff> {
  const of = (version: Version, side: "before" | "after") => walk(version, options, side)
    .catch(e => { throw Object.assign(new Error(`${side === "before" ? "Old" : "New"} version: ${e.message}`), { cause: e }); });
  await checkDevice(options.device);
  // One at a time: two browsers competing for the machine make timing-sensitive pages differ by chance.
  const old = await of(before, "before");
  return diffKeyboard(old, await of(after, "after"));
}
