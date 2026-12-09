# Verify Vega against a trusted runtime

The verification goal is Vega's authorization and state-transition correctness,
assuming correct SVM execution. Proving the SVM interpreter, loader, CPI engine,
System Program or transaction processor is outside this project's proof scope.

This document defines the new proof boundary. It is a plan, not a completed
composition theorem. [STATUS.md](STATUS.md) records the available evidence.

## Statement to prove

For every admitted runtime input and well-formed initial Vega state, every
outgoing invocation emitted by the actual Vega code is authorized by the
selected execution mode and matches the validated request. If Vega returns
success, its own state changes and required observations satisfy that mode's
postcondition. Failed enclosing transactions do not commit those application
changes, by the assumed runtime contract.

Authorization is a safety property. An authorized request may still fail because
of a callee error, insufficient funds, a borrow failure or exhausted compute.
Trusted/full execution intentionally permits broader effects than direct
transfer mode; its theorem must state the authority actually delegated.

## Explicit trusted boundary

| Assumption                                                                                                                                                                  | What Vega must still prove                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The SVM supplies authentic account identities, owners, privileges, sysvars and invocation context, enforces its account access rules, and faithfully executes program code. | Validate the supplied accounts against the intended wallet, signer, grant, control and vault; reject inappropriate aliases, owners, sizes and privileges.                                         |
| `invoke_signed` executes the supplied instruction under the supplied privileges and derives additional PDA signers from the calling program ID and seed bytes.              | Construct the exact target, account order, flags, data and seeds. Show that the only forwarded signer authority is the authority the operation permits.                                           |
| Account access and CPI synchronization obey the selected SVM/Pinocchio ABI contract.                                                                                        | Establish borrow validity, release borrows before CPI, bind observations to the same accounts, and account for all state a permitted callee can change.                                           |
| A failed enclosing transaction discards application state changes. Runtime fee and durable-nonce bookkeeping are outside that state projection.                             | Propagate relevant errors and prove the appropriate conditional result at the invocation boundary. Do not claim rollback merely from a local helper returning `Err`.                              |
| The pinned Rust compiler, capture semantics and dependency contracts faithfully connect the proved source behavior to execution.                                            | Bind each proof to the actual production source, exact contract and toolchain. Keep the source-to-deployed-artifact connection explicit; a source proof alone does not certify a deployed binary. |
| Hashing, PDA derivation and signature primitives satisfy their stated functional/security contracts.                                                                        | Prove the exact bytes, domains, keys and results Vega uses. Cryptographic unforgeability is a separate assumption from correct SVM execution.                                                     |

These are named interface assumptions, not an unrestricted assumption that
“Vega behaves correctly.” An assumed external operation must list its inputs,
possible failures, permitted writes and observable results. SVM release/feature
selection, Pinocchio version and compiler/capture pins belong in its manifest.
Generic runtime correctness does not imply that an arbitrary called program
implements a transfer. Such callees remain adversarial within their capabilities.
Assuming an official System/Token Program's functional contract, when needed,
must be declared separately and tied to its identity/version or upgrade policy.

