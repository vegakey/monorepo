# x402 payments with a Vegakey wallet

Run a complete HTTP payment flow using a Vegakey Wallet Standard wallet and the
[official x402 libraries](https://docs.x402.org/). A local server returns HTTP 402,
the wallet signs the buyer's payment, and the official verifier and facilitator
settle a signed SPL `TransferChecked` before the server returns HTTP 200.

The example uses x402 protocol v2, the `exact` SVM scheme, and Solana transaction
version 1. Its `createX402Fetch` adapter wraps `@x402/fetch`; it is example source,
not a published `@vegakey/sdk` export.

## Run locally

Prerequisites: Bun, Just, and Surfpool **1.7.0** available as `surfpool` on your
`PATH`. From the repository root:

```sh
bun install
just sdk-build
cd examples/x402-solana
bun install --frozen-lockfile
bun run demo
bun run test
bun run typecheck
```

Each demo run starts a fresh, isolated Surfpool instance in offline mode on
loopback ports and shuts it down afterward. No public Devnet RPC or funds are
used. The simulator uses the Devnet genesis identifier because the official SVM
library requires a recognized network identifier; `solana:devnet` here labels
this offline simulation.

The demo creates an ephemeral buyer, seller, facilitator fee payer, and a
six-decimal token mint. It bootstraps mint and associated token account state
with `surfnet_setAccount`. Payment settlement then executes a real signed SPL
transfer in the simulator; it is not a balance mutation used to imitate payment.

The demo asserts and prints:

| Check                           | Result                                                    |
| ------------------------------- | --------------------------------------------------------- |
| HTTP flow                       | `402` → one wallet signing request → `200`                |
| Buyer token balance, raw units  | `1000000` → `990000`                                      |
| Seller token balance, raw units | `0` → `10000`                                             |
| Replayed payment                | `402`, with no second settlement or seller balance change |

The facilitator pays transaction fees separately. The payment is 10,000 raw
units, or 0.01 of this six-decimal fixture token.

## Use the adapter in an app

Copy `src/client.ts` into your app and install its x402 and Solana dependencies,
or import it from this repository example. The following module lives at the
repository root and receives an existing connected `VegakeyWallet` and trusted
application configuration:

```ts
import type { VegakeyWallet } from "@vegakey/sdk/wallet";
import { createX402Fetch, type X402FetchOptions } from "./examples/x402-solana/src/client";

export async function loadPaidResource(
	wallet: VegakeyWallet,
	config: Omit<X402FetchOptions, "wallet" | "account">,
) {
	const account = wallet.accounts[0];
	if (!account) throw new Error("Connect a wallet first.");

	const fetchPaid = createX402Fetch({ ...config, wallet, account });
	const response = await fetchPaid(config.policy.resource);
	if (!response.ok) throw new Error(`Payment request failed: ${response.status}`);
	return response.json();
}
```

Supply these adapter options from your trusted deployment and payment approval:

| Option              | Meaning                                                            |
| ------------------- | ------------------------------------------------------------------ |
| `wallet`, `account` | Connected `VegakeyWallet` and its selected Wallet Standard account |
| `chain`, `network`  | Matching wallet chain and x402 Solana network identifier           |
| `rpcUrl`            | RPC endpoint for that deployment                                   |
| `policy.resource`   | Exact URL the app approves paying for                              |
| `policy.asset`      | Approved SPL token mint address                                    |
| `policy.payTo`      | Approved seller owner address                                      |
| `policy.feePayer`   | Approved, separate facilitator fee payer address                   |
| `policy.maxAmount`  | Positive `bigint` cap in raw token units, such as `10_000n`        |
| `fetch`             | Optional fetch implementation                                      |

The adapter pins the resource, asset, recipient, fee payer, network, and amount
cap before signing. It rejects redirects, unsupported quote terms and extensions,
and transactions with an unexpected version or signer set. Each call may make a
payment up to the cap; this is not a cumulative spending budget. Set the policy
from trusted app configuration and user approval, rather than copying the terms
of an untrusted HTTP 402 response. The chain/network check compares identifiers;
it does not attest the RPC genesis. Supply a trusted RPC endpoint.

Wallet Standard `solana:signTransaction` supports the partially signed version 1
transaction: the buyer signs first and the facilitator signs its fee-payer slot
at settlement. The Solana client's fully signed transaction method is unsuitable
for this flow because the facilitator signature is intentionally absent at the
buyer step. This adapter supports version 1 only; it does not fall back to a
legacy or version 0 transaction.

## Runtime boundaries

The demo uses mock account/passkey adapters and an ephemeral Ed25519 host signer
as test fixtures. The mocks do not verify a passkey or establish production wallet
authority. A production host must authenticate the account and provide a
host-owned signer that controls the selected account key, with its own payment
approval and authorization checks.

The adapter applies to provider Ed25519 accounts. The high-level native passkey
PDA client wraps CPI execution and submission; it has no sign-only x402 export.
This example does not demonstrate native program PDA spending or passkey CPI
integration. It demonstrates the Wallet Standard signing boundary and actual SPL
settlement on an offline simulator. Public-network deployment also requires your
own trusted RPC, token and recipient configuration, facilitator, and server
payment verification and replay handling.

See `src/demo.ts` for the HTTP server and official verifier/facilitator,
`src/localnet.ts` for simulator provisioning, and `src/client.ts` for the adapter.
The [source example](https://github.com/vegakey/monorepo/tree/main/examples/x402-solana)
and [x402 documentation](https://docs.x402.org/) describe the integration and
protocol respectively.
