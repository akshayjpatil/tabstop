# tabstop remote MCP server — Streamable HTTP on $PORT (default 8080), path /mcp.
# ChatGPT / Perplexity / any remote MCP client connects to https://<your-host>/mcp
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc

FROM node:24-slim
# Chromium is what lets tabstop press Tab. Without it, audits fall back to DOM mode.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates chromium fonts-liberation tini \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# The server listens only on loopback by default, which nothing outside a container could reach.
# On 0.0.0.0 it refuses to start until it is told who may use it: set TABSTOP_ACCESS_TOKENS or
# TABSTOP_OAUTH_ISSUER and TABSTOP_OAUTH_RESOURCE, or TABSTOP_ALLOW_UNAUTHENTICATED=1 if something
# else already keeps strangers out. See "Hosting the remote MCP" in PUBLISHING.md.
ENV NODE_ENV=production PORT=8080 TABSTOP_HOST=0.0.0.0 TABSTOP_CHROMIUM_PATH=/usr/bin/chromium
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
# Sandbox note: tabstop keeps Chromium's own sandbox on by default, but that sandbox
# generally cannot start under Docker's default seccomp profile, so this image opts out.
# Pages you audit are untrusted, so this container is the isolation boundary: it runs as a
# non-root user, and compose.yaml also drops capabilities and limits memory and PIDs. A public
# deployment should restrict outbound network access too. Do not give it secrets or host mounts;
# access tokens are configured as hashes, which are not secret.
# If your runtime allows the sandbox, turn it back on with -e TABSTOP_NO_SANDBOX=0.
ENV TABSTOP_NO_SANDBOX=1
USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# tini reaps the processes Chromium leaves behind when an audit is cancelled or times out.
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/cli.js", "mcp", "--http"]
