/** Network guard for hosted use: refuses non-public addresses, including via redirects and DNS.
 *  The check runs on the resolved IP inside the connection's own lookup, so there is no gap
 *  between checking an address and connecting to it for DNS rebinding to exploit. */
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net, { type LookupFunction, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { pipeline, type Duplex, type Readable } from "node:stream";
import tls from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { VERSION } from "./engine.js";

interface Address { address: string; family: number }
interface NetworkDeps {
  lookup?: (hostname: string) => Promise<Address[]>;
  /** Address policy used when the guard is on. */
  isAllowed?: (ip: string) => boolean;
  timeoutMs?: number;
  maxBytes?: number;
  /** Another tabstop egress proxy that every guarded connection goes through, for a server with no route of its own. */
  upstream?: string;
}
class BlockedError extends Error {
  constructor(host: string) { super(`Blocked: ${host} is not a public address. This server only audits public websites.`); }
}

/** TABSTOP_EGRESS_PROXY as an address, or undefined when unset. Throws when it is not a plain http://host:port. */
export function egressProxy(value = process.env.TABSTOP_EGRESS_PROXY): { host: string; port: number } | undefined {
  if (!value?.trim()) return undefined;
  let url: URL | undefined;
  try { url = new URL(value.trim()); } catch { /* reported below */ }
  if (!url || url.protocol !== "http:" || !url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("TABSTOP_EGRESS_PROXY must be http://host:port, without a path or credentials.");
  }
  return { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80) };
}

const MAX_REDIRECTS = 10, LINGER_MS = 5_000;
const NON_PUBLIC_V4: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
  ["168.63.129.16", 32], // Azure's in-VM platform endpoint: publicly numbered, but host-internal
];
const v4ToInt = (ip: string) => ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);

/** True only for globally routable unicast addresses. Anything that is not a plain IP literal is refused. */
export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const n = v4ToInt(ip);
    return !NON_PUBLIC_V4.some(([base, bits]) => { const size = 2 ** (32 - bits); return Math.floor(n / size) === Math.floor(v4ToInt(base) / size); });
  }
  const bare = ip.split("%")[0];
  if (!net.isIPv6(bare)) return false;
  // The URL parser yields canonical compressed hex; expand that to eight groups.
  const [head, tail] = new URL(`http://[${bare}]`).hostname.slice(1, -1).split("::");
  const left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
  const g = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right].map(x => parseInt(x, 16));
  const embedded = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) return isPublicAddress(embedded); // IPv4-mapped
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every(x => x === 0)) return isPublicAddress(embedded); // NAT64
  if (g[0] < 0x2000 || g[0] > 0x3fff) return false; // only 2000::/3 is global unicast
  if (g[0] === 0x2001 && (g[1] < 0x200 || g[1] === 0xdb8)) return false; // Teredo, ORCHID, documentation
  if (g[0] === 0x2002) return false; // 6to4: obsolete, and can embed a private IPv4
  if (g[0] === 0x3fff && g[1] < 0x1000) return false; // documentation
  return true;
}

/** Hop-by-hop headers a proxy must not forward (plus any named in Connection). */
function endToEnd(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const drop = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authorization", "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade",
    ...String(headers.connection ?? "").toLowerCase().split(",").map(s => s.trim())]);
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !drop.has(k)));
}

