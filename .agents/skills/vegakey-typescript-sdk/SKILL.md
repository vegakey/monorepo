---
name: vegakey-typescript-sdk
description: Integrate or debug Vegakey TypeScript SDK browser wallet sessions, hosted identity, provider accounts, React bindings, widgets, portable wallet builders, and RPC execution. Use when choosing SDK imports, implementing wallet approval and activation, diagnosing browser/server boundaries, or handling transaction recovery.
---

# Vegakey TypeScript SDK

This skill requires a matching Vegakey repository checkout. If installed outside that checkout, locate the checkout first (use the workspace context or ask for its path), verify its SDK/program version matches the integration, and run all source inspection and verification commands from its root. Relative Markdown source links assume this skill lives at `.agents/skills/vegakey-typescript-sdk/`; when installed elsewhere, resolve those links against that location in the checkout. This skill is not a standalone published SDK installer.

Choose the authority and runtime before writing code. Read the [TypeScript guide](../../../apps/docs/content/accounts/typescript-sdk.mdx), [platform comparison](../../../apps/docs/content/accounts/sdk-platforms.mdx), and the current [SDK export map](../../../packages/sdk/package.json). Treat checked-out implementations and manifests as the API contract. Packages are workspace artifacts at `0.0.0`; npm publication is pending. Use compatible supplied artifacts or the workspace, without inventing published versions or public deployments.

## Route the task

| Need                                                     | Entry point and source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Browser popup-approved program delegate                  | `@vegakey/sdk/wallet-session`: [exports](../../../packages/sdk/src/native-wallet-session.ts), [implementation](../../../packages/sdk/src/wallet-session.ts), [lifecycle](../../../apps/docs/content/accounts/typescript-sdk.mdx)                                                                                                                                                                                                                                                                                             |
| React wallet state/actions                               | `@vegakey/react/wallet-session`: [provider and hooks](../../../packages/react/src/wallet-session.ts). `VegakeyWalletSessionProvider`, `useWalletSession`, `useAuthorize`, `useActivate`, `useTransfer`, `useWalletOperation`.                                                                                                                                                                                                                                                                                                        |
| Address-bearing account from a trusted provider          | `@vegakey/sdk/accounts`: [provider reference](../../../apps/docs/content/accounts/sdk-reference.mdx), [source](../../../packages/sdk/src/accounts.ts). `createVegakeyAccountClient` requires `provider` and `passkeys`; the SDK does not provision its provider or wallet.                                                                                                                                                                                                                                                           |
| Hosted identity, message receipts, backend authorization | `@vegakey/sdk/hosted`: [source](../../../packages/sdk/src/hosted.ts), [reference](../../../apps/docs/content/accounts/hosted-reference.mdx). `createVegakeyAccounts` and `createVegakeyHostedSession` are separate from provider accounts and wallet grants.                                                                                                                                                                                                                                                                         |
| Web account UI                                           | [React exports](../../../packages/react/src/index.ts), [widget exports](../../../packages/widget/src/index.ts), [React reference](../../../apps/docs/content/accounts/react-reference.mdx). Match hosted/provider/wallet-session providers to the client. Widgets expose `VegakeyAccountButton` and `VegakeyAccountSurface`; `@vegakey/widget/vanilla` exposes mounts with `update`/`destroy`. Import `@vegakey/widget/styles.css` as required by the integration. Check [widget export map](../../../packages/widget/package.json). |
| Portable policies, proofs, codecs, instructions          | `@vegakey/sdk/passkey-wallet`: [source](../../../packages/sdk/src/passkey-wallet.ts). Use the [program IDL skill](../vegakey-program-idl/SKILL.md) for raw generated wire clients.                                                                                                                                                                                                                                                                                                                                                   |
| RPC execution, simulation, submission, recovery          | `@vegakey/sdk/passkey-wallet/client`: async `createPasskeyWalletClient`; [source](../../../packages/sdk/src/passkey-wallet-client.ts), [reference](../../../apps/docs/content/accounts/onchain-reference.mdx).                                                                                                                                                                                                                                                                                                                       |
| PRF-protected software keys                              | `@vegakey/sdk/passkey-wallet/keys`: [source](../../../packages/sdk/src/passkey-wallet-keys.ts), [storage contract](../../../apps/docs/content/accounts/passkey-grant-keys.mdx).                                                                                                                                                                                                                                                                                                                                                      |
| Apple native signing/UI                                  | Route to the [iOS SDK source](../../../ios) and [iOS guide](../../../apps/docs/content/accounts/ios-sdk.mdx); TypeScript's “native wallet” means a browser program-wallet flow.                                                                                                                                                                                                                                                                                                                                                      |
| Agent CLI/MCP                                            | Route to [MCP guide](../../../apps/docs/content/accounts/agent-mcp.mdx) and [CLI source](../../../crates/cli); do not substitute a hosted identity token for an imported native grant.                                                                                                                                                                                                                                                                                                                                               |

