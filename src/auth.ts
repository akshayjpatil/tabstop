/** Who may use the HTTP server: OAuth access tokens from an external authorization server, static tokens, or both.
 *  tabstop is only the resource server of the MCP authorization specification (2026-07-28): it checks tokens, never issues them. */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { createRemoteJWKSet, customFetch, errors, jwtVerify, type JWTPayload } from "jose";

export interface OAuthConfig {
  issuer: string; resource: string; jwksUrl?: string; scopes: string[];
  /** What tokens carry in `aud`, for authorization servers that do not put the resource URL there. */
  audience?: string;
  /** What clients are told, where that differs from what tokens are checked against. */
  authorizationServer?: string; advertisedScopes?: string[];
}
export interface AuthConfig { tokens: { name: string; hash: Buffer }[]; oauth?: OAuthConfig }

/** A refused request. The message is sent to the client, so it never repeats anything from the token. */
export class AuthError extends Error {
  constructor(readonly status: 401 | 403 | 503, message: string, readonly code?: "invalid_token" | "insufficient_scope") { super(message); }
}
/** The authorization server cannot be reached or gives no usable answer. */
class Unavailable extends Error {}
/** It answered, and the answer means the configuration is wrong. */
class Misconfigured extends Unavailable {}

/** Public-key signatures only. With HS256 allowed, anyone could sign a token with the published key as the secret. */
const ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA", "Ed25519"];
const CLOCK_SKEW_S = 30;
const FETCH_TIMEOUT_MS = 5000;
/** After a failure, how long before the authorization server is asked again. Also sent as Retry-After. */
export const RETRY_S = 10;
/** Shorter static tokens are never accepted: 32 characters is about 190 bits in base64. */
const MIN_TOKEN_LENGTH = 32;
const WELL_KNOWN = "/.well-known/oauth-protected-resource";
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/** An https URL, or http on this machine for development. Throws a message that starts with `what`. */
function secureUrl(what: string, value: unknown): URL {
  let url: URL;
  try { url = new URL(String(value)); } catch { throw new Error(`${what} must be an absolute URL.`); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.includes(url.hostname))) throw new Error(`${what} must be an https:// URL.`);
  if (url.username || url.password || url.hash) throw new Error(`${what} must not contain credentials or a #fragment.`);
  return url;
}

/** `name:sha256hex` entries. Errors give a position and never the entry, which may be a secret pasted by mistake. */
function parseTokens(value: string): AuthConfig["tokens"] {
  let text = value, where = "TABSTOP_ACCESS_TOKENS";
  if (isAbsolute(value)) {
    where = value;
    try { text = readFileSync(value, "utf8"); } catch (e) { // Without the value: a base64 token pasted here by mistake can start with a slash too.
      throw new Error(`TABSTOP_ACCESS_TOKENS starts like an absolute path, but no file can be read there (${(e as NodeJS.ErrnoException).code}). Give name:sha256hex entries, or the path of a file of them.`);
    }
  }
  const entries = text.split(/\r?\n/).filter(l => !l.trim().startsWith("#")).flatMap(l => l.split(",")).map(s => s.trim()).filter(Boolean);
  if (!entries.length) throw new Error(`${where} contains no tokens.`);
  const tokens = entries.map((entry, i) => {
    const m = /^([\w.@-]{1,64}):([0-9a-f]{64})$/i.exec(entry);
    if (!m) throw new Error(`${where}: entry ${i + 1} is not name:sha256hex. Give the SHA-256 of the token as 64 hex digits, never the token itself. A file is given by its absolute path.`);
    return { name: m[1], hash: Buffer.from(m[2], "hex") };
  });
  const empty = sha256("");
  if (tokens.some(t => t.hash.equals(empty))) throw new Error(`${where} contains the SHA-256 of an empty token.`);
  if (new Set(tokens.map(t => t.hash.toString("hex"))).size < tokens.length) throw new Error(`${where} contains the same token twice.`);
  return tokens;
}

