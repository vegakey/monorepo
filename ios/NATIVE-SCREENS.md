# Native account screen map

`VegakeyUI` renders SwiftUI account content and native overlay trays. UIKit embedding uses a
`UIHostingController`; presentation does not use a WebView, React, a remote page,
or a JavaScript bridge. The separate `Vegakey` software cryptography engine uses
Rust key generation and local JavaScriptCore signing, and retains the existing signature algorithms and store
semantics described in the [package README](README.md).

This map identifies native routes and the React sources they cover. A route is a
presentation implementation, not a working service adapter or proof of backend,
device, accessibility, or visual parity. The host supplies public state and every
operation. Unsupported capabilities remain unavailable. Screens with shared
layout, pending/error feedback, and responsive variants are grouped by behavior.

## Shared account widget

The React entry point is
[`accounts.tsx`](../packages/widget/src/accounts.tsx): `sign-in`, `account`,
`agent-access`, and `payment-request`. Native route names below are
[`VegaNativeScreen`](Sources/VegakeyUI/VegaNativeModels.swift) cases.

| React source / reachable presentation | Native route and state | Host data / operation boundary |
| --- | --- | --- |
| `accounts.tsx`, `accounts-sign-in-surface.tsx`: sign-in methods, requester, restoration, unavailable provider | `signIn`, `email`, `loading` | Trusted app/origin/network; auth mode and supported methods; `signIn`, `createAccount`, `restore`, or typed auth commands. No automatic registration after a cancelled sign-in. |
| `accounts-email.tsx`, `use-email-sign-in.ts`: identifier, password, create-password | `email`, `password`, `createPassword` | `auth` state and transient email/password commands. Host selects the server-confirmed next step. Legacy password setup and email-code login are different service flows. |
| Same: six-digit email verification, resend cooldown, different email, errors | `emailVerification` | `emailChallenge` ID/email/expiry/code length/resend deadline; `verifyEmail`, `resendEmail`; codes remain transient. |
| Same; `email-passkey.ts`: passkey enrollment and retained wallet setup recovery | `passkeySetup`, `walletSetup` | Host-confirmed identity, required/optional setup, `setupPasskey` / `setupWallet`; resume the enrolled credential and retained operation, never create a replacement key on retry. |
| `accounts-request-summary.tsx`, `accounts-review.tsx`, `accounts-sign-in-approval.tsx`: permissions, identity, explicit approve/deny | `signInReview` | Trusted permission/details/expiry and review notice, exact identity; host checks a fresh session and performs request-bound approval. |
| `accounts.tsx`: provider account overview, provider agent grant list/revocation | `account`, `grants`, `agentAccess` | Account/provider session and grants or portal grant state; explicit load/revoke/grant capabilities. A displayed account address is not a signer. |
| `accounts-connections.tsx`, `accounts-passkey-verification.tsx`, `accounts-wallet-address.tsx` | `connections` | Confirmed identity/wallet binding and verification command. The host publishes verification status; verification does not switch account or authorize spending. |
| `accounts-deposit.tsx`: Deposit, Solana funding selection, skip | `deposit` | Trusted destination/network/currency and optional host funding capability. |
| Same; `account-receive-cache.ts`: Receive QR, full address/copy, network/asset, back/done | `receive` | Full public destination; native QR generation. React's SOL receive URI is `solana:<address>` with no amount. No signing request. |
| `accounts-devnet-wallet.tsx`, `accounts-wallet-balance.tsx`, `accounts-wallet-loading.tsx`: wallet overview | `account`, `loading` | Wallet ID/address/network, exact decimal balance strings, loading/error state and refresh capability. React demo wallets are gated to explicit test-network demonstrators; they do not establish production identity. |
| `accounts-wallet-send.tsx`, `accounts-devnet-wallet.tsx`: SOL send form, locked recipient, pending/result | `send`, then `activity` | Native form captures a transfer review before emitting the exact wallet/recipient/amount/currency command. Host still validates and prepares the actual operation, authorizes, submits, and retains recovery state. |
| `accounts-wallet-transaction.tsx`: pending, check, resumable operation, failed/confirmed acknowledgement | `activity` | `transaction` operation ID/kind/status/signature/canResume; refresh/resume/acknowledge capabilities. An uncertain result blocks another mutation. |
| `accounts-payment.tsx`: request details, funding shortfall, deposit, approve/reject, result | `payment`, `deposit`, `completion` | `configuration.nativePaymentRequest` is a typed immutable request; funding/expiry/identity and exact request checked by host. Legacy JSON `paymentRequest` alone is not sufficient for native approval. |
| `accounts-agent-access.tsx`: account/scopes/expiry review and explicit decision | `agentAccess` | Exact provider access request and current identity/session; sign-in precedes explicit approval. |
| `accounts-agent-connect.tsx`: CLI command, agent picker, eight-character code, handoff | `agentConnect` | Host-provided agent options/public requests/device lookup. Native review stays in native routes; no account-page navigation is needed to render it. |
| `approval.tsx`: message, action, grant, exact signed-request disclosure | `approval` | `configuration.approvalReview`, request ID, trusted origin/app/subject/context/expiry and immutable content; `.approveRequest` / `.denyRequest`. |
| `accounts-completion.tsx`, `use-account-completion.ts`: loading/success/closing | `completion` | Authoritative host completion state. A command returning without an error does not manufacture success. |
| `accounts-sign-out.tsx`: confirmation, pending, error/retry | `signOut` | Host sign-out capability and current identity; cancellation/closure does not delete account or passkeys. |

