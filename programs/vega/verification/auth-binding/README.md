# Authorization binding helpers

This target captures the production `src/auth_binding.rs`. The stock verifier
has checked all three selected helpers with an exact `Expected.claim` audit
and independent `con-ron` kernel replay. Its contract covers these helpers;
the complete authorization path remains open.

| Helper | Required result |
| --- | --- |
| `challenge_header` | Return the exact program, wallet, deployment, nonce, expiry, instruction kind and action length fields. Their logical byte view is the existing 115-byte protocol header. |
| `native_key_matches` | Accept exactly a 32-byte enrolled key equal to every byte of the supplied runtime key. |
| `signer_action_matches` | Accept exactly an action of at least 32 bytes whose prefix equals the signer record; activation additionally requires exactly 32 bytes. |

The contracts admit every valid typed invocation, including unequal inputs,
short and oversized slices, permitted aliases, references at offsets within
larger allocations, and empty allocation-free slices. They require a normal
return, no faults or aborts, no divergence, and unchanged caller memory.
They use Anneal's experimental Profile v2 reference semantics.

`HeaderEntry.lean` derives all seven arguments from the valid-entry predicate.
`HeaderProof.lean` then follows the four captured blocks, including the three
array copies and the scalar little-endian conversions. It reads initialized
bytes with their supplied provenance and offsets, without requiring the input
regions to be disjoint. `NativeProof.lean` and `PrefixTotal.lean` establish the
other two total contracts. `Proof.lean` combines the three contracts into the
stock-generated `Expected.claim` for the actual capture.

`HeaderParts` contains logical fields. Rust may reorder their physical storage;
the production caller hashes the named fields in protocol order. Raw struct
memory is not a serialization. The signed expiry retains all 64 bits, including
negative timestamps. Regression tests compare the complete challenge stream
with the previous implementation, including the arbitrary-length deployment
domain fallback.

`Encoding.lean`, `Codec.lean` and `Client.lean` express the separate protocol
argument: the header encoding is injective, and successful specified calls bind
the returned fields and accepted key/prefix to the actual input regions.
These statements do not assert hash injectivity or signature unforgeability.

The remaining authorization obligations include reading the intended wallet,
grant and account records; choosing the domain and operation; hashing the full
action in the production caller; validating signatures, WebAuthn and runtime
signer privileges; and composing all gates with the executor. Neither these
helpers nor their selected-unit receipt establishes those obligations or binds
the proof to a deployed ELF.

From the repository root, rerun the target with
`just program-verify auth-binding`.

See the [coverage table](../../../../apps/docs/content/accounts/formal-verification.mdx)
for the distinction between checked units and the open P0 authorization goal.
