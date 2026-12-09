prelude
import Captured
import Spec
import ArrayRead
import Anneal.MirWp.V2ReturnMem
import Anneal.MirWp.V2StepShield
import Anneal.InitLemmas
import Init.Data.Nat.Lemmas
import Init.Data.Int.Order
import Init.Data.BitVec.Lemmas
import Init.Data.List.Lemmas
import Init.Data.UInt.Lemmas
import SharedInput
import Memory

open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
set_option maxRecDepth 2048
set_option maxHeartbeats 1000000
namespace AuthBinding.NativeProof
noncomputable abbrev p := entryProgForBody Captured.program 1
abbrev U := MirTy.int .isize false
abbrev B := MirTy.int .i8 false
abbrev uninit := LocalSlot.immediate none
abbrev val (v : Val) := LocalSlot.immediate (some v)
def usize (i : Nat) : Val := .scalar ⟨.isize,false,BitVec.ofNat 128 i⟩
def headLocals (a e : PtrVal) (n : UInt64) (i : Nat) (x : Option Val) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e n),.dead,.dead,.dead,.dead,uninit,
 val (usize i),val .unit,val .unit,.dead,.dead,.dead,.dead,.dead,.dead,uninit,
 .dead,.dead,.immediate x,uninit,uninit,uninit,.dead,uninit]
theorem rv_bin (tys : List MirTy) (ls l1 l2 : List LocalSlot) (m m1 m2 : MemoryState)
      (ty : MirTy) (op : BinOp) (left right : Operand) (a b v : Val)
      (hop : op = .lt ∨ op = .ne ∨ op = .add)
      (hL : evalPrimitiveOperandV2 tys ls m left = .ok (a,l1,m1))
      (hR : evalPrimitiveOperandV2 tys l1 m1 right = .ok (b,l2,m2))
      (hv : evalBinOp op a b = .ok v) :
    evalRvalueV2 tys ls m ty (.binaryOp op left right) = .ok (v,l2,m2) := by
  cases hop with
  | inl h => subst op; unfold evalRvalueV2; dsimp only; simp only [hL,hR,hv]
  | inr h => cases h with
    | inl h => subst op; unfold evalRvalueV2; dsimp only; simp only [hL,hR,hv]
    | inr h => subst op; unfold evalRvalueV2; dsimp only; simp only [hL,hR,hv]
theorem usize_nat (i : Nat) (hi : i < 2^64) : (BitVec.ofNat 128 i).toNat = i :=
  toNat_bvOfNat_128 (Nat.lt_trans hi (by decide))
theorem usize_wf (i : Nat) (hi : i < 2^64) : checkValV2 (usize i) U = true :=
  checkValV2_int_iff.mpr ⟨_,rfl,truncateBits_ofNat_of_lt .isize hi⟩
theorem usize_lt32 (i : Nat) (hi : i < 32) : evalBinOp .lt (usize i) (usize 32) = .ok (.bool true) := by
  have hn := usize_nat i (Nat.lt_trans hi (by decide))
  unfold usize
  rw [(evalBinOp_cmp_eq .isize false _ _).2.2.1,
    decodeScalar_unsigned_of_lt (show (BitVec.ofNat 128 i).toNat < 2^64 by rw [hn]; exact Nat.lt_trans hi (by decide)),
    decodeScalar_unsigned_of_lt (by decide : (BitVec.ofNat 128 32).toNat < 2^64)]
  simp only [hn, BitVec.toNat_ofNat, Anneal.InitLemmas.int_ofNat_lt_iff]
  exact congrArg Except.ok (congrArg Val.bool (decide_eq_true hi))
theorem rv_read {tys : List MirTy} {ls : List LocalSlot} {m : MemoryState} {pl : Place}
    {ty : MirTy} {v : Val}
      (hr : readPlaceV2 tys ls m false pl = .ok (ty,some v,ls,m)) :
    evalRvalueV2 tys ls m ty (.use (.copy pl)) = .ok (v,ls,m) := by
  unfold evalRvalueV2 evalOperandToSlotV2
  dsimp only
  rw [hr]
  dsimp only
  rw [mirTy_beq_refl]
  rfl
