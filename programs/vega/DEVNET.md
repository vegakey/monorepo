# Devnet deployment with the shared program identity

The wallet program was deployed and verified on Solana Devnet on 2026-12-31.
The executable program's on-chain bytecode matches the artifact SHA-256 below.
Localnet and Devnet use the same retained program identity with separate account
state on each network.

| Deployment binding | Value                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Program ID         | [`54rAjxvhWJXsNns9a8dbapVLmsHppxbe9MmYSuZSE7E8`](https://explorer.solana.com/address/54rAjxvhWJXsNns9a8dbapVLmsHppxbe9MmYSuZSE7E8?cluster=devnet) |
| ProgramData        | [`7cVaE7yQNhGMeUDK56g2TLAmyZ6Yc2pAg1UTMbtqNbyE`](https://explorer.solana.com/address/7cVaE7yQNhGMeUDK56g2TLAmyZ6Yc2pAg1UTMbtqNbyE?cluster=devnet) |
| Devnet genesis     | `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`                                                                                                    |
| Artifact SHA-256   | `565845267d8635413870cdb953969f46f6b9f7ca6de561697bf2063e3a089f40`                                                                                |

`just program-deploy-devnet` builds and plans a deployment of the current wallet
program to real Solana Devnet. It sends transactions only with `--execute` and
the program address and SHA-256 from a reviewed plan. This deploys the SBF program;
it does not configure or deploy the Account API, portal, sponsorship, browser SDK
or iOS app. The
[account wallet runtime](../../packages/server-runtime/src/api/auth/account-wallet-runtime.ts)
supports separately configured Localnet and Devnet deployments. The Playground
network selector routes account wallet requests to that network's server-owned
configuration. Set `VEGAKEY_ACCOUNT_WALLET_DEVNET_PROGRAM_ADDRESS` to the verified
program and provide a funded Devnet payer or sponsor using the
`VEGAKEY_ACCOUNT_WALLET_DEVNET_*` settings in [`.env.example`](../../.env.example).
Devnet setup never uses the Localnet faucet or Surfpool Clock override. Deploying
the program alone does not verify hosted web or iOS flows end to end.

Install the workspace dependencies (`just install`), Just, Rust, and the Solana
CLI including `cargo-build-sbf`. Use the repository build toolchain
(`cargo-build-sbf` 4.5.0 / platform-tools v1.57). Supply your own **funded Devnet
fee payer** as a 64-byte JSON keypair file. The payer also remains the program's
upgrade authority. Keep that file private and back it up. The script never asks
for an airdrop and never changes the global Solana CLI configuration.

Localnet and Devnet share the canonical program identity from
`programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json`. Devnet requires
this existing key; if it is missing, run `just program-build` to create the local
build key, or restore the existing key to preserve its program ID. Devnet does
not generate a separate program identity. During planning, the script retains a
private copy at `.vegakey/devnet/shared-program-keypair.json`, checks that the
source and retained copy resolve to the same program ID, and uses the retained
copy for deployment. Keep both keys private and backed up. Sharing a program ID
does not share on-chain state between Localnet and Devnet.

```sh
# Read-only network/runtime checks and unsigned simulation; no files or funds changed.
just program-deploy-devnet --payer /absolute/path/to/devnet-payer.json --check

# Build the current source and write a plan. No transactions are sent.
just program-deploy-devnet --payer /absolute/path/to/devnet-payer.json \
  --max-sign-attempts 20

# After reviewing the plan, explicitly execute its identity and artifact hash.
just program-deploy-devnet --payer /absolute/path/to/devnet-payer.json \
  --max-sign-attempts 20 \
  --execute --expect-program PROGRAM_ADDRESS_FROM_PLAN \
  --expect-sha256 SHA256_FROM_PLAN
```

Each plan records a receipt and uses up to 10 signing attempts by default (the
previous default was 2). Set `--max-sign-attempts N` to an integer from 1 through
50 to choose a different limit; the selected value is retained in the receipt.
More signing attempts do not guarantee that uploads through a public RPC will
succeed. Solana's public Devnet endpoint is rate limited
([cluster documentation](https://solana.com/developers/docs/references/clusters));
for uploads, consider a dedicated Devnet endpoint with `--rpc`.

Upload writes use the Solana CLI's normal validator TPU transport by default
(`--transport tpu`). Earlier versions of this wrapper forced `--use-rpc`, sending
all upload writes through the selected RPC. Use `--transport rpc` explicitly if
your network blocks outbound QUIC to validators or your provider requires RPC
submission. The selected transport is printed in the plan and stored in each
receipt; specify it again when executing. Both modes still use the verified
Devnet RPC for network checks, blockhashes, confirmations and final verification.
Changing transport can help a stalled upload, but does not guarantee delivery.

To recover an interrupted upload, resume the failed run's receipt. Resume defaults
to a plan and sends no transactions. It reuses the exact recorded artifact after
validating its hash (it does not rebuild), and reuses the existing funded upload
buffer. The original receipt is preserved; the resumed run writes a new receipt
with lineage to the source run. For example:

```sh
# Inspect the recovery plan; replace the explicit placeholder with the receipt path.
just program-deploy-devnet --payer /absolute/path/to/devnet-payer.json \
  --resume /absolute/path/to/receipt.json

# Execute only after reviewing that new plan and its recorded identity and hash.
just program-deploy-devnet --payer /absolute/path/to/devnet-payer.json \
  --resume /absolute/path/to/receipt.json --execute \
  --expect-program PROGRAM_ADDRESS_FROM_PLAN \
  --expect-sha256 SHA256_FROM_PLAN
```

`--resume` cannot be combined with `--check`. Execution still requires
`--execute`, `--expect-program` and `--expect-sha256`. Recovery validates the
recorded Devnet genesis, the same payer and program identity, buffer ownership
and authority, and the locally retained artifact path to prevent unrelated
recovery. The funding estimate excludes funds already held by the existing
buffer. Resume the current failed upload buffer; do not discard it or allocate a
new one. If that buffer has already been closed, recovery is rejected. If the
exact program is already present and verified, the workflow can confirm it
without spending again.

Each invocation defaults to `https://api.devnet.solana.com`. To use your own
dedicated Devnet provider, add `--rpc https://your-devnet-provider.example` to
**each** command.
HTTPS is required, redirects are rejected, and the returned genesis must equal
`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`. Mainnet, Testnet and localnet are
rejected. RPC providers remain trusted: a malicious provider can lie about its
network. Receipts store only the RPC origin; preserve the full URL separately if
it contains a private API key. Solana deployment subprocess output is captured;
on failure, its exit code and diagnostics are printed and saved in the receipt's
`failureReason`, with URLs and RPC query values redacted. Recovery uses the
retained receipt, buffer and keypair paths.

The script verifies the active `txv1` and SBPF v3 feature accounts and successfully
simulates an unsigned v1 Memo transaction larger than 1,232 bytes using the SDK's
explicit resource limits. These checks run again immediately before deployment.
The payer must be funded even for simulation. An unsupported runtime, old RPC,
missing tool or failed simulation stops the workflow. The
[Solana v1 upgrade guide](https://solana.com/upgrades/larger-transaction-sizes)
describes the public runtime requirements; the script checks the selected RPC on
every run instead of inferring support from a version string.

Devnet build output and deployment state stay isolated under the already ignored
`.vegakey/devnet/` directory:

- `shared-program-keypair.json`: private retained copy of the canonical Localnet
  program key. Its program ID must agree with the source key.
- `cargo/`: isolated Cargo output. The existing `just program-build` recipe runs
  with separate `CARGO_TARGET_DIR` and `SBF_OUT_PATH` values.
- `runs/<id>/build/`: each run's current SBPF v3 artifact and build keypair.
  Deployment always uses `shared-program-keypair.json` explicitly.
- `runs/<id>/receipt.json`: status, program and ProgramData addresses, Devnet
  genesis, artifact hash/path, payer/upgrade authority, runtime checks and funding
  estimate. Only `deployed-and-verified` confirms the executable bytes and upgrade
  authority were read back successfully. `planned` is not proof of deployment.
- `runs/<id>/buffer-keypair.json`: explicit upload buffer retained for recovery if
  an execution starts. No generated recovery phrase is logged.

If migrating from the separate Devnet identity workflow, leave the legacy
`.vegakey/devnet/program-keypair.json` and all old run directories and receipts
intact for recovery. The legacy key is no longer selected for deployment. Old
plans that reference the separate program ID must be regenerated using the shared
identity before execution. Preserve old pending or `uncertain` receipts along
with their program keys, buffer keys and build artifacts; resolve any partial
upload against the program ID and endpoint recorded for that run before retrying.
A new shared-identity plan does not resolve or supersede an old pending upload.

The funding check includes program, ProgramData and temporary buffer rent plus a
1,000,000-lamport fee reserve. It is a conservative estimate, **not a spending
cap**. Upload fees depend on the artifact and network; unused buffer rent is
normally reclaimed by the loader on success. Review the printed estimate and your
balance before executing. Priority fees are explicitly zero and signing retries
are limited. No cleanup or additional spending happens automatically after an
error.

If deployment or verification fails, the receipt becomes `uncertain`: some
transactions may already have landed. Keep all keys and artifacts, inspect the
program and buffer with the Solana CLI against the same verified Devnet endpoint,
and resolve the partial upload before retrying. A leftover `deployment.lock`
requires checking that no process is active before removing the lock. Do not
delete a retained program keypair or recovery buffer to hide an uncertain result.

Existing programs are accepted only when their executable bytes and payer-owned
upgrade authority match exactly; that case verifies without spending again.
Automatic upgrades and authority changes are deliberately unsupported. Current
program deployment success does not prove passkey wallet initialization,
cryptographic authorization, payments, sponsorship, the hosted application or iOS
flows work on Devnet. No such end-to-end test is run by this script. Use the
verified receipt's `programAddress` and `genesisHash` as the deployment bindings
when separately configuring and testing those consumers.

Safety tests use fake RPC and subprocess runners; they send no transactions:

```sh
just program-deploy-devnet-test
just program-scripts-check
```