/** The configured authentication, or null when there is none. Throws on anything half-configured. */
export function readAuthConfig(env: NodeJS.ProcessEnv): AuthConfig | null {
  const get = (name: string) => env[name]?.trim() || undefined;
  const issuer = get("TABSTOP_OAUTH_ISSUER"), resource = get("TABSTOP_OAUTH_RESOURCE"), jwksUrl = get("TABSTOP_OAUTH_JWKS_URL"), scope = get("TABSTOP_OAUTH_SCOPE"), tokens = get("TABSTOP_ACCESS_TOKENS");
  const audience = get("TABSTOP_OAUTH_AUDIENCE"), authorizationServer = get("TABSTOP_OAUTH_AUTHORIZATION_SERVER"), advertised = get("TABSTOP_OAUTH_ADVERTISED_SCOPE");
  let oauth: OAuthConfig | undefined;
  if (issuer || resource || jwksUrl || scope || audience || authorizationServer || advertised) {
    if (!issuer || !resource) throw new Error("OAuth needs both TABSTOP_OAUTH_ISSUER (your authorization server) and TABSTOP_OAUTH_RESOURCE (the public URL of this server, e.g. https://tabstop.example.com/mcp).");
    if (secureUrl("TABSTOP_OAUTH_ISSUER", issuer).search) throw new Error("TABSTOP_OAUTH_ISSUER must not contain a query string.");
    const url = secureUrl("TABSTOP_OAUTH_RESOURCE", resource);
    if (url.search) throw new Error("TABSTOP_OAUTH_RESOURCE must not contain a query string.");
    if (jwksUrl) secureUrl("TABSTOP_OAUTH_JWKS_URL", jwksUrl);
    const scopeList = (name: string, value?: string) => {
      const list = value?.split(/\s+/) ?? [];
      if (list.some(s => !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(s))) throw new Error(`${name} must be scope names separated by spaces.`);
      return list;
    };
    const scopes = scopeList("TABSTOP_OAUTH_SCOPE", scope);
    if (audience && /\s/.test(audience)) throw new Error("TABSTOP_OAUTH_AUDIENCE must be one value, without spaces.");
    // Where `aud` is only the application's ID, ID tokens and app-only tokens carry it too. A scope is what keeps those out.
    if (audience && !scopes.length) throw new Error("TABSTOP_OAUTH_AUDIENCE needs TABSTOP_OAUTH_SCOPE as well, or tokens that were never meant for this API would be accepted.");
    if (authorizationServer && secureUrl("TABSTOP_OAUTH_AUTHORIZATION_SERVER", authorizationServer).search) throw new Error("TABSTOP_OAUTH_AUTHORIZATION_SERVER must not contain a query string.");
    // The issuer is compared as text, as the specifications require, so it is kept exactly as given.
    oauth = { issuer, resource: url.href.replace(/\/$/, ""), jwksUrl, scopes, audience, authorizationServer, advertisedScopes: advertised ? scopeList("TABSTOP_OAUTH_ADVERTISED_SCOPE", advertised) : undefined };
  }
  return oauth || tokens ? { oauth, tokens: tokens ? parseTokens(tokens) : [] } : null;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest();

/** GET a JSON object, or null for a 4xx: the server is there but has no such document. */
async function getJson(url: string): Promise<Record<string, unknown> | null> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal, redirect: "manual", headers: { accept: "application/json" } });
    if (!r.ok) await r.body?.cancel();
    if (r.status >= 400 && r.status < 500 && r.status !== 429) return null;
    if (!r.ok) throw new Unavailable(`${url} answered ${r.status}`);
    const body = await r.json();
    if (typeof body !== "object" || body === null) throw new Unavailable(`${url} did not return a JSON object`);
    return body as Record<string, unknown>;
  } catch (e) {
    if (e instanceof Unavailable) throw e;
    const { name, message, cause } = e as Error & { cause?: NodeJS.ErrnoException };
    throw new Unavailable(`${url}: ${name === "TimeoutError" ? "no answer in time" : cause?.code ?? cause?.message ?? message}`);
  }
}

