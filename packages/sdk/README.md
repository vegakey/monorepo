# @vegakey/sdk

TypeScript APIs for Solana wallets, passkeys, scoped grants, and recoverable operations.

Choose an entrypoint for the authority and environment your application uses:

| Import                                    | Purpose                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `@vegakey/sdk/hosted`                     | Hosted sign-in, messages, approvals, and grants through your application's backend.                                            |
| `@vegakey/sdk/wallet-session`             | Browser-held native wallet grants, popup approval, and durable transaction recovery.                                           |
| `@vegakey/sdk/passkey-wallet/client`      | Direct on-chain wallet execution, grant management, and recovery.                                                              |
| `@vegakey/sdk/passkey-wallet`             | Portable instruction builders, account decoders, permission policies, and amount/time helpers. Addresses are raw 32-byte keys. |
| `@vegakey/sdk/passkey-wallet/keys`        | Software keys protected by passkey PRF output, including root and grant credentials.                                           |
| `@vegakey/sdk/passkey-wallet/sponsorship` | Kora fee-payer signing and application proxy transport. The authenticated helper is server-only.                               |
| `@vegakey/sdk/deployments`                | Explicit RPC, genesis hash, program address, and declared deployment capabilities.                                             |
| `@vegakey/sdk/accounts`                   | Provider-backed account and passkey adapter interfaces.                                                                        |
| `@vegakey/sdk/solana`                     | Solana transaction adapter for provider-backed accounts.                                                                       |
| `@vegakey/sdk/wallet`                     | Wallet Standard adapter for provider-backed accounts.                                                                          |
| `@vegakey/sdk/approvals`                  | Portable off-chain approval schemas, validation, and hashing.                                                                  |
| `@vegakey/sdk/server`                     | Trusted backend approval services, receipt verification, and approval bridge.                                                  |
| `@vegakey/sdk/agent/wallet`               | Node.js software-key and filesystem helpers for CLI agents.                                                                    |
| `@vegakey/sdk/testing`                    | Mock provider adapters for tests.                                                                                              |

The root `@vegakey/sdk` combines provider account APIs, hosted factories, native wallet sessions, and deployment helpers. Use the subpaths above to make your integration's authority explicit. Files below `src/` and compiled chunks below `dist/` are implementation details; import through the declared package entrypoints.

The approvals and server entrypoints share explicit protocol types, limits, codecs, approval hashing, and domain-specific validators. Generic byte/hash helpers and internal field assertions are implementation details and are not exported.

For hosted sign-in, configure your application's backend and account provider:

```ts
import { createVegakeyAccounts } from "@vegakey/sdk/hosted";

const accounts = createVegakeyAccounts({
	appId: "your-registered-app-id",
	accountOrigin: "https://accounts.example.com",
	backendUrl: "/api/accounts",
	presentation: "popup",
});

// Invoke directly from a user gesture so the browser can open the popup.
await accounts.signIn();
```

The backend URL must use your application's origin; the account provider must use HTTPS. The backend authenticates the session and authorizes requests.

For direct on-chain integrations, supply your deployment's RPC URL, genesis hash, and program address. Deployment capability declarations come from trusted application configuration and do not attest to the program running at that address. Prefer the client's `execute`, `createGrant`, `getGrant`, `listGrants`, and `revokeGrant` methods; lower-level signer and permission methods remain available for specialized integrations and compatibility.

Passkey PRF protects independently generated software keys at rest. A software signature does not establish authenticator user presence or user verification. Persist credential records before enrollment and provide durable recovery storage; Node hosts must inject recovery storage and locking. Winternitz signing also requires durable, exclusive burn reservations.

## Install or build

For a published release, add the package in your app:

```sh
bun install @vegakey/sdk
```

Registry publication is pending for the current `0.0.0` workspace package. Use
the source workflow below for this checkout; see [installation](../../apps/docs/content/accounts/installation.mdx#typescript)
for the complete package and example setup.

From a repository checkout, run `bun install` at the root, then `just sdk-check` and `just sdk-build`. Run SDK tests with `node node_modules/vitest/vitest.mjs run packages/sdk/test`; build first for the tests that exercise published entrypoints. Maintainers should pack with `bun pm pack` so workspace dependency versions are resolved in the published manifest.

Licensed under MIT; see [LICENSE](./LICENSE).
