# Grant byte equality (Spec-Change: initial)

This separate unit selects the production private `equal_range` in
`src/permissions/policy_core.rs`. It does not replace the six-root grant-policy
contract and does not prove complete grant-policy enforcement.

The contract comes from the root's explicit all-input helper requirement and
the previously collected independent client evidence: the program-permissions
guide requires exact program IDs and instruction prefixes; the onchain
reference binds exact token rules to both program and mint; the wire and native
permission tests exercise overlapping prefixes, exact target membership and
recipient/mint mismatch rejection. The production callers compare complete
32-byte identities and bounded instruction prefixes, including an empty prefix.
This contract states mathematical slice equality rather than the loop's control
flow. It strengthens the helper boundary to all legal typed calls, even when
the requested ranges do not fit.

For any valid typed invocation with two shared byte slices, two unsigned usize
starts and an unsigned usize length:

1. Every legal invocation has exact byte/scalar interpretations. Empty slices
   without allocation provenance are included; nonempty initialized-byte
   provenance, offsets and aliases are unrestricted beyond actual validity.
2. It returns a normal Boolean and terminates. It does not fault, unwind, abort
   or diverge.
3. It returns true if and only if `startA + length <= a.length`,
   `startB + length <= b.length`, and the two selected sublists are equal.
   These are mathematical additions. A failed bound returns false, including
   an invalid start when length is zero. No fitting-range premise is imposed.
4. Its returned caller memory equals its input caller memory.

The property anchors the actual root's identity, signature and ProfileV2 static
admission. It quantifies every legal invocation and every specified exact byte
interpretation. This prevents an absent decoding witness from hiding a call.

Client use: successful identity comparison gives complete key equality;
successful prefix comparison gives equality of the requested prefix, including
the empty prefix. Bounds and a mismatch force false. These are local facts for
the real policy callers; parser and executor composition remain separate work.

The source is frozen at
cea451c240183a23ea139f3e31afc8a3234e2557fe79f33204c5f1723d8bb986.
The actual private-root capture selects only body 0, whose complete body JSON
matches body 7 of the original six-root capture. The rebased proof establishes
the exact generated claim and passes stock Anneal's type, axiom and kernel
audits. The production source and specification remain frozen. See
[evidence.json](evidence.json) for the source, capture, proof and receipt hashes.
