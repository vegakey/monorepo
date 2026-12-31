# Commands live here; package.json scripts are compatibility wrappers.
# Positional arguments preserve quoting when recipes forward "$@".

set positional-arguments := true

export PATH := (justfile_directory() / "node_modules/.bin") + ":" + env_var("PATH")

# Run `just` to list recipes.
default:
    @just --list

# Install the pinned Bun workspace dependencies.
install *args:
    bun install --frozen-lockfile "$@"

# Generate the wallet's wire-format IDL.
generate-idl *args:
    just program-generate-idl "$@"

# Generate TypeScript and Rust clients from the wallet IDL.
generate-clients *args: generate-idl
    just program-generate-clients "$@"

# Generate clients and compile the SBF program.
build *args: generate-clients
    just program-build "$@"

# Check generated artifacts and the Rust program.
check *args:
    just program-generate-check
    just program-scripts-check
    just program-clients-check
    just program-check
    cargo fmt --manifest-path programs/vega/Cargo.toml -- --check "$@"

# Format the Rust program.
fmt *args:
    cargo fmt --manifest-path programs/vega/Cargo.toml "$@"

# Run native wire-format and cryptography tests.
unit-test *args:
    cargo test --manifest-path programs/vega/Cargo.toml --features no-entrypoint --locked --lib --test authorization "$@"

# Run the compiled program in Mollusk.
integration-test *args: build
    cargo test --manifest-path programs/vega/Cargo.toml --features no-entrypoint --locked --test svm "$@"

# Build and run all program and client compatibility tests.
test *args: build
    cargo test --manifest-path programs/vega/Cargo.toml --features no-entrypoint --locked "$@"
    just program-clients-test

[working-directory('apps/account')]
account-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; just design-system-build && bun ../../node_modules/typescript/bin/tsc --noEmit && bun ../../node_modules/vite/bin/vite.js build "$@"

[working-directory('apps/account')]
account-check *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('apps/account')]
account-dev *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; portless run --name account.vegakey vite "$@"

[working-directory('apps/account')]
account-e2e *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/@playwright/test/cli.js test -c playwright.config.ts "$@"

account-start *args:
    STATIC_ROOT=apps/account/dist exec bun scripts/serve-static.ts "$@"

[working-directory('apps/account')]
account-test *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node ../../node_modules/vitest/vitest.mjs run --root ../.. apps/account/src apps/account/build "$@"

[working-directory('apps/account')]
account-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

accounts-dev *args:
    just account-dev "$@"

[working-directory('servers/api')]
api-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('servers/api')]
api-dev *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun --env-file=../../.env.example --env-file=../../.env --watch src/entry.ts "$@"

[working-directory('servers/api')]
api-start *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; exec bun src/entry.ts "$@"

[working-directory('servers/api')]
api-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

auth-bootstrap-browser *args:
    just _root-env server-runtime-auth-bootstrap-browser "$@"

changeset *args:
    bun node_modules/@changesets/cli/bin.js "$@"

[working-directory('crates/cli')]
cli-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; sh build.sh "$@"

[working-directory('crates/cli')]
cli-test *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; cargo test --locked "$@"

[working-directory('crates/cli')]
cli-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; cargo check --locked "$@"

crank-check *args:
    just crank-typecheck && just crank-test "$@"

[working-directory('servers/crank')]
crank-once *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node --env-file-if-exists=.env src/schedule.ts --once "$@"

[working-directory('servers/crank')]
crank-pause *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node --env-file-if-exists=.env src/schedule.ts --pause "$@"

[working-directory('servers/crank')]
crank-schedule *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node --env-file-if-exists=.env src/schedule.ts "$@"

crank-temporal *args:
    docker compose -f servers/crank/compose.yaml up -d "$@"

