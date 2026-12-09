# syntax=docker/dockerfile:1.7
# Build from the repository root. The prebuilt stage accepts only the public ELF.
ARG PROGRAM_STAGE=program-source
FROM --platform=linux/amd64 rust:1.97.1-bookworm@sha256:0e2bcaef56d041a486784e54104a81aebe0da44bd03019bd70bc0401e42e4a97 AS program-source
ENV CARGO_BUILD_JOBS=2
RUN apt-get update && apt-get install -y --no-install-recommends clang libudev-dev pkg-config protobuf-compiler \
    && rm -rf /var/lib/apt/lists/*
RUN cargo install cargo-build-sbf --version 4.5.0 --locked
WORKDIR /build/program
COPY programs/vega/Cargo.toml programs/vega/Cargo.lock ./
COPY programs/vega/src ./src
RUN cargo build-sbf --manifest-path Cargo.toml --tools-version v1.57 --arch v3 -- --locked \
    && mkdir /out && cp target/deploy/vegakey_passkey_wallet.so /out/program.so

FROM scratch AS program-prebuilt
COPY programs/vega/target/deploy/vegakey_passkey_wallet.so /out/program.so

FROM ${PROGRAM_STAGE} AS program-artifact

FROM ghcr.io/solana-foundation/kora:v3.0.0@sha256:bc512bc0f01a0b6ebdd427980462b45db4900ef986f638c1f484ac7fd8cb0736 AS kora

FROM oven/bun:1.4.4-debian@sha256:93d5032fe06d163427822dc1598f420363759bb18155c9cc90eb1be05a64a19e AS bun
FROM surfpool/surfpool:1.7.0@sha256:88d8c8a938cd41780caf1b52ecd6b97e863580aa97d52b9964ed4544631bf445
RUN apt-get update && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/casey/just:1.59.0@sha256:014cbe6e6de678864004e2fd8b0405f77ce43b20b225e816feb330f2fb575c01 /just /usr/local/bin/just
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=kora /usr/local/bin/kora /usr/local/bin/kora
COPY --from=program-artifact /out/program.so /opt/vegakey/program.so
COPY justfile /opt/vegakey/justfile
COPY infra/development/surfpool/runtime.ts infra/development/surfpool/gateway.ts infra/development/surfpool/kora.ts infra/development/surfpool/kora-policy.ts infra/development/surfpool/usdc.ts /opt/vegakey/
RUN mkdir -p /data
WORKDIR /opt/vegakey
ENV NO_DNA=1 HOST=:: PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=15s --start-period=75s --retries=3 \
    CMD ["just", "surfpool-health"]
STOPSIGNAL SIGTERM
# The runtime recipe execs Bun so it can finish handling shutdown signals.
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["just", "surfpool-runtime"]
