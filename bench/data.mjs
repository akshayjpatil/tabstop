// Loads the JSON Lines files of a Hugging Face dataset, or the same files from a local folder.
// Hugging Face serves a dataset's files at /datasets/<repo>/resolve/<revision>/<path> without a sign-in when the repo is public.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

export function args(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { out._.push(a); continue; }
    const [key, inline] = a.slice(2).split("=", 2);
    if (inline !== undefined) out[key] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith("--")) out[key] = argv[++i];
    else out[key] = true;
  }
  return out;
}

/** Reads `files` (paths inside the dataset repo) from `dir` when given, otherwise from the Hub, keeping a copy in `cache`.
 *  Returns the rows and the commit the Hub resolved `revision` to, so a report always names the exact data it used. */
export async function loadJsonl({ repo, revision, files, dir, cache }) {
  const rows = [];
  const hashes = {};
  let commit = dir ? `local:${dir}` : null;
  for (const file of files) {
    let text;
    if (dir) text = await readFile(join(dir, file), "utf8");
    else {
      const url = `https://huggingface.co/datasets/${repo}/resolve/${encodeURIComponent(revision)}/${file}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not download ${url}: HTTP ${res.status}. If ${revision} is a tag that has not been created yet, pass --revision main; or pass --data <folder> to read a local copy.`);
      text = await res.text();
      commit = res.headers.get("x-repo-commit") ?? commit;
      if (cache) { await mkdir(join(cache, file, ".."), { recursive: true }); await writeFile(join(cache, file), text); }
    }
    hashes[file] = createHash("sha256").update(text).digest("hex");
    for (const line of text.split("\n")) if (line.trim()) rows.push({ ...JSON.parse(line), __file: file });
  }
  return { rows, commit: commit ?? revision, hashes };
}

export const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
export const serious = (report) => report.issues.filter((i) => i.severity === "critical" || i.severity === "serious");
export const rules = (report) => new Set(report.issues.map((i) => i.rule));
