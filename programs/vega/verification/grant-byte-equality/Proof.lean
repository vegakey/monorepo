module
prelude
public import Expected
public import EqualRangeTotal
public import Init.Omega

set_option maxRecDepth 4096
set_option maxHeartbeats 2000000

@[expose] public section
namespace Proof
open Trusted.MirAst Trusted.MirSemantics GrantByteEquality.EqualRange

/-- The implementation's checked subtraction bounds are equivalent to the
independent mathematical-addition contract, for arbitrary natural numbers. -/
theorem condition_iff (a b : Spec.Bytes) (sa sb n : Nat) :
    condition a sa b sb n ↔ Spec.equalSelection a sa b sb n := by
  unfold condition rangeFits Spec.equalSelection
  constructor
  · rintro ⟨⟨ha, hn⟩, ⟨hb, hm⟩, he⟩
    exact ⟨by omega, by omega, he⟩
  · rintro ⟨ha, hb, he⟩
    exact ⟨⟨by omega, by omega⟩, ⟨by omega, by omega⟩, he⟩

private theorem valid_of_entry {q : Query}
    (h : Spec.entryValid Captured.program 0 q) : ValidEntryArgsV2 body q := by
  obtain ⟨found, hGet, hValid⟩ := h
  have he : body = found := Option.some.inj hGet
  cases he
  exact hValid

private theorem exact_total (q : Query) (av sav bv sbv nv : Val)
    (a b : Spec.Bytes) (sa sb n : Nat)
    (hValid : ValidEntryArgsV2 body q) (hArgs : q.args = [av,sav,bv,sbv,nv])
    (hA : Spec.sliceBytes q.callerMem av a) (hB : Spec.sliceBytes q.callerMem bv b)
    (hSA : Spec.scalarNat sav sa) (hSB : Spec.scalarNat sbv sb)
    (hN : Spec.scalarNat nv n) :
    Spec.totalCall Captured.program 0 q
      (Spec.boolPost q.callerMem (Spec.equalSelection a sa b sb n)) := by
  have h := total_with_bytes q av sav bv sbv nv a b sa sb n hValid hArgs hA hB hSA hSB hN
  rw [propext (condition_iff a b sa sb n)] at h
  exact h

/-- The exact property, including existence of decoded witnesses for every
valid typed call and correctness for every specified interpretation. -/
theorem property : Spec.property Captured.program := by
  refine ⟨⟨body, rfl, rfl, rfl, rfl, rfl, rfl⟩, ?_, ?_⟩
  · intro q hEntry
    have hv := valid_of_entry hEntry
    obtain ⟨av,sav,bv,sbv,nv,a,b,sa,sb,n,hArgs,hA,hB,hSA,hSB,hN⟩ := input_witnesses q hv
    exact ⟨av,sav,bv,sbv,nv,a,b,sa,sb,n,hArgs,hA,hB,hSA,hSB,hN,
      exact_total q av sav bv sbv nv a b sa sb n hv hArgs hA hB hSA hSB hN⟩
  · intro q av sav bv sbv nv a b sa sb n hArgs hEntry hA hB hSA hSB hN
    exact exact_total q av sav bv sbv nv a b sa sb n (valid_of_entry hEntry)
      hArgs hA hB hSA hSB hN

/-- Complete selected-unit claim for the sole actual captured private root.
The safety component follows from the same total all-input execution theorem. -/
theorem verify : Expected.claim := by
  refine ⟨rfl, rfl, rfl, rfl, rfl, rfl, ?_, property⟩
  intro id found hGet
  cases id with
  | zero =>
    change some body = some found at hGet
    cases hGet
    refine ⟨rfl, captured_admitted, ?_⟩
    intro q hValid _
    obtain ⟨av,sav,bv,sbv,nv,a,b,sa,sb,n,_,_,_,_,_,_,hTotal⟩ := total q hValid
    exact hTotal.1.1
  | succ _ => cases hGet

end Proof
end
