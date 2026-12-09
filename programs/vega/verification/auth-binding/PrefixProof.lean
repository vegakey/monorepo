prelude
import Captured
import Spec
import Memory
import Anneal.MirWp.V2ReturnMem
import Anneal.MirWp.V2StepShield
import Anneal.InitLemmas
import Init.Data.Nat.Lemmas
import Init.Data.Int.Order
import Init.Data.BitVec.Lemmas
import Init.Data.List.Lemmas
import Init.Data.UInt.Lemmas
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
set_option maxRecDepth 2048
set_option maxHeartbeats 1000000
namespace AuthBinding.PrefixProof
noncomputable abbrev p := entryProgForBody Captured.program 2
abbrev uninit := LocalSlot.immediate none
abbrev val (v : Val) := LocalSlot.immediate (some v)
def usize (i : Nat) : Val := .scalar ⟨.isize,false,BitVec.ofNat 128 i⟩
def headLocals (a e : PtrVal) (n : UInt64) (activation : Bool) (i : Nat)
    (l16 l17 : LocalSlot) (x15 x25 : Option Val) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e n),val (.bool activation),
 .dead,.dead,.dead,.dead,.dead,.dead,.dead,.dead,uninit,
 val (usize i),val .unit,.immediate x15,l16,l17,.dead,.dead,.dead,.dead,
 uninit,.dead,.dead,.immediate x25,uninit,uninit,uninit,.dead,uninit]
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
theorem usize_wf (i : Nat) (hi : i < 2^64) : checkValV2 (usize i) (.int .isize false) = true :=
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
theorem byte_wf (b : UInt8) : checkValV2 (Spec.byteVal b) (.int .i8 false) = true :=
  checkValV2_int_iff.mpr ⟨_,rfl,truncateBits_ofNat_of_lt .i8 b.toNat_lt⟩
