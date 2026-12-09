module
prelude
public import Trusted.MirSemantics

@[expose] public section

namespace Spec

open Trusted.MirAst Trusted.MirSemantics

/-
Spec-Change: initial; frozen before Proof.lean is authored.
Independent intent: docs/wallet-control-map.md (scoped authority, revocation,
independent sequences and exact direct transfers); grant-lifecycle.mdx (immutable
cumulative limits and permanent revocation); tests/permissions/native.rs:170,229,
356 (replay, revocation, exact System transfers); tests/permissions/tokens.rs:234,
308,474 (exact token amounts, invalid identity and failure rollback).
Clauses: 4; client-exercised: 4 (arithmetic preflight, exact balance deltas,
active epoch, replay/counter exhaustion). No extra caller preconditions.
These are scalar validators. They do not specify CPI execution, account binding,
signatures, fingerprint preservation, counter writes or transaction rollback.
-/

def unsigned (bits : BitVec 128) : Val := .scalar ⟨.i64, false, bits⟩
def byte (bits : BitVec 128) : Val := .scalar ⟨.i8, false, bits⟩
def maximum : Nat := 18446744073709551615

def fits (source destination amount : BitVec 128) : Prop :=
  amount.toNat ≤ source.toNat ∧ destination.toNat + amount.toNat ≤ maximum

def balances (source destination amount afterSource afterDestination : BitVec 128) : Prop :=
  fits source destination amount ∧
    afterSource.toNat + amount.toNat = source.toNat ∧
    afterDestination.toNat = destination.toNat + amount.toNat

def active (signerStatus policyStatus enrolledEpoch currentEpoch : BitVec 128) : Prop :=
  signerStatus.toNat = 1 ∧ policyStatus.toNat = 1 ∧ enrolledEpoch = currentEpoch

def fresh (supplied stored global : BitVec 128) : Prop :=
  supplied = stored ∧ supplied.toNat < maximum ∧ global.toNat < maximum

def boolResult (condition : Prop) (out : TerminalOut) : Prop :=
  ∃ result : Bool, out = .returned ⟨.bool result, ⟨[]⟩⟩ ∧
    (result = true ↔ condition)

noncomputable def totalCall (program : Program) (id : DefId) (args : List Val)
    (post : TerminalOut → Prop) : Prop :=
  SatisfiesPost (entryProgForBody program id) { args := args } post ∧
  (¬ Diverges (entryProgForBody program id) { args := args }) ∧
  ∃ out, Behavior (entryProgForBody program id) { args := args } out ∧ post out

noncomputable def property (program : Program) : Prop :=
  (∀ source destination amount : BitVec 128,
    truncateBits .i64 source = source → truncateBits .i64 destination = destination →
    truncateBits .i64 amount = amount →
    totalCall program 0 [unsigned source, unsigned destination, unsigned amount]
      (boolResult (fits source destination amount))) ∧
  (∀ source destination amount afterSource afterDestination : BitVec 128,
    truncateBits .i64 source = source → truncateBits .i64 destination = destination →
    truncateBits .i64 amount = amount → truncateBits .i64 afterSource = afterSource →
    truncateBits .i64 afterDestination = afterDestination →
    totalCall program 1 [unsigned source, unsigned destination, unsigned amount,
      unsigned afterSource, unsigned afterDestination]
      (boolResult (balances source destination amount afterSource afterDestination))) ∧
  (∀ signerStatus policyStatus enrolledEpoch currentEpoch : BitVec 128,
    truncateBits .i8 signerStatus = signerStatus → truncateBits .i8 policyStatus = policyStatus →
    truncateBits .i64 enrolledEpoch = enrolledEpoch →
    truncateBits .i64 currentEpoch = currentEpoch →
    totalCall program 2 [byte signerStatus, byte policyStatus,
      unsigned enrolledEpoch, unsigned currentEpoch]
      (boolResult (active signerStatus policyStatus enrolledEpoch currentEpoch))) ∧
  (∀ supplied stored global : BitVec 128,
    truncateBits .i64 supplied = supplied → truncateBits .i64 stored = stored →
    truncateBits .i64 global = global →
    totalCall program 3 [unsigned supplied, unsigned stored, unsigned global]
      (boolResult (fresh supplied stored global)))

noncomputable def specs : Specs := ⟨fun _ _ => True, property⟩

-- Assumptions-only witnesses and client sufficiency, independent of MIR.
theorem exact_transfer : balances 10 20 3 7 23 := by unfold balances fits maximum; decide
theorem wrong_debit_rejected : ¬ balances 10 20 3 8 23 := by unfold balances fits maximum; decide
theorem unchanged_zero_transfer : balances 10 20 0 10 20 := by unfold balances fits maximum; decide
theorem overflow_rejected : ¬ fits 1 18446744073709551615 1 := by unfold fits maximum; decide
theorem active_epoch : active 1 1 0 0 := by unfold active; decide
theorem revoked_signer_rejected : ¬ active 2 1 0 0 := by unfold active; decide
theorem fresh_zero : fresh 0 0 0 := by unfold fresh maximum; decide
theorem replay_rejected : ¬ fresh 1 0 0 := by unfold fresh maximum; decide

theorem accepted_transfer_conserves {source destination amount afterSource afterDestination : BitVec 128}
    (accepted : balances source destination amount afterSource afterDestination) :
    afterSource.toNat + afterDestination.toNat = source.toNat + destination.toNat := by
  calc
    afterSource.toNat + afterDestination.toNat =
        afterSource.toNat + (destination.toNat + amount.toNat) := by rw [accepted.2.2]
    _ = afterSource.toNat + (amount.toNat + destination.toNat) := by
      rw [Nat.add_comm destination.toNat amount.toNat]
    _ = (afterSource.toNat + amount.toNat) + destination.toNat :=
      (Nat.add_assoc _ _ _).symm
    _ = source.toNat + destination.toNat := by rw [accepted.2.1]

end Spec

end
