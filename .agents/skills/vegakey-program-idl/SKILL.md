---
name: vegakey-program-idl
description: Read, integrate, verify, or change the Vega wallet Codama IDL and generated TypeScript/Rust wire clients. Use for instruction bytes, account order, codecs, explicit program addresses, generated builder errors, wire compatibility, or intentional schema/client regeneration.
---

# Vega program IDL and wire clients

This skill requires a matching Vegakey repository checkout. If installed outside that checkout, locate the checkout first (use the workspace context or ask for its path), verify its SDK/program version matches the integration, and run all source inspection and verification commands from its root. Relative Markdown source links assume this skill lives at `.agents/skills/vegakey-program-idl/`; when installed elsewhere, resolve those links against that location in the checkout. This skill is not a standalone published SDK installer.

Read [program clients](../../../apps/docs/content/accounts/program-clients.mdx) first. Prefer `@vegakey/sdk/passkey-wallet` and `/client` when those public SDK surfaces cover the operation; use raw clients for wire-level integration and program callers. Route browser approval, hosted identity and React tasks to the [TypeScript skill](../vegakey-typescript-sdk/SKILL.md). Never infer deployment availability from an API or generated artifact.

## Source of truth and generation

The program is a custom fixed little-endian wire protocol, not Anchor. Runtime behavior lives in [Rust instruction parsers/handlers](../../../programs/vega/src/instructions) and [state layouts](../../../programs/vega/src/state). The maintained Codama model is [scripts/lib/wallet-idl.ts](../../../programs/vega/scripts/lib/wallet-idl.ts); maintain it against the Rust protocol when changing wire behavior. It is not extracted automatically from Rust.

1. [generate-idl.ts](../../../programs/vega/scripts/generate-idl.ts) calls `createWalletIdl`, formats JSON and writes/checks exactly [programs/vega/idl/passkey_wallet.json](../../../programs/vega/idl/passkey_wallet.json).
2. [generate-clients.ts](../../../programs/vega/scripts/generate-clients.ts) consumes the committed JSON, **not** the model directly. It renders with Codama JS/Rust visitors and applies [adapt-clients.ts](../../../programs/vega/scripts/lib/adapt-clients.ts). Deterministic customizations belong in that pipeline, not hand edits to generated output.
3. Output is [TypeScript src/generated](../../../programs/vega/clients/typescript/src/generated) and [Rust src/generated](../../../programs/vega/clients/rust/src/generated). TypeScript package entrypoint is `src/generated/index.ts` ([manifest](../../../programs/vega/clients/typescript/package.json)); Rust [lib.rs](../../../programs/vega/clients/rust/src/lib.rs) re-exports generated modules. Inspect accounts, instructions, types, errors, programs and event modules as needed.

Read existing artifacts for integration work; do not regenerate them just to consume them. For an intentional protocol change, update Rust and the model/adaptations coherently, then run from root:

```sh
just program-generate-idl
just program-generate-clients
just program-generate-check
just program-scripts-check
just program-clients-check
just program-clients-test
```

[justfile](../../../justfile) defines each recipe; [package.json](../../../package.json) has `program:generate-idl`, `program:generate-clients`, `program:generate:check`, `program:scripts:check`, `program:clients:check`, `program:clients:test` wrappers. `program-generate-clients` alone does not first refresh JSON. `program-generate-check` checks IDL then regenerates clients into temporary trees for comparison. [generate.ts](../../../programs/vega/scripts/generate.ts) runs both stages and accepts `--check`. The generic `just build` regenerates and compiles; use `just program-build` for SBF compilation without those regeneration prerequisites. Do not deploy to verify a schema edit.

## Runtime address and minimal builder usage

`VegakeyWireSchema11111111111111111111111111` is the model's schema placeholder, not a deployment. Neither generated client exports an execution default or establishes a global program ID. Obtain and verify the runtime network/program configuration and pin artifacts compatible with it.

The local TypeScript package `@vegakey/passkey-wallet-generated` is private, not a published installation target. It uses `@solana/kit` and `@solana/program-client-core` 8.6.0. With this local package/artifact available, the legacy execute builder can be wrapped as follows:

