# Publishing tabstop everywhere — tiered launch plan

Strategy: publish **once** to the Official MCP Registry + npm; most directories
(Glama, PulseMCP, mcp.directory, GitHub) copy from there. One MCP server + one
Agent Skill, thin manifests per platform — all already in this repo.

Legend: 🟢 done in repo · 👤 needs Akshay's account/identity · 🌐 needs hosting

## Tier 1 — self-serve, same day

1. **GitHub repo** 🟢👤 — repo exists (akshayjpatil/tabstop); push main, set
   topics: `mcp`, `accessibility`, `a11y`, `wcag`, `gemini-cli-extension`,
   `agent-skills`. The `gemini-cli-extension` topic alone enrolls it in
   Gemini CLI's daily crawler — no form.
2. **npm** 🟢👤 — `npm publish` (name `tabstop`, bin + files field ready,
   prepublishOnly runs tests). Needs Akshay's npm login + 2FA.
3. **Official MCP Registry** 🟢👤 — `server.json` ready
   (`io.github.akshayjpatil/tabstop`). Install `mcp-publisher`, run
   `mcp-publisher login github`, then `mcp-publisher publish`. Publish here
   FIRST — downstream directories sync from it. Publish to npm before this:
   the registry validates ownership by reading `mcpName` from the published
   package. server.json has no `remotes` entry; add one only once a real host
   exists.
4. **Glama** 👤 — claim/submit at glama.ai/mcp/servers (syncs from registry;
   claim to control the listing + get the score badge).
5. **cursor.directory** 👤 — submit repo URL for the Cursor listing.
6. **awesome lists** 👤 — PR to `github/awesome-copilot` (agent + skill) and
   `punkpeye/awesome-mcp-servers` (needs the Glama listing first).
7. **mcp.so / PulseMCP** — PulseMCP auto-imports the official registry;
   mcp.so accepts a submission form. Verify listings appear, claim if offered.

## Releasing to npm

`.github/workflows/publish.yml` publishes when a `vX.Y.Z` tag is pushed. It
uses npm trusted publishing, so no npm token is stored. npm can set that up only
for a package that already exists:

1. Publish the first version by hand: `npm login`, then `npm publish`. Do not
   push a tag for it; that version is already on npm.
2. Right before the next release, on npmjs.com open the package's Settings >
   Trusted publishing and add GitHub Actions: user `akshayjpatil`, repository
   `tabstop`, workflow `publish.yml`, and allow `npm publish` (it is off by
   default). npm drops the setting if nothing is published with it in 2 days.
3. For each release, set the new version in `package.json`,
   `package-lock.json` and every manifest (`npm run check:manifests` lists what
   is left), date its section in `CHANGELOG.md`, commit, then `git tag v0.2.0 && git push origin main v0.2.0`.

## Tier 2 — reviewed marketplaces (days–weeks)

8. **OpenAI plugin (ChatGPT + Codex universal directory)** 🟢👤🌐 — manifests
   ready (`plugin.json`, `.codex-plugin/`, `skills/`, `mcp.json`). Submit via
   the OpenAI plugin portal with: publisher identity verification, privacy
   policy URL, and test cases (e.g. "Audit https://example.com for
   accessibility" → audit_url; "Is this HTML keyboard accessible?" →
   keyboard_walkthrough; negative case: non-web request must not invoke).
   Remote MCP must be publicly hosted over HTTPS for review.
9. **Claude plugin directory** 🟢👤 — `.claude-plugin/` manifests ready;
   submit via Anthropic's plugin directory form. Until accepted, users can
   `/plugin marketplace add akshayjpatil/tabstop` directly.
10. **Cursor Marketplace** 🟢👤 — `.cursor-plugin/plugin.json` ready;
    hand-picked review, MIT ok, expect weeks. Deeplink + cursor.directory
    cover users meanwhile.
11. **GitHub MCP Registry** (github.com/mcp) 👤 — after official-registry
    listing, open the onboarding discussion; feeds VS Code + Copilot discovery.
12. **Docker MCP Catalog** 🟢👤 — PR to `docker/mcp-registry` with the repo
    Dockerfile; catalog builds/pins the image.
13. **Cline Marketplace** 👤 — issue submission on the Cline repo with repo URL
    + MCPB/logo assets.
14. **Smithery** 🟢👤 — `manifest.json` (MCPB) + `npm run bundle:mcpb`; publish
    via Smithery CLI/dashboard for one-click local install.

## Tier 3 — proposal / partner (phase 2)

15. **Perplexity managed listing** 🌐👤 — no public store. Users add the remote
    URL as a custom connector today; a managed/featured listing is a company
    proposal (partnerships outreach) once there's usage proof.
