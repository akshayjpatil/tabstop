# Hosting the remote MCP — Oracle Cloud (or any Docker host)

Generic runbook; nothing here is deployed yet. Read `PUBLISHING.md`
"Hosting the remote MCP" first — this is the concrete instance of it.
Works the same on any VM with Docker; Oracle specifics are marked.

## Shape

```
Internet ──HTTPS──> Caddy (443, auto-TLS) ──> 127.0.0.1:8080 tabstop container (/mcp, /health)
```

- One instance only (rate-limit counters are in memory).
- Start with `docker compose -f compose.yaml -f compose.egress.yaml up --build -d`
  (Compose 2.24 or later): the container with Chromium then has no route out, and
  a second one reaches public addresses only. Keep the firewall rules below as well.
- Container: `compose.yaml` as committed (cap-drop, read-only, mem/PID
  limits, loopback publish). Chromium is in the image; audits are untrusted
  input, so give the VM/container no cloud identity, no secrets, no mounts.
- Domain: a subdomain you control, e.g. `tabstop.example.com`, A/AAAA to the
  VM. Directory listings and OAuth audience bind to this name; pick it once.

## Oracle Cloud notes

- Always Free ARM (Ampere A1) or a small x86 shape both work; the image is
  `node:24-slim` + Debian Chromium — build on the VM (`docker compose up
  --build`) so the architecture matches. Give it ≥2 GB RAM (compose caps the
  container at 2 GB; Chromium audits are the memory driver).
- Networking: VCN security list / NSG — ingress 443 (and 80 for ACME) from
  anywhere, SSH from your IP only. **Do not** open 8080.
- Egress firewall (second SSRF line, per PUBLISHING.md): allow container
  egress only to public TCP 80/443, DNS 53, and your OAuth issuer if any.
  Refuse private/shared/link-local/metadata ranges for IPv4 and IPv6,
  including 169.254.169.254 and the host's own public address. On the VM,
  Docker forwarded traffic goes through `DOCKER-USER`, host-bound traffic
  through `INPUT` — rules needed in both. Test from inside the container
  that metadata and host addresses are unreachable before going public.
- No instance principal / IAM role for the service. Keep the VM patched;
  snapshot before changes.

## Configure

```bash
# .env beside compose.yaml (not committed)
TABSTOP_ALLOWED_HOSTS=tabstop.example.com
TABSTOP_TRUSTED_PROXY_HOPS=1
# Directory launch (no-auth, tight limits) — see auth decision in
# docs/directory-submissions.md. For OAuth instead, set
# TABSTOP_OAUTH_ISSUER / TABSTOP_OAUTH_RESOURCE=https://tabstop.example.com/mcp
# and TABSTOP_ALLOW_UNAUTHENTICATED=0.
TABSTOP_ALLOW_UNAUTHENTICATED=1
TABSTOP_REQUESTS_PER_MINUTE=30
TABSTOP_MAX_AUDITS_PER_CLIENT=2
TABSTOP_AUDITS_PER_DAY=100
```

Caddyfile:

```
tabstop.example.com {
    reverse_proxy 127.0.0.1:8080
    # OpenAI domain verification, when the portal gives you the token:
    # handle /.well-known/openai-apps-challenge {
    #     respond "<exact-token>" 200
    # }
}
```

Caddy must pass `/mcp`, `/health`, and (OAuth)
`/.well-known/oauth-protected-resource*` through unchanged, and append
`X-Forwarded-For` (default) so per-client limits see real addresses with
`TABSTOP_TRUSTED_PROXY_HOPS=1`. Only Caddy may reach 8080 — it is bound to
loopback by compose, keep it that way.

## Verify before submitting anywhere

```bash
curl -s https://tabstop.example.com/health
# MCP initialize + tools/list via any MCP client; confirm 7 tools with
# title + readOnly/destructive/openWorld annotations.
# SSRF: audit_url on http://127.0.0.1/, http://169.254.169.254/,
# http://[::1]/ and a redirect-to-private URL must all be refused.
# Limits: burst requests from one IP -> 429 with Retry-After.
# From inside the container: metadata + host public IP unreachable.
```

## Operate

- Logs: container stdout only; never log tokens or submitted HTML. Rotate
  and keep ≤30 days (match `docs/privacy.md`).
- Updates: pull, the same `docker compose ... up --build -d`, re-run verify steps.
  Tool changes at the same URL/auth: OpenAI rescans (request a rescan);
  metadata/skill changes need a new ZIP + review.
- Abuse: tighten env limits first; if that fails, switch to OAuth
  (resource-server support is built in) rather than IP blocklists.
- Cost guard: daily-audit cap + concurrency cap bound Chromium CPU; set a
  cloud billing alert anyway.
