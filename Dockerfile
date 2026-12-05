# Lien agent: HTTP API (x402 paywall, owner console), MCP server and keeper loop in one process.
# Works on Render, Railway or any Docker host. All secrets come from environment variables.
FROM node:22-bookworm-slim

# better-sqlite3 ships prebuilt binaries; the toolchain is only a fallback if a build is needed.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY agent/package.json agent/package-lock.json agent/
RUN cd agent && npm ci --no-audit --no-fund
# @lien/pay-by-name, imported by the agent's MCP tool and Lien Pay
COPY packages/pay-by-name/package.json packages/pay-by-name/package-lock.json packages/pay-by-name/
RUN cd packages/pay-by-name && npm ci --omit=dev --no-audit --no-fund
COPY packages/pay-by-name/src packages/pay-by-name/src

COPY agent/ agent/
# Contract addresses, HCS topics, ERC-8004 id and lien.eth identity (public, no secrets).
COPY deployments/ deployments/

# The SQLite file is only a cache: on an empty disk Lien rebuilds borrowers, loans and books
# from its HCS ledger topic at startup, so an ephemeral filesystem is fine.
ENV NODE_ENV=production \
    DB_PATH=/app/data/lien.sqlite \
    PORT=8402

WORKDIR /app/agent
EXPOSE 8402
CMD ["npx", "tsx", "src/index.ts"]
