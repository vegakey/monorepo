module
prelude
public import Trusted.MirSemantics

@[expose] public section

namespace Spec

open Trusted.MirAst Trusted.MirSemantics

/-
Spec-Change: remove the retired spending scalar; counter root moves from 2 to 1.
Intent channels independent of the extracted Rust helpers:
* tests/permissions/native.rs: grant start is inclusive; expiry is exclusive.
* packages/sdk/test/passkey-wallet-permissions.test.ts: exhausted zero and
  unlimited counters are distinct; inactive counters have canonical zero state.
Clauses: 2; client-exercised: 2 (window, counter bounds).
No caller preconditions beyond Rust types. All inputs, including signed extrema,
empty/reversed intervals and zero limits, have a terminating Boolean result.
Current-source proof replay is pending; see ../STATUS.md.
-/

def signed (bits : BitVec 128) : Val := .scalar ⟨.i64, true, bits⟩
def unsigned (bits : BitVec 128) : Val := .scalar ⟨.i64, false, bits⟩
noncomputable def timestamp (bits : BitVec 128) : Int := decodeScalar ⟨.i64, true, bits⟩

def window (now first last : BitVec 128) : Prop :=
  timestamp first ≤ timestamp now ∧ timestamp now < timestamp last

def counter (remaining limit : BitVec 128) : Prop :=
  remaining.toNat ≤ limit.toNat

def boolResult (condition : Prop) (out : TerminalOut) : Prop :=
  ∃ result : Bool, out = .returned ⟨.bool result, ⟨[]⟩⟩ ∧
    (result = true ↔ condition)

noncomputable def totalCall (program : Program) (id : DefId) (args : List Val)
    (post : TerminalOut → Prop) : Prop :=
  SatisfiesPost (entryProgForBody program id) { args := args } post ∧
  (¬ Diverges (entryProgForBody program id) { args := args }) ∧
  ∃ out, Behavior (entryProgForBody program id) { args := args } out ∧ post out

noncomputable def property (program : Program) : Prop :=
  (∀ now first last : BitVec 128,
    truncateBits .i64 now = now → truncateBits .i64 first = first →
    truncateBits .i64 last = last →
    totalCall program 0 [signed now, signed first, signed last]
      (boolResult (window now first last))) ∧
  (∀ remaining limit : BitVec 128,
    truncateBits .i64 remaining = remaining → truncateBits .i64 limit = limit →
    totalCall program 1 [unsigned remaining, unsigned limit]
      (boolResult (counter remaining limit)))

noncomputable def specs : Specs := ⟨fun _ _ => True, property⟩

-- Assumptions-only witnesses and client consequences, independent of MIR.
theorem first_included : window 0 0 1 := by unfold window timestamp; decide
theorem last_excluded : ¬ window 1 0 1 := by unfold window timestamp; decide
theorem zero_counter_allowed : counter 0 0 := by unfold counter; decide
theorem nonzero_counter_with_zero_limit_rejected : ¬ counter 1 0 := by unfold counter; decide

theorem accepted_window_is_unexpired {now first last : BitVec 128}
    (accepted : window now first last) : timestamp now < timestamp last := accepted.2


end Spec

end