Solana's [CPI documentation](https://solana.com/developers/docs/core/cpi)
describes privilege forwarding and PDA signing. Its
[transaction documentation](https://solana.com/developers/docs/core/transactions)
describes atomic execution and fees on failure. These motivate the interface;
they are not a machine-checked runtime refinement or a substitute for pinning it.

## Source boundary and proof shape

Use a small abstract runtime interface for account reads/writes, clock/context
queries and CPI. Model an outgoing CPI as a trace event containing the program
ID, ordered account identities, writable/signer bits, instruction bytes and PDA
seeds. The trace is proof instrumentation, not a new on-chain log format.

An external call may fail or return any state allowed by its declared contract.
For an arbitrary target, success alone says nothing about a requested transfer.
Use the actual post-CPI checks to derive the direct-mode balance property.
Do not put those balance postconditions into the generic CPI assumption.

Prove refinement of the production Rust to this interface, using Anneal where
it supports the code. An independently written Lean executor or Rust model is
not sufficient evidence of production correctness. If account/CPI operations
cannot yet be represented, add narrowly specified external-operation summaries
or a behavior-preserving extraction of the production core. Review that bridge
before extending helper proofs. Never assume an entire Vega validator or
executor satisfies the very property being proved.

The composition theorem should expose four obligations:

1. **Input and authority binding:** wire decoding, account identities and
   layout, selected authority, signature/runtime-signer checks, nonce, expiry,
   revocation and policy interpretation.
2. **Invocation authorization:** every CPI trace event matches the validated
   action, carries only permitted accounts/privileges, uses the canonical vault
   signer seeds for scoped execution, and is covered by the mode's policy and
   budget. Other operations have distinct permitted signers: account creation
   uses grant/control PDA seeds and a payer; root batch can forward permitted
   runtime signers. Prove each route's actual authority contract.
3. **State transition:** exact nonce/sequence/counter writes, lock acquisition
   and successful release, protected-account frame, and required balance/token
   metadata observations. Prove actual offsets and aliases, not just arithmetic.
4. **Failure composition:** propagated errors and the runtime's conditional
   commit rule. Intermediate execution may already have written counters or
   emitted earlier CPIs. A caller may catch a CPI error, so a local `Err` must
   not silently become a claim that the enclosing transaction failed.

Logs are observations, not a commit certificate. Failed executions can have
observable logs. Resource exhaustion remains a possible failure; helper
termination proofs do not guarantee successful execution within a compute budget.

## First complete slice

Start with the current native-authority single-call route: raw tag `23`,
direct policy mode, one nonzero SOL transfer. This avoids signature-parser,
token-extension and batch-loop complexity while still proving a real public
grant execution path. Other modes and routes must remain explicitly uncovered.
Raw tag `23` also accepts other modes; the theorem must classify those inputs
as outside this slice rather than claim all successful tag-23 calls transfer SOL.

The production path is:

- [`entrypoint.rs`](../src/entrypoint.rs): dispatch and wallet lock check.
- [`instructions/native.rs`](../src/instructions/native.rs): runtime authority,
  account binding, inline envelope and deadline checks.
- [`permissions/execute.rs`](../src/permissions/execute.rs): grant selection,
  validity/revocation/sequence checks, call resolution, privileges, complete
  preflight charging, account publication, CPI construction and postchecks.
- [`state/`](../src/state/): actual wallet/signer/grant/control/vault decoding,
  canonical PDA checks and state writes.
- [`permissions/policy.rs`](../src/permissions/policy.rs) and
  [`policy_core.rs`](../src/permissions/policy_core.rs): production policy parser
  and native-recipient decisions needed by this slice.

The first theorem must cover rejection paths for arbitrary legal runtime
arguments within its declared slice, not assume that validation already
succeeded. Include malformed actions, wrong accounts, inactive/expired/revoked
grants, stale sequences, missing signer privilege, insufficient allowances and
callee/postcheck failures. It may assume an
explicit initial Vega state invariant; proving initialization and every
administrative transition preserve that invariant is a later lifecycle proof.
It must not assume the grant is authorized to execute.

The accepted account layout is `[wallet, authority, signer record, grant,
control, vault, System program, vault, recipient]`. Both vault positions denote
the same account cell with runtime-merged privileges. The memory model must
preserve that intentional alias; assuming all input positions are distinct
would exclude normal execution. The native route proves authority under the
stored runtime-signer grant, not separate human or cryptographic consent to
each action. The recipient need not be System-owned or have empty data.

On success, prove that exactly the intended single System Program transfer was
requested with the intended amount, vault and recipient; recipient policy and
budget allowed it; the observed balances match the exact debit/credit; the
wallet nonce and grant sequence advanced once; finite budgets decreased by the
specified charges; protected state is framed; and the wallet lock is clear.
State this at Vega's immediate return boundary: later enclosing instructions
can change balances. Bind the writes to wallet nonce bytes `16..24`, lock byte
`8`, grant sequence bytes `104..112` and the eleven staged counters at
`112..200`. Preserve immutable bindings/policy, signer/control state and the
wallet's root replay lane. Include the final vault PDA, System ownership,
empty-data and nonexecutable checks.
Before any invocation, prove authority and policy checks and the state needed
to protect the call. A rejected or failed attempt gets the appropriate trace
and conditional commit statement, not an unconditional “no effects” theorem.

## Work order and completion gates

1. Repair the current-source `root-nonce` and `policy-checks` receipts. Reuse the
   existing budget, transfer-check, equality and binding helper proofs where
   their exact inputs/contracts match. Do not count them as caller proofs.
2. Validate the source-to-runtime-interface bridge on one actual account
   observation and the exact production CPI constructor. This is the early
   feasibility gate; do it before generating more supporting loop lemmas.
3. Close the native single-SOL slice above. Review assumptions, actual-source
   refinement, rejection coverage and success/error composition together.
4. Extend to batch execution, token transfers and policy modes, then inline
   cryptographic authorities and grant/admin lifecycle invariants. Reuse the
   interface and completed slice instead of re-proving runtime internals.

Each completed slice needs source/toolchain/dependency hashes, its exact public
theorem, an assumption list, no unfinished proofs or undeclared axioms, and a
successful kernel check under the chosen proof toolchain. Add adversarial SVM
tests for the boundary contract and ABI integration; tests supplement the proof.

Interpreter, loader, account serialization, bank commit and official program
implementation proofs are outside this project. Their former local proof
packages and runner commands have been removed. Keep the explicit runtime
assumptions and Vega's adversarial-input, authority, account-binding and state
proofs; those establish that Vega uses the trusted runtime safely.
