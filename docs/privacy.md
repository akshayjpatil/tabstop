# tabstop privacy policy

Last updated: December 26, 2026. Publisher: Akshay Patil
(github.com/akshayjpatil). Support: https://github.com/akshayjpatil/tabstop/issues

This policy covers the tabstop MCP server, Agent Skill, CLI, and any hosted
remote MCP endpoint operated by the publisher. It is a draft for directory
review until a hosted endpoint and its operator details are final; update the
hosting provider, region, log retention, and contact details before public
submission if they differ from what is written here.

## What tabstop processes

- URLs you ask it to audit, and the public page content fetched from them.
- HTML or JSX/TSX source you pass to `audit_html`, `keyboard_walkthrough`,
  `keyboard_diff`, or `suggest_fixes`.
- Storybook URLs and story content you ask it to audit.
- Technical request data needed to run a hosted endpoint safely: IP address
  (or IPv6 /64), timestamps, tool name, response status, and rate-limit
  counters. Access tokens are checked as hashes or as OAuth JWTs; token values
  are not logged.

tabstop has no user accounts of its own. If a hosted deployment uses OAuth,
the authorization server chosen by the operator handles sign-in; tabstop only
validates the resulting access token (subject, expiry, audience, scopes).

## How it is used

Only to run the audit you requested, return the report, enforce rate limits,
prevent abuse (including SSRF protections), and diagnose failures. Page
content and source you submit are processed in memory / in short-lived audit
child processes and are not stored by tabstop after the request completes.

## Sharing

tabstop does not sell data and does not share submitted content with
advertisers or analytics providers. A hosted deployment necessarily involves
its hosting provider and, for OAuth deployments, the authorization server.
Auditing a URL contacts that site (and resources it loads) from the server;
the site can see the server's IP address and a `tabstop/<version>` user agent
in DOM mode, or a Chromium browser in browser mode. Do not submit private,
authenticated, or secret-bearing URLs or source to a hosted endpoint you do
not operate; run tabstop locally (stdio/CLI) for those.

## Retention

Submitted URLs, HTML, and source: not retained after the response, except
transient process memory and any error logs the operator keeps. Operators of
a hosted endpoint should keep request/error logs no longer than 30 days,
exclude submitted content and tokens from logs, and state the actual period
here before directory submission. Rate-limit counters are in memory and reset
on restart.

## Your choices

Use the local package (`npx -y tabstop mcp`) to keep everything on your own
machine. For a hosted endpoint, contact the operator via the support link
above to ask about logs concerning you. Because tabstop keeps no accounts or
submitted content, there is usually nothing to export or delete.

## Changes

Material changes will be noted here with a new date before they take effect
for a hosted endpoint.