theorem loop_test (cm : CallerMemory) (a e : PtrVal) (n : UInt64) (activation : Bool) (i : Nat) (x15 x25 : Option Val)
 (hi : i < 32) : RunsToV2 p
 (stateV2 (frameV2 2 10 0 (headLocals a e n activation i .dead .dead x15 x25)) cm (entryMemoryWithCaller cm))
 (stateV2 (frameV2 2 11 0 (headLocals a e n activation i uninit uninit x15 x25)) cm (entryMemoryWithCaller cm)) := by
 refine .step (by rfl) ?_
 refine .step (by rfl) ?_
 refine .step (by
   exact evalStepV2_assign_local rfl rfl rfl rfl
     (evalRvalueV2_use_copy_ok rfl rfl rfl)
     (writePlaceDestV2_immediate_ok (checkValV2_int_iff.mpr ⟨_,rfl,
       truncateBits_ofNat_of_lt .isize (Nat.lt_trans hi (by decide))⟩) rfl rfl)) ?_
 dsimp only
 have hn : (BitVec.ofNat 128 i).toNat = i := toNat_bvOfNat_128 (Nat.lt_trans hi (by decide))
 have hCmp : evalBinOp .lt (usize i) (usize 32) = .ok (.bool true) := by
   unfold usize
   rw [(evalBinOp_cmp_eq .isize false _ _).2.2.1,
     decodeScalar_unsigned_of_lt (show (BitVec.ofNat 128 i).toNat < 2^64 by rw [hn]; exact Nat.lt_trans hi (by decide)),
     decodeScalar_unsigned_of_lt (by decide : (BitVec.ofNat 128 32).toNat < 2^64)]
   simp only [hn, BitVec.toNat_ofNat]
   exact congrArg Except.ok (congrArg Val.bool (by simp only [Anneal.InitLemmas.int_ofNat_lt_iff]; exact decide_eq_true hi))
 refine .step (by
   exact evalStepV2_assign_local rfl rfl rfl rfl
     (rv_bin _ _ _ _ _ _ _ _ .lt _ _ _ _ _ (Or.inl rfl) rfl rfl hCmp)
     (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
 refine .step (by rfl) ?_
 exact .refl _



theorem rv_metadata {ls : List LocalSlot} {m : MemoryState} {e : PtrVal} {n : UInt64}
    (hs : Trusted.MirSemantics.getElem? ls 2 = some (val (.slicePtr e n)))
    (hr : refValidInMem m .shared (.slice (.int .i8 false)) (.slicePtr e n) = .ok ()) :
    evalRvalueV2 Captured.body_2.locals ls m (.int .isize false)
      (.unaryOp .ptrMetadata (.copy ⟨2,[]⟩)) = .ok (usize n.toNat,ls,m) := by
  have hread : evalOperandToSlotV2 Captured.body_2.locals ls m (.copy ⟨2,[]⟩) =
    .ok (.ref .shared (.slice (.int .i8 false)),some (.slicePtr e n),ls,m) := by
    unfold evalOperandToSlotV2
    exact readPlaceV2_copy_local rfl hs rfl
  unfold evalRvalueV2
  dsimp only
  rw [hread]
  dsimp only
  rw [show MirTy.beq (.int .isize false) (.int .isize false) = true from rfl]
  rw [hr]
  dsimp only
  rw [truncateBits_ofNat_of_lt .isize n.toNat_lt]
  rfl

structure Reads (cm : CallerMemory) (a e : PtrVal) (n : UInt64) (A E : Nat → UInt8) : Prop where
  actionValid : refValidInMem (entryMemoryWithCaller cm) .shared
    (.slice (.int .i8 false)) (.slicePtr e n) = .ok ()
  recordRead : ∀ (ls : List LocalSlot) (idx i : Nat),
    Trusted.MirSemantics.getElem? Captured.body_2.locals idx = some (.int .isize false) →
    Trusted.MirSemantics.getElem? ls 1 = some (val (.ptr a)) →
    Trusted.MirSemantics.getElem? ls idx = some (val (usize i)) → i < 32 →
    readPlaceV2 Captured.body_2.locals ls (entryMemoryWithCaller cm) false ⟨1,[.deref,.index idx]⟩ =
      .ok (.int .i8 false,some (Spec.byteVal (A i)),ls,entryMemoryWithCaller cm)
  actionRead : ∀ (ls : List LocalSlot) (idx i : Nat),
    Trusted.MirSemantics.getElem? Captured.body_2.locals idx = some (.int .isize false) →
    Trusted.MirSemantics.getElem? ls 2 = some (val (.slicePtr e n)) →
    Trusted.MirSemantics.getElem? ls idx = some (val (usize i)) → i < 32 → i < n.toNat →
    readPlaceV2 Captured.body_2.locals ls (entryMemoryWithCaller cm) false ⟨2,[.deref,.index idx]⟩ =
      .ok (.int .i8 false,some (Spec.byteVal (E i)),ls,entryMemoryWithCaller cm)

def compareLocals (a e : PtrVal) (n : UInt64) (activation : Bool) (i : Nat)
    (x15 : Option Val) (ab eb : UInt8) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e n),val (.bool activation),
 .dead,.dead,.dead,.dead,.dead,.dead,.dead,.dead,uninit,
 val (usize i),val .unit,.immediate x15,uninit,.dead,val .unit,uninit,
 val (Spec.byteVal ab),val (usize i),uninit,val (Spec.byteVal eb),val (usize i),
 val (usize n.toNat),uninit,uninit,uninit,.dead,uninit]



