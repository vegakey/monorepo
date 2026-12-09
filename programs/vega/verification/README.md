# Vega verification

The [verification strategy](STRATEGY.md) defines the project boundary: assume
correct SVM execution and prove Vega's authorization, outgoing invocations and
state changes against an explicit runtime interface. Runtime/interpreter proofs
are not prerequisites. The first complete path is native-authority single-call
direct SOL execution; that composition theorem remains open.

Anneal captures the actual Rust modules that Vega imports. Each target
has a separate specification, proof and generated receipt; there is no separate
Rust implementation used only for the proofs.

The `root-nonce` and `policy-checks` targets need fresh capture and kernel replay
after the authorization scalar changes. Their earlier successful receipts are
invalid for the current Rust. Their specifications and proof candidates have been
updated, but no current-source proof success is claimed. See [`STATUS.md`](STATUS.md).

The other four Anneal targets retain their earlier successful receipts. A
read-only evidence audit matched their current Rust and all 33 declared Lean
sources, including specifications and supporting proofs. This was not a fresh
proof replay; [STATUS.md](STATUS.md) records the retained-artifact limitations.
These helper results do not prove the
changed authorization path or grant executor. Re-run verification after changing
the Rust, specification, or proof.

The [documentation coverage table](../../../apps/docs/content/accounts/formal-verification.mdx)
lists each check and the account, execution and transaction properties
that remain outside the proofs.

## Current proof inventory

| Target                  | Evidence status                     | Exact result boundary                                                                                                      |
| ----------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `transfer-grant-checks` | Successful retained helper receipt  | Four scalar roots: arithmetic capacity, exact observed balance changes, active grant/epoch and scoped sequence freshness.  |
| `grant-budget`          | Successful retained helper receipt  | One mutable-counter root, with exact debit and memory frame; separate mathematical batch lemmas.                           |
| `grant-byte-equality`   | Successful retained helper receipt  | The private `equal_range` root: fitting-range equality, invalid-range rejection, total return and unchanged caller memory. |
| `auth-binding`          | Successful retained helper receipt  | Three header/key/prefix roots: exact logical fields and byte comparisons, total return and unchanged caller memory.        |
| `root-nonce`            | Pending current-source verification | Updated classifier and nonce/deadline candidate. Retained Rust, specification and proof hashes differ.                     |
| `policy-checks`         | Pending current-source verification | Updated window/counter candidate. Retained Rust, specification/proof hashes and root set differ.                           |
| `grant-policy`          | Partial supporting lemmas           | Six public roots remain unproved as a selected unit; no successful combined receipt.                                       |

The [lemma index](LEMMAS.md) links the public claims and useful supporting
theorems, including their premises. Every completed selected unit has its own
`Proof.verify : Expected.claim`; the identical name in different targets does
not mean those units compose. Tests, specification witnesses, conditional model
lemmas and directly compiled proof fragments are distinguished from checked
production-root claims. [STATUS.md](STATUS.md) records the evidence audit.

The mutable [`grant-budget`](grant-budget/README.md) target proves exact counter
updates and memory preservation. Its batch model proves arbitrary-list budget
conservation; the production batch loop and account publication remain open.

The separate [`grant-byte-equality`](grant-byte-equality/README.md) target proves
the production private `equal_range` helper for every valid typed invocation:
exact fitting-range equality, rejection of invalid ranges, termination and the
complete caller-memory frame. It includes empty slices, offsets and aliases.
This completed helper does not prove the six public grant-policy validators.

The six public roots under `grant-policy/` are **incomplete**. Their production
module captures successfully and its specification has an independent contract
review. Supporting memory and execution lemmas do not yet prove that selected
unit, which has no successful receipt and is excluded from the default runner. See
[`grant-policy/STATUS.md`](grant-policy/STATUS.md) for the exact policy proof
obligations. The complete decoder, account binding, privilege and executor
composition remain separate obligations beyond the captured helpers.

