# Vegakey iOS SDK

Usage guides: [iOS setup](../apps/docs/content/accounts/ios-sdk.mdx),
[signing and storage](../apps/docs/content/accounts/ios-signing.mdx), and
[SwiftUI/UIKit UI](../apps/docs/content/accounts/ios-ui.mdx).
The [SDK comparison](../apps/docs/content/accounts/sdk-platforms.mdx) explains
how this package differs from the TypeScript browser and program clients.

Swift APIs for Vega signatures and native SwiftUI account/approval screens.
All products require iOS 18+ or macOS 15+ and Xcode 16+ / Swift 6.

| Product              | Use                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `Vegakey`            | Apple passkeys, Keychain persistence, signing providers, and the account client. Re-exports `VegakeyAccountCore`. |
| `VegakeyUI`          | SwiftUI account screens and trays, plus UIKit presentation on iOS. Depends on `Vegakey`.                          |
| `VegakeyAccountCore` | Account HTTP transport and wallet lifecycle with injected passkey and credential-store adapters.                  |

Public Swift types retain the `Vega` prefix, such as `VegaAccountClient`.
Build the native artifact below before adding this directory as a local Swift
package in Xcode, then select `Vegakey` and optionally `VegakeyUI`.

The recommended client wallet path is `VegaPasskeySoftwareSigner`: generate a
keypair locally in Rust, encrypt its secret record, unlock that record with a
normal Apple passkey PRF assertion, then sign locally and send only the public
wallet proof to the Vega program route. It supports all four existing schemes:
ES256, ML-DSA-44, Falcon-512 padded, and Winternitz (rotating delegates only).
Use `VegaPasskeyClient` separately for account registration/authentication.

Software signing runs in the host application's address space. Decrypted private
keys and PRF-derived encryption material enter native/Swift/JavaScriptCore memory
during use; this design accepts that boundary. Swift and JavaScript copies mean
there is no complete zeroization guarantee. Never export PRF output or plaintext
private keys through network requests, UI snapshots, JSON, logs, or analytics.
`VegaSecureEnclaveSigner` remains an optional stronger-custody ES256 provider whose
private keys stay in hardware.

`VegakeyUI` renders native SwiftUI views and trays, with a `UIHostingController`
convenience for UIKit. It has no WebView, React runtime, remote UI, or JavaScript
presentation bridge. Software providers use native Rust key generation
and the same bundled JavaScriptCore signing implementations as the TypeScript SDK.
Consumers need no Bun, Node, or remote JavaScript service at runtime.

`VegaAccountClient` owns account HTTP transport, private cookie storage, session
restoration, Apple passkey signup/sign-in, and the Vega program wallet lifecycle.
It calls the same account API as the browser client, including wallet setup,
balance, transfer approval, submission, and recovery. The API prepares and submits
program transactions; the SDK drives that flow. Apps configure the service and
presentation window, then observe state and call SDK methods.

```swift
import Vegakey
import VegakeyUI

let configuration = try VegaAccountConfiguration(
    apiURL: URL(string: "https://api.example.com/api/v1/account")!,
    relyingPartyID: "account.example.com"
)
let client = try VegaAccountClient(configuration: configuration,
                                   presentationAnchor: { window })
let account = VegaAccountStore(client: client)
let presenter = VegaAccountPresenter(client: client)

// Restore explicitly at startup without prompting or creating an account.
_ = try await client.restore()
// From a user gesture while signed out: create the passkey and connect the wallet.
_ = try await client.createAccount()
// Existing accounts use client.signIn().
```

Run these APIs on `MainActor`. `getState()` and `subscribe(_:)` expose account
status, fixed server expiry, pending operations, and errors. `VegaAccountStore`
provides `@Published` account/wallet state for SwiftUI and implements the native
tray's host automatically. UIKit can use the same store with
`VegaAccountViewController(host:configuration:)`.

By default signup and sign-in connect the program wallet. If wallet setup fails
after identity succeeds, the signed-in state remains available; retry
`connectWallet()` with the original passkey. Set `automaticallyConnectWallet: false`
to manage that step separately. Read wallet state with `client.wallet.getWallet()`,
lamports with `getBalance()`, and send decimal **SOL** with
`sendSol(recipient:amount:)`. Retained operations use `getPendingTransaction()`,
`resumeTransaction(_:)`, and `acknowledgeTransaction(_:)`; an uncertain submit
never automatically prepares another transfer. `signOut()` clears local identity
immediately and revokes the cookie session. `close()` retires local work.

