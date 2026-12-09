# Grant-policy contract (Spec-Change: initial)

This target is not a completed full P0 proof. A complete claim requires the
canonical decoder, the authorization decision, and the executor's use of that
same policy and resolved call before every CPI. A helper-only theorem cannot
establish the last obligation.

Intent was collected before reading implementation bodies from:

- `apps/docs/content/accounts/program-permissions.mdx:107–129`: direct transfers
  constrain recipient owners and raw outgoing amounts; program scopes authorize
  specific programs and prefixes without an asset or nested-call cap.
- `apps/docs/content/accounts/onchain-reference.mdx:250–313`: exact mints bind
  token program and mint, wildcard mints exclude wrapped SOL, canonical v3 uses
  an exact 26-byte common header, and stored scoped authority cannot fall back.
- `programs/vega/tests/permission_wire.rs:50–96`: same-program overlap across
  nonadjacent sorted rules rejects; exact version and trailing-byte rejection.
- `packages/sdk/test/passkey-wallet-permissions.test.ts:364–455`: selectors,
  profiles, ordering, duplicates, overlapping prefixes and padding are canonical;
  trusted scopes carry no financial fields.
- `programs/vega/tests/permissions/native.rs:297–353` and
  `programs/vega/tests/permissions/tokens.rs:308–421`: real execution clients need
  prefix membership, destination owner matching and exact checked transfers.

The original independent contract review confirmed these clauses and found no
intent/body discrepancy. Canonicality is a decoder postcondition, not a
precondition that excludes malformed input.

## Required contract

1. Parsing terminates without panic on every finite byte sequence and succeeds
   **if and only if** the complete sequence is the canonical v3 grammar. It must
   not accept a prefix of an encoding with extra trailing bytes. The common
   header has nonnegative start, strictly later end, and transaction limit below
   `u64::MAX`; total encoding length is at most 1280.
2. Trusted records contain 1–8 records of exactly 41 bytes: 32-byte program ID,
   one prefix length in 0–8, eight prefix bytes with zero padding beyond length.
   Records are strictly lexicographically ordered. For every pair with equal
   program ID, neither instruction prefix is a prefix of the other. The
   all-pairs condition includes nonadjacent records.
3. For a parsed policy, target authorization succeeds exactly when mode is full
   execution, or mode is trusted and **there exists** a rule whose complete
   32-byte program equals the target and whose prefix is a prefix of call data.
   Empty prefixes authorize every data sequence for that program; an empty data
   sequence matches only an empty prefix. Direct mode does not authorize a target
   through this path. Prefix indices must be proved within the record bounds.
4. For a parsed direct policy, recipient authorization succeeds exactly when the
   selector permits any owner, or the complete 32-byte destination owner equals
   **some** listed owner. Canonical explicit owner sets have 1–8 strictly sorted
   keys. SOL matches the destination address; token transfers match destination
   owner, not the token-account key.
5. Direct token authorization requires positive amount, an enabled token program,
   and either an exact program/mint rule or the all-supported selector. Wrapped
   SOL requires an exact rule. The returned rule index is the index of the exact
   program/mint pair so that the same rule's budget is charged. Parsing binds each
   rule's canonical limit kind and value and the exact union of program flags.
6. The production executor must validate the same immutable parsed policy and
   each resolved call before CPI, including token-account/mint layout and owner,
   authority, executable flags, decimals, profile, native balance and budgets.
   Batch validation and the second resolution/CPI traversal require an explicit
   composition argument; pure membership alone does not prove it.

Clauses: 6; client-exercised: 6. Necessary nonvacuity witnesses include valid
empty/one/eight-byte trusted prefixes, empty call data with empty prefix, eight
rules, exact program versus wrong program, exact mint versus wrong mint,
listed versus absent owner, and wildcard wrapped-SOL rejection. Negative
mutations must reject wrong prefix membership and malformed canonical padding.

## Current capture boundary and limitations

The retained selected unit captures the dependency-free production module
[`policy_core.rs`](../../src/permissions/policy_core.rs), using that actual file
as the crate root. [request.json](request.json) selects six public functions:
`trusted_records_canonical`, `trusted_target_allowed`, `recipients_canonical`,
`recipient_allowed`, `token_rules_canonical` and `token_rule_index`. The retained
guarded Profile-v2 capture reports `unsupported: []`; it also contains the
private `less_range` and `equal_range` helpers. This is an implemented reduced
boundary, not a completed capture or proof of the full `Policy` wrappers.

[`policy.rs`](../../src/permissions/policy.rs) calls the core canonical
validators from `Policy::parse`, and the decision functions from
`Policy::target`, `Policy::recipient` and `Policy::token_rule`. These functions
consume the actual record bytes, keys and instruction data.
[`execute.rs`](../../src/permissions/execute.rs) uses those wrappers, including
the exact token-rule index for budget selection. Proving this source linkage
composes correctly remains part of clauses 1 and 6.

The six-root selected unit is **INCOMPLETE**: its request lists only
`Spec.lean`, with no `Proof.lean` or successful selected-unit receipt. The
separate [`grant-byte-equality`](../grant-byte-equality/README.md) selected unit
has a successful retained receipt for the private `equal_range` helper. Its
sole captured body is identical to body 7 of the six-root capture. That result
establishes neither the public callers' call/return checkpoints and loops nor
the full decoder or executor contract. [STATUS.md](STATUS.md) records the
retained partial results and their premises; historical manual support-module
checks are distinct from selected-unit verification.

The reduced Spec has total canonical validators without a canonicality input
precondition. Decision clauses use decoded byte/scalar relations and the
relevant structural or canonical premises (`trustedShape`, `recipientShape`,
`tokenCanonical`). Successful production parsing must establish those premises
for the exact bytes passed to each decision. Full header and section-slice
correspondence, decoder completeness and executor/account/batch composition
remain unproved. The trusted runtime assumptions and public execution proof
goal are defined in [STRATEGY.md](../STRATEGY.md).

The complete direct-mode body grammar, independently reviewed against SDK
contracts and tests, is: native kind 0 or 1 requires value 0; native kind 2
requires positive value. At most eight exact token records have 42 bytes each:
token program kind 0 or 1, 32-byte mint, limit kind 1 with value 0 or kind 2 with
positive value. Records are strictly sorted by their first 33 bytes. Selector 0
requires zero records and mask 0; selector 1 requires at least one record and
mask exactly the union of record program kinds; selector 2 requires zero records
and mask 1–3. Recipient kind 0 requires zero keys; kind 1 requires 1–8 strictly
sorted 32-byte keys. Profile is 0–2 and a mask enabling Token-2022 requires a
nonzero profile. Native deny and token selector none cannot both hold. All
amounts fit unsigned 64 bits. No constraint excludes an all-zero public key.
The full-mode body is empty; the trusted-mode body is its one-byte count followed
by exactly that many trusted records.
