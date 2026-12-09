# Grant byte-range equality

This target selects the actual private `equal_range` helper from production
`src/permissions/policy_core.rs`. It is separate from the six public roots in
`grant-policy/`; proving this helper does not prove those validators or complete
grant-policy enforcement. Stock Anneal verification succeeds for the complete
`Proof.verify : Expected.claim` against the actual private-root capture with
the pinned Lean 4.35 compiler: `selected_unit_verified`, exact type, kernel
replay through `con-ron`, no `sorry`, taints, or specification warnings.

The specification requires acceptance exactly when both selected ranges fit
their input slices and contain equal bytes:

```text
start_a + length <= a.length
start_b + length <= b.length
take(length, drop(start_a, a)) = take(length, drop(start_b, b))
```

These bounds use mathematical addition. Range validity and byte equality are
results of the check, rather than caller preconditions. Invalid ranges reject;
a zero-length comparison succeeds exactly when both starting positions fit.

Every valid typed invocation must terminate normally, without faults, aborts
or divergence, and preserve all caller memory. The contract includes arbitrary
valid offsets, permitted aliases, initialized byte provenance and empty
allocation-free slices under Anneal's experimental Profile v2 semantics.
It also requires decoded byte witnesses for every valid input, preventing an
empty memory interpretation from making the result vacuous.

The actual private-root capture selects only `equal_range` at body index 0,
reports `unsupported: []`, and binds the frozen production source hash
`cea451c240183a23ea139f3e31afc8a3234e2557fe79f33204c5f1723d8bb986`.
Its complete body JSON is identical to body 7 of the prior six-root capture.
The independent proof rebase changes body IDs and namespaces, removes unused
array adapters, and relates the original subtraction bounds to the Spec's
mathematical addition bounds. It preserves the original verification roots.

`EqualRangeInputs.lean` proves decoded witnesses for every valid typed call;
`EqualRangeEntry.lean` proves all four rejection paths and the good-range
entry; `EqualRangeLoop.lean` proves finite loop execution and exact byte
comparison; `EqualRangeTotal.lean` packages totality and the complete memory
frame. `Proof.lean` proves the exact generated selected-unit claim, including
static safety. `Sanity.lean` checks concrete allocation-free empty inputs,
an invalid start, and rejection of a flipped empty result. These checks do
not replace the universal proof.

The exact compiled snapshot, actual capture, generated Expected, compiler log,
axiom report, successful `stock-receipt.json`, and retained
`stock-default-artifacts/` are preserved under
`/Users/spinlost/.tact/scratchpad/01a25758-bb25-7be3-ba8f-e5647439c160/`.
The receipt SHA-256 is
`15e67ce8e178f15a93d4550c95031eb279d14ddd96f213b4985fcf17c6d24c8f`.
Its audit replayed 4,822 declarations and admits only `Classical.choice`,
`Quot.sound`, and `propext`. The first retained attempt exceeded a 768 MiB
interpreter cap; the successful run used the stock default memory limits and
finished in 921 seconds. [evidence.json](evidence.json) records source,
capture, request, proof, and receipt bindings. The frozen Spec and production
Rust source are unchanged.

Reproduce the complete selected-unit verification with the pinned Docker/VM
runner described in the [verification README](../README.md):

```sh
just program-verify grant-byte-equality
```

Public validator loops, canonical policy decoding, section/account binding,
program and instruction-prefix selection, recipient and mint restrictions,
token fingerprints, privileges and executor composition remain open. See the
[policy status](../grant-policy/STATUS.md) and
[coverage table](../../../../apps/docs/content/accounts/formal-verification.mdx).