The [`auth-binding`](auth-binding/README.md) target now has a successful receipt
for all three production helpers: exact logical challenge-header fields,
native-key equality and signer-action prefix matching. Every valid typed call
returns normally, terminates and preserves caller memory. Full P0 authorization
remains open: wallet/grant/account selection, domain selection, caller hashing,
signatures, WebAuthn, runtime signer privileges and executor composition are
outside those helper claims.

Rust regression and differential tests provide separate evidence for concrete
cases. Their results do not replace the missing production execution proofs or
establish a current proof receipt after source changes.

## Contract

### Root nonce (candidate; verification pending)

[`root-nonce/Spec.lean`](root-nonce/Spec.lean) specifies all typed inputs, with
no caller preconditions beyond their Rust types:

- Exactly kinds `13`, `19`, and `21` are revocations. They match the
  owner sequence; other kinds match the global nonce.
- Both counters must be below `u64::MAX`, even the counter not selected for
  matching.
- Status `0` means a matching, non-exhausted nonce and `now <= expiry`.
- Status `1` means an invalid nonce, including exhaustion. It takes precedence
  over expiry.
- Status `2` means a valid nonce with `expiry < now`.
- Both functions terminate and return their specified result. Timestamps use
  signed 64-bit semantics, including the two extreme values.

The contract is based on the wallet control documentation, revocation tests,
expiry tests, and callers. The proof is separate from the specification.

The byte wrapper in `state/wallet.rs` reads the global nonce at offset `16`
and owner sequence at offset `368`, then maps the scalar status to the existing
Solana errors. `tests/root_nonce.rs` checks this wrapper's offsets, error
ordering, all instruction bytes, counter exhaustion, and timestamp boundaries.
Those tests check the wrapper; they do not verify the updated scalar candidate
or the wrapper's production execution.

### Policy checks (candidate; verification pending)

[`policy-checks/Spec.lean`](policy-checks/Spec.lean) specifies the actual
[`policy_checks.rs`](../src/state/policy_checks.rs) used by grant execution,
and grant account validation:

- A grant's validity interval includes its start and excludes its end. Empty
  and reversed intervals accept no timestamps. Signed timestamps retain their
  full 64-bit meaning.
- A stored counter is canonical exactly when it does not exceed its configured
  limit. A zero limit requires zero storage; a finite exhausted counter at zero
  is valid state. Counter validity alone does not grant permission to execute.

Both contracts require termination for every typed input, without additional
caller preconditions. The current roots are `within_validity_window` at body 0
and `counter_is_valid` at body 1. Fresh capture and replay of the revised proof
candidate remain pending.

### Direct transfers and grant misuse

[`transfer-grant-checks/Spec.lean`](transfer-grant-checks/Spec.lean) specifies
[`transfer_grant_checks.rs`](../src/state/transfer_grant_checks.rs), used by
the direct SOL/token post-CPI checks and scoped execution gates:

- Arithmetic preflight accepts exactly when the source covers the amount and
  the destination can receive it without overflowing `u64`.
- The balance checker accepts exactly the requested debit and credit. Accepted
  observations conserve the pair's total balance in natural-number arithmetic,
  even when that total exceeds `u64::MAX`. Wrong amounts, underflow and overflow
  are rejected. Zero requires unchanged balances; authorization rejects zero
  before the CPI.
- Both the signer and policy must be active and the enrolled revocation epoch
  must equal the current epoch.
- The supplied sequence must match its policy lane, and both that sequence and
  the current wallet nonce must have room to advance. Stale sequences and either
  exhausted counter are rejected.

The shared executor preserves policy-before-nonce error ordering. The signature
adapter also uses the sequence helper at its existing earlier nonce check;
transport-specific error ordering and signature deadlines remain distinct.
Arithmetic preflight still precedes token ownership checks and data borrows.

