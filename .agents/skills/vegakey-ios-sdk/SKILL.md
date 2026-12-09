---
name: vegakey-ios-sdk
description: Integrate, debug, or compare Vegakey's repository-local Swift SDK for Apple account passkeys, wallet signing, account HTTP flows, and native SwiftUI/UIKit trays. Use for iOS SDK setup, custody/provider selection, PRF signing, UI host adapters, and iOS validation.
---

# Vegakey iOS SDK

Use this skill when working on an Apple application or comparing another repository's iOS account, signing, or UI integration with Vegakey. Inspect the actual APIs before mapping an external SDK's features; distinguish implemented account actions from screens that require a custom host.

This skill requires a matching Vegakey repository checkout; it is not a standalone SDK installer. When installed outside that checkout, locate the checkout containing `ios/Package.swift` and `apps/docs/content/accounts/ios-sdk.mdx` before reading sources or running commands. Run all source/docs commands below from that repository root. Relative Markdown links assume this skill lives at `.agents/skills/vegakey-ios-sdk/` inside the checkout; for an external installation, resolve their repository paths against the located checkout instead.

## Read the owning sources

- [Setup guide](../../../apps/docs/content/accounts/ios-sdk.mdx), [signing guide](../../../apps/docs/content/accounts/ios-signing.mdx), [UI guide](../../../apps/docs/content/accounts/ios-ui.mdx), and [package README](../../../ios/README.md) provide canonical examples and validation caveats.
- [Package.swift](../../../ios/Package.swift) owns products, platform floors, dependencies, and the local binary target.
- [VegaAccountClient](../../../ios/Sources/VegakeyAccountCore/VegaAccountClient.swift), [VegaWalletClient](../../../ios/Sources/VegakeyAccountCore/VegaWalletClient.swift), and [transport](../../../ios/Sources/VegakeyAccountCore/VegaAccountTransport.swift) own account/network behavior. [VegaAccountSDK](../../../ios/Sources/Vegakey/VegaAccountSDK.swift) adds the Apple passkey and Keychain adapters.
- [Signing provider](../../../ios/Sources/Vegakey/VegaSigningProvider.swift), [PRF signer](../../../ios/Sources/Vegakey/VegaPasskeySoftwareSigner.swift), and [passkey client](../../../ios/Sources/Vegakey/VegaPasskeyClient.swift) own proof and custody contracts.
- [Store](../../../ios/Sources/VegakeyUI/VegaAccountStore.swift), [presenter](../../../ios/Sources/VegakeyUI/VegaAccountPresenter.swift), and [screen map](../../../ios/NATIVE-SCREENS.md) own UI adaptation and service boundaries.

## Install and choose products

The package lives in `ios/`; add that directory as a **local Swift package** in Xcode. Do not invent a remote SwiftPM package URL or claim a published binary release. It requires iOS 18+ / macOS 15+, Xcode 16+, and Swift 6 (the manifest uses Swift tools 5.10). On a Mac with Rust/rustup, build the local binary target before resolving SwiftPM:

```sh
bash ios/scripts/build-native.sh all
```

This creates `ios/native/VegakeyNative.xcframework`. Select products according to the work:

| Product / import | Use |
| --- | --- |
| `VegakeyAccountCore` | Foundation account/wallet clients and injectable transport/passkey/credential-store interfaces. |
| `Vegakey` | Apple convenience constructor, native account passkeys, software/PRF/hardware wallet signatures; re-exports AccountCore. |
| `VegakeyUI` | Native SwiftUI views, overlay trays, observable store/presenter, UIKit hosting controller. Depends on Vegakey. |

Runtime consumers need no Node/Bun service. Rust generates software keys and bundled local JavaScriptCore code signs them; native presentation uses SwiftUI.

## Default account workflow

Use `VegaAccountClient` for the account service flow, rather than rebuilding cookie persistence and ceremony orchestration. This minimal setup follows the setup guide; the app supplies its configured service URL, RP ID, and presentation window:

```swift
import AuthenticationServices
import Vegakey

@MainActor
func makeAccount(window: ASPresentationAnchor) throws -> VegaAccountClient {
    let configuration = try VegaAccountConfiguration(
        apiURL: URL(string: "https://api.example.com/api/v1/account")!,
        relyingPartyID: "account.example.com"
    )
    return try VegaAccountClient(configuration: configuration,
                                 presentationAnchor: { window })
}
// Retain the returned client. In a MainActor async startup task:
// _ = try await account.restore()
// From a signed-out user gesture: account.createAccount() or account.signIn().
```

Configure Associated Domains `webcredentials:<rpID>`, an HTTPS AASA document with `TEAM_ID.bundleID`, the provisioning entitlement, and the service's allowed HTTPS origin (normally `https://<rpID>`). Add `NSFaceIDUsageDescription` when using biometric user-presence providers. Loopback HTTP API access is a development option; the passkey origin remains HTTPS.

Run account, passkey, and UI calls on `MainActor`. Startup restoration is explicit and does not prompt or create an account. Signup/sign-in automatically connects a program wallet unless `automaticallyConnectWallet: false`; identity survives a wallet-setup failure, so retry `connectWallet()` with the original passkey.

Observe `getState()` / `subscribe(_:)`. Use `account.wallet.getWallet()`, `getBalance()` (decimal lamports), and `sendSol(recipient:amount:)` (decimal **SOL** strings). Retain/reconcile operations through `getPendingTransaction()`, `resumeTransaction(_:)`, and `acknowledgeTransaction(_:)`; an uncertain submit must not become a replacement transfer. `signOut()` clears local identity and revokes the cookie session; `close()` retires local work. The Apple constructor persists HTTP credentials in device-only Keychain records separately from signing records.

