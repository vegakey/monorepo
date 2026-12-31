FROM oven/bun:1.4.4-debian@sha256:93d5032fe06d163427822dc1598f420363759bb18155c9cc90eb1be05a64a19e AS bun
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=ghcr.io/casey/just:1.59.0@sha256:014cbe6e6de678864004e2fd8b0405f77ce43b20b225e816feb330f2fb575c01 /just /usr/local/bin/just
WORKDIR /app
COPY . .
RUN just install
RUN just design-system-build && just sdk-build
ENV NODE_ENV=production HOST=:: PORT=8080
EXPOSE 8080
STOPSIGNAL SIGTERM
CMD ["node", "infra/development/crank/runtime.ts"]
