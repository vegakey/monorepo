# Vegakey

Vegakey provides passkey-controlled Solana wallets with explicit delegation and
recoverable operations.

Devnet program: [`54rAjxvhWJXsNns9a8dbapVLmsHppxbe9MmYSuZSE7E8`](https://explorer.solana.com/address/54rAjxvhWJXsNns9a8dbapVLmsHppxbe9MmYSuZSE7E8?cluster=devnet).
See [program deployments](#program-deployments) for deployment status and scope.

This repository contains the wallet program, TypeScript and Swift SDKs, account
UI, API, CLI, documentation, and deployment tooling. The normal development stack
runs against a persistent local Surfpool ledger. SDK packages are currently
workspace artifacts. See [Choose your SDK](apps/docs/content/accounts/sdk-platforms.mdx)
for integration options.

- [Repository map](#repository-map)
- [Local setup](#local-setup)
- [Environment and secrets](#environment-and-secrets)
- [Command reference](#command-reference)
- [Other workflows](#other-workflows)
- [Troubleshooting and local state](#troubleshooting-and-local-state)
- [Formal verification](#formal-verification)
- [Program deployments](#program-deployments)

## Developer entry points

| Task                            | Start here                                                                                                      | Agent skill                                                              |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Use the TypeScript SDK          | [TypeScript guide](apps/docs/content/accounts/typescript-sdk.mdx)                                               | [vegakey-typescript-sdk](.agents/skills/vegakey-typescript-sdk/SKILL.md) |
| Integrate the iOS SDK           | [iOS SDK](ios/README.md)                                                                                        | [vegakey-ios-sdk](.agents/skills/vegakey-ios-sdk/SKILL.md)               |
| Connect an agent over MCP       | [MCP setup](apps/docs/content/accounts/agent-mcp.mdx)                                                           | [vegakey-mcp](.agents/skills/vegakey-mcp/SKILL.md)                       |
| Use the program IDL and clients | [Program clients](apps/docs/content/accounts/program-clients.mdx), [IDL](programs/vega/idl/passkey_wallet.json) | [vegakey-program-idl](.agents/skills/vegakey-program-idl/SKILL.md)       |

See [agent skill setup](skills/README.md) for installation and
[developer tooling status](docs/developer-tooling-status.md) for remaining gaps.

## Repository map

| Location                                                             | What lives here                                                                                                                                                  |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [apps/account](apps/account)                                         | Account portal, sign-in, passkeys, wallet management, and grant approval UI.                                                                                     |
| [apps/playground](apps/playground)                                   | Interactive wallet and grant workbench; local RPC/sponsorship proxies and browser tests.                                                                         |
| [apps/docs](apps/docs)                                               | Documentation site. Pages are in `content/accounts/`; top navigation is in `docs.json`; maintained code examples are in `examples/`.                             |
| [servers/api](servers/api)                                           | Thin Bun entry point for the account API.                                                                                                                        |
| [packages/server-runtime](packages/server-runtime)                   | API implementation, authentication, PostgreSQL schema/migration scripts, and account wallet transport.                                                           |
| [servers/crank](servers/crank)                                       | Temporal worker and schedules that close expired grants. Runs separately from `just dev`.                                                                        |
| [packages/sdk](packages/sdk/README.md)                               | TypeScript wallet-session, program, provider, hosted identity, signing, and recovery APIs.                                                                       |
| [packages/react](packages/react/README.md)                           | React state bindings, hooks, and primitives.                                                                                                                     |
| [packages/widget](packages/widget/README.md)                         | Account UI components, approval surfaces, and vanilla mounts.                                                                                                    |
| [packages/design-system](packages/design-system/README.md)           | Shared web components, styles, tokens, icons, and fonts.                                                                                                         |
| [packages/runtime-config](packages/runtime-config)                   | Shared environment parsing and service lifecycle helpers.                                                                                                        |
| [ios](ios/README.md)                                                 | Swift package, native account UI, signing/storage adapters, tests, and Rust crypto bridge in `native/`.                                                          |
| [crates/cli](crates/cli)                                             | Rust `vega` binary and local stdio MCP server.                                                                                                                   |
| [programs/vega](programs/vega)                                       | Solana program in `src/`, Rust tests in `tests/`, localnet/generation scripts in `scripts/`, IDL in `idl/`, and generated Rust/TypeScript clients in `clients/`. |
| [programs/playground-grant-caller](programs/playground-grant-caller) | Companion program for exercising grants through CPI.                                                                                                             |
| [../verification](https://github.com/vegakey/verification/blob/main/README.md)   | Vega helper contracts, current lemma index, and verification runners.                                                                                            |
| [examples](examples)                                                 | Vanilla, React, and Next.js wallet-session starters, with shared integration code in `shared/`.                                                                  |
| [examples/ios-app](examples/ios-app/README.md)                       | Vega native iOS example using the local VegaKey SDK for passkey authentication, wallet setup, and SOL payments.                                                  |
| [infra/development](infra/development/README.md)                     | Alchemy/Railway hosted development stack, Dockerfiles, Surfpool runtime, and deployment checks.                                                                  |
| [scripts](scripts)                                                   | Local development supervisor, process cleanup, static servers/proxies, and package checks.                                                                       |
| [docs](docs)                                                         | Internal design, review, and tooling notes.                                                                                                                      |
| [skills](skills/README.md), [.agents/skills](.agents/skills)         | Agent skill installation and checked-in skill instructions.                                                                                                      |

## Local setup

Run commands from the repository root unless a step says otherwise.

### Prerequisites

| Tool                                                        | Needed for                                                                                            |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Bun `1.3.14`                                                | Workspace dependencies and scripts; pinned in [package.json](package.json).                           |
| Just                                                        | All repository recipes in [justfile](justfile).                                                       |
| Node.js 24                                                  | Node-based tests, Docs runtime, and the Temporal worker; hosted Node services use this major version. |
| Rust/Cargo                                                  | CLI and program builds. Install through rustup for native SDK cross-compilation.                      |
| Solana CLI, including `cargo-build-sbf` and `solana-keygen` | Building/deploying the local SBF program and creating local payer keys.                               |
| Surfpool `1.7.0`                                            | Persistent local Solana network; the sponsorship launcher requires this version.                      |
| Docker with Compose                                         | Local PostgreSQL, Kora sponsorship, and optional Temporal. Keep Docker running.                       |
| OpenSSL                                                     | Generate the account authentication secret.                                                           |

iOS SDK work additionally requires macOS with Xcode 16+ / Swift 6; supported
targets are iOS 18+ and macOS 15+. Proof runners use their own pinned toolchains;
follow the linked verification READMEs.

Sponsorship uses the pinned Kora `3.0.0` Docker image when `kora` is absent from
`PATH`. If you have a native `kora` executable installed, it must be version
`3.0.0`; the launcher rejects other versions.

### First run

```sh
just install
cp .env.example .env
openssl rand -hex 32
```

Paste the generated value into `BETTER_AUTH_SECRET` in `.env`. Keep it stable
across restarts. The other defaults in [.env.example](.env.example) are suitable
for the local stack; no external email or cloud credentials are required.

```sh
just db-up
just db-migrate
just auth-bootstrap-browser
just design-system-build
just dev
```

`db-migrate` applies the account/auth schema. `auth-bootstrap-browser` registers
the fixed browser OAuth client for the configured Account and Playground origins.
The design-system build prepares the shared UI artifacts.

`just dev` builds the wallet program, starts or reuses Localnet, verifies the
deployed program against the current artifact, starts local sponsorship, and then
launches the API, Account, Playground, and Docs. Startup also checks the local
sample USDC mint. PostgreSQL and the cleanup worker have separate lifecycles.

### Open the apps

| Service                   | Default address                                                            |
| ------------------------- | -------------------------------------------------------------------------- |
| Account                   | `https://account.vegakey.localhost`                                        |
| Playground                | `https://playground.vegakey.localhost`                                     |
| Docs                      | `https://docs.vegakey.localhost`                                           |
| Account API               | `http://127.0.0.1:8788` (`/health/ready` checks database/schema readiness) |
| Solana RPC                | `http://127.0.0.1:8899`                                                    |
| Local sponsorship gateway | `http://127.0.0.1:8082`                                                    |
| PostgreSQL                | `127.0.0.1:55432`, database/user `vegakey`                                 |

Use the URLs printed by Portless, particularly in linked worktrees. Its first
run may request local certificate trust and elevated access for HTTPS. Keep the
configured Account/Playground origins and passkey RP ID aligned with those URLs;
passkey credentials are bound to their RP.

For email verification without Resend, request a code through the UI, then read
the local API's in-memory outbox:

```sh
curl --get http://127.0.0.1:8788/api/v1/account/dev/otp \
  --data-urlencode 'email=you@example.com'
```

This endpoint is available only in local development. `VEGAKEY_API_DEBUG` can
remain `false`. After the first setup, the usual restart is `just db-up` followed
by `just dev`; rerun migrations after schema changes.

For docs-only work, run `just install`, `just design-system-build`, and
`just docs-dev`. That workflow needs no database, authentication secret, or local
Solana network.

## Environment and secrets

The root [.env.example](.env.example) documents the local defaults. Copy it to
the git-ignored `.env`. The API development command loads both files; root
migration/bootstrap and deployment wrappers also load them before entering a
package directory. The standalone Crank and example apps use their own
configuration, described below.

| Setting                                                                     | When required / where it comes from                                                                                                                                                      |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                                                        | Required for the API and auth scripts. Generate with `openssl rand -hex 32`; use a persistent random secret of at least 32 bytes. Server-only.                                           |
| `DATABASE_URL`                                                              | Required for the API and migrations. The example points to Compose PostgreSQL. If changing `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, or `POSTGRES_PORT`, update this URL too. |
| `DATABASE_SSL`                                                              | `disable` for local Compose. Configure for the target database when using a remote instance.                                                                                             |
| `VEGAKEY_API_ORIGIN`, `VEGAKEY_ACCOUNT_ORIGIN`, `VEGAKEY_PLAYGROUND_ORIGIN` | API address and trusted browser origins. Defaults match the local services above.                                                                                                        |
| `VEGAKEY_ACCOUNT_PASSKEY_RP_ID`                                             | Shared passkey RP; defaults to `vegakey.localhost`. Keep it compatible with both browser origins.                                                                                        |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL`                                       | Optional for loopback development, required for public email delivery. Obtain a Resend API key and use a sender on a verified domain.                                                    |
| `TOKENS_XYZ_API_KEY`                                                        | Optional server-only key for the retained token-directory endpoint. Sample Playground grants do not need it.                                                                             |
| `VEGAKEY_SPONSORSHIP_ENABLED`                                               | `just dev` enables sponsorship by default; set `false` to opt out. Standalone sites need an explicitly running sponsor and `true` to use its proxy.                                      |
| `VEGAKEY_PLAYGROUND_NETWORK`                                                | Optional `localnet`, `devnet`, `testnet`, or `mainnet` workbench selection. Development defaults to Localnet; static builds default to Mainnet. This does not deploy a program.          |
| `VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION`                                 | The launcher sets `3` after verifying the local deployment. Enable it on standalone services only for a compatible program.                                                              |

The localnet scripts generate and retain local signing material under
`programs/vega/.surfpool/`; the program deployment keypair lives under
`programs/vega/target/deploy/`. The local account wallet backend uses
`programs/vega/.surfpool/payer.json` by default. The full launcher supplies the
verified program address, RPC URL, and genesis hash to its child API; these are
deployment bindings, not secrets to invent manually. Custom backend funding
requires a payer path, a payer seed, or authenticated sponsor configuration;
see [wallet runtime configuration](packages/server-runtime/src/api/auth/account-wallet-runtime.ts).

Localnet and Devnet share the configured program address, permission format and
sponsor URL/key (or explicit payer). Devnet defaults to the public Devnet RPC;
its genesis and signing domain remain bound to that chain. Network-prefixed
settings override shared settings when needed. Sponsorship requests explicitly
select their network; the hosted sponsor requires server authentication for
Devnet. Fund the same sponsor wallet on Devnet before using it there.

Keep `.env` files, payer keys, and `.alchemy/` state private. Never expose service
API keys or payer seeds through `VITE_*` variables or browser runtime config.
For project MCP configuration, copy [.omp/mcp.example.json](.omp/mcp.example.json)
to the ignored `.omp/mcp.json` and set the endpoint privately.

## Command reference

[justfile](justfile) is the source of truth. `just` or `just --list` shows every
recipe; `just --show <recipe>` shows its implementation. Root `bun run` scripts
are compatibility wrappers, for example `bun run dev` → `just dev` and
`bun run docs:check` → `just docs-check`. Most recipes forward arguments:

```sh
just account-e2e --headed
just docs-dev --host 127.0.0.1
```

### Daily development

| Command                                                                    | Purpose                                                                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `just install`                                                             | Install workspace dependencies with the frozen lockfile.                                                           |
| `just dev`                                                                 | Run the verified local wallet stack and all sites.                                                                 |
| `just api-dev`, `just account-dev`, `just playground-dev`, `just docs-dev` | Run one service/site; start its dependencies separately.                                                           |
| `just dev-sites`                                                           | Run API and all sites together, without localnet/sponsor orchestration.                                            |
| `just db-up`, `just db-migrate`, `just auth-bootstrap-browser`             | Start PostgreSQL, apply schema, and register the browser OAuth client.                                             |
| `just db-down`                                                             | Stop/remove the root Compose containers; retain the database volume.                                               |
| `just killall --dry-run`                                                   | Preview cleanup of development listeners/process trees and matching Docker containers. `just killall` performs it. |

### Workspace, SDK, and docs

| Command                                                             | Purpose                                                                                                                     |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `just workspace-build`                                              | Build shared packages, CLI, API, Account, Playground, and Docs.                                                             |
| `just typecheck`                                                    | Check the root TypeScript project.                                                                                          |
| `just workspace-check`                                              | Run repository lint and formatting checks.                                                                                  |
| `just workspace-test`                                               | Build the SDK, run Vitest, API tests, and Rust CLI tests.                                                                   |
| `just lint`, `just format-check`                                    | Run either workspace check separately. `just format` rewrites formatting across the repository.                             |
| `just sdk-check`, `just sdk-build`, `just sdk-check-packages`       | Check SDK types, build artifacts, and validate package packaging.                                                           |
| `just react-build`, `just widget-build`, `just design-system-build` | Build individual web packages.                                                                                              |
| `just server-runtime-test`                                          | Run account API/runtime tests.                                                                                              |
| `just cli-build`, `just cli-test`                                   | Build `crates/cli/dist/vega` or test the Rust CLI.                                                                          |
| `just docs-build`, `just docs-preview`                              | Build the docs with shared styles, then serve that build.                                                                   |
| `just docs-check`                                                   | Build the design system, check docs types/examples, build the site, and validate rendered routes, links, and anchors.       |
| `just verify`                                                       | Run TypeScript, lint/format, workspace tests/build, and Playground browser tests. Requires their service/tool dependencies. |

For focused SDK tests, build once with `just sdk-build`, then run
`node node_modules/vitest/vitest.mjs run packages/sdk/test`.
See [CONTRIBUTING.md](CONTRIBUTING.md) for check selection and generated-code conventions.

The Account app builds the host CLI lazily on the first installer/download
request; the first request can take longer while Cargo compiles. Static Account
builds prepare those download artifacts eagerly.

### Program and generated clients

**The short recipes `just build`, `just check`, and `just test` target the Solana
program and generated clients.** Use the `workspace-*` recipes above for the
broader repository.

| Command                                                      | Purpose                                                                                                              |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `just build`                                                 | Regenerate IDL/clients and compile the SBF wallet program.                                                           |
| `just check`                                                 | Check generated artifacts, scripts, clients, Rust Clippy, and Rust formatting.                                       |
| `just test`                                                  | Build and run program and client compatibility tests.                                                                |
| `just program-build`                                         | Build only the wallet SBF artifact.                                                                                  |
| `just program-test`                                          | Build the program and test-token fixtures, then run Rust program tests; fixture generation also needs Python 3.      |
| `just program-generate-idl`, `just program-generate-clients` | Generate wire-format IDL, then TypeScript/Rust clients. Change the generator/source definitions before regenerating. |
| `just program-generate-check`, `just program-clients-check`  | Check deterministic generation and compile generated clients.                                                        |
| `just program-localnet --no-tui`                             | Build/start persistent Surfpool separately.                                                                          |
| `just program-deploy`                                        | Deploy the wallet artifact to the local Surfpool ledger.                                                             |
| `just program-sponsorship`                                   | Run local sponsorship against an already running Localnet.                                                           |
| `just program-test-surfpool`                                 | Run compatibility checks against Surfpool.                                                                           |
| `just program-verify`                                        | Delegate to the sibling verification repository; follow its toolchain/setup instructions.                                         |

### Browser tests

Install the Playwright browser used by the suites before the first run:

```sh
bun node_modules/@playwright/test/cli.js install chromium webkit
```

Use `just account-e2e` for Account, `just playground-e2e` for account flows,
`just playground-e2e-localnet` for Localnet, `just playground-e2e-program-grants`
for program grants, and `just playground-e2e-sponsorship` for sponsored flows.
These suites have distinct server/ledger requirements; inspect the matching
`playwright*.config.ts` and [testing guide](apps/docs/content/accounts/testing.mdx).

## Other workflows

### Native iOS SDK

See [installation](apps/docs/content/accounts/installation.mdx) for iOS package
integration, CLI binary installation and TypeScript package commands, alongside
source builds. Add the iOS directory as a local Swift package in Xcode, selecting
`Vegakey` and optionally `VegakeyUI`; the package requires the native XCFramework.
A package directory that already contains it needs no Rust build.

Build the ignored native XCFramework before resolving the local Swift package:

```sh
bash ios/scripts/build-native.sh all
swift test --package-path ios -Xswiftc -strict-concurrency=complete -Xswiftc -warnings-as-errors
```

Use [ios/README.md](ios/README.md) for crypto resource generation, interoperability
checks, Xcode integration, Associated Domains, and signed-device passkey tests.

The [Vega example app](examples/ios-app/README.md) lives in `examples/ios-app/` and uses
the local Swift SDK. It requires Xcode 16+ and iOS 18+. From the repository root:

```sh
cd examples/ios-app
just native # Build the SDK XCFramework if missing
just open   # Open Vega.xcodeproj; target and scheme: Vega
```

Run `just build` in that directory for a simulator build. Follow the example's
README for API configuration, signing, Associated Domains, and the Localnet demo.

### Standalone examples

The web starters in [examples](examples) have their own `package.json` and `.env.example`;
they are outside the root workspace list. Install dependencies in the selected
starter, copy its environment template, and fill in the exact account origin,
wallet deployment, and sponsorship configuration. `SPONSOR_KEY` belongs only on
the example's server. These starters need separately configured authenticated
sponsorship; the root `.env` and development launcher do not populate their
sponsor credentials. The shared proxy enforces its own sponsorship policy.

For example, prepare the React starter from the root:

```sh
just sdk-build
just react-build
just design-system-build
cd examples/react-wallet-session
bun install
cp .env.example .env
just example-react-wallet-session-setup-workspace
```

Fill in that starter's `.env`, then run `just example-react-wallet-session-dev`.
The vanilla and Next.js starters have equivalent `example-vanilla-wallet-session-*`
and `example-next-wallet-session-*` recipes; each provides `dev`, `build`,
`typecheck`, and `setup-workspace`. See
the [wallet connection guide](apps/docs/content/accounts/typescript-sdk.mdx)
for the grant lifecycle these examples exercise.

The [x402 Solana example](examples/x402-solana/README.md) uses the SDK's Wallet
Standard signer to pay for an HTTP resource. Run its offline Localnet demo to
exercise the 402 challenge, partial signing, facilitator settlement and token
balance checks. See the [x402 payment guide](apps/docs/content/accounts/x402-payments.mdx)
for application integration.

### Grant cleanup worker

This is optional for UI/SDK development and is not started by `just dev`.
Copy [servers/crank/environment.example](servers/crank/environment.example) to
`servers/crank/.env` and fill in the following, or export them into the process:

- `VEGAKEY_CRANK_RPC_URL`, `VEGAKEY_CRANK_PROGRAM_ADDRESS`, and
  `VEGAKEY_CRANK_GENESIS_HASH` for the deployment to scan.
- Exactly one of `VEGAKEY_CRANK_PAYER_FILE` (path to a Solana keypair JSON) or
  `VEGAKEY_CRANK_PAYER_SEED` (persistent secret). Fund that payer on the target ledger.
- Optional `TEMPORAL_ADDRESS` / `TEMPORAL_NAMESPACE`; defaults are
  `localhost:7233` / `default`.

Run `just crank-temporal`, then `just crank-worker` in one terminal and
`just crank-schedule` in another to register/update the schedule. Defaults are a
60-second interval and at most 100 expired policies per pass. `just crank-once`
requests one pass through Temporal; `just crank-pause` pauses the schedule.
`just crank-check` runs worker types/unit tests, and `just crank-test-temporal`
runs Temporal integration tests. Read [worker configuration](servers/crank/src/config.ts)
and the [hosted stack notes](infra/development/README.md) for deployment details.

### Hosted development deployment

Use [infra/development/environment.example](infra/development/environment.example)
as the settings checklist. Supply values through a secret manager or a private
file outside the checkout, exported into the deployment process:

- `RAILWAY_API_TOKEN` for the existing project's development environment;
  `RAILWAY_WORKSPACE_ID` optionally pins the workspace.
- `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ZONE_ID` for domain provisioning.
- Persistent `BETTER_AUTH_SECRET`, `RESEND_API_KEY`, and `RESEND_FROM_EMAIL`
  using a verified sender.
- Private hosting domain/region, service-name prefix, and the existing program
  address, genesis hash, and ledger directory listed in the settings checklist. These have no defaults;
  retain their values when updating an existing deployment.

Run `just deploy-dev-check` for preflight/type checks, `just deploy-dev-plan` to
prepare/verify the pinned program and review the plan, then `just deploy-dev`
to apply it. These commands target the hosted development environment, not a
public Solana cluster. Alchemy provisions database credentials and persistent
account/crank payer secrets; preserve `.alchemy/` state and service volumes.
See [infra/development/README.md](infra/development/README.md) before deploying.

## Troubleshooting and local state

| Symptom                                               | Check                                                                                                                                                                                                       |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API rejects startup or reports schema/database errors | Set `BETTER_AUTH_SECRET`, start Docker and `just db-up`, verify `DATABASE_URL`, then run `just db-migrate`.                                                                                                 |
| Browser OAuth client missing or origins mismatch      | Run `just auth-bootstrap-browser` after configuring origins. Existing mismatched registrations require review; the script deliberately refuses to overwrite them.                                           |
| Verification email never arrives locally              | Read the loopback OTP endpoint above; the default uses an in-memory outbox.                                                                                                                                 |
| Passkey or cookie flow fails                          | Use the printed HTTPS site URLs, trust the local certificate, and check the browser origins/RP ID in `.env`.                                                                                                |
| Launcher refuses a ledger/program mismatch            | Check the retained ledger identity and current program artifact; an unrelated validator on port 8899 cannot be reused.                                                                                      |
| Localnet is stale after a program change              | Stop/restart Localnet with the current build, or explicitly deploy with `just program-deploy`; the launcher refuses stale on-chain bytes.                                                                   |
| Program PDA demo is unavailable on a fresh ledger     | The companion grant-caller uses pinned deployment values. See [its client configuration](programs/playground-grant-caller/client.ts) and `just playground-grant-caller-deploy` for the matching deployment. |
| Styles/package artifacts are missing                  | Run `just design-system-build`; run `just sdk-build` for tests/consumers that import built SDK entrypoints.                                                                                                 |
| Ports remain occupied after interruption              | Inspect `just killall --dry-run` before running `just killall`; cleanup includes known service ports and matching Docker containers.                                                                        |

Ctrl-C stops the services owned by the development launcher. Services it reused
remain running. `just db-down` retains the PostgreSQL volume; the local ledger,
identity, and payer files persist under `programs/vega/.surfpool/`. Treat removing
these as a reset: existing browser grants and saved transactions refer to the
previous deployment. Do not delete retained state to retry an uncertain operation.

## Formal verification

Proofs, specifications, runners and local evidence live in the separate sibling
[verification repository](https://github.com/vegakey/verification/blob/main/README.md). Its requests capture the
actual Rust in this monorepo. The monorepo's `just program-verify` and
`just program-verify-receipt RECEIPT_PATH` commands delegate to that repository;
local receipts live at `../verification/target/<target>/receipt.json`. The
extraction retained historical evidence and changed request paths; it did not
rerun proofs.

The retained proofs cover individual Vega helpers, not a complete wallet or
grant execution path. Four targets have successful verification receipts for nine Rust helper roots:
transfer/grant scalar checks, budget-counter mutation, private byte-range
equality and authorization byte helpers. The revised root-nonce and policy-check
candidates still need fresh capture and kernel replay; their old receipts do not
verify the current source. The six public grant-policy roots remain incomplete.

See the [current lemma index](https://github.com/vegakey/verification/blob/main/LEMMAS.md) for theorem
names and exact scope, the [verification status](https://github.com/vegakey/verification/blob/main/STATUS.md)
for evidence and pending checks, and [coverage docs](apps/docs/content/accounts/formal-verification.mdx)
for the remaining application properties.

Verification assumes correct SVM execution, account isolation, PDA signing rules
and conditional transaction rollback. Vega must still prove its authorization,
account binding, exact CPI construction and state changes. The first complete
path planned is native-authority execution of one direct SOL transfer; see the
[strategy](https://github.com/vegakey/verification/blob/main/STRATEGY.md). No deployed-program or complete
grant-executor theorem is claimed.

## Program deployments

The wallet program was deployed and its on-chain bytecode verified on Solana
Devnet on 2026-12-31. Devnet and the retained local Surfpool deployment use the
same program ID; each network has separate account state.

| Network        | Deployment status         | Program ID                                                                                                                                        |
| -------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local Surfpool | Retained local deployment | `54rAjxvhWJXsNns9a8dbapVLmsHppxbe9MmYSuZSE7E8`                                                                                                    |
| Devnet         | Deployed and verified     | [`54rAjxvhWJXsNns9a8dbapVLmsHppxbe9MmYSuZSE7E8`](https://explorer.solana.com/address/54rAjxvhWJXsNns9a8dbapVLmsHppxbe9MmYSuZSE7E8?cluster=devnet) |
| Mainnet-beta   | Not deployed              | —                                                                                                                                                 |

Use [the Devnet deployment workflow](programs/vega/DEVNET.md) to plan a
public Devnet program deployment with an explicit funded payer:
`just program-deploy-devnet --payer /absolute/path/to/devnet-payer.json`. The
default prepares a plan; execution is explicit. Localnet and Devnet share the
existing key at `programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json`.
If it is missing, run `just program-build` or restore the existing key. Planning
retains a private copy at `.vegakey/devnet/shared-program-keypair.json`, checks
that its program ID agrees with the source, and uses that copy for deployment.
Devnet builds, Cargo output, buffers and receipts remain isolated. Preserve the
legacy `.vegakey/devnet/program-keypair.json` and old recovery files, especially
pending or uncertain receipts; regenerate plans that used the separate Devnet ID.
This deploys the program only; the account-wallet backend currently accepts local
deployments and requires separate changes before its hosted web/iOS flows can use
Devnet.

The retained local ID comes from
`programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json`. A fresh checkout
can generate a different ID; use the ID printed by local startup and its verified
genesis hash. Selecting another Playground network does not provision its wallet
program or sponsor. The account API currently provisions wallets on local deployments.

See [verification coverage](apps/docs/content/accounts/formal-verification.mdx)
for the exact proof boundaries, and the
[SDK comparison](apps/docs/content/accounts/sdk-platforms.mdx) for supported
workflows and platform differences.

Licensed under the [MIT License](LICENSE). Third-party components retain their
respective licenses and notices.