Native screen families live in `VegaAuthScreens.swift`, `VegaWalletScreens.swift`,
`VegaPortalScreens.swift`, and `VegaAgentScreens.swift` under
[`Sources/VegakeyUI`](Sources/VegakeyUI). `VegaNativeStyle.swift` supplies native controls,
copy values and JSON disclosures. The native shell supplies close, busy, error,
appearance and network presentation; web CSS, browser popovers and hover behavior
are not runtime dependencies.

## Account application routes

[`apps/account/src/main.tsx`](../apps/account/src/main.tsx) routes `/approve`
to `ApprovalPage`, OAuth paths to `AccountApp`, and the remaining paths to
`AccountPortal`. `/wallets` is a passkey-management alias, not a separate wallet
page. Native callers select routes through `VegaAccountModalConfiguration` and
publish the corresponding auth/portal/agent state.

| Account app route/source | Native route/state | Host responsibility |
| --- | --- | --- |
| `/`; `AccountPortal.tsx`, `PortalSignIn.tsx` | `account`, authentication routes, `loading`, `completion` | Session restoration, expiry and replacement; `PortalSignIn` uses cookie identity and does not issue a provider wallet session. |
| `/`; `AccountSettings.tsx`: profile edit, add email and code verification, change password | `profile` and its edit/email/password form states | `snapshot.portal`, account ID, supported portal actions; verify updated identity, link email to the same account, revoke other sessions when password changes. |
| `/`; `AccountWallet.tsx`: confirmed binding/address copy or Finish wallet setup | `account`, `walletSetup` | Confirmed binding and optional passkey name; read without a prompt, setup through the enrolled root. This React card has no balance/send form. |
| `/passkeys`, `/wallets`; `AccountPortal.tsx` passkey settings | `passkeys` | Server-confirmed keys/roles/management permissions; add native/hybrid key, verify target key, confirm removal, retained enrollment recovery. Public metadata never implies management authority. |
| `/grants`; `AccountGrants.tsx`, `ProgramAccountGrants.tsx` | `grants` | Available/unbound/pending/error/empty state, wallet deployment, finalized slot/chain time, exact policy revisions/counters; fresh main-key revoke. |
| `ProgramAccountGrantDetails.tsx` | `grantDetails` | Captured grant revision, policy bytes/hash/version, native/cryptographic authority, all transfer/token/program rules, remaining amounts and exact integer values. Revoke must match the reviewed revision. |
| `/agents`; `AgentsPage.tsx`, `AgentTable.tsx` | `agents`, list phase | Host-confirmed public key, permission mode/status/expiry; grant management remains on the grants route. |
| `AgentConnectStart.tsx`, `AgentCliCard.tsx` | `agentConnect`, start phase | Trusted command/options and device-code parsing/lookup. CLI install and process execution remain outside the SDK. |
| `/agents#device=…`; `AgentDeviceConnection.tsx` | `agentConnect`, device/waiting/ended/denied phases | Normalize/load code, verify initiating client/source/identity/expiry/status; a committed approval must be reconciled rather than replaced. |
| `/agents#request=…`; `AgentWalletGrant.tsx`, `AgentGrantForm.tsx` | `agents` or `agentConnect`, settings phase | Public agent request only; host policy compiler validates settings against scoped enrollment support and chain time. Preserve a supplied canonical policy unchanged. |
| `AgentGrantReview.tsx`, `use-agent-wallet-grant.ts` | `agents` or `agentConnect`, review/pending/complete phases | Immutable prepared review includes policy bytes, agent key, wallet/network, request/device/identity and expiry; uncapped acknowledgement; fresh approval; retained operation checks; public grant artifact. Client must separately activate with its own key. |
| `/approve`; `ApprovalPage.tsx` | `signIn` / `passkeySetup`, `approval`, `completion` | URL flow ID is a selector only. Load trusted facts from service; registration/sign-in alone does not approve action or grant. Fresh approval ceremony and attempt cancellation remain host operations. |
| `/popup/auth`; `AccountApp.tsx` | `email`, `password`, `emailVerification`, `createPassword`, `loading` | Server-confirmed auth state and transient credentials. Native forms do not implement browser authorization redirects. |
| `/popup/consent`; `AccountApp.tsx` | `oauthConsent` | Trusted client/account/permissions/expiry; opaque request ID. Host retains and validates signed OAuth request, PKCE/state, consent and code exchange. |
| `/oauth/callback`; `AccountApp.tsx` | `oauthCallback`, `completion` | Native status/error/cancel/retry presentation only. Browser callback transport, app links/opener messaging and callback validation remain host-owned. |

