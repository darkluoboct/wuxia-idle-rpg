# Build context must be repository root (.) so server can include ../shared
# Example: docker build -f server/Dockerfile -t wuxia-server:local .

FROM node:24-slim AS deps

RUN npm install --global pnpm@11.1.2

WORKDIR /app/server
COPY server/package.json server/pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:24-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    TRUST_PROXY=loopback

WORKDIR /app

COPY --from=deps /app/server/node_modules ./server/node_modules
COPY shared ./shared
COPY server/package.json ./server/package.json
COPY server/src ./server/src
COPY server/migrations ./server/migrations

WORKDIR /app/server
USER node

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "src/index.ts"]