/** Runs `work` once at a time. After a failure, repeats that failure for a while instead of asking again, so that
 *  requests with made-up tokens cannot be turned into a flood of requests to the authorization server. */
function patiently<T>(work: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined, failure: unknown, retryAt = 0;
  return () => {
    if (failure && Date.now() < retryAt) return Promise.reject(failure);
    return pending ??= work().then(r => { failure = undefined; return r; }, e => {
      failure = e; retryAt = Date.now() + RETRY_S * 1000;
      console.error(`tabstop: cannot check access tokens, so they are refused: ${e.message}`);
      throw e;
    }).finally(() => { pending = undefined; });
  };
}

/** Where the issuer publishes its keys, from its RFC 8414 or OpenID Connect metadata. */
async function discoverJwksUrl(issuer: string): Promise<string> {
  const { origin, pathname } = new URL(issuer);
  const path = pathname.replace(/\/$/, "");
  const candidates = new Set([`${origin}/.well-known/oauth-authorization-server${path}`, `${origin}/.well-known/openid-configuration${path}`, `${origin}${path}/.well-known/openid-configuration`]);
  for (const url of candidates) {
    const metadata = await getJson(url);
    if (!metadata) continue;
    if (metadata.issuer !== issuer) throw new Misconfigured(`${url} names another issuer (${JSON.stringify(metadata.issuer)?.slice(0, 200)}). TABSTOP_OAUTH_ISSUER must match it exactly, including any slash at the end.`);
    if (metadata.jwks_uri === undefined) continue;
    try { return secureUrl("jwks_uri", metadata.jwks_uri).href; } catch (e) { throw new Misconfigured(`${url}: ${(e as Error).message}`); }
  }
  throw new Misconfigured(`${issuer} publishes no metadata with a jwks_uri. Check TABSTOP_OAUTH_ISSUER, or set TABSTOP_OAUTH_JWKS_URL.`);
}

export class Auth {
  readonly #config: AuthConfig;
  readonly #keys?: () => Promise<ReturnType<typeof createRemoteJWKSet>>;
  readonly #metadataUrl?: string;
  /** The host clients reach the server by, when known. */
  readonly host?: string;

  constructor(config: AuthConfig) {
    this.#config = config;
    if (!config.oauth) return;
    const { issuer, resource, jwksUrl } = config.oauth;
    const { origin, pathname, hostname } = new URL(resource);
    this.host = hostname;
    this.#metadataUrl = origin + WELL_KNOWN + (pathname === "/" ? "" : pathname);
    let keySet: ReturnType<typeof createRemoteJWKSet> | undefined;
    const load = patiently(async () => {
      const url = jwksUrl ?? await discoverJwksUrl(issuer);
      const fetchKeys = patiently(async () => {
        const body = await getJson(url);
        if (!Array.isArray(body?.keys)) throw new Unavailable(`${url} returned no key set`);
        return body;
      });
      // Cached for 10 minutes. A key that is not in the cache causes one new request, at most every 30 seconds.
      return keySet = createRemoteJWKSet(new URL(url), { timeoutDuration: 2 * FETCH_TIMEOUT_MS, [customFetch]: async () => Response.json(await fetchKeys()) });
    });
    this.#keys = async () => keySet ?? load();
  }