These are proofs of scalar validators applied to supplied observations. Account
decoding/binding, recipients, mints, privileges, token fingerprints, CPI execution,
budget writes, lock handling and transaction rollback are outside these units.
The full SVM regression suite covers those paths with concrete adversarial cases.
Exact balance postconditions apply to direct-transfer mode, not the deliberately
uncapped trusted/full execution modes. Actual CPI execution remains outside
this scalar transfer proof.

### Grant budget mutations and batch composition

[`grant-budget/Spec.lean`](grant-budget/Spec.lean) specifies actual mutation of
the transaction, native and token working counters through
[`grant_budget.rs`](../src/state/grant_budget.rs). It requires exact bounded
debits, unchanged memory on rejection or unlimited use, preservation of all
surrounding bytes, and total execution without faults or aborts.

[`grant-budget/Model.lean`](grant-budget/Model.lean) proves conservation and
success conditions for arbitrary lists of specified charges, plus a separate
model of charging one transaction allowance and publishing working state only
on success. It does not prove the production loop, lane selection or account
writes. See the [unit boundary](grant-budget/README.md) for the full contract
and remaining grant policy obligations.

This unit uses experimental MIR Profile v2 to model a valid mutable reference
at any aligned offset in a larger allocation. Its additional semantic
assumptions must be reviewed separately from the scalar Profile v1 units.

## Run

Use a Linux Docker engine on x86-64 or ARM64, including OrbStack on Apple
Silicon:

```sh
just program-verify
```

This runs all six configured Anneal targets, including the two awaiting renewed
verification. To run only the policy checks:

```sh
just program-verify policy-checks
```

Run the byte-equality helper alone with `just program-verify grant-byte-equality`.
Run the authorization helpers alone with `just program-verify auth-binding`.

The first run builds a container containing Anneal's published
`0.2.0-alpha.16` toolchain and a CLI built from the matching source commit,
`8e11dc48c59aa7c424bfe855aafac4a9766523b8`. Both source and toolchain archives
are SHA-256 checked in the Dockerfile. The source-built CLI reports
`0.0.0-dev`; the source commit and archive digests identify the pinned version.
Builds need internet access; verification runs with networking disabled.

The wrapper builds the `emulated` Docker target for the engine's architecture.
QEMU boots a full x86-64 Linux guest with software CPU emulation (TCG), on both
ARM64 and x86-64 engines. Anneal and its toolchain run from the guest's
local filesystem under the guest kernel. Capture therefore sees the actual
compiler executable and libraries through the guest's `/proc`, preserving
Anneal's compiler residency checks. Rosetta cannot provide that capture
environment; selecting `--platform linux/amd64` alone still fails the check.
The guest also provides the namespaces required by Anneal's Lean sandbox.
No privileged container or host virtualization device is required.

Verification defaults to 3072 MiB of memory. The runner reserves another
1024 MiB outside the guest, so Docker needs at least 4096 MiB available for this
container in addition to other running containers. The guest reports unused
pages to QEMU, and direct disk reads avoid caching the disk image twice. Allow
tens of minutes per target for emulated verification after the image is built;
software emulation is substantially slower than native execution. The runner
allows up to one hour per verifier child process. Increase
the guest memory or CPU count when needed:

```sh
VEGA_VERIFY_MEMORY_MB=6144 VEGA_VERIFY_CPUS=4 just program-verify
```

`VEGA_VERIFY_CPUS` defaults to `2` and controls the guest. Both architectures
use the same pinned toolchain, request, source, specification, proof, and
residency checks. The emulator and guest kernel are additional execution
assumptions; an emulated result still claims the selected MIR profile semantics for the
request's `x86_64-unknown-linux-gnu` target.

The command writes ignored evidence under
`programs/vega/target/verification/<target>/`:

- `receipt.json`: the result, scope, source/specification hashes, compilation
  configuration, sandbox, and assumptions.
- `artifacts/`: captured MIR, the generated claim, and proof diagnostics.