theorem byte_wf (b : UInt8) : checkValV2 (Spec.byteVal b) B = true :=
  checkValV2_int_iff.mpr ⟨_,rfl,truncateBits_ofNat_of_lt .i8 b.toNat_lt⟩
theorem loop_test (cm : CallerMemory) (a e : PtrVal) (n : UInt64) (i : Nat) (x : Option Val)
 (hi : i < 32) : RunsToV2 p
 (stateV2 (frameV2 1 4 0 (headLocals a e n i x)) cm (entryMemoryWithCaller cm))
 (stateV2 (frameV2 1 5 0 [uninit,val (.ptr a),val (.slicePtr e n),.dead,.dead,.dead,.dead,uninit,
 val (usize i),val .unit,val .unit,uninit,uninit,.dead,.dead,.dead,.dead,uninit,
 .dead,.dead,.immediate x,uninit,uninit,uninit,.dead,uninit]) cm (entryMemoryWithCaller cm)) := by
 refine .step (by rfl) ?_
 refine .step (by rfl) ?_
 refine .step (by
   exact evalStepV2_assign_local rfl rfl rfl rfl
     (evalRvalueV2_use_copy_ok rfl rfl rfl)
     (writePlaceDestV2_immediate_ok (checkValV2_int_iff.mpr ⟨_,rfl,
       truncateBits_ofNat_of_lt .isize (Nat.lt_trans hi (by decide))⟩) rfl rfl)) ?_
 dsimp only
 have hCmp := usize_lt32 i hi
 refine .step (by
   exact evalStepV2_assign_local rfl rfl rfl rfl
     (rv_bin _ _ _ _ _ _ _ _ .lt _ _ _ _ _ (Or.inl rfl) rfl rfl hCmp)
     (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
 refine .step (by rfl) ?_
 exact .refl _

theorem rv_metadata {ls : List LocalSlot} {m : MemoryState} {e : PtrVal}
      (hs : Trusted.MirSemantics.getElem? ls 2 = some (val (.slicePtr e 32)))
      (hr : refValidInMem m .shared (.slice B) (.slicePtr e 32) = .ok ()) :
    evalRvalueV2 Captured.body_1.locals ls m U (.unaryOp .ptrMetadata (.copy ⟨2,[]⟩)) =
      .ok (usize 32,ls,m) := by
  have hread : evalOperandToSlotV2 Captured.body_1.locals ls m (.copy ⟨2,[]⟩) =
      .ok (.ref .shared (.slice B),some (.slicePtr e 32),ls,m) := by
    unfold evalOperandToSlotV2
    exact readPlaceV2_copy_local rfl hs rfl
  unfold evalRvalueV2
  dsimp only
  rw [hread]
  dsimp only
  rw [hr]
  rfl
structure Reads (cm : CallerMemory) (a e : PtrVal) (A E : Nat → UInt8) : Prop where
  enrolledValid : refValidInMem (entryMemoryWithCaller cm) .shared (.slice B) (.slicePtr e 32) = .ok ()
  actualRead : ∀ (ls : List LocalSlot) (idx i : Nat),
    Trusted.MirSemantics.getElem? ls 1 = some (val (.ptr a)) →
    Trusted.MirSemantics.getElem? Captured.body_1.locals idx = some U →
    Trusted.MirSemantics.getElem? ls idx = some (val (usize i)) → i < 32 →
    readPlaceV2 Captured.body_1.locals ls (entryMemoryWithCaller cm) false ⟨1,[.deref,.index idx]⟩ =
      .ok (B,some (Spec.byteVal (A i)),ls,entryMemoryWithCaller cm)
  enrolledRead : ∀ (ls : List LocalSlot) (idx i : Nat),
    Trusted.MirSemantics.getElem? ls 2 = some (val (.slicePtr e 32)) →
    Trusted.MirSemantics.getElem? Captured.body_1.locals idx = some U →
    Trusted.MirSemantics.getElem? ls idx = some (val (usize i)) → i < 32 →
    readPlaceV2 Captured.body_1.locals ls (entryMemoryWithCaller cm) false ⟨2,[.deref,.index idx]⟩ =
      .ok (B,some (Spec.byteVal (E i)),ls,entryMemoryWithCaller cm)

def compareLocals (a e : PtrVal) (i : Nat) (ab eb : UInt8) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e 32),.dead,.dead,.dead,.dead,uninit,
 val (usize i),val .unit,val .unit,uninit,.dead,val .unit,uninit,val (Spec.byteVal ab),val (usize i),uninit,
 val (Spec.byteVal eb),val (usize i),val (usize 32),uninit,uninit,uninit,.dead,uninit]

