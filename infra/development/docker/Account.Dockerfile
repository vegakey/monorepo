FROM rust:1.97.1-bookworm@sha256:0e2bcaef56d041a486784e54104a81aebe0da44bd03019bd70bc0401e42e4a97 AS cli-builder
WORKDIR /app
ENV CARGO_BUILD_JOBS=2
COPY crates/cli/Cargo.toml crates/cli/Cargo.lock crates/cli/
COPY crates/cli/src crates/cli/src
COPY programs/vega/clients/rust programs/vega/clients/rust
RUN CLI_TARGET="$(rustc -vV | sed -n 's/^host: //p')" && \
    cargo build --release --locked --target "$CLI_TARGET" --manifest-path crates/cli/Cargo.toml && \
    mkdir /cli-artifacts && cp "crates/cli/target/$CLI_TARGET/release/vega" "/cli-artifacts/vega-$CLI_TARGET"

FROM oven/bun:1.3.14-debian
RUN apt-get update && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/casey/just:1.59.0@sha256:014cbe6e6de678864004e2fd8b0405f77ce43b20b225e816feb330f2fb575c01 /just /usr/local/bin/just
WORKDIR /app
COPY . .
COPY infra/development/cli-artifacts /cli-artifacts
COPY --from=cli-builder /cli-artifacts /cli-artifacts
ENV VEGA_CLI_ARTIFACT_DIR=/cli-artifacts
RUN just install
RUN just design-system-build && just sdk-build && just react-build && just widget-build
RUN just account-build
ENV NODE_ENV=production HOST=:: PORT=8080 STATIC_ROOT=apps/account/dist
EXPOSE 8080
# Forward shutdown signals to Just and its exec-based application recipe.
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["just", "account-start"]
