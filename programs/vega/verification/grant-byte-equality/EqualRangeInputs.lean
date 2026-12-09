module
prelude
public import EqualRange
public import GrantMemory

@[expose] public section
namespace GrantByteEquality.EqualRange
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

private theorem both {a b : Bool} (h : (a && b) = true) : a = true ∧ b = true := by
  cases a <;> cases b <;> simp_all

private theorem valid_ref {m : MemoryState} {v : Val}
    (h : refsValidInMem m Spec.bytesTy v = true) :
    refValidInMem m .shared (.slice (.int .i8 false)) v = .ok () := by
  unfold Spec.bytesTy Spec.u8Ty at h
  unfold refsValidInMem at h
  change (match refValidInMem m .shared (.slice (.int .i8 false)) v with
    | .ok () => true | .error _ => false) = true at h
  cases he : refValidInMem m .shared (.slice (.int .i8 false)) v with
  | error k => rw [he] at h; cases h
  | ok u => cases u; rfl

/-- Every valid actual invocation has byte/scalar witnesses for the helper's
contract. This includes empty slices with no allocation provenance. -/
theorem input_witnesses (q : Query) (hv : ValidEntryArgsV2 body q) :
    ∃ av sav bv sbv nv a b sa sb n,
      q.args = [av, sav, bv, sbv, nv] ∧
      Spec.sliceBytes q.callerMem av a ∧ Spec.sliceBytes q.callerMem bv b ∧
      Spec.scalarNat sav sa ∧ Spec.scalarNat sbv sb ∧ Spec.scalarNat nv n := by
  have hargs : checkArgsMatchV2 q.args
      [Spec.bytesTy, .int .isize false, Spec.bytesTy, .int .isize false,
        .int .isize false] = true := hv.2.1
  obtain ⟨av, restA, h0, hA, hr0⟩ := checkArgsMatchV2_cons_iff.mp hargs
  obtain ⟨sav, restS, h1, hSA, hr1⟩ := checkArgsMatchV2_cons_iff.mp hr0
  obtain ⟨bv, restB, h2, hB, hr2⟩ := checkArgsMatchV2_cons_iff.mp hr1
  obtain ⟨sbv, nv, h3, hSB, hN⟩ := checkArgsMatchV2_pair_inv hr2
  have heq : q.args = [av, sav, bv, sbv, nv] := by rw [h0, h1, h2, h3]
  have hRefs := hv.2.2.1
  change refsValidInMemList (entryMemoryWithCaller q.callerMem)
    [Spec.bytesTy, .int .isize false, Spec.bytesTy, .int .isize false,
      .int .isize false] q.args = true at hRefs
  rw [heq] at hRefs
  dsimp only [refsValidInMemList] at hRefs
  have hAR := valid_ref (both hRefs).1
  have hBR := valid_ref (both (both (both hRefs).2).2).1
  obtain ⟨ap, al, ha, _⟩ := checkValV2_slice_u8_inv hA
  obtain ⟨bp, bl, hb, _⟩ := checkValV2_slice_u8_inv hB
  obtain ⟨sbits, hs, _⟩ := checkValV2_int_iff.mp hSA
  obtain ⟨tbits, ht, _⟩ := checkValV2_int_iff.mp hSB
  obtain ⟨nbits, hn, _⟩ := checkValV2_int_iff.mp hN
  obtain ⟨a, haBytes, _⟩ := GrantByteEqualityMemory.valid_slice_bytes hv.1 (ha ▸ hAR)
  obtain ⟨b, hbBytes, _⟩ := GrantByteEqualityMemory.valid_slice_bytes hv.1 (hb ▸ hBR)
  refine ⟨av, sav, bv, sbv, nv, a, b, sbits.toNat, tbits.toNat, nbits.toNat,
    heq, ?_, ?_, ?_, ?_, ?_⟩
  · exact ha ▸ haBytes
  · exact hb ▸ hbBytes
  · exact ⟨_, hs, rfl⟩
  · exact ⟨_, ht, rfl⟩
  · exact ⟨_, hn, rfl⟩

end GrantByteEquality.EqualRange
