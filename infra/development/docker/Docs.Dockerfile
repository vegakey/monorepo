FROM oven/bun:1.3.14-debian AS builder
COPY --from=ghcr.io/casey/just:1.59.0@sha256:014cbe6e6de678864004e2fd8b0405f77ce43b20b225e816feb330f2fb575c01 /just /usr/local/bin/just
WORKDIR /app
COPY . .
RUN just install
RUN just docs-build

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=builder --chown=node:node /app/apps/docs/dist ./dist
ENV NODE_ENV=production HOST=:: PORT=8080
USER node
EXPOSE 8080
CMD ["node", "dist/rsc/index.js"]