theorem loop_reads (cm : CallerMemory) (a e : PtrVal) (A E : Nat → UInt8)
      (r : Reads cm a e A E) (i : Nat) (x : Option Val) (hi : i < 32) :
    RunsToV2 p (stateV2 (frameV2 1 5 0 [uninit,val (.ptr a),val (.slicePtr e 32),.dead,.dead,.dead,.dead,uninit,
 val (usize i),val .unit,val .unit,uninit,uninit,.dead,.dead,.dead,.dead,uninit,
 .dead,.dead,.immediate x,uninit,uninit,uninit,.dead,uninit]) cm (entryMemoryWithCaller cm))
      (stateV2 (frameV2 1 7 1 (compareLocals a e i (A i) (E i))) cm (entryMemoryWithCaller cm)) := by
  have hWi := usize_wf i (Nat.lt_trans hi (by decide))
  have hCmp := usize_lt32 i hi
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (evalRvalueV2_use_copy_ok rfl rfl rfl)
      (writePlaceDestV2_immediate_ok hWi rfl rfl)) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_bin _ _ _ _ _ _ _ _ .lt _ _ _ _ _ (Or.inl rfl) rfl rfl hCmp)
      (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_read (r.actualRead _ 16 i rfl rfl rfl hi))
      (writePlaceDestV2_immediate_ok (byte_wf (A i)) rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (evalRvalueV2_use_copy_ok rfl rfl rfl)
      (writePlaceDestV2_immediate_ok hWi rfl rfl)) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_metadata rfl r.enrolledValid)
      (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_bin _ _ _ _ _ _ _ _ .lt _ _ _ _ _ (Or.inl rfl) rfl rfl hCmp)
      (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_read (r.enrolledRead _ 19 i rfl rfl rfl hi))
      (writePlaceDestV2_immediate_ok (byte_wf (E i)) rfl rfl)) ?_
  dsimp only
  exact .refl _

theorem usize_inc (i : Nat) (hi : i < 32) :
    evalBinOp .add (usize i) (usize 1) = .ok (usize (i+1)) := by
  have hn := usize_nat i (Nat.lt_trans hi (by decide))
  unfold usize
  rw [evalBinOp_add_unsigned_eq .isize (by rw [hn]; exact Nat.lt_trans hi (by decide)) (by decide)]
  rw [hn,show (BitVec.ofNat 128 1).toNat = 1 from rfl]
  have hBound : i+1 < intWidthModulus .isize := Nat.lt_trans (Nat.succ_lt_succ hi) (by decide)
  exact congrArg (fun n => (Except.ok (.scalar ⟨.isize,false,BitVec.ofNat 128 n⟩) : Except FaultKind Val))
    (Anneal.InitLemmas.nat_mod_eq_of_lt hBound)