/** Bytes to text the way a browser would: BOM, then HTTP charset, then <meta charset>, then UTF-8. */
export function decodeHtml(body: Buffer, contentType = ""): string {
  const label = body[0] === 0xff && body[1] === 0xfe ? "utf-16le" : body[0] === 0xfe && body[1] === 0xff ? "utf-16be"
    : body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf ? "utf-8"
    : /charset\s*=\s*["']?([^\s"';]+)/i.exec(contentType)?.[1]
      ?? /<meta[^>]+charset\s*=\s*["']?([^\s"'>;/]+)/i.exec(body.subarray(0, 1024).toString("latin1"))?.[1]?.replace(/^utf-16.*/i, "utf-8")
      ?? "utf-8";
  try { return new TextDecoder(label).decode(body); } catch { return new TextDecoder().decode(body); }
}

/** Whether this machine has that address itself. Its public one reaches services that a firewall in front may hide. */
export function isOwnAddress(ip: string, interfaces = networkInterfaces()): boolean {
  const own = new net.BlockList(); // compares any spelling, and IPv4 inside IPv6
  for (const a of Object.values(interfaces).flat()) if (a) own.addAddress(a.address, a.family === "IPv6" ? "ipv6" : "ipv4");
  return own.check(ip, net.isIPv6(ip) ? "ipv6" : "ipv4");
}

interface Gate {
  url: string;
  /** Ends every connection and refuses all new ones, for good. */
  cut(): Promise<void>;
  close(): Promise<void>;
}

/** Builds the module's functions. Exists so tests can inject a resolver and address policy;
 *  nothing reachable from the CLI or MCP server passes any of these. */
export function createNetwork(deps: NetworkDeps = {}) {
  const lookup = deps.lookup ?? (h => dnsLookup(h, { all: true }));
  const isAllowed = deps.isAllowed ?? (ip => isPublicAddress(ip) && !isOwnAddress(ip));
  const timeoutMs = deps.timeoutMs ?? 20_000;
  const maxBytes = deps.maxBytes ?? 10 * 1024 * 1024;

  /** A connection to `authority` (host:port) made by the upstream proxy, which applies the address policy. */
  function tunnel(via: { host: string; port: number }, authority: string, signal: AbortSignal): Promise<Socket> {
    return new Promise((resolve, reject) => {
      http.request({ ...via, method: "CONNECT", path: authority, headers: { host: authority }, agent: false, signal })
        .on("connect", (res, socket, head) => {
          if (res.statusCode !== 200) {
            socket.destroy();
            return reject(res.statusCode === 403 ? new BlockedError(authority.replace(/:\d+$/, "")) : Object.assign(new Error(`the egress proxy answered ${res.statusCode}`), { code: "EGRESS" }));
          }
          if (head.length) socket.unshift(head);
          resolve(socket);
        })
        .on("error", reject).end();
    });
  }

  /** Connection options that can only reach allowed addresses. Throws for blocked IP literals,
   *  because Node skips the lookup function for those. */
  function guard(urlHost: string): { lookup: LookupFunction } {
    const literal = urlHost.replace(/^\[|\]$/g, "");
    if (net.isIP(literal) && !isAllowed(literal)) throw new BlockedError(urlHost);
    return {
      lookup: (hostname, options, callback) => {
        lookup(hostname).then(found => {
          const ok = found.filter(a => isAllowed(a.address) && (!options.family || Number(options.family) === a.family));
          if (!ok.length) callback(new BlockedError(hostname), "", 0);
          else if (options.all) callback(null, ok);
          else callback(null, ok[0].address, ok[0].family);
        }).catch(e => callback(e, "", 0));
      },
    };
  }

  async function get(url: URL, guarded: boolean, signal: AbortSignal): Promise<http.IncomingMessage> {
    const lib = url.protocol === "https:" ? https : http;
    const headers = { "user-agent": `tabstop/${VERSION}`, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8", "accept-encoding": "gzip, deflate, br" };
    const via = guarded ? egressProxy(deps.upstream ?? "") : undefined;
    // A fresh agent, not the global one: that may be set to use an environment proxy, which would connect for us unguarded.
    let options: http.RequestOptions = guarded ? { ...guard(url.hostname), agent: new lib.Agent() } : {};
    if (via && url.protocol === "https:") {
      const socket = await tunnel(via, `${url.hostname}:${url.port || 443}`, signal);
      const name = url.hostname.replace(/^\[|\]$/g, "");
      // No agent, so that this connection is the one used.
      options = { createConnection: () => tls.connect({ socket, host: name, servername: net.isIP(name) ? "" : name }) };
    }
    return new Promise((resolve, reject) => {
      const done = (res: http.IncomingMessage) => {
        if (via && res.statusCode === 403 && res.headers["x-tabstop-blocked"]) { res.destroy(); reject(new BlockedError(url.hostname)); }
        else resolve(res);
      };
      const request = via && url.protocol === "http:"
        ? http.get({ ...via, path: url.href, signal, agent: new http.Agent(), headers: { ...headers, host: url.host } }, done)
        : lib.get(url, { signal, ...options, headers }, done);
      request.on("error", reject);
    });
  }

  function readBody(res: http.IncomingMessage): Promise<Buffer> {
    const encoding = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
    const decoder = encoding === "gzip" || encoding === "x-gzip" ? createGunzip() : encoding === "br" ? createBrotliDecompress() : encoding === "deflate" ? createInflate() : null;
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []; let size = 0;
      const body: Readable = decoder ? pipeline(res, decoder, e => { if (e) reject(e); }) : res;
      body.on("data", (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) { reject(new Error(`Page is larger than the ${Math.round(maxBytes / 1024)} KB limit.`)); res.destroy(); body.destroy(); }
        else chunks.push(c);
      });
      body.on("end", () => resolve(Buffer.concat(chunks)));
      body.on("error", reject);
      res.on("error", reject);
    });
  }

  async function fetchPage(url: string, opts: FetchOptions = {}): Promise<{ html: string; finalUrl: string }> {
    const guarded = opts.allowPrivateNetwork === false;
    const signal = AbortSignal.timeout(timeoutMs); // one deadline for all hops and the body
    let current: URL;
    try { current = new URL(url); } catch { throw new Error(`Invalid URL: ${url}`); }
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (current.protocol !== "http:" && current.protocol !== "https:") throw new Error(`Only http and https URLs can be fetched, not ${current.protocol}`);
        if (current.username || current.password) throw new Error("URLs with embedded credentials are not supported.");
        const res = await get(current, guarded, signal);
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.destroy();
          try { current = new URL(res.headers.location, current); } catch { throw new Error(`Invalid redirect from ${current.href}`); }
          continue;
        }
        if (status < 200 || status > 299) { res.destroy(); throw new Error(`Fetch failed: ${status} ${res.statusMessage ?? ""} for ${current.href}`); }
        const type = res.headers["content-type"] ?? "";
        if (type && !(opts.json ? /^\s*(application|text)\/([\w.-]+\+)?json/i : /^\s*(text\/|application\/(xhtml\+)?xml)/i).test(type)) { res.destroy(); throw new Error(`Not ${opts.json ? "JSON" : "an HTML page"}: ${current.href} is ${type}`); }
        return { html: decodeHtml(await readBody(res), type), finalUrl: current.href };
      }
      throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}) for ${url}`);
    } catch (e) {
      if (signal.aborted) throw new Error(`Timed out after ${timeoutMs / 1000}s fetching ${current.href}`);
      const err = e as NodeJS.ErrnoException;
      if (err.code) throw new Error(`Could not fetch ${current.href}: ${err.message || err.code}`, { cause: e });
      throw e;
    }
  }

  const startGuardProxy = (): Promise<Gate> => startGate({ guarded: true });

  async function startGate({ guarded, host: bind = "127.0.0.1", port: listenPort = 0 }: GateOptions): Promise<Gate> {
    const via = guarded ? egressProxy(deps.upstream ?? "") : undefined;
    const guardFor = (host: string) => (guarded ? guard(host) : {});
    let isCut = false;
    const sockets = new Set<Duplex>();
    const track = <T extends Duplex>(s: T): T => { sockets.add(s); s.on("error", () => s.destroy()); s.on("close", () => sockets.delete(s)); return s; };
    const statusFor = (e: Error) => (e instanceof BlockedError ? 403 : 502);

    const server = http.createServer((req, res) => {
      const fail = (status: number, message: string) => {
        if (res.headersSent) { res.destroy(); return; }
        // The marker header lets the browser adapter tell a refusal from the site's own 403.
        res.writeHead(status, { "content-type": "text/plain", ...(status === 403 ? { "x-tabstop-blocked": "1" } : {}) }).end(message);
      };
      try {
        const url = new URL(req.url ?? "");
        if (url.protocol !== "http:") return fail(400, "Only http: requests are proxied this way.");
        const checked = guardFor(url.hostname); // throws for a blocked IP literal, with or without an upstream proxy
        const sent = { method: req.method, headers: { ...endToEnd(req.headers), host: url.host }, agent: false as const, timeout: timeoutMs };
        const answer = (upRes: http.IncomingMessage) => {
          try { res.writeHead(upRes.statusCode ?? 502, endToEnd(upRes.headers)); } catch { upRes.destroy(); return fail(502, "Bad upstream response"); }
          pipeline(upRes, res, () => {});
        };
        // Without an upstream proxy, the connection is opened the way a CONNECT tunnel's is: to the URL's host and port,
        // through the guard's lookup, with no agent (an agent would ignore createConnection). The request then only
        // carries the path, on the socket the guard allowed.
        const connect = () => net.connect({ host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80), ...checked });
        const up = via ? http.request({ ...sent, ...via, path: url.href }, answer)
          : http.request({ ...sent, agent: undefined, path: `${url.pathname}${url.search}`, createConnection: connect }, answer);
        up.on("timeout", () => up.destroy(new Error("Upstream timed out")));
        up.on("error", e => fail(statusFor(e), e.message));
        res.on("close", () => up.destroy());
        req.on("error", () => up.destroy());
        req.pipe(up);
      } catch (e) { fail(e instanceof BlockedError ? 403 : 400, (e as Error).message); }
    });

    server.on("connect", (req, client, head) => {
      track(client);
      const refuse = (status: number) => { client.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`); };
      try {
        if (!/^(\[[^\]]+\]|[^:@/?#\\]+):\d+$/.test(req.url ?? "")) return refuse(400);
        const { hostname, port } = new URL(`http://${req.url}`);
        const checked = guardFor(hostname);
        const join = (up: Socket, connected: boolean) => {
        const connectTimer = setTimeout(() => up.destroy(new Error("Connect timed out")), timeoutMs);
        let open = false;
        const established = () => {
          clearTimeout(connectTimer); open = true;
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length) up.write(head);
          up.pipe(client); client.pipe(up);
        };
        if (connected) established(); else up.on("connect", established);
        up.on("error", e => { if (!open) refuse(statusFor(e)); });
        up.on("close", () => { clearTimeout(connectTimer); if (open) client.destroy(); });
        client.on("close", () => up.destroy());
        // A client that has finished gets a moment for the rest of the answer. A target that never closes would keep the tunnel for good.
        client.once("end", () => { const linger = setTimeout(() => client.destroy(), LINGER_MS); client.once("close", () => clearTimeout(linger)); });
        };
        if (!via) return join(track(net.connect({ host: hostname.replace(/^\[|\]$/g, ""), port: Number(port || 80), ...checked })), false);
        const given = new AbortController(), timer = setTimeout(() => given.abort(), timeoutMs);
        client.on("close", () => given.abort());
        tunnel(via, `${hostname}:${port || 80}`, given.signal).then(up => {
          // The gate may have been cut, or the client gone, while the upstream proxy was connecting.
          if (isCut || client.destroyed) up.destroy(); else join(track(up), true);
        }, e => { if (!client.destroyed) refuse(statusFor(e)); }).finally(() => clearTimeout(timer));
      } catch (e) { refuse(e instanceof BlockedError ? 403 : 400); }
    });
    server.on("connection", s => { track(s); if (isCut) s.destroy(); });

    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(listenPort, bind, resolve); });
    return {
      url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
      cut: async () => { isCut = true; sockets.forEach(s => s.destroy()); },
      close: () => new Promise(resolve => { server.close(() => resolve()); sockets.forEach(s => s.destroy()); }),
    };
  }
  return { fetchPage, startGuardProxy, startGate };
}

interface GateOptions { guarded: boolean; /** Where to listen: this machine only, on any free port, unless given. */ host?: string; port?: number }

const network = createNetwork({ upstream: process.env.TABSTOP_EGRESS_PROXY });
interface FetchOptions { allowPrivateNetwork?: boolean; /** Expect JSON, not a page. */ json?: boolean }

/** GET a URL as text, following redirects. Throws on non-2xx, oversized or blocked targets. */
export function fetchPage(url: string, opts: FetchOptions = {}): Promise<{ html: string; finalUrl: string }> {
  return network.fetchPage(url, opts);
}

/** Local HTTP/CONNECT proxy that only connects to public addresses. Chromium is pointed at it
 *  in guarded mode, because request interception does not see redirect hops. */
export function startGuardProxy(): Promise<Gate> {
  return network.startGuardProxy();
}
/** The same proxy, whose connections can be cut while the browser goes on. Only a guarded one refuses private addresses. */
export function startGate(options: GateOptions): Promise<Gate> {
  return network.startGate(options);
}