```ts
import type { AccountMeta, Address } from "@solana/kit";
import { getExecuteInstruction } from "@vegakey/passkey-wallet-generated";

export function buildExecute(
	wallet: Address,
	payload: Address,
	programAddress: Address,
	remainingAccounts: readonly AccountMeta[],
) {
	return getExecuteInstruction({ wallet, payload }, { programAddress, remainingAccounts });
}
```

See [generated execute.ts](../../../programs/vega/clients/typescript/src/generated/instructions/execute.ts): every `get…Instruction` builder requires a second configuration argument with `programAddress`; remaining accounts are appended as supplied. This example only constructs bytes/metas; the caller must prepare a compatible payload, proof, account tail and transaction. Inline variants omit the legacy payload account.

Rust's local crate is `vegakey-passkey-wallet-client`, import `vegakey_passkey_wallet_client`, with `publish = false`. Set `program_address` on the instruction account struct, then call `instruction` or `instruction_with_remaining_accounts`; see [execute.rs](../../../programs/vega/clients/rust/src/generated/instructions/execute.rs). Raw remainder arguments use `spl_collections::TrailingVec`, constructed with `Vec::into()`. Rust omits RPC fetch helpers, fluent builders and CPI builders. Its ordinary instruction structs can still be used with `invoke_signed` where program entry rules permit.

## Preserve the complete operation contract

- Generated TS account fetchers decode supplied RPC results; codecs and parsers do not perform complete authorization, derive the vault, select deployment, construct proofs, fund, simulate, submit or confirm. Permission-parent helpers do not establish ownership, canonical PDA derivation, policy hashes or active authority. Use SDK validators and current finalized state.
- Match the [operation-specific account table](../../../apps/docs/content/accounts/program-clients.mdx) rather than recycling one tail. Root single execution appends vault, executable target, exact signed action accounts; root batch appends vault and signed batch table. Scoped signer execution adds writable policy/readonly control after the signer before the execution tail. Management operations have their own tails.
- ES256 authorizers require canonical readonly Instructions sysvar **last**, after all other operation accounts, plus a matching canonical secp256r1 verifier immediately before the wallet instruction. Select this by the actual authorizer, root or added signer. Winternitz signer records must be writable on activation and execution because each installs a successor key.
- Never mark the vault as an outer signer. Its signed inner-action signer bit is synthesized during CPI; outer writability must still cover the action. Preserve exact account order and per-call privileges.
- Only native grant execution tags `23`/`24` accept CPI entry; root, crypto signer, session and management operations require top-level entry. A native transaction authority signs the exact transaction; a PDA authority needs its controlling program's `invoke_signed` and validated seeds. An arbitrary off-curve address is insufficient. Native builders declare wallet, authority, signer record, policy, control and vault, so their remaining tail begins with the executable target (or batch table), not another generic root tail.
- An immutable nonzero signer policy pointer requires scoped execution even after policy closure. It never restores unrestricted authority. Use the SDK permission builders for conditional ordering and policy sequences.
- The high-level RPC client uses a separate web3.js v3 transport, requires explicit `rpcUrl`, `genesisHash`, `programAddress`, `domain`, and owns nonce/proof handling, simulation, submission and recovery. Native external signers preserve message/signatures and never submit in the callback. Current transport uses v1 transactions with explicit resources and a 4,096-byte wire limit; a generated instruction alone does not satisfy those constraints.
- Verify event emitting program and successful finalized transaction before accepting decoded records as state transitions. Pin schema/client artifacts to the actual deployment's tags, policy encoding, layouts and proof transports; a moving source branch is insufficient. Consult [availability](../../../apps/docs/content/accounts/sdk-platforms.mdx#integration-options); no production deployment or published package is implied.

## Verification scope

For read-only integration, inspect the exact generated builder/codec and use existing consumer typechecks/tests without writing artifacts. For intentional generation changes, the commands above check deterministic output, TypeScript scripts, TypeScript/Rust clients, and wire compatibility tests. `just program-check` checks Rust program targets; `just unit-test` runs native wire/cryptography tests. SBF/runtime changes may also need `just program-build` and `just program-test` (inspect requirements in the justfile). `--check` needs installed Bun/Codama/formatting tools, including `rustfmt`; missing tools are a validation blocker, not permission to silently rewrite artifacts. Review generated diffs and report exact checks, limitations and any pre-existing dirty files without overwriting concurrent work.
