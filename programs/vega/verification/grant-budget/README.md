# Grant budget state transitions

Status: the production memory proof and batch model passed the pinned stock
Anneal verifier with `selected_unit_verified`, exact claim type, successful
kernel replay, no taints and no specification warnings. The receipt binds the
current Rust source, specification, model, proof and request; rerun after edits.

## Production boundary

The executor uses `src/state/grant_budget.rs::charge_budget` for the transaction
counter, native SOL allowance and each selected finite token-rule allowance.
These calls mutate the invocation's working counters. The executor validates
every call before copying working counters into the grant account, and its
second pass executes CPI without charging them again.

`Spec.lean` requires the following for every valid Rust mutable reference and
typed amount, including a counter at any aligned offset in a larger allocation:

- Acceptance exactly when the counter is unlimited or the amount fits.
- For a bounded accepted charge, `final + amount = initial` in natural-number
  arithmetic, with a valid `u64` final value.
- For rejection or unlimited use, equality of the entire caller memory.
- Preservation of allocation order, metadata, sizes and every byte outside the
  eight-byte counter. A bounded accepted write stores the exact little-endian
  final value.
- No faults or aborts, termination, and an actual normal-return witness.

Zero charges are valid state transitions. Transfer authorization separately
rejects zero amounts. The helper preserves unlimited counters even if their
input is nonzero; canonical stored policy state is a separate invariant.

## Batch model

`Model.lean` connects its single-charge relation to `Spec.chargeRelation` and
proves arbitrary-list budget conservation, exact exhaustion, prefix safety,
concatenation composition and preservation of unlimited counters. Totals use
natural numbers and cannot wrap at `u64::MAX`.

Its invocation relation charges the transaction counter once independently of
the asset-call list. Its publication model discards a candidate on rejection,
including candidates containing earlier successful local debits.

These are client theorems about specified charges and staged publication. They
do not prove that the Rust executor visits every call, selects the right lane,
charges exactly once or publishes the correct account bytes. The production
loop and its eleven-lane mapping remain outside this unit. A failed individual
charge preserves its entry memory; a later failure does not undo earlier local
charges by itself.

## Remaining grant policy obligations

Complete enforcement still needs a production-linked proof of canonical policy
decoding and immutable binding, recipient and mint selection, trusted program
and instruction-prefix membership, privilege confinement, correct batch/lane
selection, and account writes. CPI effects require Vega's exact invocation and
postcheck proofs under explicit runtime/external-program contracts. Correct
runtime execution and failed-transaction rollback are assumed, with fee and
durable-nonce bookkeeping outside the application-state projection. Vega's
error propagation and conditional state-transition composition remain open;
see the [verification strategy](../STRATEGY.md). Signature and native-authority
binding remain separate authorization obligations.

The pinned Anneal profile refuses the full executor's reference-bearing policy
and account structures. This memory unit uses experimental Profile v2, whose
semantic assumptions must be reviewed in its receipt. Entry references must be
valid, initialized and aligned; mutable-reference disjointness is checked. The
profile has no Stacked or Tree Borrows aliasing model. This unit uses a single
mutable reference and no heap allocation. An untainted receipt does not remove
these experimental assumptions. Its claims concern MIR
for `x86_64-unknown-linux-gnu`, with no deployed sBPF equivalence claim.

## Run

```sh
just program-verify grant-budget
```

Review `programs/vega/target/verification/grant-budget/receipt.json` together with
the specification and current source hashes. A direct Lean development compile
is not a completed Anneal verification.