16. **Microsoft 365 Copilot** 👤 — declarative agent + MCP plugin through
    Partner Center; needs verified publisher + app review. Phase 2.
17. **Poe bot / Grok marketplace** — optional phase 2; Poe server bot can wrap
    the HTTP MCP trivially. Don't build until Tier 1–2 land.

## Hosting the remote MCP 🌐 (unlocks ChatGPT/Perplexity/reviewers)

```bash
export TABSTOP_ALLOWED_HOSTS=tabstop.example.com TABSTOP_TRUSTED_PROXY_HOPS=1 TABSTOP_ALLOW_UNAUTHENTICATED=0
export TABSTOP_OAUTH_ISSUER=https://id.example.com TABSTOP_OAUTH_RESOURCE=https://tabstop.example.com/mcp   # or TABSTOP_ACCESS_TOKENS, below
docker compose up --build --detach
# → POST http://127.0.0.1:8080/mcp   ·   GET /health
```

[`compose.yaml`](compose.yaml) runs the container without capabilities, with a
read-only file system and with memory and process limits. It publishes the port
on loopback only, for an HTTPS proxy such as Caddy on the same machine. Hosts
that take an image instead (Fly.io, Render, Cloud Run) do not read that file:
set the same limits and variables there. The memory limit matters most: tabstop
limits its own processes, but one page can make Chromium use several gigabytes.

The image runs as a non-root user and includes Debian's Chromium. It sets
`TABSTOP_NO_SANDBOX=1`, because Chromium's own sandbox generally cannot start
under Docker's default seccomp profile, so the container is the isolation
boundary for untrusted pages. Mount no secrets in it.

### Who may use it

When it listens on anything but loopback, as the image does, the server refuses to
start until one of these is set. `/health` always stays open and tells only the version.

**OAuth**, for public use and for clients that sign people in. tabstop is only the
resource server of the
[MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization);
an authorization server that you choose signs people in and issues the tokens.

- `TABSTOP_OAUTH_ISSUER`: its issuer, exactly as its metadata spells it, including
  any slash at the end.
- `TABSTOP_OAUTH_RESOURCE`: the public URL of the MCP endpoint, e.g.
  `https://tabstop.example.com/mcp`. The proxy must pass `/mcp` and
  `/.well-known/oauth-protected-resource` (with everything below it) to tabstop.
- `TABSTOP_OAUTH_SCOPE` (optional): scopes a token must have, separated by spaces.
- `TABSTOP_OAUTH_JWKS_URL` (optional): where the signing keys are, if the
  authorization server publishes no metadata.

In the authorization server, register that resource URL as an API (also called an
audience or a resource). Access tokens must be JWTs signed with a public-key
algorithm (RSA, ECDSA or EdDSA), with that URL in `aud` and with `sub` and `exp`.
Opaque tokens are not supported. A server that can only put its own identifier in
`aud` needs `TABSTOP_OAUTH_AUDIENCE` (below). MCP
clients also need a way to register: client ID metadata documents, dynamic
registration, or a client ID you give them. That is a feature of the authorization
server, not of tabstop.

Three more settings are for authorization servers that do not name things the way
the specification expects:

- `TABSTOP_OAUTH_AUDIENCE`: the value tokens carry in `aud`, instead of the
  resource URL. Name only an identifier that stands for this server alone.
- `TABSTOP_OAUTH_ADVERTISED_SCOPE`: the scopes clients are told to ask for, where
  tokens name them differently. `TABSTOP_OAUTH_SCOPE` is still what tokens are checked for.
- `TABSTOP_OAUTH_AUTHORIZATION_SERVER`: the authorization server clients are told
  about, where that is not the tokens' issuer.

**Microsoft Entra** (v2.0 tokens) needs the first two. Register an application for
this server, set its Application ID URI to the resource URL, expose a scope such as
`mcp.access`, and set `requestedAccessTokenVersion` to 2. An `https://` Application
ID URI needs a domain that is verified in your tenant. Then:

```bash
TABSTOP_OAUTH_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
TABSTOP_OAUTH_RESOURCE=https://tabstop.example.com/mcp
TABSTOP_OAUTH_AUDIENCE=<the application's client ID>
TABSTOP_OAUTH_SCOPE=mcp.access
TABSTOP_OAUTH_ADVERTISED_SCOPE=https://tabstop.example.com/mcp/mcp.access
```

The scope is required: `aud` is the client ID in ID tokens and app-only tokens
too, and the scope is what keeps those out. Name one tenant: the multi-tenant issuers do not match any token. This follows
Microsoft's documentation and has not been tried against a real tenant. If a client
cannot sign in, check the authorization server Microsoft's current MCP guide names,
and set `TABSTOP_OAUTH_AUTHORIZATION_SERVER` to it.

