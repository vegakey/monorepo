prelude
import PrefixProof
import Init.Data.UInt.Lemmas
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
namespace AuthBinding.PrefixProof
set_option maxRecDepth 2048
set_option maxHeartbeats 1000000

def entryLocals (a e : PtrVal) (n : UInt64) (activation : Bool) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e n),val (.bool activation),
 .dead,.dead,.dead,.dead,.dead,.dead,.dead,.dead,uninit,
 .dead,.dead,val .unit,.dead,.dead,.dead,.dead,.dead,.dead,
 uninit,.dead,.dead,uninit,uninit,uninit,uninit,.dead,uninit]

def lengthLocals (a e : PtrVal) (n : UInt64) (activation : Bool) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e n),val (.bool activation),
 val .unit,uninit,uninit,.dead,.dead,.dead,.dead,.dead,uninit,
 .dead,.dead,val .unit,.dead,.dead,.dead,.dead,.dead,.dead,
 uninit,.dead,.dead,uninit,uninit,uninit,uninit,.dead,uninit]

theorem length_call (cm : CallerMemory) (e : PtrVal) (n : UInt64)
    (hr : refValidInMem (entryMemoryWithCaller cm) .shared (.slice (.int .i8 false)) (.slicePtr e n) = .ok ()) :
    execCoreCallOpWithMemOutcome (entryMemoryWithCaller cm) .sliceLen
      [(.ref .shared (.slice (.int .i8 false)),.slicePtr e n)] (.int .isize false) =
      .ok (usize n.toNat) (entryMemoryWithCaller cm) := by
  unfold execCoreCallOpWithMemOutcome execAllocCoreCallOutcome
  change execCoreCallWithMemOutcome (entryMemoryWithCaller cm) .sliceLen
    [(.ref .shared (.slice (.int .i8 false)),.slicePtr e n)] (.int .isize false) = _
  unfold execCoreCallWithMemOutcome execCoreCallOp
  dsimp only
  rw [show MirTy.beq (.int .isize false) (.int .isize false) = true from rfl]
  rw [hr,truncateBits_ofNat_of_lt .isize n.toNat_lt]
  rfl

theorem entry_length (cm : CallerMemory) (a e : PtrVal) (n : UInt64) (activation : Bool)
    (hw : e.width = .isize)
    (hr : refValidInMem (entryMemoryWithCaller cm) .shared (.slice (.int .i8 false)) (.slicePtr e n) = .ok ())
    (short : Bool) (hc : evalBinOp .lt (usize n.toNat) (usize 32) = .ok (.bool short)) :
    RunsToV2 p
    (stateV2 (frameV2 2 0 0 (entryLocals a e n activation)) cm (entryMemoryWithCaller cm))
    (stateV2 (frameV2 2 (if short then 2 else 3) 0 (lengthLocals a e n activation)) cm (entryMemoryWithCaller cm)) := by
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (evalRvalueV2_ref_deref_ok rfl rfl rfl hr)
      (writePlaceDestV2_immediate_ok (checkValV2_slicePtr_iff.mpr ⟨e,n,rfl,hw⟩) rfl rfl)) ?_
  refine .step (by
    exact evalStepV2_coreCall_ok rfl rfl rfl rfl rfl rfl rfl rfl
      (length_call cm e n hr)
      (writePlaceV2_immediate_ok (usize_wf n.toNat n.toNat_lt) rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_bin _ _ _ _ _ _ _ _ .lt _ _ _ _ _ (Or.inl rfl) rfl rfl hc)
      (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
  cases short <;> exact .step (by rfl) (.refl _)



def gateLocals (a e : PtrVal) (n : UInt64) (activation : Bool)
    (l6 l8 l9 l10 : LocalSlot) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e n),val (.bool activation),
 val .unit,uninit,l6,.dead,l8,l9,l10,.dead,uninit,
 .dead,.dead,val .unit,.dead,.dead,.dead,.dead,.dead,.dead,
 uninit,.dead,.dead,uninit,uninit,uninit,uninit,.dead,uninit]

theorem activation_branch (cm : CallerMemory) (a e : PtrVal) (n : UInt64) (activation : Bool) :
    RunsToV2 p
    (stateV2 (frameV2 2 3 0 (lengthLocals a e n activation)) cm (entryMemoryWithCaller cm))
    (stateV2 (frameV2 2 (if activation then 4 else 9) 0
      (gateLocals a e n activation .dead uninit .dead .dead)) cm (entryMemoryWithCaller cm)) := by
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  cases activation <;> exact .step (by rfl) (.refl _)