The wrapper removes the previous receipt before execution and uses Bun to
require a fresh receipt with `selected_unit_verified`, empty `taint_reasons`
and specification warnings, successful kernel replay, and an exact claim type.
The receipt checker also requires the current root set and declared Rust source
hashes to match the receipt, so a historical replay cannot certify edited Rust.
Review the receipt and the specification together. A tool failure, development-only elaboration, or a
passing Rust test is not a completed Anneal verification. Receipts are generated
per run rather than checked in as enduring claims about changing source.

Run the wrapper checks independently with:

```sh
cargo test --manifest-path programs/vega/Cargo.toml \
  --features no-entrypoint --locked --test root_nonce
```

## Scope and next proof

The Anneal claims cover MIR semantics on `x86_64-unknown-linux-gnu`. They do not
verify account ownership or decoding, signatures, nonce writes, or the deployed
sBPF binary. Anneal is alpha software; its own
compiler capture, semantic model, and proof boundary remain assumptions.

The next composition target proves Vega's behavior against an explicit trusted
runtime interface, starting with native-authority single-call direct SOL
execution. Prove authority/account binding, exact CPI construction and signer
seeds, budget publication, nonce/sequence advancement, lock handling and observed
balance postconditions using the actual production code. No current target
establishes that complete path. See [STRATEGY.md](STRATEGY.md) for its domain,
intentional vault alias and success/failure statements.

Correct SVM execution, account isolation, PDA privilege derivation and conditional
transaction rollback are interface assumptions. Vega must still prove that its
requests and state changes satisfy those contracts, and must treat arbitrary
callees as potentially malicious. The former runtime proof packages and their
commands have been removed. Failed-transaction rollback excludes runtime fee
and durable-nonce bookkeeping; a local helper returning an error is not proof
that its enclosing transaction failed.

The source-to-runtime bridge and compiler/ABI assumptions remain explicit.
These source proofs do not certify a deployed artifact. Interpreter, loader,
System Program implementation and bank-commit proofs are outside this project.

## Later grant-policy expansion

After the first direct-SOL path, prove the mode-1 branch of
[`Policy::parse`](../src/permissions/policy.rs)
together with `Policy::target`. The independent contract should decode 1–8
canonical program/prefix records and accept a requested target exactly when
its complete program id matches a record and that record's prefix matches the
instruction data. Cover empty prefixes, data shorter than the prefix, all key
bytes, the eight-byte prefix boundary, zero padding, ordering, overlap rejection,
truncation and trailing bytes. Mode 2 deliberately accepts arbitrary targets;
mode 0 follows the direct-transfer policy.

Then connect that decision to the same policy bytes and resolved calls in both
passes of [`execute`](../src/permissions/execute.rs): every call is checked
before grant publication or CPI, and invocation uses the checked target/data.
Account identity, privilege confinement and native/signature authorization are
additional composition obligations. Canonical parsing cannot simply be assumed
for an arbitrary `Policy`, whose fields are public.

The full reference-bearing parser is outside the currently captured units.
First establish capture support for its slices, reader state, result values and
iterators. Any necessary refactor must remain production code with a separately
proved correspondence to serialized policy bytes. These are open obligations,
not results of the counter proof.

## Upstream guidance

- [Anneal alpha guide](https://github.com/google/anneal/blob/8e11dc48c59aa7c424bfe855aafac4a9766523b8/docs/alpha.md)
- [Specification authoring skill](https://github.com/google/anneal/blob/8e11dc48c59aa7c424bfe855aafac4a9766523b8/skills/spec-authoring/SKILL.md)
- [Verification CLI skill](https://github.com/google/anneal/blob/8e11dc48c59aa7c424bfe855aafac4a9766523b8/trusted/cargo-anneal/skills/cargo-anneal/SKILL.md)

The module headers, total-correctness construction, and request format follow
Anneal's scalar and mutable-memory examples and these guides. The Vega contracts
are specified independently of their proofs.
