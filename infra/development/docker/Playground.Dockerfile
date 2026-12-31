FROM oven/bun:1.3.14-debian
RUN apt-get update && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/casey/just:1.59.0@sha256:014cbe6e6de678864004e2fd8b0405f77ce43b20b225e816feb330f2fb575c01 /just /usr/local/bin/just
WORKDIR /app
COPY . .
RUN just install
RUN just design-system-build && just sdk-build && just react-build && just widget-build
ARG VEGAKEY_PLAYGROUND_NETWORK=mainnet
ARG VEGAKEY_PLAYGROUND_HOSTED_LOCALNET=false
RUN just playground-build
ENV NODE_ENV=production HOST=:: PORT=8080 STATIC_ROOT=apps/playground/dist
EXPOSE 8080
# Forward shutdown signals to Just and its exec-based application recipe.
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["just", "playground-start"]
