FROM oven/bun:1.4.4-debian@sha256:93d5032fe06d163427822dc1598f420363759bb18155c9cc90eb1be05a64a19e
RUN apt-get update && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/casey/just:1.59.0@sha256:014cbe6e6de678864004e2fd8b0405f77ce43b20b225e816feb330f2fb575c01 /just /usr/local/bin/just
WORKDIR /app
COPY . .
RUN just install
RUN just design-system-build && just sdk-build && just server-runtime-build && just api-build
ENV NODE_ENV=production HOST=:: PORT=8080
EXPOSE 8080
# Forward shutdown signals to Just and its exec-based application recipe.
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["just", "api-start"]