theorem byte_ne (a b : UInt8) : evalBinOp .ne (Spec.byteVal a) (Spec.byteVal b) =
    .ok (.bool (decide (a ≠ b))) := by
  unfold Spec.byteVal
  have ha := usize_nat a.toNat (Nat.lt_trans a.toNat_lt (by decide))
  have hb := usize_nat b.toNat (Nat.lt_trans b.toNat_lt (by decide))
  rw [(evalBinOp_cmp_eq .i8 false _ _).2.1,
    decodeScalar_unsigned_of_lt (by rw [ha]; exact a.toNat_lt),
    decodeScalar_unsigned_of_lt (by rw [hb]; exact b.toNat_lt)]
  rw [ha,hb]
  apply congrArg Except.ok
  apply congrArg Val.bool
  apply Bool.eq_iff_iff.mpr
  simp only [bne_iff_ne, decide_eq_true_eq]
  constructor
  · intro h heq
    exact h (congrArg (fun v : UInt8 => Int.ofNat v.toNat) heq)
  · intro h heq
    exact h (UInt8.toNat_inj.mp (Int.ofNat.inj heq))

theorem compare_branch (cm : CallerMemory) (a e : PtrVal) (i : Nat) (ab eb : UInt8)
    (neq : Bool) (hc : evalBinOp .ne (Spec.byteVal ab) (Spec.byteVal eb) = .ok (.bool neq)) :
    RunsToV2 p (stateV2 (frameV2 1 7 1 (compareLocals a e i ab eb)) cm (entryMemoryWithCaller cm))
    (stateV2 (frameV2 1 (if neq then 8 else 9) 0
      [uninit,val (.ptr a),val (.slicePtr e 32),.dead,.dead,.dead,.dead,uninit,
       val (usize i),val .unit,val .unit,uninit,.dead,val .unit,uninit,uninit,val (usize i),uninit,
       uninit,val (usize i),val (usize 32),uninit,uninit,uninit,.dead,uninit]) cm (entryMemoryWithCaller cm)) := by
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_bin _ _ _ _ _ _ _ _ .ne _ _ _ _ _ (Or.inr (Or.inl rfl)) rfl rfl hc)
      (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
  cases neq <;> exact .step (by rfl) (.refl _)

theorem loop_advance (cm : CallerMemory) (a e : PtrVal) (i : Nat) (hi : i < 32) :
    RunsToV2 p (stateV2 (frameV2 1 9 0
      [uninit,val (.ptr a),val (.slicePtr e 32),.dead,.dead,.dead,.dead,uninit,
       val (usize i),val .unit,val .unit,uninit,.dead,val .unit,uninit,uninit,val (usize i),uninit,
       uninit,val (usize i),val (usize 32),uninit,uninit,uninit,.dead,uninit]) cm (entryMemoryWithCaller cm))
      (stateV2 (frameV2 1 4 0 (headLocals a e 32 (i+1) (some (usize 32)))) cm (entryMemoryWithCaller cm)) := by
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_bin _ _ _ _ _ _ _ _ .add _ _ _ _ _ (Or.inr (Or.inr rfl)) rfl rfl (usize_inc i hi))
      (writePlaceDestV2_immediate_ok (usize_wf (i+1) (Nat.lt_trans (Nat.succ_lt_succ hi) (by decide))) rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  dsimp only
  exact .refl _

theorem mismatch_return (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (i : Nat) :
    RunsV2 p (fun o => o = .returned ⟨.bool false,cm⟩)
      (stateV2 (frameV2 1 8 0
      [uninit,val (.ptr a),val (.slicePtr e 32),.dead,.dead,.dead,.dead,uninit,
       val (usize i),val .unit,val .unit,uninit,.dead,val .unit,uninit,uninit,val (usize i),uninit,
       uninit,val (usize i),val (usize 32),uninit,uninit,uninit,.dead,uninit]) cm (entryMemoryWithCaller cm)) := by
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  exact runsV2_done (evalStepV2_return_entry_ok hcm rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) rfl

theorem equal_return (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (x : Option Val) :
    RunsV2 p (fun o => o = .returned ⟨.bool true,cm⟩)
      (stateV2 (frameV2 1 4 0 (headLocals a e 32 32 x)) cm (entryMemoryWithCaller cm)) := by
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  exact runsV2_done (evalStepV2_return_entry_ok hcm rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) rfl

theorem loop_total (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (A E : Nat → UInt8) (r : Reads cm a e A E) (k : Nat) :
    ∀ i, i+k=32 → ∀ x, ∃ accepted : Bool,
    RunsV2 p (fun o => o = .returned ⟨.bool accepted,cm⟩)
      (stateV2 (frameV2 1 4 0 (headLocals a e 32 i x)) cm (entryMemoryWithCaller cm)) ∧
      (accepted = true ↔ ∀ j, i ≤ j → j < 32 → A j = E j) := by
  induction k with
  | zero =>
    intro i hi x
    have he : i = 32 := by simpa only [Nat.add_zero] using hi
    subst i
    refine ⟨true,equal_return cm hcm a e x,?_⟩
    exact ⟨fun _ j hj hj' => False.elim (Nat.not_lt_of_ge hj hj'),fun _ => rfl⟩
  | succ k ih =>
    intro i hsum x
    have hi : i < 32 := by rw [← hsum]; exact Nat.lt_add_of_pos_right (Nat.zero_lt_succ k)
    have hnext : (i+1)+k=32 := by rw [Nat.add_assoc, Nat.add_comm 1 k]; exact hsum
    have hSeg := runsToV2_trans (loop_test cm a e 32 i x hi) (loop_reads cm a e A E r i x hi)
    by_cases he : A i = E i
    · have hc : evalBinOp .ne (Spec.byteVal (A i)) (Spec.byteVal (E i)) = .ok (.bool false) := by
        rw [byte_ne,show decide (A i ≠ E i) = false from decide_eq_false (not_not_intro he)]
      let ⟨b,hRun,hpost⟩ := ih (i+1) hnext (some (usize 32))
      refine ⟨b,?_,?_⟩
      · exact runsToV2_runsV2 (runsToV2_trans hSeg (runsToV2_trans (compare_branch cm a e i (A i) (E i) false hc)
          (loop_advance cm a e i hi))) hRun
      · rw [hpost]
        constructor
        · intro h j hj hj'
          cases Nat.eq_or_lt_of_le hj with
          | inl heq => cases heq; exact he
          | inr hlt => exact h j hlt hj'
        · intro h j hj hj'
          exact h j (Nat.le_trans (Nat.le_succ i) hj) hj'
    · have hc : evalBinOp .ne (Spec.byteVal (A i)) (Spec.byteVal (E i)) = .ok (.bool true) := by
        rw [byte_ne,show decide (A i ≠ E i) = true from decide_eq_true he]
      refine ⟨false,?_,?_⟩
      · exact runsToV2_runsV2 (runsToV2_trans hSeg (compare_branch cm a e i (A i) (E i) true hc))
          (mismatch_return cm hcm a e i)
      · exact ⟨fun h => Bool.noConfusion h,fun h => False.elim (he (h i (Nat.le_refl i) hi))⟩

def entryLocals (a e : PtrVal) (n : UInt64) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e n),.dead,.dead,.dead,.dead,uninit,
 .dead,.dead,val .unit,.dead,.dead,.dead,.dead,.dead,.dead,uninit,
 .dead,.dead,uninit,uninit,uninit,uninit,.dead,uninit]
def lengthLocals (a e : PtrVal) (n : UInt64) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e n),val .unit,uninit,uninit,.dead,uninit,
 .dead,.dead,val .unit,.dead,.dead,.dead,.dead,.dead,.dead,uninit,
 .dead,.dead,uninit,uninit,uninit,uninit,.dead,uninit]