The default Apple constructor persists HTTP credentials in device-only Keychain
records, separate from wallet signing records. Configure Associated Domains and
the service's allowed HTTPS passkey origin. Loopback HTTP API access is for local
development; the passkey origin remains HTTPS. The current backend wallet bridge
requires a local deployment and rejects public Solana clusters.

Lower-level signing providers remain available for custom custody and program
flows. Onchain policy grants and arbitrary program builders are separate APIs
from cookie account identity; no Solana provider session is fabricated from an
account ID. See the [native screen map](NATIVE-SCREENS.md) and
[signing guide](../apps/docs/content/accounts/ios-signing.mdx).

## Native UI foundations

`VegakeyUI` uses a shared SwiftUI design system across authentication, wallet,
portal, approval, and agent screens. It combines Vegakey's monochrome palette,
flower mark, pill controls, and compact spacing with Shapes' native typography,
measured trays, capsule selection, and Reduced Motion-aware animations.

Reuse `VegakeyButtonStyle`, `VegakeyTextFieldStyle`, `.vegakeyFont(_:)`,
`VegakeyPillSwitcher`, `VegakeyBrandMark`, `VegakeyTheme`, and `VegakeyMetrics`
in adjacent host views. These styles are local to the view hierarchy, support
light/dark configuration and Dynamic Type, and require no global appearance
settings. See the [UI guide](../apps/docs/content/accounts/ios-ui.mdx#native-design-system)
for usage and the [screen inventory](NATIVE-SCREENS.md) for service boundaries.

## Passkey-unlocked client signatures

```swift
import AuthenticationServices
import Vegakey

// Run on MainActor. Use an enrolled, pinned PRF-capable passkey.
let client = try VegaPasskeyClient(
    relyingPartyID: "account.example.com",
    expectedOrigin: "https://account.example.com",
    provider: ApplePasskeyProvider(presentationAnchor: { window })
)
let signer = try VegaPasskeySoftwareSigner(
    client: client,
    credentialID: enrolledCredentialID,
    keychainService: "com.example.app.vega.prf"
)
let credential = try await signer.createCredential(
    algorithm: .falcon512,
    scope: "genesis/program/wallet/signer",
    purpose: .walletRoot
)
// Persist public credential metadata. Each create/sign uses a fresh passkey prompt.
let proof = try await signer.approveWalletChallenge(
    preparedChallenge,
    credential: credential,
    scope: "genesis/program/wallet/signer",
    relyingPartyID: "account.example.com",
    origin: "https://account.example.com",
    authorizationKind: preparedAuthorizationKind
)
// Send proof to the host's Vega-aware transaction route; keep secrets local.
```

`VegaPasskeySoftwareSigner` binds encrypted records to the pinned passkey, RP ID,
origin, store identifier, deployment scope, and opaque key handle. The PRF input binds the passkey/RP/origin/store/scope context, and AES
authenticated data additionally binds the handle; changing it cannot silently unlock
another record. Retain the public `VegaSigningCredential` metadata to reopen the
same record. The default store keeps ciphertext in device-only, non-synchronizing
Keychain records. The signer's `keychainService:` initializer skips a second Keychain user-presence
prompt because the passkey PRF ceremony provides the cryptographic unlock.
Use a distinct new Keychain service for this provider; it does not migrate existing
direct software or hardware records. Its `privateKeyProtection` is `.software`,
and its public initializer has no separate consent argument.

Apple's [native passkey PRF assertion API](https://developer.apple.com/documentation/authenticationservices/asauthorizationpublickeycredentialprfassertioninput-swift.struct)
requires iOS 18+ or macOS 15+ and a PRF-capable passkey. The package directly uses the modern Apple API and requires Xcode 16+ / Swift 6,
iOS 18+ or macOS 15+. Unsupported passkeys fail closed; there is no Face ID-only
or raw-Keychain fallback. Older Xcode releases cannot build the package.
A full build with the required modern SDK and signed-device PRF validation
are still outstanding.

The passkey unlock is local custody authorization. The resulting PQ/ES256 wallet
proof uses Vega's synthetic authenticator format and is separate from normal
account passkey authentication. Only proof/public metadata goes to the host's
Vega-aware transaction encoder and program verifier. The host still prepares the
exact challenge, validates scope/session/expiry, submits, and reconciles uncertain
operations. This package does not automatically interoperate with browser
encrypted records, sync/import private keys, or supply device-loss recovery.

[`NativePQWalletApproval.swift`](Examples/NativePQWalletApproval.swift) demonstrates
reopening a pinned credential, host preparation, PRF unlock, wallet assertion
normalization, and a submission callback with per-login session checks between
awaits. It preserves the prepared request ID for reconciliation. This is example
coordination code; it does not implement a network adapter, program transaction
encoder, or deployed integration.

## Optional hardware wallet signatures

```swift
import Vegakey

let signer = try VegaSecureEnclaveSigner(keychainService: "com.example.app.vega")
let credential = try await signer.createCredential(
    algorithm: .es256,
    scope: "genesis/program/wallet/signer", // Stable, host-validated deployment binding.
    purpose: .walletRoot
)
// Persist only credential's public metadata, including its opaque keyHandle.
let assertion = try await signer.approveWalletChallenge(
    preparedChallenge, // Exact 32-byte Vega authorization digest.
    credential: credential,
    scope: "genesis/program/wallet/signer",
    relyingPartyID: "account.example.com",
    origin: "https://account.example.com",
    authorizationKind: preparedAuthorizationKind
)
```

`VegaSigningProvider` exchanges public `VegaSigningCredential` metadata, opaque
handles and signatures. Check its `supportedAlgorithms` and `privateKeyProtection`;
these are provider declarations, not attestation of an arbitrary implementation.
Its generic `approveWalletChallenge` builds the common wallet proof envelope.
`verify` and `normalizeSignature` are shared public-data operations; their bundled
runtime receives only public keys/messages/signatures, never hardware private
keys or opaque hardware handles.

The hardware provider generates and signs with Apple's
[Secure Enclave P-256 API](https://developer.apple.com/documentation/cryptokit/secureenclave/p256/signing/privatekey).
It supports exactly the existing Vega ES256 scheme and fails closed when hardware
is unavailable or an algorithm is unsupported. There is no software fallback or
raw private-key import. The default device-only Keychain store persists public
metadata and an opaque device-bound Secure Enclave representation, never a raw
private key. Device loss or unavailable keys requires recovery/revocation and new
enrollment. Add `NSFaceIDUsageDescription` for user-presence prompts.

This is a limitation of the current Vega provider and protocol parameters, not a
claim that Secure Enclave supports only P-256 forever. Apple documents
[ML-DSA-65](https://developer.apple.com/documentation/cryptokit/secureenclave/mldsa65/privatekey)
and [ML-DSA-87](https://developer.apple.com/documentation/cryptokit/secureenclave/mldsa87/privatekey)
Secure Enclave APIs on iOS 26+. Neither is wire-compatible with Vega's ML-DSA-44.
Rust does not import Vega PQ private keys into Secure Enclave.

Provider wallet assertions use the Vega synthetic authenticator format; they are
not Apple WebAuthn account-authentication ceremonies. Use the passkey client below
for account authentication.

## Advanced direct software storage

Direct `VegaSoftwareSigner` storage is an advanced alternative without passkey PRF
unlock. It requires
explicit consent on either `init(store:consent:)` or
`init(keychainService:consent:)`:

```swift
let signer = try VegaSoftwareSigner(
    keychainService: "com.example.app.vega.software",
    consent: .allowPrivateKeysInProcess
)
let credential = try await signer.createCredential(
    algorithm: .mlDsa44,
    scope: "genesis/program/wallet/signer",
    purpose: .walletRoot
)
// Use the same provider approveWalletChallenge API shown above.
```

Native Rust generates software keypairs; exact bundled TypeScript-compatible
JavaScriptCore implementations perform signing. Private keys enter Rust/native
and JavaScriptCore memory. Keychain encryption and user presence protect storage
and access, not the host process from a key it is using.

Use `.es256`, `.mlDsa44`, `.falcon512`, or `.winternitz`. Low-level
`signAssertion` accepts the exact **69-byte** authenticator-data/client-data-hash
message used by Vega; it does not sign arbitrary Solana transactions. ES256
assertions retain DER signatures; normalization returns compact low-S bytes.
Other normalized lengths are 2420, 666, and 890 bytes respectively.
`VegaWalletAssertion` encodes its binary fields as unpadded base64url.

Software keys use device-only, non-synchronizing Keychain records. The default
store requires user presence and an unlocked device. Add `NSFaceIDUsageDescription`
to the app's Info.plist. These keys are distinct from the TypeScript SDK's
passkey-PRF-protected keys: they do not automatically sync, recover through a web
passkey, or prove that an Apple WebAuthn ceremony occurred. Synthetic assertion
UP/UV flags follow the TypeScript software-signature format; the verifier must
use the software wallet route, never account passkey authentication. Secrets are
loaded into native/JavaScriptCore memory during signing; they are not Secure
Enclave PQ keys.

For custom PRF storage, use `init(client:credentialID:store:storeIdentifier:)`
and retain the exact store identifier and context across restarts. The underlying
store must honor exclusive durable checkpoints for every encrypted write.

Retain the public credential metadata to reopen the same Keychain record. Do not
recreate a credential after an uncertain operation. A custom `VegaSigningStore`
must provide exclusive access across every writer and synchronous persistent
checkpoints; an in-memory or asynchronous persistence implementation is unsafe
for one-time keys. App extensions sharing Keychain access must also share the
same App Group lock directory; see `VegaKeychainSigningStore`'s initializer.

### Winternitz recovery

Create a `.winternitz` credential with `.delegate` purpose. Supply the current
**finalized on-chain** signer public key as `currentWinternitzPublicKey` on each
approval. The host must validate its deployment, wallet and signer binding.
Only delegate authorization kinds 14, 16 and 17 are supported.

Before signing, the SDK durably removes the old secret and records its successor
and message. It then stores the complete proof before returning it. An identical
retry under the old on-chain key returns the retained proof. After the chain
confirms the successor, the next distinct authorization may use that successor.
A crash between burn and proof persistence fails with `recoveryRequired`; use the
owner-authorized recovery/removal flow instead of reusing the old key. The host
must separately persist its prepared transaction/operation and reconcile uncertain
submission. Keychain success is the OS persistence boundary; device rollback is
not a supported recovery mechanism. Do not delete, move, restore or replace lock
files: losing their binding makes the corresponding records inaccessible.

## Native Apple passkeys

Use this path for account registration/authentication and ES256 wallet approvals.
Add `webcredentials:account.example.com` to Associated Domains and serve:

```json
{ "webcredentials": { "apps": ["TEAM_ID.com.example.app"] } }
```

from `https://account.example.com/.well-known/apple-app-site-association`.
The signed app needs the corresponding provisioning entitlement. Retain one
provider/client and supply the correct presenting window:

```swift
import AuthenticationServices
import Vegakey

@MainActor
func makeVega(window: ASPresentationAnchor) throws -> VegaPasskeyClient {
    try VegaPasskeyClient(
        relyingPartyID: "account.example.com",
        expectedOrigin: "https://account.example.com",
        provider: ApplePasskeyProvider(presentationAnchor: { window })
    )
}

let assertion = try await client.approveWalletChallenge(
    preparedChallenge, credentialID: enrolledCredentialID
)
// assertion.walletAssertion provides the common program-proof view.
```

Use server-issued `VegaRegistrationOptions` and `VegaAuthenticationOptions` for
account flows. Encode the returned response under the service's `response` field.
Account discovery is available through `authenticate`; spending must pin the
enrolled credential. Registration requests ES256 and required user verification.
Nonempty registration exclusion lists reject on the baseline Apple API. Native platform passkeys sign ES256 rather than PQ. On supported builds and
systems, their PRF extension unlocks the separate client software signer described
above; account authentication does not expose PRF output.

Apple normally derives client-data origin from the RP ID. Configure
`https://<rpID>` in both the service and wallet's immutable origin policy. The SDK
checks credential/challenge/origin/RP hash/UP/UV and preserves signed bytes. The
server/on-chain verifier must still verify signatures, ownership, freshness and
policy. See Apple's [passkey setup](https://developer.apple.com/documentation/authenticationservices/supporting-passkeys).

Cancel the calling Swift Task to cancel an Apple prompt. The provider remains
busy until the terminal native callback drains. The host must cancel outstanding
work on logout and recheck an ephemeral **per-login session generation** before
submission, including same-account relogin. The SDK stores no application session.
[`NativeWalletApproval.swift`](Examples/NativeWalletApproval.swift) demonstrates
host preparation/submission callbacks and session checks.

## Native account screens

Add `VegakeyUI` and use `VegaAccountPresenter(client:)` or `VegaAccountStore(client:)`
for SDK-owned account and wallet operations. For custom services, implement the
main-actor `VegaAccountModalHost`:

- `getState()` returns the provider account snapshot, including its session and expiry.
- `getPresentation()` returns the full `VegaNativeSnapshot`: a fresh per-login
  `contextId`, identity, auth/portal/agent state, wallet, retained transaction,
  permissions, completion, and supported capabilities.
- `handle(_:)` performs typed `VegaAccountAction` commands through the host's own
  authenticated transport and credential/signing adapters. Publish the authoritative
  state through `getPresentation()` before returning or throwing.

The presenter rereads `getPresentation()` after an action. A returned
`.presentation(snapshot)` is a transport convenience; it does not override that
read. A `.none` result does not mean that an operation succeeded. Only advertise
capabilities and auth/portal/agent `supportedActions` the host actually implements.
The capability checks control the UI; the host must still authorize every action.

Never include private keys, PRF output, passwords, OTPs, OAuth codes, signed OAuth
queries, or bearer tokens in snapshots/configuration. Passwords and verification
codes are transient command arguments; do not log or persist them. Keep exact
money and large policy integers as strings where the native models require them.

For message/action/grant review, supply trusted facts from the immutable prepared
request, then present the native account tray:

```swift
import VegakeyUI

var configuration = VegaAccountModalConfiguration(mode: .account)
configuration.approvalReview = VegaApprovalReviewRequest(
    requestId: preparedRequestID,
    appName: "Example App",
    requestingOrigin: "https://app.example.com",
    subject: accountID,
    expiresAt: expiry.timeIntervalSince1970 * 1000,
    content: .message(message: reviewedMessage, purpose: "Sign in")
)
// `host` is the app's VegaAccountModalHost adapter.
let presenter = VegaAccountPresenter(host: host, configuration: configuration)
// In a SwiftUI body, keep the overlay mounted while it animates closed:
VegaAccountTray(isPresented: $isAccountPresented, presenter: presenter, style: .compact)

// Immediately after external auth, request, wallet, or operation state changes:
presenter.refresh()
// To replace trusted request configuration:
presenter.refresh(configuration: replacementConfiguration)
// Before retiring this presentation:
presenter.close()
```

The host receives `.approveRequest(request)` or `.denyRequest(request)`. After
approval, revalidate the request ID, expiry, wallet, exact prepared payload and
current session before calling the signer. The presenter compares the request
with its current configuration; replacing a review cancels pending presenter work.
Typed native payment, portal grant/passkey, and agent reviews carry their own
reviewed values. The host must bind those values to the exact retained operation;
the UI does not prepare a Solana transaction or prove current authority.

`VegaAccountTray` is an overlay with `.compact` and `.fullscreen` styles and
`isNested: true` for a child tray. Compact content measures its height, springs
upwards on entry, and animates height changes between routes. Drag upward to expand
a compact tray. Reduced Motion adjusts its transitions; interactive
close dismisses the child while preserving its parent. This uses no SwiftUI
`.sheet`. Prefer the `vegaAccountTray(isPresented:presenter:style:isNested:onDismiss:)`
view modifier to block interaction with covered content. Keep the tray mounted
until its exit animation and `onDismiss` finish, and use a new presenter after the
old presentation closes. `VegaAccountView(presenter:)` remains available for custom
containers.

For UIKit, `VegaAccountViewController(host:configuration:trayStyle:isNested:)`
presents the native overlay tray. Present it with `animated: false` so the tray
owns its animation; `close()` animates the exit before `onDismiss`. Call
`refresh(configuration:)` at the same state boundaries. Custom content containers
handle `.dismiss`/`.close` by retiring their own presentation. The convenience
`VegaAccountView(host:configuration:)` owns a presenter; use an explicit presenter
when the app needs direct refresh and close control.

Change `contextId` on logout, account replacement, and **same-account relogin**;
it is a presentation lifetime, not a stable account or wallet ID. Refresh
immediately when that lifetime or trusted request changes. Close the old presenter
before discarding it and create a new one for a retired context. Cancellation stops
waiting and invalidates late UI results; it cannot undo a server mutation or an
on-chain submission. The host must honor task cancellation, recheck its own session
generation before commits, and reconcile retained operation IDs after uncertain
outcomes. Do not retry by preparing a replacement transfer or key enrollment.

The [screen map](NATIVE-SCREENS.md) covers email/password/verification and enrollment
recovery, OAuth consent/status forms, wallet/receive/send/activity/payment, profile,
passkeys, grants/history, agents, and approval reviews. Browser OAuth callback,
PKCE/state validation, app links, and credential/service transport remain host work.
Screen coverage is not backend integration or signed-device verification.

## Add the package

In Xcode, choose **File → Add Package Dependencies → Add Local**, select this
`ios` directory and add `Vegakey` to your app target. Add `VegakeyUI` for native
screens or `VegakeyAccountCore` for Foundation-only clients. The package requires
iOS 18+ or macOS 15+, Xcode 16+ and Swift 6.

For a SwiftPM app, add `.package(path: "../vega/ios")` to its package dependencies
and `.product(name: "Vegakey", package: "ios")` to the app target's dependencies;
adjust the checkout path. The package directory must already contain
`native/VegakeyNative.xcframework`. If it does, consumers can add the package
without Rust. Otherwise, build the framework below before package resolution.
A remote SwiftPM release with a prebuilt XCFramework is pending.

See [installation](../apps/docs/content/accounts/installation.mdx#ios) for package
and source-build steps for each integration.

## Build and validate

The local Swift package requires the generated, git-ignored
`native/VegakeyNative.xcframework` before SwiftPM resolves its binary target. On a Mac
with Xcode 16+ and Rust/rustup installed, run from the repository root:

```sh
bash ios/scripts/build-native.sh all
```

This assembles universal macOS, iOS device, and universal iOS simulator
libraries into the XCFramework.
A production artifact distribution/release is not built or published by this
source change. To regenerate bundled JS resources after changing the shared
implementations, install this monorepo's JS dependencies and run:

```sh
bun ios/scripts/build-crypto.ts
swift test --package-path ios -Xswiftc -strict-concurrency=complete -Xswiftc -warnings-as-errors
bun ios/scripts/verify-crypto.ts
```

The interoperability scripts consume public fixtures generated by real Swift
signatures (choose absolute scratch paths outside the repository):

```sh
VEGA_INTEROP_FIXTURE_PATH=/absolute/scratch/passkey.json VEGA_SIGNATURE_FIXTURE_PATH=/absolute/scratch/signatures.json swift test --package-path ios
bun ios/scripts/verify-interop.ts /absolute/scratch/passkey.json
bun ios/scripts/verify-signatures.ts /absolute/scratch/signatures.json
VEGA_PRF_SIGNATURE_FIXTURE_PATH=/absolute/scratch/prf-signatures.json swift test --package-path ios --filter PasskeySoftwareSignerTests.testAllAlgorithmsReopenWithFreshPinnedCeremoniesAndGenericEnvelope
bun ios/scripts/verify-signatures.ts /absolute/scratch/prf-signatures.json
```

Software signing tests cover byte compatibility and one-time-key failure recovery without
showing native UI. These commands do not verify a deployed account adapter, backend
workflow, or real-device ceremony. A signed device app must still exercise passkeys,
Associated Domains, Keychain user-presence prompts, accessibility, and presentation
before rollout. Hardware-provider unit tests with an injected backend do not prove
real Secure Enclave custody, authentication prompts, or hardware availability.
The [native bridge verification notes](native/README.md#verification) record
cross-build/interoperability checks and a scoped Apple M2 Pro key-generation
benchmark. Those host measurements do not establish iPhone performance.
Third-party notices accompany the bundled crypto implementation.

Portable fake-provider tests of signing/store and UI state do not validate the
native Apple adapter or replace a full package build with Xcode 16+.
