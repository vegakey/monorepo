# Grant-policy status

**INCOMPLETE.** The six-root selected unit in [request.json](request.json)
contains only [Spec.lean](Spec.lean) as a proof source. There is no
`Proof.lean`, proof of the combined `Spec.property` / generated
`Expected.claim`, or successful grant-policy selected-unit receipt.

The separate [grant-byte-equality](../grant-byte-equality/README.md) unit has a
retained successful stock verification receipt for
`Proof.verify : Expected.claim`; its [evidence manifest](../grant-byte-equality/evidence.json)
records the bindings and equality of its sole body 0 with this capture's private
body 7. That closes the private `equal_range` helper only. It does not establish
a caller checkpoint, any complete public validator, or grant execution safety.

## Current production and capture boundary

The selected source is the actual dependency-free
[policy_core.rs](../../src/permissions/policy_core.rs), not a proof-only model.
The six roots are `trusted_records_canonical`, `trusted_target_allowed`,
`recipients_canonical`, `recipient_allowed`, `token_rules_canonical` and
`token_rule_index` (body indices 0–5). Private `less_range` and `equal_range`
are bodies 6 and 7. The retained guarded Profile-v2 capture reported
`unsupported: []`.

[policy.rs](../../src/permissions/policy.rs) uses the canonical validators in
`Policy::parse` and the decision functions in `Policy::target`,
`Policy::recipient` and `Policy::token_rule`.
[execute.rs](../../src/permissions/execute.rs) calls these wrappers for target,
recipient and token-rule decisions. This source linkage is not a proof of
decoder or executor composition.

The reduced Spec requires total canonical validators on legal typed inputs;
their canonicality is an output condition. Decision clauses additionally use
decoded byte/scalar relations and `trustedShape`, `recipientShape` or
`tokenCanonical` as appropriate. Successful production parsing must establish
the relevant decision premises for the same bytes.

## Retained supporting results

These are retained declarations with historical manual pinned compilation and
axiom-audit evidence. This documentation update did not compile or replay them.
Manual checks of support modules are distinct from a successful selected-unit
receipt; the equality unit's receipt does not cover this directory's support
sources as a combined grant-policy proof.

| File and useful theorem names                                                                                                                                                                                                                                      | Established result and premises                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Anchors.lean](Anchors.lean): `GrantPolicyAnchors.root_signatures`, `less_range_static`, `equal_range_static`                                                                                                                                                      | Captured identities, argument/result types and static admission. These establish no functional behavior or termination.                                                                                                                                                                                                                                                   |
| [FullMode.lean](FullMode.lean): `GrantPolicyFullMode.full_mode_total`                                                                                                                                                                                              | Actual body-1 target branch returns true, terminates and preserves arbitrary caller memory, given `ValidEntryArgsV2 Captured.body_1 q` and `q.args = [mode, r, p, d]`, where `mode` is the typed value 2. No byte interpretation is needed on this branch. It does not prove trusted-mode target selection.                                                               |
| [RecipientAllowed.lean](RecipientAllowed.lean): `GrantPolicy.RecipientAllowed.kind_zero_total`, `kind_zero_clause`                                                                                                                                                 | Actual body-3 unrestricted-recipient branch returns true, terminates and preserves caller memory. The clause takes exact three-argument shape, `Spec.entryValid` for body 3 and `Spec.scalarNat kv 0`; it does not require byte witnesses or recipient shape. It proves only kind 0.                                                                                      |
| [RecipientAllowed.lean](RecipientAllowed.lean): `shape_count_bound`, `record_range_fits`, `recipient_member_iff_record`                                                                                                                                            | Mathematical bounds and exact aligned-record membership. The bound uses `recipientShape`; membership equivalence requires a 32-byte key. These do not establish the actual restricted-recipient loop.                                                                                                                                                                     |
| [RecipientAllowed.lean](RecipientAllowed.lean): `call_push`, `call_resume`                                                                                                                                                                                         | Local actual call/return transitions. Push requires legal typed helper arguments at the specified caller snapshot. Resume assumes the body-7 return checkpoint at block 21 with the specified return destination/target, Boolean return local (`hRet`) and unchanged-memory frame deallocation (`hDealloc`). Neither derives that checkpoint from all caller entries.     |
| [EqualRangeTotal.lean](EqualRangeTotal.lean): `GrantPolicy.EqualRange.total_decoded`, `total_with_bytes`, `total`                                                                                                                                                  | Total exact private body-7 equality contract. `total` requires only a valid typed query and derives decoded witnesses; acceptance is iff both ranges fit and the selected sublists are equal. It includes invalid-range rejection, empty slices, permitted aliases and arbitrary caller-memory preservation, with no assumed read/run result or global range-fit premise. |
| [Domain.lean](Domain.lean): `GrantPolicyDomain.trusted_canonical_establishes_decision_shape`, `prefix_end_within_record`, `prefix_byte_within_record`, `exact_index_within_budget_slots`, `exact_index_binds_program_and_mint`, `wildcard_cannot_authorize_native` | Consequences of the independent grammar and decision predicates: trusted shape, prefix bounds, exact token program/mint and budget-slot bounds, and wildcard native exclusion. These assume their stated grammar/decision predicates and do not refine captured execution.                                                                                                |
| [ByteLoad.lean](ByteLoad.lean): `GrantPolicyByteLoad.decode_initialized_byte`, `load_initialized_byte`                                                                                                                                                             | Actual Profile-v2 byte decoding/loading, including initialized-byte provenance. Loading requires the stated successful one-byte `readBytes` premise; caller indexing and liveness still need derivation.                                                                                                                                                                  |
| [GrantMemory.lean](GrantMemory.lean): `GrantPolicyMemory.valid_slice_bytes`, `valid_array32_bytes`, `memoryBytes_unique`, `valid_slice_given_bytes`, `valid_array32_given_bytes`                                                                                   | Legal shared references and valid caller memory give the exact frozen grant byte relation and `CallerBytes.BytesAt` facts. Uniqueness connects supplied Spec bytes to those facts, including allocation-free empty slices. These are memory adapters, not public-loop proofs.                                                                                             |

The equality assembly uses [EqualRangeInputs.lean](EqualRangeInputs.lean),
[EqualRangeEntry.lean](EqualRangeEntry.lean), [EqualRangeLoop.lean](EqualRangeLoop.lean)
and [EqualRangeBytes.lean](EqualRangeBytes.lean). [EqualRange.lean](EqualRange.lean)
and [LexRange.lean](LexRange.lean) retain local stepping scaffolds; static
admission or individual transitions do not establish a universal lexicographic
helper contract.

## Remaining obligations

Restricted-recipient execution still needs entry-to-call argument setup, a
helper summary reaching the exact return checkpoint under arbitrary lower
frames while preserving the complete `MemoryState`, and bounded loop
composition for both return outcomes. A top-level equality-helper theorem
alone supplies none of those caller transitions.

The other public loops and full six-root correctness remain open, including
trusted prefix selection, canonical validators and token-rule selection.
Full decoder completeness, header/section offsets and byte provenance, and the
executor's same-policy/same-call, account, privilege, budget and batch/CPI
composition obligations also remain open. The six normative requirements are
in [CONTRACT.md](CONTRACT.md).

[STRATEGY.md](../STRATEGY.md) sets the trusted-SVM boundary and the first public
execution slice. Correct SVM execution is an explicit assumption; these helper
results do not prove that Vega uses that runtime safely on the complete path.
Historical Rust differential tests and manual Lean checks are supporting
evidence, not a grant-policy selected-unit receipt or a public-path theorem.