If the authorization server cannot be reached, requests get a 503 once the cached
keys are 10 minutes old. A new signing key is accepted within 30 seconds. A revoked
token works until it expires, so keep token lifetimes short.

**Static tokens**, for a private server or CI. tabstop keeps only their hashes:

```bash
token="$(openssl rand -base64 32)"                                       # give this to the client
printf %s "$token" | openssl dgst -sha256 -r | cut -d ' ' -f 1           # put this in the setting
export TABSTOP_ACCESS_TOKENS="ci:<hash>,ada:<hash>"                      # or the absolute path of a file, one per line
```

The client sends `Authorization: Bearer <token>`. Always generate tokens like this:
a hash protects only what cannot be guessed. Tokens shorter than 32 characters are
never accepted. To replace a token, list the new hash under the same name next to
the old one, restart, and remove the old one later. Changes need a restart.

Both kinds can be used together. A token in the URL is ignored, and tokens are not logged.

`TABSTOP_ALLOW_UNAUTHENTICATED=1` starts the server without either. Use it only where
something else keeps strangers out. It does not switch off authentication that is
configured.

### Limits per client

A client is the token's subject or name. Without authentication it is the IP address,
or the /64 network for IPv6.

- `TABSTOP_REQUESTS_PER_MINUTE` (60). Every message of a batch counts.
- `TABSTOP_MAX_AUDITS_PER_CLIENT` (3) running or queued at once, so that one client
  cannot fill the queue that everyone shares.
- `TABSTOP_AUDITS_PER_DAY` (200), in the 24 hours from a client's first audit. Every
  tool call counts except `list_standards`.

Over a limit, the answer is a 429 with `Retry-After`. Failed sign-ins are limited to
30 a minute per address; until that passes, valid tokens from that address wait too.

Behind a proxy, every request comes from the proxy's address. Set
`TABSTOP_TRUSTED_PROXY_HOPS` to the number of proxies that append to
`X-Forwarded-For` (1 for Caddy alone, 2 with a CDN in front of it), or all clients
share one limit and one block. Set it only if nobody can go around the proxies, as
otherwise clients can make up an address.

The counts are kept in memory. A restart clears them, and several instances each
count for themselves: run one, or put a shared limit in the proxy. They do not
stop floods of connections either; that is for the proxy or CDN.

### Outbound network rules

`audit_url` fetches any URL it is given, and in browser mode so does the page. The
HTTP server refuses private-network addresses unless
`TABSTOP_ALLOW_PRIVATE_NETWORK=1`. Add rules outside the container as the second line
of defence, because the container cannot see the host's own public address and because
a hostile page could one day break out of the browser. Allow new connections from the
container only to:

- TCP 80 and 443, or all ports if you want to audit sites on others, on public addresses,
- your DNS resolver, UDP and TCP 53,
- your authorization server, if it is on a private address.

Refuse everything else, for IPv4 and IPv6:

- private and shared ranges: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`,
  `100.64.0.0/10`, `fc00::/7`,
- link-local, which has the cloud metadata address `169.254.169.254`:
  `169.254.0.0/16`, `fe80::/10`. On AWS also require IMDSv2 with a hop limit of 1,
- `168.63.129.16` on Azure,
- the host's own addresses, including its public one, and other containers.

`compose.egress.yaml` does the main part of this without firewall rules:

```bash
docker compose -f compose.yaml -f compose.egress.yaml up --build --detach
```

The server's container, where Chromium runs, gets no route out. A second container
that runs no page forwards requests to it, and is its only way out, to public
addresses on any port. The authorization server must be on a public address. It does
not replace your platform's rules: the Docker host may still be reachable on the
internal network's gateway address, and the second container does not know the
host's public address. The server's `TABSTOP_EGRESS_PROXY` and `dist/egress.js` work
without Compose too. Point it only at `dist/egress.js`: with it set, what a host
name resolves to is checked there and not by the server, so a general proxy such as
Squid would let pages reach private addresses.

On a Docker host, rules for the container's forwarded traffic go in the `DOCKER-USER`
chain; traffic to the host itself passes `INPUT` instead, so it needs rules in both.
On a cloud platform use its egress firewall or network policy, and give the service no
cloud identity or role. Test from inside the container that the metadata address and
the host's public address cannot be reached.

## Checklist split

- **Done (in repo):** engine, MCP stdio+HTTP, CLI, skill, every manifest,
  server.json, MCPB manifest, Dockerfile, CI, tests, sample report.
- **Needs Akshay:** npm login/publish, mcp-publisher GitHub login, directory
  claims/PRs, OpenAI/Claude/Cursor submissions + identity verification,
  privacy-policy URL, a public HTTPS host for the remote MCP.
