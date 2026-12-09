module
prelude
public import EqualRangeEntry
public import EqualRangeLoop
public import EqualRangeInputs
public import Init.ByCases

@[expose] public section
namespace GrantByteEquality.EqualRange
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

/-- All decoded valid calls to the actual captured helper terminate, preserve
caller memory, and accept exactly two fitting equal byte ranges. In particular
range validity is checked by the implementation, not a global precondition. -/
theorem total_decoded (cm : CallerMemory) (av sav bv sbv nv : Val)
    (a b : Spec.Bytes) (sa sb n : Nat)
    (hValid : ValidEntryArgsV2 body ⟨[av, sav, bv, sbv, nv], cm⟩)
    (hABytes : Spec.sliceBytes cm av a) (hBBytes : Spec.sliceBytes cm bv b)
    (hSA : Spec.scalarNat sav sa) (hSB : Spec.scalarNat sbv sb)
    (hN : Spec.scalarNat nv n) :
    Spec.totalCall Captured.program 0 ⟨[av, sav, bv, sbv, nv], cm⟩
      (Spec.boolPost cm (condition a sa b sb n)) := by
  have hInit := init_state hValid
  by_cases hFits : rangeFits a sa n ∧ rangeFits b sb n
  · have hEntry := entry_to_loop cm av sav bv sbv nv a b sa sb n hValid
      hABytes hBBytes hSA hSB hN hFits.1 hFits.2
    obtain ⟨accepted, hRun, hPost⟩ := Loop.good_range_loop
      cm av sav bv sbv nv a b sa sb n hValid hABytes hBBytes hSA hSB hN
      hFits.1 hFits.2
    apply totalCall_of_run hInit (runsToV2_runsV2 hEntry hRun)
    exact ⟨accepted, rfl,
      ⟨fun h => ⟨hFits.1, hFits.2, hPost.mp h⟩,
        fun h => hPost.mpr h.2.2⟩⟩
  · have hRun := bad_ranges_false cm av sav bv sbv nv a b sa sb n hValid
      hABytes hBBytes hSA hSB hN hFits
    apply totalCall_of_run hInit hRun
    refine ⟨false, rfl, ?_⟩
    exact ⟨fun h => Bool.noConfusion h,
      fun h => False.elim (hFits ⟨h.1, h.2.1⟩)⟩

/-- The decoded contract holds for any specified interpretation of a legal
query; no validity, memory, byte-read, or execution premise is omitted. -/
theorem total_with_bytes (q : Query) (av sav bv sbv nv : Val)
    (a b : Spec.Bytes) (sa sb n : Nat)
    (hValid : ValidEntryArgsV2 body q) (hArgs : q.args = [av, sav, bv, sbv, nv])
    (hABytes : Spec.sliceBytes q.callerMem av a)
    (hBBytes : Spec.sliceBytes q.callerMem bv b)
    (hSA : Spec.scalarNat sav sa) (hSB : Spec.scalarNat sbv sb)
    (hN : Spec.scalarNat nv n) :
    Spec.totalCall Captured.program 0 q
      (Spec.boolPost q.callerMem (condition a sa b sb n)) := by
  cases q with
  | mk args cm =>
    dsimp only at hArgs
    cases hArgs
    exact total_decoded cm av sav bv sbv nv a b sa sb n hValid
      hABytes hBBytes hSA hSB hN

/-- Every legal typed invocation has the decoded witnesses and satisfies the
total exact contract. Empty allocation-free slices and invalid ranges are
included through actual validity and the implementation's guard paths. -/
theorem total (q : Query) (hValid : ValidEntryArgsV2 body q) :
    ∃ av sav bv sbv nv a b sa sb n,
      q.args = [av, sav, bv, sbv, nv] ∧
      Spec.sliceBytes q.callerMem av a ∧ Spec.sliceBytes q.callerMem bv b ∧
      Spec.scalarNat sav sa ∧ Spec.scalarNat sbv sb ∧ Spec.scalarNat nv n ∧
      Spec.totalCall Captured.program 0 q
        (Spec.boolPost q.callerMem (condition a sa b sb n)) := by
  obtain ⟨av, sav, bv, sbv, nv, a, b, sa, sb, n, hArgs, hA, hB, hSA, hSB, hN⟩ :=
    input_witnesses q hValid
  exact ⟨av, sav, bv, sbv, nv, a, b, sa, sb, n, hArgs, hA, hB, hSA, hSB, hN,
    total_with_bytes q av sav bv sbv nv a b sa sb n hValid hArgs hA hB hSA hSB hN⟩

end GrantByteEquality.EqualRange
