FROM node:24-bookworm-slim AS gateway
WORKDIR /gateway
COPY gateway.mjs .
USER node
CMD ["node","gateway.mjs"]

FROM node:24-bookworm-slim AS runner
ARG CODEX_VERSION=0.174.0
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates tar ripgrep \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global --no-audit --no-fund @openai/codex@${CODEX_VERSION}
WORKDIR /work