theorem usize_lt (i j : Nat) (hi : i < j) (hj : j < 2^64) :
    evalBinOp .lt (usize i) (usize j) = .ok (.bool true) := by
  have hi' := Nat.lt_trans hi hj
  have hni := usize_nat i hi'
  have hnj := usize_nat j hj
  unfold usize
  rw [(evalBinOp_cmp_eq .isize false _ _).2.2.1,
    decodeScalar_unsigned_of_lt (by rw [hni]; exact hi'),
    decodeScalar_unsigned_of_lt (by rw [hnj]; exact hj)]
  simp only [hni,hnj,Anneal.InitLemmas.int_ofNat_lt_iff]
  exact congrArg Except.ok (congrArg Val.bool (decide_eq_true hi))

theorem loop_reads (cm : CallerMemory) (a e : PtrVal) (n : UInt64)
    (activation : Bool) (A E : Nat → UInt8) (r : Reads cm a e n A E)
    (i : Nat) (x15 x25 : Option Val) (hi : i < 32) (hn : 32 ≤ n.toNat) :
    RunsToV2 p
    (stateV2 (frameV2 2 11 0 (headLocals a e n activation i uninit uninit x15 x25))
      cm (entryMemoryWithCaller cm))
    (stateV2 (frameV2 2 13 1 (compareLocals a e n activation i x15 (A i) (E i)))
      cm (entryMemoryWithCaller cm)) := by
  have hWi := usize_wf i (Nat.lt_trans hi (by decide))
  have hCmp := usize_lt32 i hi
  have hCmpN := usize_lt i n.toNat (Nat.lt_of_lt_of_le hi hn) n.toNat_lt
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
      (rv_read (r.recordRead _ 21 i rfl rfl rfl hi))
      (writePlaceDestV2_immediate_ok (byte_wf (A i)) rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (evalRvalueV2_use_copy_ok rfl rfl rfl)
      (writePlaceDestV2_immediate_ok hWi rfl rfl)) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_metadata rfl r.actionValid)
      (writePlaceDestV2_immediate_ok (usize_wf n.toNat n.toNat_lt) rfl rfl)) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_bin _ _ _ _ _ _ _ _ .lt _ _ _ _ _ (Or.inl rfl) rfl rfl hCmpN)
      (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_read (r.actionRead _ 24 i rfl rfl rfl hi (Nat.lt_of_lt_of_le hi hn)))
      (writePlaceDestV2_immediate_ok (byte_wf (E i)) rfl rfl)) ?_
  dsimp only
  exact .refl _



def branchLocals (a e : PtrVal) (n : UInt64) (activation : Bool) (i : Nat)
    (x15 : Option Val) : List LocalSlot :=
 [uninit,val (.ptr a),val (.slicePtr e n),val (.bool activation),
 .dead,.dead,.dead,.dead,.dead,.dead,.dead,.dead,uninit,
 val (usize i),val .unit,.immediate x15,uninit,.dead,val .unit,uninit,
 uninit,val (usize i),uninit,uninit,val (usize i),
 val (usize n.toNat),uninit,uninit,uninit,.dead,uninit]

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

theorem compare_branch (cm : CallerMemory) (a e : PtrVal) (n : UInt64)
    (activation : Bool) (i : Nat) (x15 : Option Val) (ab eb : UInt8)
    (neq : Bool) (hc : evalBinOp .ne (Spec.byteVal ab) (Spec.byteVal eb) = .ok (.bool neq)) :
    RunsToV2 p
    (stateV2 (frameV2 2 13 1 (compareLocals a e n activation i x15 ab eb)) cm (entryMemoryWithCaller cm))
    (stateV2 (frameV2 2 (if neq then 14 else 15) 0
      (branchLocals a e n activation i x15)) cm (entryMemoryWithCaller cm)) := by
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_bin _ _ _ _ _ _ _ _ .ne _ _ _ _ _ (Or.inr (Or.inl rfl)) rfl rfl hc)
      (writePlaceDestV2_immediate_ok rfl rfl rfl)) ?_
  cases neq <;> exact .step (by rfl) (.refl _)

