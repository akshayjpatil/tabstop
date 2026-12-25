/** How tool calls run their CPU- and browser-heavy work: in a time- and memory-limited child process,
 *  because a heavy or hostile page could otherwise freeze or exhaust the whole server. */
import { fork } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareTargets } from "./compare.js";
import { auditSource, auditUrl } from "./engine.js";
import { fixHtml } from "./fix.js";
import { auditStorybook } from "./storybook.js";

const jobs = {
  auditUrl,
  auditSource,
  compareTargets,
  auditStorybook,
  fixHtml: async (html: string) => fixHtml(html),
};
export type JobName = keyof typeof jobs;
export type RunJob = <N extends JobName>(name: N, args: Parameters<(typeof jobs)[N]>, signal?: AbortSignal) => ReturnType<(typeof jobs)[N]>;

export const runInProcess: RunJob = (name, args) => (jobs[name] as any)(...args);

/** Refused before it started, because other work fills the server. */
export class BusyError extends Error {
  constructor() { super("Server is busy with other audits. Try again shortly."); }
}
const cancelled = () => new Error("Request was cancelled.");

/** At most `max` jobs run at once; up to `maxQueued` wait, further ones are refused. */
export function isolatedRunner({ max = 2, maxQueued = 10, timeoutMs = 130_000, memoryMb = 512 } = {}): RunJob {
  let active = 0;
  const waiting: (() => void)[] = [];
  /** Wait for a finishing job to hand over its slot, giving up the place in the queue on abort. */
  const queue = (signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    const enter = () => { signal?.removeEventListener("abort", leave); resolve(); };
    const leave = () => { waiting.splice(waiting.indexOf(enter), 1); reject(cancelled()); };
    waiting.push(enter);
    signal?.addEventListener("abort", leave, { once: true });
  });
  const run = async (name: JobName, args: unknown[], signal?: AbortSignal) => {
    if (signal?.aborted) throw cancelled();
    if (active >= max) {
      if (waiting.length >= maxQueued) throw new BusyError();
      await queue(signal);
    } else active++;
    try {
      if (signal?.aborted) throw cancelled();
      return await inChild(name, args, name === "compareTargets" ? 2 * timeoutMs : timeoutMs, memoryMb, signal);
    } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
  return run as RunJob;
}

/** Process groups of everything descended from `root`, from /proc. Empty where there is no /proc. */
function descendantGroups(root: number): Set<number> {
  const children = new Map<number, { pid: number; group: number }[]>();
  let pids: string[] = [];
  try { pids = readdirSync("/proc").filter(n => /^\d+$/.test(n)); } catch { /* not Linux */ }
  for (const pid of pids) {
    try {
      // "pid (name) state ppid pgrp ..." where the name may itself contain spaces and parentheses.
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const [, parent, group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ").map(Number);
      children.set(parent, [...children.get(parent) ?? [], { pid: Number(pid), group }]);
    } catch { /* exited meanwhile */ }
  }
  const groups = new Set<number>();
  const visit = (pid: number) => children.get(pid)?.forEach(c => { groups.add(c.group); visit(c.pid); });
  visit(root);
  return groups;
}

const signalTo = (pid: number, signal: NodeJS.Signals) => { try { process.kill(pid, signal); } catch { /* already gone */ } };

/** Kill a job and any browser it started, without relying on either to cooperate.
 *  Chromium runs in its own process group, so killing the job's group alone would miss it. Stopping the
 *  job first keeps it from starting or reaping anything while its descendants are being looked up.
 *  Without /proc, Chromium still exits by itself once its control pipe to the job closes. */
function killTree(pid: number) {
  signalTo(pid, "SIGSTOP");
  for (const group of descendantGroups(pid)) if (group > 1) signalTo(-group, "SIGKILL");
  signalTo(pid, "SIGKILL");
}

/** Synchronous cleanup for jobs still running when the server itself exits. */
const running = new Set<() => void>();
process.on("exit", () => running.forEach(stop => stop()));

function inChild(name: JobName, args: unknown[], timeoutMs: number, memoryMb: number, signal?: AbortSignal): Promise<unknown> {
  // Browser profiles go in the job's own temp directory, removed here because a killed browser cannot do it.
  let dir: string | undefined;
  try { dir = mkdtempSync(join(tmpdir(), "tabstop-")); } catch { /* read-only file system: DOM audits still work */ }
  const removal = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };

  // The audited page's process has no use for who may sign in.
  const { TABSTOP_ACCESS_TOKENS: _, ...env } = process.env;
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), [JOB_ARG], {
      env: { ...env, ...(dir ? { TMPDIR: dir, TMP: dir, TEMP: dir } : {}) },
      execArgv: [`--max-old-space-size=${memoryMb}`],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      windowsHide: true,
      detached: true, // Ctrl-C in a terminal must reach only the server, which lets running audits finish
    });
    const stopNow = () => { if (child.pid) killTree(child.pid); if (dir) try { rmSync(dir, removal); } catch { /* best effort */ } };
    running.add(stopNow);

    let settle: (() => void) | undefined;
    /** First outcome wins. It is reported only once the child is gone, so a freed slot really is free. */
    const finish = (outcome: () => void) => {
      if (settle) return;
      settle = outcome;
      clearTimeout(timer); signal?.removeEventListener("abort", onAbort);
      if (child.pid) killTree(child.pid);
    };
    const gone = () => {
      running.delete(stopNow);
      const removed = dir ? rm(dir, removal).catch(e => console.error(`tabstop: could not remove ${dir}: ${e.message}`)) : Promise.resolve();
      void removed.then(settle);
    };
    const onAbort = () => finish(() => reject(cancelled()));
    const timer = setTimeout(() => finish(() => reject(new Error(`Gave up after ${timeoutMs / 1000}s: the page is too large or too slow to audit here.`))), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("message", (m: { result?: unknown; error?: string }) => finish(() => (m.error !== undefined ? reject(new Error(m.error)) : resolve(m.result))));
    child.on("error", e => { finish(() => reject(e)); if (!child.pid) gone(); });
    child.on("exit", (code, killedBy) => {
      // V8 aborts the process when the heap limit is reached.
      finish(() => reject(new Error(killedBy === "SIGABRT" || code === 134 ? "The page needs too much memory to audit here." : "The audit stopped unexpectedly.")));
      gone();
    });
    child.send({ name, args }, () => { /* a failed send means the child died; "exit" reports it */ });
  });
}

const JOB_ARG = "tabstop-job";
const MAX_RESULT = 16 * 1024 * 1024;
if (process.argv[2] === JOB_ARG && process.send) {
  process.on("disconnect", () => process.exit()); // the server died; Playwright's exit hook closes the browser
  process.once("message", ({ name, args }: { name: JobName; args: never }) => {
    runInProcess(name, args).then(result => {
      // Checked here, under this process's memory limit: the server must not be handed more than it can pass on.
      if ((JSON.stringify(result)?.length ?? 0) > MAX_RESULT) throw new Error("The result is too large to send. Use a smaller page or file.");
      process.send!({ result });
    }).catch(e => process.send!({ error: String(e?.message ?? e) }));
  });
}
