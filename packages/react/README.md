# @vegakey/react

React providers and hooks for Vegakey accounts and wallet sessions. Supply a
client from `@vegakey/sdk`; providers observe that client and leave its lifetime
with the caller.

| Import                          | Use                                                                |
| ------------------------------- | ------------------------------------------------------------------ |
| `@vegakey/react/accounts`       | Provider-backed accounts, sign-in, account creation and sign-out   |
| `@vegakey/react/hosted`         | Hosted account client state                                        |
| `@vegakey/react/wallet-session` | Wallet authorization, activation, transfers and operation recovery |
| `@vegakey/react/primitives`     | UI primitives for custom account experiences                       |
| `@vegakey/react/native`         | React Native hooks and explicit provider/passkey account adapters  |

See the [React reference](../../apps/docs/content/accounts/react-reference.mdx)
and [SDK entrypoint guide](../sdk/README.md) for client setup and authority
boundaries. React is a peer dependency supplied by your app. React DOM is an
optional peer required by the web UI primitives.

## Install or build

For a published release, add the packages in your app:

```sh
bun install @vegakey/sdk @vegakey/react react react-dom
```

Registry publication is pending for the current `0.0.0` workspace packages. See
[installation](../../apps/docs/content/accounts/installation.mdx#typescript) for
source builds and example setup.

From the repository root, run `just react-check` and `just react-build`.

## React Native host integration

Import from `@vegakey/react/native`. The package also selects this entrypoint
for the `react-native` export condition and provides the legacy `react-native`
package field for Metro. The explicit subpath works even when a bundler does
not enable that condition. Build the SDK and React packages before consuming
the workspace packages (`just sdk-build && just react-build`).
The `browser` condition takes precedence when a React Native Web bundler asserts
both conditions, preserving the web root API. See Metro's
[package exports documentation](https://metrobundler.dev/docs/package-exports/).

The native entrypoint exports the same account provider and hooks as
`@vegakey/react/accounts`, plus `createVegakeyAccountClient`, `VegakeyAccountError`,
and the account adapter types. It reuses the account client and React action lifecycle: pending/error/data,
explicit retry, silent restore, stale-result rejection, and caller-owned client
lifetime all behave the same on web and native. It loads no React DOM, Base UI,
widget, popup, or wallet-discovery runtime. Use React Native components for UI;
`@vegakey/react/primitives` and `@vegakey/widget` are web UI.

Provider-backed account sign-in and creation are supported through **two required
host adapters**:

- `VegakeyPasskeyAdapter`: implement `create(challenge)` and `get(challenge)` with
  the app's native passkey library. Convert the provider's challenge options into
  the library's input and return the credential shape that provider verifies.
  A canceled prompt should reject. The shim never selects WebAuthn browser APIs.
- `VegakeyAccountProvider`: implement the existing trusted provider contract.
  The host supplies authenticated transport and secure credential persistence;
  `restoreSession` silently asks that authority for a live session. Reading a
  stored account ID or session ID is not authentication. `signOut` must revoke
  the provider session. No URLs, backend endpoints, or storage formats are assumed.

This is a concrete integration boundary for a consuming React Native app. Its
bootstrap supplies its real provider and platform passkey implementations;
the component owns only their account client's local lifetime:

```tsx
import { useMemo } from "react";
import { ActivityIndicator, Button, Text, View } from "react-native";
import {
	VegakeyAccountsProvider,
	useCreateVegakeyAccountClient,
	useVegakeyAccounts,
	useSignIn,
	useCreateAccount,
	useSignOut,
	type VegakeyAccountProvider,
	type VegakeyPasskeyAdapter,
} from "@vegakey/react/native";

// Pass stable adapter instances from the native app bootstrap.
export function NativeAccounts({
	provider,
	passkeys,
}: {
	provider: VegakeyAccountProvider;
	passkeys: VegakeyPasskeyAdapter;
}) {
	const options = useMemo(() => ({ provider, passkeys }), [provider, passkeys]);
	const client = useCreateVegakeyAccountClient(options);
	if (!client) return <ActivityIndicator />;
	return (
		<VegakeyAccountsProvider client={client}>
			<AccountControls />
		</VegakeyAccountsProvider>
	);
}

function AccountControls() {
	const { session, isRestoring, pendingOperations } = useVegakeyAccounts();
	const signIn = useSignIn();
	const create = useCreateAccount();
	const signOut = useSignOut();
	const busy = Boolean(isRestoring || pendingOperations?.length);
	const error = signIn.error ?? create.error ?? signOut.error;
	return (
		<View>
			<Text>{session?.account.address ?? "Sign in"}</Text>
			{session ? (
				<Button
					title="Sign out"
					disabled={busy}
					onPress={() => {
						void signOut.signOut().catch(() => {});
					}}
				/>
			) : (
				<>
					<Button
						title="Sign in"
						disabled={busy}
						onPress={() => {
							void signIn.signIn().catch(() => {});
						}}
					/>
					<Button
						title="Create account"
						disabled={busy}
						onPress={() => {
							void create.createAccount().catch(() => {});
						}}
					/>
				</>
			)}
			{error ? <Text accessibilityRole="alert">{String(error)}</Text> : null}
		</View>
	);
}
```

For an app-wide client, call `createVegakeyAccountClient({ provider, passkeys })`
once in bootstrap and pass it to `VegakeyAccountsProvider`. That provider never
closes or signs out a supplied client on unmount. The owning hook above closes
its client on replacement/unmount; closing invalidates local pending work and
does not revoke a remote session. Sign-out clears local authority immediately,
even if provider revocation fails; the app must surface/recover that failure.
Cancellation/stale work can still finish inside a platform API or service; local
invalidation does not undo remote side effects. The host owns platform prompt
cancellation and service cleanup. Call `client.restore()` when the app resumes
if the host wants fresh authority confirmation; the shim does not install
AppState listeners or assume native background timers run.

The native entrypoint supports provider-backed accounts. Hosted and
wallet-session hooks remain separate web entrypoints; this shim supplies no
native hosted browser flow, signing bridge, wallet authorization transport, or
transaction backend. In particular, the
SDK's existing `NativeWalletSession` means browser-held delegation to an
on-chain native wallet, **not React Native**. Its factory uses browser popup,
storage and signing paths and is not made native by this entrypoint. An account
session/address alone does not prove wallet deployment, custody, or permission
to sign. A consuming native app must supply and validate a real native wallet
integration before adding authorization or transfers.

Run the DOM-free native checks with:

```sh
node node_modules/vitest/vitest.mjs run --config packages/react/vitest.native.config.ts
```

The package smoke checks require the SDK and React builds. They exercise ESM,
CommonJS, the native export condition, and a native bundle without DOM globals.
These checks use a DOM-free React renderer and injected test adapters; they do
not replace device testing of passkey entitlements, associated domains, secure
storage, or authenticated transport.

Licensed under MIT; see [LICENSE](./LICENSE).
