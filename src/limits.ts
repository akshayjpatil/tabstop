/** Per-client limits for the HTTP server: requests per minute, audits at once, audits per day.
 *  Kept in memory, so they start over with the process and are not shared between instances. */
import type { IncomingMessage } from "node:http";
import net from "node:net";

export interface LimitOptions {
  perMinute: number;
  /** Audits running or queued at once. */
  concurrent?: number;
  /** Audits in the 24 hours that start with a client's first one. */
  daily?: number;
  maxClients?: number;
  /** Milliseconds, from a clock that never goes back. */
  now?: () => number;
}
interface Usage { tokens: number; at: number; audits: number; since: number; active: number }
export interface Refusal { retryAfter: number; message: string }
export interface AuditSlots {
  /** Give the places back. Call it once, when the audits have really ended. */
  release(): void;
  /** Return audits to the daily quota, because they were never run. */
  refund(n?: number): void;
}

const MINUTE = 60_000, DAY = 86_400_000;

export class Limits {
  readonly #clients = new Map<string, Usage>();
  readonly #o: Required<LimitOptions>;
  constructor(options: LimitOptions) {
    this.#o = { concurrent: Infinity, daily: Infinity, maxClients: 10_000, now: () => performance.now(), ...options };
  }
  get size() { return this.#clients.size; }
  /** The most audits one request can ever be allowed to start. */
  get maxAtOnce() { return Math.min(this.#o.concurrent, this.#o.daily); }
  get daily() { return this.#o.daily; }

  /** Count one request. Returns the seconds to wait when it must be refused, else 0. */
  take(client: string): number {
    const u = this.#usage(client);
    if (u.tokens < 1) return Math.ceil((1 - u.tokens) * MINUTE / this.#o.perMinute / 1000);
    u.tokens--;
    return 0;
  }

  /** Take back what take() counted. */
  refund(client: string) { const u = this.#usage(client); u.tokens = Math.min(this.#o.perMinute, u.tokens + 1); }

  /** Count `n` more requests that are already being served (the rest of a batch). May go below zero, which the client then waits off. */
  charge(client: string, n: number) { this.#usage(client).tokens -= n; }

  /** `n` places at once, counting as `cost` audits of the day's quota. */
  startAudits(client: string, n: number, cost = n): AuditSlots | Refusal {
    const u = this.#usage(client), { concurrent, daily, now } = this.#o;
    if (u.active + n > concurrent) return { retryAfter: 10, message: `Too many audits at once: this server runs or queues at most ${concurrent} per client. Wait for one to finish.` };
    if (u.audits + cost > daily) return { retryAfter: Math.max(1, Math.ceil((u.since + DAY - now()) / 1000)), message: `Daily audit quota reached (${daily} per client).` };
    if (!u.audits) u.since = now();
    u.audits += cost; u.active += n;
    const { since } = u;
    return {
      release: () => { u.active -= n; },
      refund: (back = 1) => { if (u.since === since) u.audits = Math.max(0, u.audits - back); }, // not into the next day's quota
    };
  }

  /** A client's usage brought up to date. */
  #usage(client: string): Usage {
    let u = this.#clients.get(client);
    if (!u) {
      if (this.#clients.size >= this.#o.maxClients) this.#makeRoom();
      this.#clients.set(client, u = { tokens: this.#o.perMinute, at: this.#o.now(), audits: 0, since: 0, active: 0 });
    }
    return this.#update(u);
  }

  #update(u: Usage): Usage {
    const now = this.#o.now();
    u.tokens = Math.min(this.#o.perMinute, u.tokens + (now - u.at) * this.#o.perMinute / MINUTE);
    u.at = now;
    if (u.audits && now - u.since >= DAY) u.audits = 0;
    return u;
  }

  /** Forget the clients that used least of their limits first. Those who used nothing lose nothing, and somebody at
   *  their limit cannot get a new one by flooding the map with other addresses: those are dropped before theirs. */
  #makeRoom() {
    const used = (u: Usage) => Math.max(1 - u.tokens / this.#o.perMinute, u.audits / this.#o.daily);
    const idle = [...this.#clients].filter(([, u]) => !this.#update(u).active).map(([client, u]) => ({ client, used: used(u) })).sort((a, b) => a.used - b.used);
    // A tenth at a time, so that a flood does not cause a scan per request.
    const enough = Math.ceil(this.#o.maxClients / 10);
    idle.forEach(({ client, used }, i) => { if (i < enough || used <= 0) this.#clients.delete(client); });
  }
}

/** The address limits are counted by: an IPv4 address, or the /64 of an IPv6 one, since one user usually has all of it. */
export function addressKey(ip: string): string {
  const bare = ip.split("%")[0];
  if (!net.isIPv6(bare)) return bare;
  const [head, tail] = new URL(`http://[${bare}]`).hostname.slice(1, -1).split("::"); // canonical compressed hex
  const left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
  const g = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right].map(x => parseInt(x, 16));
  if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`; // IPv4-mapped
  return `${g.slice(0, 4).map(x => x.toString(16)).join(":")}::/64`;
}

/** Who sent a request. Each of the `hops` trusted proxies appended the address it saw to X-Forwarded-For, so the client's
 *  is that many entries from the right. Everything further left came from the client, and may be made up. */
export function clientAddress(req: IncomingMessage, hops: number): string {
  const socket = req.socket.remoteAddress ?? "unknown";
  if (!hops) return addressKey(socket);
  const entry = String(req.headers["x-forwarded-for"] ?? "").split(",").at(-hops)?.trim() ?? "";
  // Some proxies add a port: 192.0.2.1:1234 or [2001:db8::1]:1234.
  const ip = /^\[([^\]]+)\](?::\d+)?$/.exec(entry)?.[1] ?? /^([\d.]+):\d+$/.exec(entry)?.[1] ?? entry;
  return addressKey(net.isIP(ip) ? ip : socket);
}

const CHEAP_TOOLS = new Set(["list_standards"]);
const auditCalls = (body: unknown): any[] => (Array.isArray(body) ? body : [body]).filter(m => m?.method === "tools/call" && !CHEAP_TOOLS.has(m.params?.name));
/** How many jobs a parsed JSON-RPC body asks to run: each takes one of the places for audits at once. */
export const countJobs = (body: unknown): number => auditCalls(body).length;

export const DEFAULT_MCP_STORIES = 20, MAX_MCP_STORIES = 40;
/** How many audits a body asks for, against the daily quota. A Storybook audit is one for each story it may check. */
export const countAudits = (body: unknown): number => auditCalls(body).reduce((n: number, m) => {
  if (m.params?.name !== "audit_storybook") return n + 1;
  const asked = m.params.arguments?.max_stories;
  return n + (Number.isInteger(asked) && asked >= 1 && asked <= MAX_MCP_STORIES ? asked : DEFAULT_MCP_STORIES);
}, 0);