theorem activation_length (cm : CallerMemory) (a e : PtrVal) (n : UInt64) (activation : Bool)
    (hw : e.width = .isize)
    (hr : refValidInMem (entryMemoryWithCaller cm) .shared (.slice (.int .i8 false)) (.slicePtr e n) = .ok ())
    (neq : Bool) (hc : evalBinOp .ne (usize n.toNat) (usize 32) = .ok (.bool neq)) :
    RunsToV2 p
    (stateV2 (frameV2 2 4 0 (gateLocals a e n activation .dead uninit .dead .dead)) cm (entryMemoryWithCaller cm))
    (stateV2 (frameV2 2 (if neq then 6 else 8) 0
      (gateLocals a e n activation .dead uninit uninit uninit)) cm (entryMemoryWithCaller cm)) := by
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (evalRvalueV2_ref_deref_ok rfl rfl rfl hr)
      (writePlaceDestV2_immediate_ok (checkValV2_slicePtr_iff.mpr ⟨e,n,rfl,hw⟩) rfl rfl)) ?_
  refine .step (by
    exact evalStepV2_coreCall_ok rfl rfl rfl rfl rfl rfl rfl rfl
      (length_call cm e n hr)
      (writePlaceV2_immediate_ok (usize_wf n.toNat n.toNat_lt) rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_bin _ _ _ _ _ _ _ _ .ne _ _ _ _ _ (Or.inr (Or.inl rfl)) rfl rfl hc)
      (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
  cases neq <;> exact .step (by rfl) (.refl _)

theorem guard_reject (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (n : UInt64) (activation : Bool) (live8 live9 : Bool) :
    RunsV2 p (fun o => o = .returned ⟨.bool false,cm⟩)
    (stateV2 (frameV2 2 7 0 (gateLocals a e n activation .dead (if live8 then uninit else .dead) (if live9 then uninit else .dead) .dead)) cm (entryMemoryWithCaller cm)) := by
  cases live8 <;> cases live9
  all_goals refine runsV2_step (by rfl) ?_
  all_goals refine runsV2_step (by rfl) ?_
  all_goals refine runsV2_step (by rfl) ?_
  all_goals refine runsV2_step (by rfl) ?_
  all_goals refine runsV2_step (by rfl) ?_
  all_goals refine runsV2_step (by rfl) ?_
  all_goals exact runsV2_done (evalStepV2_return_entry_ok hcm rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) rfl

theorem short_reject (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (n : UInt64) (activation : Bool) :
    RunsV2 p (fun o => o = .returned ⟨.bool false,cm⟩)
    (stateV2 (frameV2 2 2 0 (lengthLocals a e n activation)) cm (entryMemoryWithCaller cm)) := by
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  exact guard_reject cm hcm a e n activation false false

theorem activation_reject (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (n : UInt64) (activation : Bool) :
    RunsV2 p (fun o => o = .returned ⟨.bool false,cm⟩)
    (stateV2 (frameV2 2 6 0 (gateLocals a e n activation .dead uninit uninit uninit)) cm (entryMemoryWithCaller cm)) := by
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  exact guard_reject cm hcm a e n activation true true

theorem activation_accept (cm : CallerMemory) (a e : PtrVal) (n : UInt64) (activation : Bool) :
    RunsToV2 p
    (stateV2 (frameV2 2 8 0 (gateLocals a e n activation .dead uninit uninit uninit)) cm (entryMemoryWithCaller cm))
    (stateV2 (frameV2 2 9 0 (gateLocals a e n activation .dead uninit uninit .dead)) cm (entryMemoryWithCaller cm)) := by
  exact .step (by rfl) (.step (by rfl) (.refl _))

theorem initialize_loop (cm : CallerMemory) (a e : PtrVal) (n : UInt64)
    (activation : Bool) (live9 : Bool) :
    RunsToV2 p
    (stateV2 (frameV2 2 9 0 (gateLocals a e n activation .dead uninit (if live9 then uninit else .dead) .dead)) cm (entryMemoryWithCaller cm))
    (stateV2 (frameV2 2 10 0
      (headLocals a e n activation 0 .dead .dead (some .unit) none)) cm (entryMemoryWithCaller cm)) := by
  cases live9
  all_goals refine .step (by rfl) ?_
  all_goals refine .step (by rfl) ?_
  all_goals refine .step (by rfl) ?_
  all_goals refine .step (by rfl) ?_
  all_goals refine .step (by rfl) ?_
  all_goals refine .step (by rfl) ?_
  all_goals refine .step (by rfl) ?_
  all_goals refine .step (by rfl) ?_
  all_goals exact .step (by rfl) (.refl _)



theorem usize_lt32_result (i : Nat) (hi : i < 2^64) :
    evalBinOp .lt (usize i) (usize 32) = .ok (.bool (decide (i < 32))) := by
  have hn := usize_nat i hi
  unfold usize
  rw [(evalBinOp_cmp_eq .isize false _ _).2.2.1,
    decodeScalar_unsigned_of_lt (by rw [hn]; exact hi),
    decodeScalar_unsigned_of_lt (by decide : (BitVec.ofNat 128 32).toNat < 2^64),hn]
  apply congrArg Except.ok
  apply congrArg Val.bool
  apply Bool.eq_iff_iff.mpr
  simp only [BitVec.toNat_ofNat, decide_eq_true_eq, Anneal.InitLemmas.int_ofNat_lt_iff]

theorem usize_ne32 (i : Nat) (hi : i < 2^64) :
    evalBinOp .ne (usize i) (usize 32) = .ok (.bool (decide (i ≠ 32))) := by
  have hn := usize_nat i hi
  unfold usize
  rw [(evalBinOp_cmp_eq .isize false _ _).2.1,
    decodeScalar_unsigned_of_lt (by rw [hn]; exact hi),
    decodeScalar_unsigned_of_lt (by decide : (BitVec.ofNat 128 32).toNat < 2^64),hn]
  apply congrArg Except.ok
  apply congrArg Val.bool
  apply Bool.eq_iff_iff.mpr
  simp only [bne_iff_ne,decide_eq_true_eq]
  constructor
  · intro h heq
    exact h (congrArg Int.ofNat heq)
  · intro h heq
    exact h (Int.ofNat.inj heq)

theorem copy_from_gate (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (n : UInt64) (activation : Bool) (hn : 32 ≤ n.toNat)
    (A E : Nat → UInt8) (r : Reads cm a e n A E) (live9 : Bool) :
    ∃ accepted : Bool,
    RunsV2 p (fun o => o = .returned ⟨.bool accepted,cm⟩)
      (stateV2 (frameV2 2 9 0 (gateLocals a e n activation .dead uninit (if live9 then uninit else .dead) .dead))
        cm (entryMemoryWithCaller cm)) ∧
    (accepted = true ↔ ∀ j, j < 32 → A j = E j) := by
  obtain ⟨b,hRun,hPost⟩ := loop_total cm hcm a e n activation hn A E r 32 0 rfl (some .unit) none
  refine ⟨b,runsToV2_runsV2 (initialize_loop cm a e n activation live9) hRun,?_⟩
  simpa only [Nat.zero_le, true_implies] using hPost

theorem entry_total (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (n : UInt64) (activation : Bool)
    (hw : e.width = .isize) (A E : Nat → UInt8) (r : Reads cm a e n A E) :
    ∃ accepted : Bool,
    RunsV2 p (fun o => o = .returned ⟨.bool accepted,cm⟩)
      (stateV2 (frameV2 2 0 0 (entryLocals a e n activation)) cm (entryMemoryWithCaller cm)) ∧
    (accepted = true ↔ 32 ≤ n.toNat ∧ (∀ j, j < 32 → A j = E j) ∧
      (activation = true → n.toNat = 32)) := by
  by_cases hshort : n.toNat < 32
  · have hc : evalBinOp .lt (usize n.toNat) (usize 32) = .ok (.bool true) := by
      rw [usize_lt32_result n.toNat n.toNat_lt,show decide (n.toNat < 32) = true from decide_eq_true hshort]
    refine ⟨false,runsToV2_runsV2 (entry_length cm a e n activation hw r.actionValid true hc)
      (short_reject cm hcm a e n activation),?_⟩
    exact ⟨fun h => Bool.noConfusion h,fun h => False.elim (Nat.not_le_of_gt hshort h.1)⟩
  · have hn : 32 ≤ n.toNat := Nat.le_of_not_gt hshort
    have hc : evalBinOp .lt (usize n.toNat) (usize 32) = .ok (.bool false) := by
      rw [usize_lt32_result n.toNat n.toNat_lt,show decide (n.toNat < 32) = false from decide_eq_false hshort]
    have hSeg := runsToV2_trans (entry_length cm a e n activation hw r.actionValid false hc)
      (activation_branch cm a e n activation)
    cases activation with
    | false =>
      obtain ⟨b,hRun,hPost⟩ := copy_from_gate cm hcm a e n false hn A E r false
      refine ⟨b,runsToV2_runsV2 hSeg hRun,?_⟩
      constructor
      · intro h
        exact ⟨hn,hPost.mp h,fun h => Bool.noConfusion h⟩
      · intro h
        exact hPost.mpr h.2.1
    | true =>
      by_cases hlen : n.toNat = 32
      · have hne : evalBinOp .ne (usize n.toNat) (usize 32) = .ok (.bool false) := by
          rw [usize_ne32 n.toNat n.toNat_lt,show decide (n.toNat ≠ 32) = false from decide_eq_false (not_not_intro hlen)]
        have hSeg' := runsToV2_trans hSeg (runsToV2_trans
          (activation_length cm a e n true hw r.actionValid false hne) (activation_accept cm a e n true))
        obtain ⟨b,hRun,hPost⟩ := copy_from_gate cm hcm a e n true hn A E r true
        refine ⟨b,runsToV2_runsV2 hSeg' hRun,?_⟩
        exact ⟨fun h => ⟨hn,hPost.mp h,fun _ => hlen⟩,fun h => hPost.mpr h.2.1⟩
      · have hne : evalBinOp .ne (usize n.toNat) (usize 32) = .ok (.bool true) := by
          rw [usize_ne32 n.toNat n.toNat_lt,show decide (n.toNat ≠ 32) = true from decide_eq_true hlen]
        have hTrace := runsToV2_trans hSeg (activation_length cm a e n true hw r.actionValid true hne)
        refine ⟨false,runsToV2_runsV2 hTrace (activation_reject cm hcm a e n true),?_⟩
        exact ⟨fun h => Bool.noConfusion h,fun h => False.elim (hlen (h.2.2 rfl))⟩

end AuthBinding.PrefixProof