The account-wallet backend bridge currently requires a **local deployment** and rejects public Solana clusters. An example HTTPS account URL is not evidence of a working public-cluster wallet service. The service prepares/submits program transactions; the account client orchestrates its routes. Lower-level signing APIs do not supply a transaction builder or network adapter.

## Choose signing and preserve its contract

| API | Appropriate path |
| --- | --- |
| `VegaPasskeyClient.register` / `authenticate` | Account WebAuthn ceremonies using server-issued options. Native platform passkeys use ES256. |
| `VegaPasskeySoftwareSigner` | Recommended custom wallet custody: pinned PRF-capable passkey unlocks encrypted local software keys for ES256, ML-DSA-44, Falcon-512, or Winternitz delegates. |
| `VegaSecureEnclaveSigner` | Optional hardware custody for `.es256` only; fails closed without supported hardware, no software fallback/raw-key import. |
| `VegaSoftwareSigner` | Advanced direct software storage; requires `consent: .allowPrivateKeysInProcess`. Distinct storage path from PRF. |

For custom signing, reuse [the canonical reopen/approve example](../../../apps/docs/content/accounts/ios-signing.mdx) or [NativePQWalletApproval.swift](../../../ios/Examples/NativePQWalletApproval.swift). Create PRF signers with `init(client:credentialID:keychainService:)`, using a pinned enrolled passkey and a distinct service. Persist complete public `VegaSigningCredential` metadata and preserve RP, origin, credential ID, scope, service/store identifier, and opaque handle across restarts. Creating another credential generates a different key; it does not reopen a record or enroll it on chain.

`approveWalletChallenge` takes an exact **32-byte authorization digest**, validated deployment scope, RP/origin, and authorization kind. Preserve its `VegaWalletAssertion.authenticatorData` and `clientDataJSON` bytes. ES256 assertions carry DER signatures; `normalizeSignature` produces compact low-S wire bytes. Assertion JSON binary fields use unpadded base64url. Low-level `signAssertion` accepts the exact **69-byte** Vega message, not arbitrary Solana transactions. Synthetic software-provider assertions are wallet proofs, never account-authentication responses.

Before prompting and before submission, bind the reviewed operation to deployment, wallet, signer, payload, expiry, nonce, and a fresh per-login session generation (including same-account relogin). Retain the prepared request ID. Cancel work on logout and reject late results; cancellation cannot undo network mutations or chain submission. Apple prompts remain busy until their terminal callback drains.

PRF creation/signing performs a fresh ceremony without an unlocked-key cache. Unsupported passkeys fail closed; no Face ID-only fallback. Software keys and PRF material enter native/Swift/JavaScriptCore memory, with no complete zeroization guarantee. Keep secrets out of logs, network payloads, snapshots, and analytics. Device-only records do not automatically sync/import browser keys or provide device-loss recovery.

Winternitz is `.delegate` only. Supply the current finalized on-chain 41-byte public key and authorization kind 14, 16, or 17. An identical retry can return a retained proof; a burn-before-proof crash raises `recoveryRequired` and needs owner recovery/removal. Custom stores must provide exclusive access and synchronous durable checkpoints across writers. Shared extensions need the same App Group lock directory; preserve lock-file bindings. See [signing storage](../../../ios/Sources/Vegakey/VegaSigningStore.swift).

## Add native UI

Prefer `VegaAccountPresenter(client: account)` for SDK-owned account/wallet actions, or `VegaAccountStore(client:)` for custom observable SwiftUI views. Call `store.close()` when retiring observation. Present `VegaAccountView(presenter:)` or the `.vegaAccountTray(isPresented:presenter:style:onDismiss:)` modifier; keep trays mounted through exit, close the presenter on dismissal, and create a new presenter for the next lifetime. UIKit uses `VegaAccountViewController(host:configuration:)` with `animated: false`; retain it for `refresh()` / `close()`.

For custom payment, arbitrary approval, policy-grant, portal, or agent services, implement `VegaAccountModalHost`. `getPresentation()` is authoritative: publish state before `handle(_:)` returns **or throws**. Returning `.presentation(snapshot)` alone does not replace the presenter's subsequent read. Advertise only implemented capabilities/actions, change `contextId` for each login lifetime, and call `refresh()` after external state changes. Build review configuration from the exact immutable prepared request. A screen's presence does not implement its backend or authorize a transaction. Per-route scroll restoration is not implemented.

## Validate the change you made

For skill/docs-only edits, check links, names, and examples against sources; a native rebuild is unnecessary. For SDK code, on the required Apple toolchain run:

```sh
swift test --package-path ios -Xswiftc -strict-concurrency=complete -Xswiftc -warnings-as-errors
```

Choose affected suites from [core tests](../../../ios/Tests/VegakeyAccountCoreTests), [signing tests](../../../ios/Tests/VegakeyTests), and [UI state tests](../../../ios/Tests/VegakeyUITests). For shared crypto/bundle changes, install repository JS dependencies, run `bun ios/scripts/build-crypto.ts` and `bun ios/scripts/verify-crypto.ts`, and follow the README's public-fixture interop commands. For Rust bridge changes, run `cargo test --locked --manifest-path ios/native/Cargo.toml` and the [native verification workflow](../../../ios/native/README.md#verification). Keep fixture outputs in session scratch space outside the workspace.

Report what actually ran and toolchain blockers. Current docs record full Xcode 16+ build and signed-device PRF validation as outstanding. Fake-provider tests do not establish deployed API/program behavior, real Keychain/Secure Enclave custody, accessibility, keyboard/gesture/visual parity, or iPhone performance. Validate Associated Domains, real ceremonies, prompts, and UI in the consuming signed app before claiming those results.