theorem loop_advance (cm : CallerMemory) (a e : PtrVal) (n : UInt64)
    (activation : Bool) (i : Nat) (x15 : Option Val) (hi : i < 32)
    (hinc : evalBinOp .add (usize i) (usize 1) = .ok (usize (i+1))) :
    RunsToV2 p
    (stateV2 (frameV2 2 15 0 (branchLocals a e n activation i x15)) cm (entryMemoryWithCaller cm))
    (stateV2 (frameV2 2 10 0 (headLocals a e n activation (i+1) .dead .dead
      (some .unit) (some (usize n.toNat)))) cm (entryMemoryWithCaller cm)) := by
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (rv_bin _ _ _ _ _ _ _ _ .add _ _ _ _ _ (Or.inr (Or.inr rfl)) rfl rfl hinc)
      (writePlaceDestV2_immediate_ok (usize_wf (i+1) (Nat.lt_trans (Nat.succ_lt_succ hi) (by decide))) rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  dsimp only
  exact .refl _

theorem mismatch_return (cm : CallerMemory) (hcm : validCallerMemory cm = true)
    (a e : PtrVal) (n : UInt64) (activation : Bool) (i : Nat) (x15 : Option Val) :
    RunsV2 p (fun o => o = .returned ⟨.bool false,cm⟩)
    (stateV2 (frameV2 2 14 0 (branchLocals a e n activation i x15)) cm (entryMemoryWithCaller cm)) := by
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
    (a e : PtrVal) (n : UInt64) (activation : Bool) (x15 x25 : Option Val) :
    RunsV2 p (fun o => o = .returned ⟨.bool true,cm⟩)
    (stateV2 (frameV2 2 10 0 (headLocals a e n activation 32 .dead .dead x15 x25)) cm (entryMemoryWithCaller cm)) := by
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
    (a e : PtrVal) (n : UInt64) (activation : Bool) (hn : 32 ≤ n.toNat)
    (A E : Nat → UInt8) (r : Reads cm a e n A E) (k : Nat) :
    ∀ i, i+k=32 → ∀ x15 x25, ∃ accepted : Bool,
    RunsV2 p (fun o => o = .returned ⟨.bool accepted,cm⟩)
      (stateV2 (frameV2 2 10 0 (headLocals a e n activation i .dead .dead x15 x25))
        cm (entryMemoryWithCaller cm)) ∧
      (accepted = true ↔ ∀ j, i ≤ j → j < 32 → A j = E j) := by
  induction k with
  | zero =>
    intro i hi x15 x25
    have he : i = 32 := by simpa only [Nat.add_zero] using hi
    subst i
    refine ⟨true,equal_return cm hcm a e n activation x15 x25,?_⟩
    exact ⟨fun _ j hj hj' => False.elim (Nat.not_lt_of_ge hj hj'),fun _ => rfl⟩
  | succ k ih =>
    intro i hsum x15 x25
    have hi : i < 32 := by rw [← hsum]; exact Nat.lt_add_of_pos_right (Nat.zero_lt_succ k)
    have hnext : (i+1)+k=32 := by rw [Nat.add_assoc, Nat.add_comm 1 k]; exact hsum
    have hSeg := runsToV2_trans (loop_test cm a e n activation i x15 x25 hi)
      (loop_reads cm a e n activation A E r i x15 x25 hi hn)
    by_cases he : A i = E i
    · have hc : evalBinOp .ne (Spec.byteVal (A i)) (Spec.byteVal (E i)) = .ok (.bool false) := by
        rw [byte_ne,show decide (A i ≠ E i) = false from decide_eq_false (not_not_intro he)]
      let ⟨b,hRun,hpost⟩ := ih (i+1) hnext (some .unit) (some (usize n.toNat))
      refine ⟨b,?_,?_⟩
      · exact runsToV2_runsV2 (runsToV2_trans hSeg (runsToV2_trans
          (compare_branch cm a e n activation i x15 (A i) (E i) false hc)
          (loop_advance cm a e n activation i x15 hi (usize_inc i hi)))) hRun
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
      · exact runsToV2_runsV2 (runsToV2_trans hSeg
          (compare_branch cm a e n activation i x15 (A i) (E i) true hc))
          (mismatch_return cm hcm a e n activation i x15)
      · exact ⟨fun h => Bool.noConfusion h,fun h => False.elim (he (h i (Nat.le_refl i) hi))⟩

end AuthBinding.PrefixProof