theorem length_call (cm : CallerMemory) (e : PtrVal) (n : UInt64)
    (hr : refValidInMem (entryMemoryWithCaller cm) .shared (.slice B) (.slicePtr e n) = .ok ()) :
    execCoreCallOpWithMemOutcome (entryMemoryWithCaller cm) .sliceLen
      [(.ref .shared (.slice B),.slicePtr e n)] U =
      .ok (usize n.toNat) (entryMemoryWithCaller cm) := by
  unfold execCoreCallOpWithMemOutcome
  rw [show execAllocCoreCallOutcome (entryMemoryWithCaller cm) .sliceLen
    [(.ref .shared (.slice B),.slicePtr e n)] U = none from rfl]
  unfold execCoreCallWithMemOutcome execCoreCallOp
  dsimp only
  rw [show U.beq (.int .isize false) = true from rfl]
  rw [hr,truncateBits_ofNat_of_lt .isize n.toNat_lt]
  rfl

theorem entry_length (cm : CallerMemory) (a e : PtrVal) (n : UInt64)
    (hw : e.width = .isize)
    (hr : refValidInMem (entryMemoryWithCaller cm) .shared (.slice B) (.slicePtr e n) = .ok ())
    (neq : Bool) (hc : evalBinOp .ne (usize n.toNat) (usize 32) = .ok (.bool neq)) :
    RunsToV2 p (stateV2 (frameV2 1 0 0 (entryLocals a e n)) cm (entryMemoryWithCaller cm))
      (stateV2 (frameV2 1 (if neq then 2 else 3) 0 (lengthLocals a e n)) cm (entryMemoryWithCaller cm)) := by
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
      (rv_bin _ _ _ _ _ _ _ _ .ne _ _ _ _ _ (Or.inr (Or.inl rfl)) rfl rfl hc)
      (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
  cases neq <;> exact .step (by rfl) (.refl _)

theorem length_reject (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (n : UInt64) :
    RunsV2 p (fun o => o = .returned ⟨.bool false,cm⟩)
      (stateV2 (frameV2 1 2 0 (lengthLocals a e n)) cm (entryMemoryWithCaller cm)) := by
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  exact runsV2_done (evalStepV2_return_entry_ok hcm rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl) rfl

theorem length_accept (cm : CallerMemory) (a e : PtrVal) :
    RunsToV2 p (stateV2 (frameV2 1 3 0 (lengthLocals a e 32)) cm (entryMemoryWithCaller cm))
      (stateV2 (frameV2 1 4 0 (headLocals a e 32 0 none)) cm (entryMemoryWithCaller cm)) := by
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  exact .step (by rfl) (.refl _)
/-- Discharge every loop read from valid caller allocation bytes. Shared
    array and slice regions may overlap, including identical pointers. -/
theorem reads_of_bytes (cm : CallerMemory) (a e : PtrVal)
    (actual enrolled : List UInt8)
    (ha : AuthBinding.SharedInput.BytesAt cm a 32 actual)
    (he : AuthBinding.SharedInput.BytesAt cm e 32 enrolled)
    (hr : refValidInMem (entryMemoryWithCaller cm) .shared (.slice B) (.slicePtr e 32) = .ok ()) :
    Reads cm a e (fun j => actual[j]?.getD 0) (fun j => enrolled[j]?.getD 0) := by
  refine ⟨hr,?_,?_⟩
  · intro ls idx i hptr hit hidx hi
    obtain ⟨aid,alloc,b,prov,hp,hfind,hl,hbound,hal,_,_,haddr,hbyte,_,hload⟩ := ha.atByte i hi
    have hn := usize_nat i (Nat.lt_trans hi (by decide))
    have hh := AuthBinding.HeaderProof.read_array_index Captured.body_1.locals ls
      (entryMemoryWithCaller cm) 1 idx 32 (BitVec.ofNat 128 i) a aid alloc (Spec.byteVal b)
      rfl hptr hit hidx (by rw [hn]; exact hi) hp hfind hl hbound hal
      (by rw [hn]; exact haddr) (by rw [hn]; exact hload)
    simpa only [hn,hbyte,Option.getD_some,AuthBinding.SharedInput.byteVal_eq] using hh
  · intro ls idx i hptr hit hidx hi
    obtain ⟨aid,alloc,b,prov,hp,hfind,hl,_,_,hbound,hal,_,hbyte,_,hload⟩ := he.atByte i hi
    have hn := usize_nat i (Nat.lt_trans hi (by decide))
    have hh := AuthBinding.Memory.read_slice_byte
      (tys := Captured.body_1.locals) (locals := ls) (sl := 2) (ix := idx)
      (mem := entryMemoryWithCaller cm) (len := 32) (sv := ⟨.isize,false,BitVec.ofNat 128 i⟩)
      rfl hptr hit hidx rfl rfl (by rw [hn]; exact hi) hp hfind hl
      (by rw [hn]; exact hbound) (by rw [hn]; exact hal) (by rw [hn]; exact hload)
    simpa only [hn,hbyte,Option.getD_some,AuthBinding.SharedInput.byteVal_eq] using hh


theorem list_eq_of_getD (xs ys : List UInt8) (hl : xs.length = ys.length)
    (hp : ∀ j, j < xs.length → xs[j]?.getD 0 = ys[j]?.getD 0) : xs = ys := by
  induction xs generalizing ys with
  | nil =>
    cases ys with
    | nil => rfl
    | cons y ys => cases hl
  | cons x xs ih =>
    cases ys with
    | nil => cases hl
    | cons y ys =>
      have hxy : x = y := hp 0 (Nat.zero_lt_succ _)
      have ht : xs = ys := ih ys (Nat.succ.inj hl) (fun j hj => hp (j+1) (Nat.succ_lt_succ hj))
      cases hxy
      cases ht
      rfl

theorem bool_and_true {a b : Bool} (h : (a && b) = true) : a = true ∧ b = true := by
  cases a <;> cases b <;> cases h <;> exact ⟨rfl,rfl⟩

theorem entry_args (q : Query) (hv : ValidEntryArgsV2 Captured.body_1 q) :
    ∃ (a e : PtrVal) (n : UInt64), q.args = [.ptr a,.slicePtr e n] ∧ e.width = .isize ∧
      refValidInMem (entryMemoryWithCaller q.callerMem) .shared (.array B 32) (.ptr a) = .ok () ∧
      refValidInMem (entryMemoryWithCaller q.callerMem) .shared (.slice B) (.slicePtr e n) = .ok () := by
  have hargs : checkArgsMatchV2 q.args [.ref .shared (.array B 32),.ref .shared (.slice B)] = true := hv.2.1
  obtain ⟨v0,v1,hargs,h0,h1⟩ := checkArgsMatchV2_pair_inv hargs
  obtain ⟨a,ha,_⟩ := (checkValV2_ref_sized_iff (v := v0) (reqMut := .shared) (pt := .array B 32) (by rfl)).mp h0
  obtain ⟨e,n,he,hw⟩ := checkValV2_slicePtr_iff.mp h1
  have heq : q.args = [.ptr a,.slicePtr e n] := by rw [hargs,ha,he]
  have hRefs := hv.2.2.1
  change refsValidInMemList (entryMemoryWithCaller q.callerMem)
    [.ref .shared (.array B 32),.ref .shared (.slice B)] q.args = true at hRefs
  rw [heq] at hRefs
  dsimp only [refsValidInMemList] at hRefs
  exact ⟨a,e,n,heq,hw,
    AuthBinding.SharedInput.refValid_of_refsValid (bool_and_true hRefs).1,
    AuthBinding.SharedInput.refValid_of_refsValid (bool_and_true (bool_and_true hRefs).2).1⟩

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

/-- Finite execution of captured body 1 from every valid entry, with exact
    caller memory and the declarative native-key postcondition. -/
theorem total (q : Query) (hv : ValidEntryArgsV2 Captured.body_1 q) :
    ∃ out : Out, (∃ fuel, execProgV2 p fuel q (fun o => o = .returned out)) ∧ Spec.nativePost q out := by
  obtain ⟨a,e,n,hargs,hw,har,her⟩ := entry_args q hv
  obtain ⟨actual,ha⟩ := AuthBinding.SharedInput.array32_bytes hv.1 har
  obtain ⟨enrolled,he⟩ := AuthBinding.SharedInput.slice_bytes hv.1 her
  have hInit := BodyCtx.initStateV2_ok_frameV2
    (⟨Captured.program,1,Captured.body_1⟩ : BodyCtx) rfl (by rfl) hv
  change initStateV2 p q = .ok (stateV2 (frameV2 1 0 0
    (initLocalsLoop Captured.body_1 q.args 0 Captured.body_1.locals)) q.callerMem
    (entryMemoryWithCaller q.callerMem)) at hInit
  rw [hargs] at hInit
  change initStateV2 p q = .ok (stateV2 (frameV2 1 0 0 (entryLocals a e n)) q.callerMem
    (entryMemoryWithCaller q.callerMem)) at hInit
  by_cases hn : n.toNat = 32
  · have hnv : n = 32 := UInt64.toNat_inj.mp hn
    subst n
    have r := reads_of_bytes q.callerMem a e actual enrolled ha he her
    obtain ⟨accepted,hRun,hpost⟩ := loop_total q.callerMem hv.1 a e _ _ r 32 0 rfl none
    have hTrace := runsToV2_trans (entry_length q.callerMem a e 32 hw her false rfl)
      (length_accept q.callerMem a e)
    refine ⟨⟨.bool accepted,q.callerMem⟩,execProgV2_of_runsV2 hInit (runsToV2_runsV2 hTrace hRun),?_⟩
    unfold Spec.nativePost
    rw [hargs]
    refine ⟨actual,enrolled,ha.region,he.region,?_,rfl⟩
    constructor
    · intro hyes
      refine ⟨he.region.1,list_eq_of_getD actual enrolled (ha.region.1.trans he.region.1.symm) ?_⟩
      intro j hj
      exact hpost.mp hyes j (Nat.zero_le j) (by rw [ha.region.1] at hj; exact hj)
    · intro hh
      apply hpost.mpr
      intro j _ _
      rw [hh.2]
  · have hc : evalBinOp .ne (usize n.toNat) (usize 32) = .ok (.bool true) := by
      rw [usize_ne32 n.toNat n.toNat_lt,show decide (n.toNat ≠ 32) = true from decide_eq_true hn]
    have hRun := runsToV2_runsV2 (entry_length q.callerMem a e n hw her true hc)
      (length_reject q.callerMem hv.1 a e n)
    refine ⟨⟨.bool false,q.callerMem⟩,execProgV2_of_runsV2 hInit hRun,?_⟩
    unfold Spec.nativePost
    rw [hargs]
    refine ⟨actual,enrolled,ha.region,he.region,?_,rfl⟩
    exact ⟨fun h => Bool.noConfusion h,fun hh => False.elim (hn (he.region.1.symm.trans hh.1))⟩

/-- The actual captured body terminates normally, preserves caller memory, and
    satisfies the full public native-key contract on every valid entry. -/
theorem target : Spec.targetProperty Captured.program
    "rust-path-v1::native_key_matches" Spec.nativePost := by
  refine ⟨1,Captured.body_1,rfl,rfl,?_,?_⟩
  · refine ⟨rfl,(by rfl),?_⟩
    intro q hv _
    obtain ⟨out,⟨fuel,hExec⟩,hPost⟩ := total q hv
    exact (spec_and_behaviorV2_of_exec_eq hExec).2.2.2
      ((Spec.contract Spec.nativePost).post q) hPost
  · intro q hv
    obtain ⟨out,⟨fuel,hExec⟩,hPost⟩ := total q hv
    have h := spec_and_behaviorV2_of_exec_eq hExec
    exact ⟨h.2.2.1,out,h.2.1,hPost⟩
end AuthBinding.NativeProof
