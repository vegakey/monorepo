module
prelude
public import Trusted.MirSemantics

@[expose] public section

namespace Spec

open Trusted.MirAst Trusted.MirSemantics

/-
Spec-Change: remove retired kind 4 from revocation classification.
Current-source capture and kernel replay pending; see ../STATUS.md.
Independent intent channels:
* tests/root_nonce.rs: the three revocations use ownerSequence;
  other root approvals use wallet freshness.
* tests/permissions/revocation.rs:38,218: delegate independence and rejection
  when either counter is exhausted.
* tests/authorization.rs:423: expiry equality is live; strictly older is expired.
The existing BAD_NONCE-before-EXPIRED ordering is part of the public result.
Clauses: 5; client-exercised: 5 (classification, both counter bounds, lane,
expiry boundary, exact error precedence). Scalar safety has no preconditions.
-/

def revocation (kind : BitVec 128) : Bool :=
  kind == BitVec.ofNat 128 13 ||
    kind == BitVec.ofNat 128 19 || kind == BitVec.ofNat 128 21

def unsigned (bits : BitVec 128) : Val := .scalar ⟨.i64, false, bits⟩
def signed (bits : BitVec 128) : Val := .scalar ⟨.i64, true, bits⟩
def byte (bits : BitVec 128) : Val := .scalar ⟨.i8, false, bits⟩

def nonceFresh (global owner nonce kind : BitVec 128) : Prop :=
  global ≠ BitVec.ofNat 128 18446744073709551615 ∧
  owner ≠ BitVec.ofNat 128 18446744073709551615 ∧
  ((revocation kind = true ∧ nonce = owner) ∨
    (revocation kind = false ∧ nonce = global))

def statusCorrect (global owner nonce expiry now kind : BitVec 128)
    (status : BitVec 128) : Prop :=
  (status = BitVec.ofNat 128 0 ↔
    nonceFresh global owner nonce kind ∧ decodeScalar ⟨.i64, true, now⟩ ≤ decodeScalar ⟨.i64, true, expiry⟩) ∧
  (status = BitVec.ofNat 128 1 ↔ ¬ nonceFresh global owner nonce kind) ∧
  (status = BitVec.ofNat 128 2 ↔
    nonceFresh global owner nonce kind ∧ decodeScalar ⟨.i64, true, expiry⟩ < decodeScalar ⟨.i64, true, now⟩)

noncomputable def totalCall (program : Program) (id : DefId) (args : List Val)
    (post : TerminalOut → Prop) : Prop :=
  SatisfiesPost (entryProgForBody program id) { args := args } post ∧
  (¬ Diverges (entryProgForBody program id) { args := args }) ∧
  ∃ out, Behavior (entryProgForBody program id) { args := args } out ∧ post out

def rootArgs (global owner nonce expiry now kind : BitVec 128) : List Val :=
  [unsigned global, unsigned owner, unsigned nonce, signed expiry, signed now, byte kind]

noncomputable def property (program : Program) : Prop :=
  (∀ kind : BitVec 128, truncateBits .i8 kind = kind →
    totalCall program 0 [byte kind]
      (fun out => out = .returned ⟨.bool (revocation kind), ⟨[]⟩⟩)) ∧
  (∀ global owner nonce expiry now kind : BitVec 128,
    truncateBits .i64 global = global → truncateBits .i64 owner = owner →
    truncateBits .i64 nonce = nonce → truncateBits .i64 expiry = expiry →
    truncateBits .i64 now = now → truncateBits .i8 kind = kind →
    totalCall program 1 (rootArgs global owner nonce expiry now kind)
      (fun out => ∃ status, out = .returned ⟨byte status, ⟨[]⟩⟩ ∧
        statusCorrect global owner nonce expiry now kind status))

noncomputable def specs : Specs := ⟨fun _ _ => True, property⟩

-- Assumptions-only non-vacuity and boundary witnesses, independent of MIR.
theorem revocation_kinds : revocation 13 && revocation 19 && revocation 21 = true := by decide
theorem retired_kind_uses_global : revocation 4 = false := by decide
theorem accepts_zero : statusCorrect 0 0 0 0 0 0 0 := by
  unfold statusCorrect nonceFresh
  decide
theorem bad_nonce_precedes_expiry :
    statusCorrect 1 0 0 0 1 0 1 := by
  unfold statusCorrect nonceFresh
  decide
theorem expired_matching_nonce : statusCorrect 0 0 0 0 1 0 2 := by
  unfold statusCorrect nonceFresh
  decide

end Spec

end