These portal/CLI forms are reusable native presentations, but their service
contracts are application integrations. The SDK does not fetch portal state,
enroll grants on chain, exchange OAuth codes, open a remote account page to supply
missing screens, or ship a production `VegaAccountModalHost` adapter.

## Source-only and optional capabilities

The following React components exist but are not mounted by the current account
router. They have native routes for hosts that supply the corresponding state;
their existence must not be mistaken for current web navigation:

| React component | Native route / source |
| --- | --- |
| `AccountApprovals.tsx` and `AccountApprovalDetails.tsx`: transaction list/details | `history`, `historyDetails`; portal history snapshot with wallet-connection/SOL-transfer records, status, origin, exact lamports, signature and optional explorer URL. |
| `accounts-wallet-session.tsx`: public on-chain session panel | `walletSession`; host-supplied status/deadline/remaining uses/details. Discovery never proves key possession. Native activate/revoke commands require separate host capabilities. |
| `HostedAccountGrants` in `AccountGrants.tsx`: hosted identity and active/historical grants | No separate hosted-grants route or built-in hosted-session service. Shared `approval`/`agentAccess` and host-provided details cover review; the portal `grants` route is the on-chain policy presentation. |

`requestAirdrop`, wallet-session activation/revocation, and richer native history
are optional explicit host capabilities, not evidence that those actions appeared
in the reachable React widget. No seed phrase import/export, private-key export,
forgot-password/reset-password flow, fiat onramp, or arbitrary token-send workflow
is inferred from this source inventory.

## Native tray presentation

Use `VegaAccountTray(isPresented:presenter:style:isNested:onDismiss:)`, or the
`vegaAccountTray(isPresented:presenter:style:isNested:onDismiss:)` view modifier on
the parent. The modifier also blocks interaction with covered content. The
`.compact` style measures content height; `.fullscreen` fills the viewport.
A compact tray can expand with an upward drag. The native overlay springs upward,
animates route height changes, respects
Reduced Motion, and supports interactive close. It does not use `.sheet`.