## Minimal browser connection

Create one client per stable browser account/grant scope after mount. Configuration comes from a trusted compatible deployment. `accountOrigin` is the portal URL; `origin` is the allowed approval origin in the immutable wallet proof policy, usually the portal, not automatically the application's origin. Keep sponsor credentials on the backend.

```ts
import {
	createVegakeyWalletSessionClient,
	type NativeWalletSessionOptions,
} from "@vegakey/sdk/wallet-session";

export function connectButton(
	button: HTMLButtonElement,
	options: NativeWalletSessionOptions,
	approved: () => void,
	failed: (error: unknown) => void,
) {
	const wallet = createVegakeyWalletSessionClient(options);
	const click = () => {
		try {
			void wallet.authorize().then(approved, failed);
		} catch (error) {
			failed(error);
		}
	};
	button.addEventListener("click", click);
	return { wallet, detach: () => button.removeEventListener("click", click) };
}
```

Supply explicit `rpcUrl`, `genesisHash`, `programAddress`, origins, a stable scope and fee-payer/sponsor configuration. Call `authorize` directly in the gesture so the popup opens synchronously. An omitted policy asks the person to choose permissions. Approval retains a validated public grant and leaves the delegate pending: explicitly activate with a durable `operationId` before execution. Follow the [session lifecycle](../../../apps/docs/content/accounts/session-lifecycle.mdx); retain each business operation ID and reconcile an uncertain submission before another mutation. Use the [vanilla starter](../../../examples/vanilla-wallet-session), [React starter](../../../examples/react-wallet-session), or [Next starter](../../../examples/next-wallet-session) for complete configuration, activation and recovery.

## Authority, signing and storage traps

- Account cookies, hosted scope strings, identity tokens, message receipts, provider grant metadata and rendered approval UI do not authorize program-wallet spending. Only the enrolled authority and canonical program policy establish that authority.
- The standard browser delegate is a separate non-extractable WebCrypto P-256 key retained in IndexedDB. It is not the owner's platform passkey. Root approval and explicit activation precede delegate execution.
- WebAuthn assertions use authenticator-held keys. PRF helpers instead encrypt independent random software keys and unlock them for signing. PRF output is encryption material, not a wallet seed. Hosts must durably retain encrypted records, salts and bindings; passkey sync does not back them up. Unlocked software secrets enter JavaScript memory.
- PRF delegate helpers support ML-DSA-44, Falcon-512, ES256 and Winternitz; PRF root helpers support ML-DSA-44 and Falcon-512. Winternitz is delegate-only and requires durable exclusive rotation storage and finalized chain reconciliation. A PQ delegate does not replace a conventional root.
- Popup approval, WebAuthn, IndexedDB, Web Locks and React/widget UI need their browser runtime; mount browser clients after SSR hydration. Portable/server imports do not make these Node APIs. The RPC client defaults recovery lazily to strict IndexedDB plus Web Locks without a memory fallback; Node hosts must inject durable recovery storage and locking when using that recovery path.
- Prefer documented package subpaths over internal `src` imports in consumer code. Check [React manifest](../../../packages/react/package.json) for subpaths/peers. The caller owns wallet-session client lifetime; provider unmount does not close/disconnect it, and restore-on-mount is read-only.
- RPC client inputs include explicit `rpcUrl`, `genesisHash`, `programAddress`, `domain`, proof/signing callbacks and fee payer or sponsor. Inline proofs require a compatible high-bit-instruction deployment; account proof transport has separate recovery custody. Native authority signing callbacks must preserve the message and existing signatures and must not submit.
- See [current availability](../../../apps/docs/content/accounts/sdk-platforms.mdx#integration-options): account bridge wallet provisioning/execution is Localnet-only; public-network bridge execution and CDN distribution are unavailable. Wire compatibility does not imply shared browser/iOS ciphertext or automatic migration.

## Verify the changed surface

Run from the repository root; [justfile](../../../justfile) owns commands and [root scripts](../../../package.json) wrap them. `just install` installs the pinned workspace dependencies with a frozen lockfile. For SDK implementation changes run `just sdk-check`; add `just react-check` or `just widget-check` for those packages. For distribution output use `just design-system-build`, `just sdk-build`, `just react-build`, and `just widget-build`. Then `just sdk-check-packages --scratch /absolute/empty/directory` validates packed artifacts in a consumer; replace that path with a new empty absolute directory outside the workspace (prefer the active session scratchpad). The [package-check script](../../../scripts/check-sdk-packages.ts) requires that argument and the builds first. For docs examples run `just docs-validate-examples`. Use the relevant starter's `just example-*-wallet-session-typecheck` recipe for integration edits. Report which checks actually ran and any dependency/runtime blockers; do not imply a local typecheck proves a deployment exists.
