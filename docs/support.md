# tabstop support

- Issues and questions: https://github.com/akshayjpatil/tabstop/issues
- Documentation: https://github.com/akshayjpatil/tabstop#readme and
  `docs/platforms.md` in this repository
- Privacy: `docs/privacy.md` · Terms: `docs/terms.md`

When reporting a wrong finding, include the tool used (for example
`audit_url`), the mode the report says ran (browser or dom), the page URL or
a minimal HTML reproduction, and the tabstop version from the report. Never
include credentials or private source in a public issue.

Common cases:

- **No browser measurements** (contrast, visible focus, target size, traps
  missing): the report ran in DOM mode. Install Chromium/Chrome and set
  `TABSTOP_CHROMIUM_PATH`, or use the Docker image, which includes Chromium.
- **Private address refused**: hosted/HTTP mode refuses loopback and private
  networks by design. Audit local pages with the CLI or stdio MCP server.
- **429 responses**: the hosted endpoint rate-limits per client; wait for the
  `Retry-After` period or run tabstop locally.
