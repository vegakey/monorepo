module
prelude
public import Proof

@[expose] public section
namespace Sanity
open Trusted.MirAst Trusted.MirSemantics GrantByteEquality.EqualRange

/- [A4] Concrete assumptions-only checks. These do not replace Proof.verify.
The slices have no allocation ID and share the same non-null dangling address. -/
def emptySlice : Val := .slicePtr ⟨none, 1, .isize⟩ 0
def usize (n : Nat) : Val := .scalar ⟨.isize, false, BitVec.ofNat 128 n⟩
def emptyQuery (start : Nat) : Query :=
  ⟨[emptySlice, usize start, emptySlice, usize 0, usize 0], ⟨[]⟩⟩

theorem empty_valid : ValidEntryArgsV2 body (emptyQuery 0) := by
  exact ⟨rfl, rfl, rfl, rfl⟩

theorem invalid_range_still_valid : ValidEntryArgsV2 body (emptyQuery 1) := by
  exact ⟨rfl, rfl, rfl, rfl⟩

theorem empty_decodes : Spec.sliceBytes ⟨[]⟩ emptySlice [] :=
  ⟨rfl, Or.inl rfl⟩

theorem empty_accepts : Spec.boolPost ⟨[]⟩ (Spec.equalSelection [] 0 [] 0 0)
    (.returned ⟨.bool true, ⟨[]⟩⟩) := by
  refine ⟨true, rfl, ?_⟩
  exact ⟨fun _ => ⟨Nat.le_refl 0, Nat.le_refl 0, rfl⟩, fun _ => rfl⟩

theorem invalid_start_rejects : Spec.boolPost ⟨[]⟩ (Spec.equalSelection [] 1 [] 0 0)
    (.returned ⟨.bool false, ⟨[]⟩⟩) := by
  refine ⟨false, rfl, ?_⟩
  exact ⟨fun h => Bool.noConfusion h, fun h => False.elim (Nat.not_succ_le_zero 0 h.1)⟩

/-- Negative-polarity check: flipping the empty result violates the contract. -/
theorem wrong_empty_result :
    ¬ Spec.boolPost ⟨[]⟩ (Spec.equalSelection [] 0 [] 0 0)
      (.returned ⟨.bool false, ⟨[]⟩⟩) := by
  rintro ⟨b, heq, hiff⟩
  have hb : b = false := by cases heq; rfl
  subst b
  exact Bool.noConfusion (hiff.mpr ⟨Nat.le_refl 0, Nat.le_refl 0, rfl⟩)

/-- Client sufficiency: a true exact postcondition implies fitting equal
selected bytes, directly from the Spec and independent of the MIR proof. -/
theorem accepted_selection {cm : CallerMemory} {a b : Spec.Bytes} {sa sb n : Nat}
    (h : Spec.boolPost cm (Spec.equalSelection a sa b sb n)
      (.returned ⟨.bool true, cm⟩)) : Spec.equalSelection a sa b sb n := by
  obtain ⟨value, heq, hiff⟩ := h
  have hv : value = true := by cases heq; rfl
  exact hiff.mp hv

end Sanity
end
