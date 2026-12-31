# Vega iOS example

A native iOS example for the grant packet. The Shapes welcome artwork, palette,
typography, address controls, onboarding styles and tray foundations are duplicated
into [ShapesScaffold](ShapesScaffold/SOURCE.md). The app uses this repository's
[VegaKey Swift package](../../ios), with no dependency on the Shapes checkout.

The example supports passkey signup/sign-in, explicit session restoration, wallet
setup, balances, receiving, reviewed SOL transfers, retained-operation activity,
and sign-out. VegaKey owns the account service, Keychain credentials, passkey
ceremonies, payment review and transaction recovery. No Privy, Google, Apple OAuth,
Stripe or Shapes service credentials are included. Shapes' trading, chat, funding
and agent services are outside this extracted scaffold.

## Open and build

Requires Xcode 16+ with the iOS 18 SDK and Swift 6 toolchain, Python 3, and `just`.
The target uses Swift 5 language mode. Building the SDK's native artifact also
requires Rust/rustup and its Apple targets; see [native setup](../../ios/native/README.md).

```sh
cd examples/ios-app
just native     # Build ../../ios/native/VegakeyNative.xcframework if missing
just build      # Generate project and compile for a generic simulator; no signing
just open       # Open Vega.xcodeproj
```

The Xcode project and shared `Vega` scheme are checked in. `just generate`
regenerates them deterministically after adding Swift files or asset catalogs;
it needs no XcodeGen installation. SwiftPM references `../../ios` locally and links
`Vegakey` and `VegakeyUI`. Choose your signing team in Xcode for device use.

## Configure a real passkey environment

[Config/Example.xcconfig](Config/Example.xcconfig) contains loopback development
defaults. Create the ignored `Config/Local.xcconfig` for your deployment:

```xcconfig
// $() preserves double slashes through xcconfig's comment parser.
VEGA_ACCOUNT_API_URL = https:/$()/api.your-domain.com/api/v1/account
VEGA_RELYING_PARTY_ID = your-domain.com
DEVELOPMENT_TEAM = YOUR_TEAM_ID
```

Use a domain you control. The SDK pins the native origin to
`https://<VEGA_RELYING_PARTY_ID>`. The backend's passkey RP ID must match, and both
its trusted HTTP origins and allowed passkey origins must include that exact
origin. In this repository's API runtime, set
`VEGAKEY_ACCOUNT_PASSKEY_RP_ID=<RP_ID>` and
`VEGAKEY_ACCOUNT_ORIGIN=https://<RP_ID>` for the native demo environment. Start
the configured API with `just api-dev` from the repository root. See the
[repository setup](../../README.md) for PostgreSQL, migrations and the local wallet
deployment/sponsor services.

Keep the wallet's allowed origin policy consistent with that native origin.
Changing the RP or origin does not migrate an existing wallet binding; use a
fresh demo account/wallet when setting up a different environment.

The standard browser defaults use `https://account.vegakey.localhost` with a parent
RP of `vegakey.localhost`; that does **not** automatically allow the native
origin `https://vegakey.localhost`. The checked-in loopback configuration is a
build/development starting point, not a working signed-device passkey setup.

The app entitlement is `webcredentials:$(VEGA_RELYING_PARTY_ID)`. Serve an Apple
App Site Association document over HTTPS at the RP domain's
`/.well-known/apple-app-site-association`, including the signed app identifier:

```json
{"webcredentials":{"apps":["YOUR_TEAM_ID.com.vegakey.vega"]}}
```

Enable Associated Domains for that App ID and provisioning profile. If you change
the bundle identifier, update the association document too. Apple must be able to
resolve and validate the association; `.localhost` alone cannot establish that
for a physical device. See the [SDK setup guide](../../apps/docs/content/accounts/ios-sdk.mdx).

The current account-wallet backend supports a **local Solana deployment**. The
example starts with Localnet presentation metadata and displays the wallet's
reported network once connected. An HTTPS account API can front that local
ledger; it does not establish Devnet support. On a physical iPhone,
`127.0.0.1` points to the phone, so supply a reachable HTTPS API URL.

## Record the demo

1. Start the account API and its configured local ledger, program and sponsor.
2. Run the signed app with a validated Associated Domain. Create an account and
   complete Apple's passkey ceremony. Wallet setup may require another approval.
3. Check the wallet address and reported network. Fund that wallet on the same
   local ledger using the repository's existing funding workflow; refresh balance.
4. Receive funds, then send a small SOL amount to a second local wallet. The SDK
   displays recipient/amount review before its passkey approval and submission.
5. Open Activity and record the actual transaction outcome. If submission is
   uncertain, reconcile/resume the retained operation instead of starting another
   transfer. Acknowledge a terminal operation through the SDK screen.
6. Sign out, sign back in, and relaunch to demonstrate restoration without an
   automatic passkey prompt. Cancel a passkey prompt and verify the error/retry UI.

Wallet setup failures preserve a signed-in identity: use **Set up wallet** to retry
with the original passkey. The example shows unavailable balances and service
errors directly; it does not substitute fixture funds or transaction receipts.

## Validation status

Swift syntax, project structure, resource references and configuration can be
checked in the current checkout. This machine has Xcode 15.3 / iOS 17.4, so a full
iOS 18 build and signed-device passkey/payment run remain outstanding. The build
preflight reports that toolchain requirement. This source is an example app
integration, not evidence of an installed release, recorded payment, or grant
acceptance. Attach the signed build, recording and transaction receipts after
running the checklist above.