[working-directory('servers/crank')]
crank-test *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node --test test/*.test.ts "$@"

[working-directory('servers/crank')]
crank-test-temporal *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node --test test/*.integration.ts "$@"

[working-directory('servers/crank')]
crank-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; tsc --noEmit "$@"

[working-directory('servers/crank')]
crank-worker *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node --env-file-if-exists=.env src/worker.ts "$@"

db-down *args:
    docker compose down "$@"

db-migrate *args:
    just db-migrate-auth "$@"

db-migrate-auth *args:
    just _root-env server-runtime-auth-migrate "$@"

db-up *args:
    docker compose up -d --wait postgres "$@"

deploy-dev *args:
    just _root-env development-infra-deploy "$@"

deploy-dev-check *args:
    just _root-env development-infra-check "$@"

deploy-dev-plan *args:
    just _root-env development-infra-plan "$@"

[working-directory('packages/design-system')]
design-system-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/build.ts "$@"

[working-directory('packages/design-system')]
design-system-check *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/design-system')]
design-system-icons-catalog *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/render-icon-catalog.tsx "$@"

[working-directory('packages/design-system')]
design-system-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

dev *args:
    bun scripts/dev.ts "$@"

[working-directory('infra/development')]
development-infra-build-program *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/build-program.ts "$@"

[working-directory('infra/development')]
development-infra-check *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/preflight.ts && just development-infra-typecheck "$@"

[working-directory('infra/development')]
development-infra-deploy *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/run.ts deploy "$@"

[working-directory('infra/development')]
development-infra-fund-wallet *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/fund-wallet.ts "$@"

[working-directory('infra/development')]
development-infra-plan *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/run.ts plan "$@"

[working-directory('infra/development')]
development-infra-test *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun test deployment scripts surfpool crank "$@"

[working-directory('infra/development')]
development-infra-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; tsc --noEmit && tsc --noEmit -p crank/tsconfig.json "$@"

[working-directory('apps/docs')]
docs-audit *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; just docs-typecheck && just docs-validate-examples && just docs-compile && just docs-validate-rendered "$@"

docs-build *args:
    just design-system-build
    just docs-compile "$@"

docs-check *args:
    just design-system-build
    just docs-audit "$@"

[working-directory('apps/docs')]
docs-compile *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; vite build "$@"

[working-directory('apps/docs')]
docs-dev *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; portless run --name docs.vegakey vite "$@"

[working-directory('apps/docs')]
docs-preview *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node dist/rsc/index.js "$@"

[working-directory('apps/docs')]
docs-start *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node dist/rsc/index.js "$@"

[working-directory('apps/docs')]
docs-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; tsc --noEmit -p tsconfig.json "$@"

[working-directory('apps/docs')]
docs-validate-examples *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/check-examples.ts "$@"

[working-directory('apps/docs')]
docs-validate-rendered *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/audit-rendered.ts "$@"

doctor *args:
    react-doctor --yes --verbose --scope changed --include-untracked --no-score "$@"

doctor-full *args:
    react-doctor --yes --verbose --scope full --no-score "$@"

doctor-project *args:
    react-doctor --yes --verbose --scope changed --include-untracked --no-score --project "$@"

doctor-project-full *args:
    react-doctor --yes --verbose --scope full --no-score --project "$@"

doctor-why *args:
    react-doctor why "$@"

[working-directory('examples/next-wallet-session')]
example-next-wallet-session-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; next build "$@"

[working-directory('examples/next-wallet-session')]
example-next-wallet-session-dev *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; next dev --port 3000 "$@"

[working-directory('examples/next-wallet-session')]
example-next-wallet-session-setup-workspace *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../shared/link-workspace.ts "$@"

[working-directory('examples/next-wallet-session')]
example-next-wallet-session-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; tsc --noEmit "$@"

[working-directory('examples/react-wallet-session')]
example-react-wallet-session-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; vite build "$@"

[working-directory('examples/react-wallet-session')]
example-react-wallet-session-dev *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; vite --host 127.0.0.1 --port 3000 "$@"

[working-directory('examples/react-wallet-session')]
example-react-wallet-session-setup-workspace *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../shared/link-workspace.ts "$@"

[working-directory('examples/react-wallet-session')]
example-react-wallet-session-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; tsc --noEmit "$@"

[working-directory('examples/vanilla-wallet-session')]
example-vanilla-wallet-session-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; vite build "$@"

[working-directory('examples/vanilla-wallet-session')]
example-vanilla-wallet-session-dev *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; vite --host 127.0.0.1 --port 3000 "$@"

[working-directory('examples/vanilla-wallet-session')]
example-vanilla-wallet-session-setup-workspace *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../shared/link-workspace.ts "$@"

[working-directory('examples/vanilla-wallet-session')]
example-vanilla-wallet-session-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; tsc --noEmit "$@"

format *args:
    bun node_modules/oxfmt/bin/oxfmt --write . "$@"

format-check *args:
    bun node_modules/oxfmt/bin/oxfmt --check . "$@"

killall *args:
    bun scripts/kill-dev-ports.ts "$@"

lint *args:
    bun node_modules/oxlint/bin/oxlint . "$@"

lint-fix *args:
    bun node_modules/oxlint/bin/oxlint --fix . "$@"

[working-directory('apps/playground')]
playground-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; just design-system-build && bun ../../node_modules/typescript/bin/tsc --noEmit && bun ../../node_modules/vite/bin/vite.js build "$@"

[working-directory('apps/playground')]
playground-check *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('apps/playground')]
playground-dev *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; portless run --name playground.vegakey vite "$@"

playground-devnet *args:
    VEGAKEY_PLAYGROUND_NETWORK=devnet just playground-dev "$@"

[working-directory('apps/playground')]
playground-e2e *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/@playwright/test/cli.js test -c playwright.accounts.config.ts "$@"

playground-e2e-environments *args:
    bun node_modules/@playwright/test/cli.js test -c apps/playground/playwright.environments.config.ts "$@"

playground-e2e-localnet *args:
    bun node_modules/@playwright/test/cli.js test -c apps/playground/playwright.localnet.config.ts "$@"

playground-e2e-program-grants *args:
    bun node_modules/@playwright/test/cli.js test -c apps/playground/playwright.program-grants.config.ts "$@"

playground-e2e-sponsorship *args:
    VEGAKEY_SPONSORSHIP_ENABLED=true just playground-e2e-localnet "$@"

playground-grant-caller-deploy *args:
    bun programs/playground-grant-caller/scripts/local.ts deploy "$@"

playground-localnet *args:
    VEGAKEY_PLAYGROUND_NETWORK=localnet just playground-dev "$@"

playground-localnet-sponsored *args:
    VEGAKEY_SPONSORSHIP_ENABLED=true just playground-localnet "$@"

playground-mainnet *args:
    VEGAKEY_PLAYGROUND_NETWORK=mainnet just playground-dev "$@"

playground-popup-dev *args:
    just playground-dev "$@"

[working-directory('apps/playground')]
playground-preview *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/vite/bin/vite.js preview "$@"

playground-start *args:
    STATIC_ROOT=apps/playground/dist exec bun scripts/serve-static.ts "$@"

playground-testnet *args:
    VEGAKEY_PLAYGROUND_NETWORK=testnet just playground-dev "$@"

[working-directory('apps/playground')]
playground-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

playground-web-dev *args:
    just playground-dev "$@"

program-build *args:
    cargo build-sbf --manifest-path programs/vega/Cargo.toml --arch v3 -- --locked "$@"

program-check *args:
    cargo clippy --manifest-path programs/vega/Cargo.toml --features no-entrypoint --locked --all-targets -- -D warnings "$@"

program-clients-check *args:
    bun node_modules/typescript/bin/tsc --noEmit -p programs/vega/clients/typescript/tsconfig.json && cargo check --manifest-path programs/vega/clients/rust/Cargo.toml --locked "$@"

program-clients-test *args:
    bun test programs/vega/scripts/generation.test.ts programs/vega/scripts/subaccounts.test.ts && cargo test --manifest-path programs/vega/clients/rust/Cargo.toml --locked "$@"

program-deploy *args:
    bun programs/vega/scripts/surfpool.ts deploy "$@"

# Plan an isolated real Devnet deployment; sending requires --execute and reviewed bindings.
program-deploy-devnet *args:
    bun programs/vega/scripts/devnet.ts "$@"

# Test Devnet network, identity and spending gates without sending transactions.
program-deploy-devnet-test *args:
    bun test programs/vega/scripts/devnet.test.ts "$@"

program-generate-check *args:
    just program-generate-idl --check
    just program-generate-clients --check "$@"

program-generate-clients *args:
    bun programs/vega/scripts/generate-clients.ts "$@"

program-generate-idl *args:
    bun programs/vega/scripts/generate-idl.ts "$@"

program-localnet *args:
    bash programs/vega/scripts/localnet.sh "$@"

program-scripts-check *args:
    bun node_modules/typescript/bin/tsc --noEmit -p programs/vega/scripts/tsconfig.json "$@"

program-sponsorship *args:
    bun programs/vega/scripts/sponsorship.ts "$@"

program-test-tokens-build:
    python3 programs/vega/scripts/build-test-tokens.py

program-test *args: program-build program-test-tokens-build
    cargo test --manifest-path programs/vega/Cargo.toml --features no-entrypoint --locked "$@"

program-test-surfpool *args:
    bun programs/vega/scripts/surfpool.ts test "$@"

program-verify *args:
    bash ../verification/verify.sh "$@"

[working-directory('packages/react')]
react-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/tsup/dist/cli-default.js src/index.ts src/native.ts src/hosted-accounts.ts src/primitives.ts src/accounts.ts src/wallet-session.ts --format esm,cjs --dts --clean "$@"

[working-directory('packages/react')]
react-check *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/react')]
react-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/runtime-config')]
runtime-config-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/runtime-config')]
runtime-config-check *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/runtime-config')]
runtime-config-test *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node ../../node_modules/vitest/vitest.mjs run --root ../.. packages/runtime-config/test "$@"

[working-directory('packages/runtime-config')]
runtime-config-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/sdk')]
sdk-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/tsup/dist/cli-default.js src/index.ts src/passkey-wallet.ts src/passkey-wallet-client.ts src/passkey-wallet-keys.ts src/passkey-wallet-sponsorship.ts src/hosted.ts src/approvals.ts src/server.ts src/accounts.ts src/solana.ts src/wallet.ts src/native-wallet-session.ts src/testing.ts src/agent-wallet.ts src/wallet-deployment.ts --format esm,cjs --dts --clean "$@"

[working-directory('packages/sdk')]
sdk-check *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

sdk-check-packages *args:
    bun scripts/check-sdk-packages.ts "$@"

[working-directory('packages/sdk')]
sdk-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/server-runtime')]
server-runtime-auth-bootstrap-browser *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/bootstrap-browser-oauth-client.ts "$@"

[working-directory('packages/server-runtime')]
server-runtime-auth-migrate *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/migrate-auth.ts "$@"

[working-directory('packages/server-runtime')]
server-runtime-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/server-runtime')]
server-runtime-check *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/server-runtime')]
server-runtime-test *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; just server-runtime-test-api "$@"

[working-directory('packages/server-runtime')]
server-runtime-test-api *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; node ../../node_modules/vitest/vitest.mjs run --root ../.. --config packages/server-runtime/vitest.api.config.ts "$@"

[working-directory('packages/server-runtime')]
server-runtime-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

test-tree-shaking *args:
    just sdk-build
    node node_modules/vitest/vitest.mjs run packages/sdk/test/tree-shaking.test.ts "$@"

typecheck *args:
    bun node_modules/typescript/bin/tsc --noEmit -p tsconfig.json "$@"

verify *args:
    just typecheck
    just workspace-check
    just workspace-test
    just workspace-build
    just playground-e2e "$@"

[working-directory('packages/widget')]
widget-build *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/build.ts "$@"

[working-directory('packages/widget')]
widget-check *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

[working-directory('packages/widget')]
widget-typecheck *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/typescript/bin/tsc --noEmit "$@"

workspace-build *args:
    just design-system-build
    just server-runtime-build
    just api-build
    just sdk-build
    just cli-build
    just react-build
    just widget-build
    just account-build
    just playground-build
    just docs-compile "$@"

workspace-check *args:
    just lint
    just format-check "$@"

workspace-test *args:
    just sdk-build
    node node_modules/vitest/vitest.mjs run "$@"
    just server-runtime-test
    just cli-test

# Load the original root environment files before entering a package directory.
_root-env recipe *args:
    bun --env-file=.env.example --env-file=.env -e 'const child = Bun.spawn(["just", ...Bun.argv.slice(1)], { stdin: "inherit", stdout: "inherit", stderr: "inherit" }); process.exit(await child.exited);' -- "$@"

# Run the raw Vite server for browser tests.
[working-directory('apps/playground')]
playground-serve *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun ../../node_modules/vite/bin/vite.js "$@"

# Run Vite with HMR and file watching disabled for browser tests.
[working-directory('apps/playground')]
playground-serve-static port:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun -e 'import { createServer } from "vite"; const server = await createServer({ server: { host: "127.0.0.1", port: Number(Bun.argv[1]), strictPort: true, hmr: false, watch: null } }); await server.listen();' -- "$@"

account-program-wallet-harness *args:
    bun apps/account/e2e/program-wallet-harness.ts "$@"

playground-render-social-video *args:
    bun apps/playground/scripts/render-social-video.mjs "$@"

playground-grant-caller-config *args:
    bun programs/playground-grant-caller/scripts/local.ts config "$@"

# Keep Bun's parallel supervision and descendant cleanup for the development sites.
dev-sites *args:
    bun run --no-orphans --parallel --filter @vegakey/api-server --filter @vegakey/account-app --filter @vegakey/playground --filter @vegakey/docs dev "$@"

[working-directory('programs/vega')]
program-localnet-ledger *args:
    export PATH="$PWD/node_modules/.bin:$PATH"; bun scripts/localnet-ledger.ts "$@"

program-verify-receipt *args:
    bun ../verification/check-receipt.ts "$@"

# Container entry points use the flattened Surfpool runtime copied to /opt/vegakey.
surfpool-runtime *args:
    exec bun /opt/vegakey/runtime.ts "$@"

surfpool-health:
    bun -e 'const r = await fetch(`http://127.0.0.1:${process.env.PORT ?? 8080}/health`, { signal: AbortSignal.timeout(12000) }); process.exit(r.ok ? 0 : 1)'