Set `isNested: true` for a child tray. A child owns its own presentation binding;
closing it preserves the parent's presentation and draft state. Keep a tray
mounted while its binding becomes false so the exit can complete before
`onDismiss`. Use one presenter per presentation and a new presenter after closing.
The `host:configuration:` convenience owns its presenter. For custom containers,
`VegaAccountView(presenter:)` remains available. The UIKit
`VegaAccountViewController` also presents the native tray, with `trayStyle` and
`isNested` options. Present it with `animated: false`; `close()` animates its exit
and then calls `onDismiss`.

The motion and layout follow Shapes' native tray pattern. This is reusable SDK
presentation; no Shapes application or Apps backend integration is included.
Device testing is still required for gestures, keyboard, accessibility, and visual
behavior. Compilation and state tests do not demonstrate visual parity.

The signing boundary also applies to these screens: an SDK shares the consuming
app's address space. Snapshots carry public metadata and opaque credential handles,
never private keys or PRF output. The recommended `VegaPasskeySoftwareSigner` uses
Rust client key generation, encrypted device-only records, and normal Apple
passkey PRF unlock before local signing. Decrypted keys enter host memory during
use; no complete zeroization guarantee is made. Apple PRF requires iOS 18/macOS 15,
Xcode 16+ / Swift 6, and a compatible passkey. This is the baseline for all
package products, including hardware providers and trays. Unsupported passkeys
fail closed without a Face ID-only fallback. Account passkey
authentication remains separate from the synthetic wallet proof. The optional
`VegaSecureEnclaveSigner` retains hardware ES256 custody; direct
`VegaSoftwareSigner` remains an advanced explicit-consent path. See the
[provider and build prerequisites](README.md).

## Presentation and host contract

The main-actor `VegaAccountModalHost` has three methods:

```swift
func getState() -> VegaAccountSnapshot
func getPresentation() -> VegaNativeSnapshot
func handle(_ action: VegaAccountAction) async throws -> VegaAccountActionResult
```

`getPresentation()` is the authoritative full native snapshot. Publish state there
before `handle` returns or throws. Returning `.presentation` alone does not update
the presenter; after every operation it reads the host again. Keep `getState()`
consistent with the snapshot's provider account state. Rich cookie/portal identity,
auth steps and wallet authority require their explicit native fields; a basic
account snapshot cannot supply them by inference.

Supply only supported capabilities and domain `supportedActions`. UI guards and
disabled buttons are presentation checks, not service authorization. The host must
validate the current session and identity, challenge, request/operation ID, expiry,
deployment, wallet, policy, and exact prepared payload before committing. Snapshots
contain public data only. Passwords, OTPs and other secret command inputs must not
be retained or logged. Encode money and large integers exactly in the designated
string fields; decoded display JSON cannot replace canonical policy bytes.

`contextId` identifies one login/presentation lifetime. Replace it on logout,
account replacement and same-account relogin. Call `presenter.refresh()` (or the
controller's `refresh(configuration:)`) immediately after external state changes,
including request replacement and operation progress. Do not wait for periodic
view refresh to invalidate a retired session. Close the old presenter/controller
when removing it; use a new presenter after closing.

Native reviews capture their displayed request/revision before approval. Editing,
request replacement or identity/wallet changes require review again. Host state
must confirm success; completion, retained transaction, agent artifact and passkey
verification are not inferred from a successful return. Cancellation invalidates
the presenter's late results and cancels its task. It does not undo submitted
transactions or server mutations. The host must honor cancellation, recheck its
own per-login generation at commit boundaries, and resume/reconcile retained
operations after uncertain outcomes. A failed status read is not permission to
send or enroll again.

The [iOS setup guide](../apps/docs/content/accounts/ios-sdk.mdx) describes the
account and wallet integration; the [UI guide](../apps/docs/content/accounts/ios-ui.mdx)
describes the presentation and host contracts. Signing/store tests and compilation do not verify these
screens on a signed device. Associated Domains, real passkey ceremonies, Keychain
prompts, VoiceOver, dynamic type, cancellation, and the consuming app's presentation
and transport still require integration validation.
