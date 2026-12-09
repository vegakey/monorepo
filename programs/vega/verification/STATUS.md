# Current verification evidence

The [current strategy](STRATEGY.md) assumes correct SVM execution and targets
Vega's account/authority binding, outgoing invocations and state transitions.
No complete grant execution path has that composition proof yet. The
[lemma index](LEMMAS.md) names the checked helper claims, conditional model
lemmas, unverified candidates and partial policy results.

`root-nonce` and `policy-checks` are **not verified for the current Rust**.
Their former successful receipts refer to different Rust, specification and
proof hashes. The requests,
specifications and proof candidates are updated, but neither fresh pinned capture
nor proof elaboration, axiom audit or kernel replay was run for these changes.
Do not cite the old captures, generated claims or receipts as current evidence.

| Target                  | Current status                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `root-nonce`            | Revocation classification now contains only 13, 19 and 21. Proof candidate updated; fresh capture and replay pending.        |
| `policy-checks`         | Two roots: validity window at body 0, counter validity at body 1. Proof candidate updated; fresh capture and replay pending. |
| `transfer-grant-checks` | Preserved historical successful helper receipt; declared Rust source hash matches current source.                            |
| `grant-budget`          | Preserved historical successful helper receipt; declared Rust source hash matches current source.                            |
| `grant-byte-equality`   | Preserved historical successful helper receipt; declared Rust source hash matches current source.                            |
| `auth-binding`          | Preserved historical successful helper receipt; declared Rust source hash matches current source.                            |
| `grant-policy`          | Incomplete, excluded from the default runner; no successful selected-unit receipt.                                           |

## Evidence audit, 2026-12-09

Read-only SHA-256 comparisons against the retained receipts confirmed that all
four successful helper targets match their current Rust and all 33
request-declared Lean sources, including specifications, proofs and supporting
modules. Selected root sets also match. Their recorded audit fields report an
exact `Proof.verify : Expected.claim`, successful `con-ron` kernel replay, no
unfinished declarations, taints or specification warnings, and only the standard
Lean axioms `propext`, `Classical.choice` and `Quot.sound` as applicable.

| Target                  | Current authored Lean files matching receipt | Retained generated evidence                                                 |
| ----------------------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| `transfer-grant-checks` | 2/2                                          | Artifact tree present; all 121 receipt-listed module source hashes match.   |
| `grant-budget`          | 3/3, including `Model.lean`                  | Artifact tree present; all 122 receipt-listed module source hashes match.   |
| `grant-byte-equality`   | 12/12                                        | Receipt retained; generated artifact tree absent from the target directory. |
| `auth-binding`          | 16/16                                        | Receipt retained; generated artifact tree absent from the target directory. |

This audit checked source bindings and historical receipt fields. It did not
re-elaborate proofs, rerun an axiom audit or replay a kernel. In particular, the
missing artifact trees prevent a target-directory recheck of generated captures,
external framework sources or compiled objects for the latter two units. The
retained receipts are evidence of the earlier checked helper results, not a
fresh full-environment verification. Neither helper evidence nor a matching
source hash proves source-to-deployed-binary correspondence.

Rust hash comparisons against receipts under
`programs/vega/target/verification/<target>/receipt.json`:

| Target                  | Receipt Rust SHA-256                                               | Current Rust SHA-256                                               |
| ----------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `root-nonce`            | `b0f548b8a6f84d22fd6617e7c50bc48b40c9955d5526765a22e8c5e34b1e7d14` | `0347754478fb9fe8eed8a6c3640c7e91c19f41b854d37abe5c394f95aaeb9553` |
| `policy-checks`         | `433d6724111b6bfffae62f57c34fbacf870c894d85879d9d2a8cb962d9a38cad` | `2e9332d82706d58d12a815881f7c120fc7cfe2040496edd8535ba75ae50be63d` |
| `transfer-grant-checks` | `58ba86dcd5d2a0ce34e710c4456b5adb444dc891ed383c3e1328a762533bd98b` | `58ba86dcd5d2a0ce34e710c4456b5adb444dc891ed383c3e1328a762533bd98b` |
| `grant-budget`          | `1b2229c636ee47752c08d0023fbfe86c0704089b2fd75b2b13393a1fa37b8209` | `1b2229c636ee47752c08d0023fbfe86c0704089b2fd75b2b13393a1fa37b8209` |
| `grant-byte-equality`   | `cea451c240183a23ea139f3e31afc8a3234e2557fe79f33204c5f1723d8bb986` | `cea451c240183a23ea139f3e31afc8a3234e2557fe79f33204c5f1723d8bb986` |
| `auth-binding`          | `fb57936e299b26039ac8145e6df8f4b02f9097d0c02c5f56a79c0638c4a5241d` | `fb57936e299b26039ac8145e6df8f4b02f9097d0c02c5f56a79c0638c4a5241d` |

Current grant helper targets and incomplete grant-policy work remain in place.
Runtime/interpreter, ELF and bank-rollback proof packages and their runner
commands were removed under the trusted-runtime strategy. Correct runtime
execution and conditional transaction rollback are explicit interface assumptions.
Helper proofs do not certify callers, changed account layouts, authorization
composition or the deployed program.

The updated nonce and policy candidates have no current elaboration or replay
result. The nonce candidate's captured local layout and both targets' generated
claim anchors must be checked against fresh capture. The policy candidate also
removes the old third selected root; the new counter body is index 1.

To resolve the pending targets, run `just program-verify root-nonce` and
`just program-verify policy-checks` in the pinned environment, repair any capture
layout differences without weakening the contracts, and require exact claim type,
no taints or specification warnings, and fresh kernel replay. Replace this status
only with inspected new receipts whose Rust, specification and proof inputs match.
The receipt checker now rejects mismatched current Rust hashes and root sets;
that check alone does not re-elaborate a proof or validate changed proof inputs.

## Latest verification attempt, 2026-12-09

Both requested `just program-verify` runs were attempted and stopped at the
runner's initial `docker info`. OrbStack's engine was unresponsive; its health
log reported a VM hang. Neither run reached capture, receipt deletion, proof
elaboration, axiom audit or kernel replay. Historical artifacts remain intact
and are still stale for these two targets. No current proof pass is claimed.

A read-only contract review found the revised scalar specifications consistent
with current Rust. The root-nonce wrapper regression command
`cargo test --manifest-path programs/vega/Cargo.toml --features no-entrypoint --locked --test root_nonce`
passed all three tests. These checks do not replace the pending formal runs.
