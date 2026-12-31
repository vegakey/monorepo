# TypeScript SDK usability review

Reviewed December 8, 2026. This records code review and local reproductions, not a certification of the SDK or deployed service.

## Changes implemented

- Root revocations use a distinct challenge domain and owner sequence. Delegate execution cannot stale them; any successful root operation invalidates previously signed revocations. Existing spending freshness checks remain.
- Hosted flows retain browser generation ownership across logout and account changes. Historical recovery cannot replace the current identity. Restore now honors its timeout and releases operation ownership.
- `formatSol(value)` and `formatTokenUnits(value, decimals)` complement `sol` and `tokenUnits`, using exact integer arithmetic. They omit trailing fractional zeros and do not round or localize.

```ts
import { sol, formatSol, tokenUnits, formatTokenUnits } from "@vegakey/sdk/passkey-wallet";

formatSol(sol("1.25")); // '1.25'
formatTokenUnits(tokenUnits("12.345", 6), 6); // '12.345'
```

The program, SDK and hosted transaction service must be upgraded together for the new revocation contract. Pending revocation approvals must be signed again. Wallet allocation sizes do not change. See [signature verification](../apps/docs/content/accounts/signature-verification.mdx).

## Recovery issues fixed

### One-time signing precedes deterministic size rejection

Previously, `approveRoot` called the Winternitz signer before checking the complete transaction. The durable signer correctly burns the old secret before producing a signature, so a locally oversized transaction could consume the key without broadcasting or invoking `beforeTransactionSubmit`.

A reproduction using the real durable signer and mocked RPC produced a 4,481-byte transaction rejected by the client's 4,096-byte limit. The signer ran once, persisted an 890-byte proof, and removed the reusable secret; broadcasts and journal callbacks were both zero. Reducing the action then failed because the key had already approved a different message. A second reproduction showed that retrying the same small action after simulation failure can also fail when refreshed chain time changes the signed expiry.

The client now measures the exact software Winternitz envelope and transaction before invoking the signer, and retains the final size check. It durably saves the authorization before signing and the assertion afterward. Explicit retries select `signer.authorizationRecoveryId`, preserve the original nonce/expiry/action, and reject changed intents or already confirmed authorizations. A missing proof after the irreversible key reservation still requires root revocation; the fix never restores or reuses a burned secret.

Evidence: [approval and submission](../packages/sdk/src/passkey-wallet-client.ts), [durable signer](../packages/sdk/src/passkey-wallet/winternitz.ts). Two executable reproductions confirmed the pre-fix behavior. This finding concerns the Winternitz path, not ordinary reusable keys.

### Inline authorization recovery

Wallet proofs are carried inline. Durable recovery retains software Winternitz authorization intents and exact signed transaction metadata without temporary proof accounts or rent cleanup. Reconciliation checks the retained transaction before a caller can approve another action.

## Recommended helper additions

These are proposals, not newly exported APIs. Existing `transfer`, `transferToken`, `preflight`, `execute` arrays, grant discovery and operation handles already cover their core workflows.

| Priority | Proposed API                                                                                                                          | Work it removes                                                                                                       | Contract                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | `createSolTransferInstruction(...)`, `createTokenTransferInstruction(...)`, `toWeb3Instruction(...)`, `toPasskeyWalletCpiAction(...)` | Repeated address conversion, transfer construction and portable/web3 mapping when composing atomic instruction arrays | Reuse token validation; require explicit accounts; keep runtime web3 imports in the client entrypoint                                   |
| 2        | `getNativeWalletSessionActions(state)`                                                                                                | Repeated UI conditions for review, activate, execute and reconcile buttons                                            | Advisory availability only; account for pending authorization delivery, closed state and unresolved operations; never replace preflight |
| 3        | `assessGrant(snapshot)`                                                                                                               | Repeated signer status, epoch, expiry and exhausted-budget checks                                                     | Return concrete reasons using verified snapshot chain time; an active grant does not authorize every instruction                        |
| 4        | `encodeTransactionIntent(intent)` / `decodeTransactionIntent(unknown)`                                                                | Handwritten BigInt/base64 serialization and recovery validation                                                       | Versioned bounded data, signature-to-wire validation and preserved commitment; host owns storage and account binding                    |
| 5        | `createWinternitzSignerConfiguration({ client, signerAddress, credential, store, lock })`                                             | Repeated trusted current-key lookup and signer configuration                                                          | Never enroll, activate or replace a key implicitly                                                                                      |

Examples already contain the duplication: [session action controls](../examples/shared/wallet.ts), [transaction and transfer integration](../apps/playground/src/owner-execution.ts), and [grant execution context](../apps/playground/src/grant-execution-context.ts).

Structured simulation errors would also help: expose a stable code, instruction error and logs instead of requiring consumers to parse message strings. They must not imply that retrying a one-time signer is safe.

## Validation boundaries

The SDK package passed clean consumer installation, TypeScript compilation, browser bundling, ESM/CommonJS imports and SSR/browser-global-free import checks. The formatting helpers have exact round-trip tests across all supported decimal counts and unsigned 64-bit boundary values. Recovery findings used real SDK signing and lifecycle code with mocked RPC; browser authenticators and live deployment behavior were not exercised by those reproductions.

Recovery integration: browser defaults require strict IndexedDB and Web Locks. Node/custom hosts supply `recovery: { store, lock }`; no volatile fallback is used. Retain the client recovery store alongside the separate Winternitz key store. See [the API and retry contract](../apps/docs/content/accounts/onchain/approval-recovery.mdx#one-time-approval-recovery).

Validation after the recovery changes: SDK build, all 1,083 SDK tests (40 files) plus two final locking regressions, workspace typecheck, documentation example validation and packed consumer checks passed. A real Chromium check exercised strict IndexedDB commits, independent store instances, defensive copies, duplicate/missing record rejection, scope isolation and concurrent Web Locks. Vitest still emits its existing shutdown warning after successful tests.
