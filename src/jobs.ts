/** How tool calls run their CPU- and browser-heavy work: in-process for stdio, or in a
 *  time- and memory-limited worker thread for the HTTP server, where the input is untrusted
 *  and a hostile page could otherwise freeze or exhaust the whole process. */
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { auditHtml, auditUrl } from "./engine.js";
import { fixHtml } from "./fix.js";

const jobs = {
  auditUrl,
  auditHtml: async (html: string) => auditHtml(html),
  fixHtml: async (html: string) => fixHtml(html),
};
export type JobName = keyof typeof jobs;
export type RunJob = <N extends JobName>(name: N, args: Parameters<(typeof jobs)[N]>, signal?: AbortSignal) => ReturnType<(typeof jobs)[N]>;

export const runInProcess: RunJob = (name, args) => (jobs[name] as any)(...args);

/** At most `max` jobs run at once; up to `maxQueued` wait, further ones are refused. */
export function workerRunner({ max = 2, maxQueued = 10, timeoutMs = 130_000, memoryMb = 512 } = {}): RunJob {
  let active = 0;
  const waiting: (() => void)[] = [];
  const run = async (name: JobName, args: unknown[], signal?: AbortSignal) => {
    if (active >= max) {
      if (waiting.length >= maxQueued) throw new Error("Server is busy with other audits. Try again shortly.");
      await new Promise<void>(resolve => waiting.push(resolve)); // the finishing job hands over its slot
    } else active++;
    try {
      signal?.throwIfAborted();
      return await inWorker(name, args, timeoutMs, memoryMb, signal);
    } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
  return run as RunJob;
}

function inWorker(name: JobName, args: unknown[], timeoutMs: number, memoryMb: number, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { tabstopJob: { name, args } }, resourceLimits: { maxOldGenerationSizeMb: memoryMb } });
    const onAbort = () => finish(() => reject(new Error("Request was cancelled.")));
    const timer = setTimeout(() => finish(() => reject(new Error(`Gave up after ${timeoutMs / 1000}s: the page is too large or too slow to audit here.`))), timeoutMs);
    // Settle only once the thread is gone, so a freed slot really is free.
    let finished = false;
    const finish = (settle: () => void) => {
      if (finished) return; // terminating also emits "exit"
      finished = true;
      clearTimeout(timer); signal?.removeEventListener("abort", onAbort);
      void worker.terminate().then(settle, settle);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.on("message", m => finish(() => ("error" in m ? reject(new Error(m.error)) : resolve(m.result))));
    worker.on("error", (e: NodeJS.ErrnoException) => finish(() => reject(e.code === "ERR_WORKER_OUT_OF_MEMORY" ? new Error("The page needs too much memory to audit here.") : e)));
    worker.on("exit", () => finish(() => reject(new Error("The audit stopped unexpectedly."))));
  });
}

if (!isMainThread && workerData?.tabstopJob) {
  const { name, args } = workerData.tabstopJob as { name: JobName; args: never };
  runInProcess(name, args).then(result => parentPort!.postMessage({ result }), e => parentPort!.postMessage({ error: String(e?.message ?? e) }));
}