  /** Try the authorization server once at start-up. It may only be down for now, so just a wrong configuration throws. */
  async check(): Promise<void> {
    try { await (await this.#keys?.())?.reload(); }
    catch (e) { if (!(e instanceof Unavailable) || e instanceof Misconfigured) throw e; }
  }

  /** The RFC 9728 document, if `path` is one of the places clients look for it. */
  metadata(path: string): object | null {
    const { oauth } = this.#config;
    if (!oauth || (path !== WELL_KNOWN && path !== new URL(this.#metadataUrl!).pathname)) return null;
    const scopes = oauth.advertisedScopes ?? oauth.scopes;
    return { resource: oauth.resource, authorization_servers: [oauth.authorizationServer ?? oauth.issuer], bearer_methods_supported: ["header"], resource_name: "tabstop",
      ...(scopes.length ? { scopes_supported: scopes } : {}) };
  }

  /** The WWW-Authenticate header for a refusal. */
  challenge(e: AuthError): string {
    const { oauth } = this.#config;
    const scopes = oauth?.advertisedScopes ?? oauth?.scopes;
    const params = [
      ...(e.code ? [`error="${e.code}"`, `error_description="${e.message}"`] : []),
      ...(scopes?.length ? [`scope="${scopes.join(" ")}"`] : []),
      ...(oauth ? [`resource_metadata="${this.#metadataUrl}"`] : []),
    ];
    return `Bearer${params.length ? ` ${params.join(", ")}` : ""}`;
  }

  /** The client that sent these Authorization headers, as a stable name to count its use by. Throws AuthError. */
  /** Whether the header carries one of the configured static tokens: a hash to check, and no one else to ask. */
  knows(headers: string[] | undefined): boolean {
    const token = headers?.length === 1 ? /^Bearer +([\w.~+/-]+=*) *$/i.exec(headers[0])?.[1] : undefined;
    if (!token || token.length < MIN_TOKEN_LENGTH) return false;
    const hash = sha256(token);
    return this.#config.tokens.filter(t => timingSafeEqual(t.hash, hash)).length > 0;
  }

  async authenticate(headers: string[] | undefined): Promise<string> {
    if (!headers?.length) throw new AuthError(401, "Authentication required: send an access token as Authorization: Bearer.");
    const token = headers.length === 1 ? /^Bearer +([\w.~+/-]+=*) *$/i.exec(headers[0])?.[1] : undefined;
    if (!token) throw new AuthError(401, "The Authorization header is not a single Bearer token.", "invalid_token");
    const hash = sha256(token);
    // Compares with every entry, so the time taken does not tell which one matched.
    const known = this.#config.tokens.filter(t => timingSafeEqual(t.hash, hash))[0];
    if (known && token.length >= MIN_TOKEN_LENGTH) return `token:${known.name}`;
    if (!this.#config.oauth) throw new AuthError(401, "The access token is not valid.", "invalid_token");
    return this.#verify(token, this.#config.oauth);
  }

  async #verify(token: string, { issuer, resource, scopes, audience }: OAuthConfig): Promise<string> {
    let claims: JWTPayload;
    try {
      // Clients write a resource without a path both with and without its slash.
      ({ payload: claims } = await jwtVerify(token, await this.#keys!(), { algorithms: ALGORITHMS, issuer, audience: audience ?? [resource, `${resource}/`], requiredClaims: ["exp", "sub"], clockTolerance: CLOCK_SKEW_S }));
    } catch (e) {
      if (e instanceof Unavailable) throw new AuthError(503, "Access tokens cannot be checked right now. Try again shortly.");
      const claim = e instanceof errors.JWTClaimValidationFailed ? e.claim : "";
      throw new AuthError(401, e instanceof errors.JWTExpired ? "The access token has expired."
        : claim === "aud" ? "The access token was not issued for this server." : claim === "sub" ? "The access token names no subject." : "The access token is not valid.", "invalid_token");
    }
    if (typeof claims.sub !== "string" || !claims.sub) throw new AuthError(401, "The access token names no subject.", "invalid_token");
    // `scope` is the standard claim; some servers call it `scp`, as text or a list.
    const granted = [claims.scope, claims.scp].flatMap(s => typeof s === "string" ? s.split(" ") : Array.isArray(s) ? s : []);
    if (!scopes.every(s => granted.includes(s))) throw new AuthError(403, "The access token lacks a required scope.", "insufficient_scope");
    return `oauth:${issuer} ${claims.sub}`;
  }
}
