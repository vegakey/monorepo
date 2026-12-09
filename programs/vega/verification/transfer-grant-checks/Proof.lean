module
prelude
public import Expected
import Anneal.MirWp
import Anneal.BitVec
import Init.Data.Int.Order
import Init.Data.Bool
import Init.Classical
import Init.ByCases

open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

namespace TransferArithmetic

private theorem natural_mod_eq_of_lt {a b : Nat} (h : a < b) : Nat.mod a b = a :=
  Nat.mod_eq_of_lt h

theorem typed_lt {x : BitVec 128} (hx : truncateBits .i64 x = x) :
    x.toNat < intWidthModulus .i64 := by
  have hm := toNat_truncateBits .i64 x
  rw [hx] at hm
  rw [hm]
  exact Nat.mod_lt _ (intWidth_modulus_pos .i64)

theorem typed_le_max {x : BitVec 128} (hx : truncateBits .i64 x = x) :
    x.toNat ≤ Spec.maximum :=
  Nat.le_of_lt_succ (typed_lt hx)

theorem ofNat128_toNat {n : Nat} (hn : n < Nat.pow 2 128) :
    (BitVec.ofNat 128 n).toNat = n := by
  exact Nat.mod_eq_of_lt hn

theorem eval_add_natural (w : IntWidth) {x y : BitVec 128}
    (hx : x.toNat < intWidthModulus w)
    (hy : y.toNat < intWidthModulus w)
    (hs : x.toNat + y.toNat < intWidthModulus w) :
    evalBinOp .add (.scalar ⟨w, false, x⟩) (.scalar ⟨w, false, y⟩) =
      .ok (.scalar ⟨w, false, BitVec.ofNat 128 (x.toNat + y.toNat)⟩) := by
  rw [evalBinOp_add_unsigned_eq w hx hy, natural_mod_eq_of_lt hs]

theorem eval_sub_natural (w : IntWidth) {x y : BitVec 128}
    (hx : x.toNat < intWidthModulus w)
    (hy : y.toNat < intWidthModulus w) (h : y.toNat ≤ x.toNat) :
    evalBinOp .sub (.scalar ⟨w, false, x⟩) (.scalar ⟨w, false, y⟩) =
      .ok (.scalar ⟨w, false, BitVec.ofNat 128 (x.toNat - y.toNat)⟩) := by
  rw [evalBinOp_sub_unsigned_eq w hx hy]
  have hyM : y.toNat ≤ intWidthModulus w := Nat.le_of_lt hy
  have he : x.toNat + (intWidthModulus w - y.toNat) =
      (x.toNat - y.toNat) + intWidthModulus w := by
    calc
      _ = (x.toNat - y.toNat) + y.toNat + (intWidthModulus w - y.toNat) := by
        rw [Nat.sub_add_cancel h]
      _ = (x.toNat - y.toNat) + (y.toNat + (intWidthModulus w - y.toNat)) :=
        Nat.add_assoc _ _ _
      _ = (x.toNat - y.toNat) + intWidthModulus w := by
        rw [Nat.add_comm y.toNat, Nat.sub_add_cancel hyM]
  have hm : Nat.mod ((x.toNat - y.toNat) + intWidthModulus w) (intWidthModulus w) =
      x.toNat - y.toNat :=
    (Nat.add_mod_right _ _).trans (Nat.mod_eq_of_lt (Nat.lt_of_le_of_lt (Nat.sub_le _ _) hx))
  rw [he, hm]

theorem sub_result_canonical {s a : BitVec 128}
    (hs : truncateBits .i64 s = s) :
    truncateBits .i64 (BitVec.ofNat 128 (s.toNat - a.toNat)) =
      BitVec.ofNat 128 (s.toNat - a.toNat) :=
  truncateBits_i64_ofNat_lt (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (typed_lt hs))

theorem sub_result_toNat {s a : BitVec 128}
    (hs : truncateBits .i64 s = s) :
    (BitVec.ofNat 128 (s.toNat - a.toNat)).toNat = s.toNat - a.toNat :=
  ofNat128_toNat (Nat.lt_of_le_of_lt (Nat.sub_le _ _)
    (Nat.lt_of_lt_of_le (typed_lt hs) (by decide)))

theorem eval_source_sub {s a : BitVec 128}
    (hs : truncateBits .i64 s = s) (ha : truncateBits .i64 a = a)
    (h : a.toNat ≤ s.toNat) :
    evalBinOp .sub (Spec.unsigned s) (Spec.unsigned a) =
      .ok (Spec.unsigned (BitVec.ofNat 128 (s.toNat - a.toNat))) :=
  eval_sub_natural .i64 (typed_lt hs) (typed_lt ha) h

theorem eval_max_sub {a : BitVec 128} (ha : truncateBits .i64 a = a) :
    evalBinOp .sub (Spec.unsigned (BitVec.ofNat 128 Spec.maximum)) (Spec.unsigned a) =
      .ok (Spec.unsigned (BitVec.ofNat 128 (Spec.maximum - a.toNat))) := by
  have hm : (BitVec.ofNat 128 Spec.maximum).toNat = Spec.maximum := by decide
  have he := eval_sub_natural .i64
    (x := BitVec.ofNat 128 Spec.maximum) (y := a)
    (by rw [hm]; decide) (typed_lt ha) (by rw [hm]; exact typed_le_max ha)
  rw [hm] at he
  exact he

theorem max_sub_canonical (a : BitVec 128) :
    truncateBits .i64 (BitVec.ofNat 128 (Spec.maximum - a.toNat)) =
      BitVec.ofNat 128 (Spec.maximum - a.toNat) :=
  truncateBits_i64_ofNat_lt (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (by decide))

theorem max_sub_toNat (a : BitVec 128) :
    (BitVec.ofNat 128 (Spec.maximum - a.toNat)).toNat = Spec.maximum - a.toNat :=
  ofNat128_toNat (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (by decide))

theorem guard_iff {d a : BitVec 128} (ha : truncateBits .i64 a = a) :
    d.toNat ≤ Spec.maximum - a.toNat ↔ d.toNat + a.toNat ≤ Spec.maximum :=
by
  constructor
  · intro h
    have hsum := Nat.add_le_add_right h a.toNat
    rw [Nat.sub_add_cancel (typed_le_max ha)] at hsum
    exact hsum
  · intro h
    have hsum : d.toNat + a.toNat ≤ (Spec.maximum - a.toNat) + a.toNat := by
      rw [Nat.sub_add_cancel (typed_le_max ha)]
      exact h
    exact Nat.le_of_add_le_add_right hsum

theorem eval_destination_add {d a : BitVec 128}
    (hd : truncateBits .i64 d = d) (ha : truncateBits .i64 a = a)
    (h : d.toNat + a.toNat ≤ Spec.maximum) :
    evalBinOp .add (Spec.unsigned d) (Spec.unsigned a) =
      .ok (Spec.unsigned (BitVec.ofNat 128 (d.toNat + a.toNat))) :=
  eval_add_natural .i64 (typed_lt hd) (typed_lt ha) (Nat.lt_succ_of_le h)

theorem add_result_canonical {d a : BitVec 128}
    (h : d.toNat + a.toNat ≤ Spec.maximum) :
    truncateBits .i64 (BitVec.ofNat 128 (d.toNat + a.toNat)) =
      BitVec.ofNat 128 (d.toNat + a.toNat) :=
  truncateBits_i64_ofNat_lt (Nat.lt_succ_of_le h)

theorem add_result_toNat {d a : BitVec 128}
    (h : d.toNat + a.toNat ≤ Spec.maximum) :
    (BitVec.ofNat 128 (d.toNat + a.toNat)).toNat = d.toNat + a.toNat :=
  ofNat128_toNat (Nat.lt_of_le_of_lt h (by decide))

theorem source_eq_iff {s a afterSource : BitVec 128}
    (hs : truncateBits .i64 s = s) (h : a.toNat ≤ s.toNat) :
    afterSource = BitVec.ofNat 128 (s.toNat - a.toNat) ↔
      afterSource.toNat + a.toNat = s.toNat := by
  have hn := sub_result_toNat (a := a) hs
  constructor
  · intro he
    rw [he, hn, Nat.sub_add_cancel h]
  · intro he
    apply bitVec_eq_of_toNat_eq
    rw [hn, ← he, Nat.add_sub_cancel]

theorem destination_eq_iff {d a afterDestination : BitVec 128}
    (h : d.toNat + a.toNat ≤ Spec.maximum) :
    afterDestination = BitVec.ofNat 128 (d.toNat + a.toNat) ↔
      afterDestination.toNat = d.toNat + a.toNat := by
  have hn := add_result_toNat h
  constructor
  · intro he
    rw [he, hn]
  · intro he
    apply bitVec_eq_of_toNat_eq
    exact he.trans hn.symm

end TransferArithmetic


namespace TransferExecution

theorem binary_rvalue {bodyLocals : List MirTy} {locals locals₁ locals₂ : List LocalSlot}
    {mem mem₁ mem₂ : MemoryState} {dstTy : MirTy} {op : BinOp} {lhs rhs : Operand}
    {lVal rVal result : Val}
    (hl : evalPrimitiveOperand bodyLocals locals mem lhs = .ok (lVal, locals₁, mem₁))
    (hr : evalPrimitiveOperand bodyLocals locals₁ mem₁ rhs = .ok (rVal, locals₂, mem₂))
    (hb : evalBinOp op lVal rVal = .ok result) :
    evalRvalue bodyLocals locals mem dstTy (.binaryOp op lhs rhs) =
      .ok (result, locals₂, mem₂) := by
  simp only [evalRvalue, hl, hr, hb]

theorem max_sub_rvalue (x0 x1 x2 x3 x4 x5 x6 x7 x8 : LocalSlot)
    (a v : BitVec 128) (mem : MemoryState)
    (sub : evalBinOp .sub (Spec.unsigned 18446744073709551615) (Spec.unsigned a) =
      .ok (Spec.unsigned v)) :
    evalRvalue Captured.body_0.locals
      [x0,x1,x2,x3,x4,x5,x6,x7,x8,.immediate (some (Spec.unsigned a))] mem
      (.int .i64 false)
      (.binaryOp .sub
        (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 18446744073709551615)⟩)
        (.move ⟨9, []⟩)) =
      .ok (Spec.unsigned v, [x0,x1,x2,x3,x4,x5,x6,x7,x8,.immediate none], mem) := by
  apply binary_rvalue (lVal := Spec.unsigned 18446744073709551615)
    (rVal := Spec.unsigned a)
  · rfl
  · rfl
  · exact sub

theorem max_sub_step (x0 x1 x2 x3 x4 x5 x6 x7 : LocalSlot)
    (a v : BitVec 128)
    (sub : evalBinOp .sub (Spec.unsigned 18446744073709551615) (Spec.unsigned a) =
      .ok (Spec.unsigned v))
    (cv : checkVal (Spec.unsigned v) (.int .i64 false) = true) :
    evalStep (entryProgForBody Captured.program 0) 0
      (mkState 1 7 [x0,x1,x2,x3,x4,x5,x6,x7,.immediate none,
        .immediate (some (Spec.unsigned a))]) =
      .step (mkState 1 8 [x0,x1,x2,x3,x4,x5,x6,x7,
        .immediate (some (Spec.unsigned v)), .immediate none]) := by
  have rv := max_sub_rvalue x0 x1 x2 x3 x4 x5 x6 x7 (.immediate none) a v entryMemory sub
  dsimp only [Captured.body_0] at rv
  simp [Captured.program, Captured.body_0, entryProgForBody, mkState,
    evalStep, activeFrameBody, attachCallers, evalStatement,
    rv, writePlace, cv, Trusted.MirSemantics.getElem?, setElem?]

end TransferExecution

namespace TransferExecution

theorem max_sub_step1_rvalue (x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x14 x15 x16 x17 x18 x19 x20 x21 x22 x23 : LocalSlot) (a v : BitVec 128) (arith : evalBinOp .sub (Spec.unsigned 18446744073709551615) (Spec.unsigned a) = .ok (Spec.unsigned v)) :
  evalRvalue Captured.body_1.locals [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,.immediate none,.immediate (some (Spec.unsigned a)),x14,x15,x16,x17,x18,x19,x20,x21,x22,x23] entryMemory (.int .i64 false)
    (.binaryOp .sub (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 18446744073709551615)⟩) (.move ⟨13, []⟩)) =
    .ok (Spec.unsigned v, [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,.immediate none,.immediate none,x14,x15,x16,x17,x18,x19,x20,x21,x22,x23], entryMemory) := by
  apply binary_rvalue (lVal := (Spec.unsigned 18446744073709551615)) (rVal := Spec.unsigned a)
  · rfl
  · rfl
  · exact arith

theorem max_sub_step1 (x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x14 x15 x16 x17 x18 x19 x20 x21 x22 x23 : LocalSlot) (a v : BitVec 128) (arith : evalBinOp .sub (Spec.unsigned 18446744073709551615) (Spec.unsigned a) = .ok (Spec.unsigned v))
    (cv : checkVal (Spec.unsigned v) (.int .i64 false) = true) :
  evalStep (entryProgForBody Captured.program 1) 0
    (mkState 2 8 [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,.immediate none,.immediate (some (Spec.unsigned a)),x14,x15,x16,x17,x18,x19,x20,x21,x22,x23] (defId := 1)) =
    .step (mkState 2 9 [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11, .immediate (some (Spec.unsigned v)),.immediate none,x14,x15,x16,x17,x18,x19,x20,x21,x22,x23] (defId := 1)) := by
  have rv := max_sub_step1_rvalue x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x14 x15 x16 x17 x18 x19 x20 x21 x22 x23 a v arith
  dsimp only [Captured.body_1, List.append] at rv
  simp [Captured.program, Captured.body_0, Captured.body_1, entryProgForBody, mkState,
    evalStep, activeFrameBody, attachCallers, evalStatement,
    rv, writePlace, cv, Trusted.MirSemantics.getElem?, setElem?]

theorem source_sub_step1_rvalue (x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x12 x13 x14 x15 x16 x20 x21 x22 x23 : LocalSlot) (l a v : BitVec 128) (arith : evalBinOp .sub (Spec.unsigned l) (Spec.unsigned a) = .ok (Spec.unsigned v)) :
  evalRvalue Captured.body_1.locals [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,x12,x13,x14,x15,x16,.immediate none,.immediate (some (Spec.unsigned l)),.immediate (some (Spec.unsigned a)),x20,x21,x22,x23] entryMemory (.int .i64 false)
    (.binaryOp .sub (.move ⟨18, []⟩) (.move ⟨19, []⟩)) =
    .ok (Spec.unsigned v, [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,x12,x13,x14,x15,x16,.immediate none,.immediate none,.immediate none,x20,x21,x22,x23], entryMemory) := by
  apply binary_rvalue (lVal := (Spec.unsigned l)) (rVal := Spec.unsigned a)
  · rfl
  · rfl
  · exact arith

theorem source_sub_step1 (x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x12 x13 x14 x15 x16 x20 x21 x22 x23 : LocalSlot) (l a v : BitVec 128) (arith : evalBinOp .sub (Spec.unsigned l) (Spec.unsigned a) = .ok (Spec.unsigned v))
    (cv : checkVal (Spec.unsigned v) (.int .i64 false) = true) :
  evalStep (entryProgForBody Captured.program 1) 0
    (mkState 5 14 [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,x12,x13,x14,x15,x16,.immediate none,.immediate (some (Spec.unsigned l)),.immediate (some (Spec.unsigned a)),x20,x21,x22,x23] (defId := 1)) =
    .step (mkState 5 15 [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,x12,x13,x14,x15,x16, .immediate (some (Spec.unsigned v)),.immediate none,.immediate none,x20,x21,x22,x23] (defId := 1)) := by
  have rv := source_sub_step1_rvalue x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x12 x13 x14 x15 x16 x20 x21 x22 x23 l a v arith
  dsimp only [Captured.body_1, List.append] at rv
  simp [Captured.program, Captured.body_0, Captured.body_1, entryProgForBody, mkState,
    evalStep, activeFrameBody, attachCallers, evalStatement,
    rv, writePlace, cv, Trusted.MirSemantics.getElem?, setElem?]

theorem destination_add_step1_rvalue (x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x12 x13 x14 x15 x16 x17 x18 x19 x20 : LocalSlot) (l a v : BitVec 128) (arith : evalBinOp .add (Spec.unsigned l) (Spec.unsigned a) = .ok (Spec.unsigned v)) :
  evalRvalue Captured.body_1.locals [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,x12,x13,x14,x15,x16,x17,x18,x19,x20,.immediate none,.immediate (some (Spec.unsigned l)),.immediate (some (Spec.unsigned a))] entryMemory (.int .i64 false)
    (.binaryOp .add (.move ⟨22, []⟩) (.move ⟨23, []⟩)) =
    .ok (Spec.unsigned v, [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,x12,x13,x14,x15,x16,x17,x18,x19,x20,.immediate none,.immediate none,.immediate none], entryMemory) := by
  apply binary_rvalue (lVal := (Spec.unsigned l)) (rVal := Spec.unsigned a)
  · rfl
  · rfl
  · exact arith

theorem destination_add_step1 (x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x12 x13 x14 x15 x16 x17 x18 x19 x20 : LocalSlot) (l a v : BitVec 128) (arith : evalBinOp .add (Spec.unsigned l) (Spec.unsigned a) = .ok (Spec.unsigned v))
    (cv : checkVal (Spec.unsigned v) (.int .i64 false) = true) :
  evalStep (entryProgForBody Captured.program 1) 0
    (mkState 6 9 [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,x12,x13,x14,x15,x16,x17,x18,x19,x20,.immediate none,.immediate (some (Spec.unsigned l)),.immediate (some (Spec.unsigned a))] (defId := 1)) =
    .step (mkState 6 10 [x0,x1,x2,x3,x4,x5,x6,x7,x8,x9,x10,x11,x12,x13,x14,x15,x16,x17,x18,x19,x20, .immediate (some (Spec.unsigned v)),.immediate none,.immediate none] (defId := 1)) := by
  have rv := destination_add_step1_rvalue x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x12 x13 x14 x15 x16 x17 x18 x19 x20 l a v arith
  dsimp only [Captured.body_1, List.append] at rv
  simp [Captured.program, Captured.body_0, Captured.body_1, entryProgForBody, mkState,
    evalStep, activeFrameBody, attachCallers, evalStatement,
    rv, writePlace, cv, Trusted.MirSemantics.getElem?, setElem?]

end TransferExecution


namespace Proof
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
public instance fits_decidable (s d a : BitVec 128) : Decidable (Spec.fits s d a) :=
  inferInstanceAs (Decidable (a.toNat ≤ s.toNat ∧ d.toNat + a.toNat ≤ Spec.maximum))
public instance balances_decidable (s d a asrc adst : BitVec 128) : Decidable (Spec.balances s d a asrc adst) :=
  inferInstanceAs (Decidable (Spec.fits s d a ∧ asrc.toNat + a.toNat = s.toNat ∧ adst.toNat = d.toNat + a.toNat))
private theorem eval_unsigned_le (a b : BitVec 128)
  (ha : truncateBits .i64 a = a) (hb : truncateBits .i64 b = b) :
  evalBinOp .le (Spec.unsigned a) (Spec.unsigned b) =
    .ok (.bool (decide (a.toNat ≤ b.toNat))) := by
  simp [evalBinOp, Spec.unsigned, BinOp.isShift, IntWidth.beq, decodeScalar, ha, hb]
private theorem eval_unsigned_gt (a b : BitVec 128)
  (ha : truncateBits .i64 a = a) (hb : truncateBits .i64 b = b) :
  evalBinOp .gt (Spec.unsigned a) (Spec.unsigned b) =
    .ok (.bool (decide (b.toNat < a.toNat))) := by
  simp [evalBinOp, Spec.unsigned, BinOp.isShift, IntWidth.beq, decodeScalar, ha, hb]
private theorem unsigned_eq (width : IntWidth) (a b : BitVec 128)
    (ha : truncateBits width a = a) (hb : truncateBits width b = b) :
    (decodeScalar ⟨width, false, a⟩ == decodeScalar ⟨width, false, b⟩) = (a == b) := by
  have ea : decodeScalar ⟨width, false, a⟩ = Int.ofNat a.toNat := by simp [decodeScalar, ha]
  have eb : decodeScalar ⟨width, false, b⟩ = Int.ofNat b.toNat := by simp [decodeScalar, hb]
  rw [ea, eb]
  apply Bool.eq_iff_iff.mpr
  simp only [beq_iff_eq]
  constructor
  · intro h; exact Anneal.BitVec.eq_of_toNat_eq (Int.ofNat.inj h)
  · intro h; rw [h]
private theorem boolSwitch (b : Bool) (yes no : Nat) :
    evalBoolSwitchBranches b no [(BitVec.ofNat 128 0, yes)] =
      .ok (if b then no else yes) := by cases b <;> rfl
private theorem eval_unsigned_eq (a b : BitVec 128)
    (ha : truncateBits .i64 a = a) (hb : truncateBits .i64 b = b) :
    evalBinOp .eq (Spec.unsigned a) (Spec.unsigned b) = .ok (.bool (a == b)) := by
  simp [evalBinOp, Spec.unsigned, BinOp.isShift, IntWidth.beq, unsigned_eq, ha, hb]

attribute [local irreducible] execOutcomeState evalBinOp
macro "run_transfer_steps" : tactic => `(tactic|
  repeat first
    | exact stepV1_exec_done rfl (by simp [*, mkState] <;> rfl)
    | (refine stepV1_exec_step (TransferExecution.max_sub_step _ _ _ _ _ _ _ _ _ _ (by assumption) (by assumption)) ?_; try dsimp only)
    | (refine stepV1_exec_step (TransferExecution.max_sub_step1 _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ (by assumption) (by assumption)) ?_; try dsimp only)
    | (refine stepV1_exec_step (TransferExecution.source_sub_step1 _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ (by assumption) (by assumption)) ?_; try dsimp only)
    | (refine stepV1_exec_step (TransferExecution.destination_add_step1 _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ (by assumption) (by assumption)) ?_; try dsimp only)
    | (refine stepV1_exec_step (by
        simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
          evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
          evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
          writePlace, liveUninitSlot, deallocateLocal,
          Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
          boolSwitch, isPrimitiveReadableTy, jumpToBlock, bne, beq_eq_false_iff_ne]
        <;> rfl) ?_; try dsimp only))
set_option maxHeartbeats 2000000 in
private theorem fit_execution_pre (s d a v : BitVec 128)
  (ts : truncateBits .i64 s = s) (td : truncateBits .i64 d = d)
  (ta : truncateBits .i64 a = a) (tv : truncateBits .i64 v = v)
  (sub : evalBinOp .sub (Spec.unsigned 18446744073709551615) (Spec.unsigned a) = .ok (Spec.unsigned v)) :
  execProg (entryProgForBody Captured.program 0) 128
    {args := [Spec.unsigned s, Spec.unsigned d, Spec.unsigned a]}
    (fun out => out = .returned ⟨.bool (decide (a.toNat ≤ s.toNat) && decide (d.toNat ≤ v.toNat)), ⟨[]⟩⟩) := by
  have cs : checkVal (Spec.unsigned s) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨s, rfl, ts⟩
  have cd : checkVal (Spec.unsigned d) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨d, rfl, td⟩
  have ca : checkVal (Spec.unsigned a) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨a, rfl, ta⟩
  have cv : checkVal (Spec.unsigned v) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨v, rfl, tv⟩
  have valid : ValidEntryArgs Captured.body_0 [Spec.unsigned s, Spec.unsigned d, Spec.unsigned a] := by
    change checkArgsMatch _ [.int .i64 false, .int .i64 false, .int .i64 false] = true
    simp [checkArgsMatch, cs, cd, ca]
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_0) rfl rfl valid]
  have init : initLocalsLoop Captured.body_0 [Spec.unsigned s, Spec.unsigned d, Spec.unsigned a]
      0 Captured.body_0.locals =
      [.immediate none, .immediate (some (Spec.unsigned s)), .immediate (some (Spec.unsigned d)),
       .immediate (some (Spec.unsigned a)), .dead, .dead, .dead, .dead, .dead, .dead] := rfl
  rw [init]
  have cmp := eval_unsigned_le a s ta ts
  have tmax : truncateBits .i64 (BitVec.ofNat 128 18446744073709551615) = BitVec.ofNat 128 18446744073709551615 := rfl
  have lim := eval_unsigned_le d v td tv
  by_cases enough : a.toNat ≤ s.toNat
  all_goals run_transfer_steps

set_option maxHeartbeats 2000000 in
private theorem balance_execution (s d a asrc adst : BitVec 128)
  (ts : truncateBits .i64 s = s) (td : truncateBits .i64 d = d)
  (ta : truncateBits .i64 a = a) (tas : truncateBits .i64 asrc = asrc)
  (tad : truncateBits .i64 adst = adst) :
  execProg (entryProgForBody Captured.program 1) 128
    {args := [Spec.unsigned s, Spec.unsigned d, Spec.unsigned a, Spec.unsigned asrc, Spec.unsigned adst]}
    (fun out => out = .returned ⟨.bool (decide (Spec.balances s d a asrc adst)), ⟨[]⟩⟩) := by
  have cs : checkVal (Spec.unsigned s) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨s, rfl, ts⟩
  have cd : checkVal (Spec.unsigned d) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨d, rfl, td⟩
  have ca : checkVal (Spec.unsigned a) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨a, rfl, ta⟩
  have cas : checkVal (Spec.unsigned asrc) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨asrc, rfl, tas⟩
  have cad : checkVal (Spec.unsigned adst) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨adst, rfl, tad⟩
  have valid : ValidEntryArgs Captured.body_1 [Spec.unsigned s, Spec.unsigned d, Spec.unsigned a, Spec.unsigned asrc, Spec.unsigned adst] := by
    change checkArgsMatch _ [.int .i64 false, .int .i64 false, .int .i64 false, .int .i64 false, .int .i64 false] = true
    simp [checkArgsMatch, cs, cd, ca, cas, cad]
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_1) rfl rfl valid]
  have init : initLocalsLoop Captured.body_1 [Spec.unsigned s, Spec.unsigned d, Spec.unsigned a, Spec.unsigned asrc, Spec.unsigned adst]
      0 Captured.body_1.locals =
      [.immediate none, .immediate (some (Spec.unsigned s)), .immediate (some (Spec.unsigned d)),
       .immediate (some (Spec.unsigned a)), .immediate (some (Spec.unsigned asrc)),
       .immediate (some (Spec.unsigned adst)), .dead, .dead, .dead, .dead, .dead, .dead,
       .dead, .dead, .immediate none, .dead, .dead, .dead, .dead, .dead, .dead, .dead, .dead, .dead] := rfl
  rw [init]
  have cmp := eval_unsigned_gt a s ta ts
  have limsub := TransferArithmetic.eval_max_sub ta
  have tv := TransferArithmetic.max_sub_canonical a
  have cv : checkVal (Spec.unsigned (BitVec.ofNat 128 (Spec.maximum - a.toNat))) (.int .i64 false) = true :=
    checkVal_int_iff.mpr ⟨_, rfl, tv⟩
  have lim := eval_unsigned_gt d (BitVec.ofNat 128 (Spec.maximum - a.toNat)) td tv
  rw [TransferArithmetic.max_sub_toNat] at lim
  by_cases enough : a.toNat ≤ s.toNat
  · have notbad : ¬ s.toNat < a.toNat := Nat.not_lt_of_ge enough
    by_cases room : d.toNat + a.toNat ≤ Spec.maximum
    · have destguard := (TransferArithmetic.guard_iff ta).mpr room
      have notcarry : ¬ Spec.maximum - a.toNat < d.toNat := Nat.not_lt_of_ge destguard
      have sd := TransferArithmetic.eval_source_sub ts ta enough
      have tc := TransferArithmetic.sub_result_canonical (a := a) ts
      have cc : checkVal (Spec.unsigned (BitVec.ofNat 128 (s.toNat - a.toNat))) (.int .i64 false) = true :=
        checkVal_int_iff.mpr ⟨_, rfl, tc⟩
      have da := TransferArithmetic.eval_destination_add td ta room
      have tr := TransferArithmetic.add_result_canonical room
      have cr : checkVal (Spec.unsigned (BitVec.ofNat 128 (d.toNat + a.toNat))) (.int .i64 false) = true :=
        checkVal_int_iff.mpr ⟨_, rfl, tr⟩
      have eqs := eval_unsigned_eq asrc (BitVec.ofNat 128 (s.toNat - a.toNat)) tas tc
      have eqd := eval_unsigned_eq adst (BitVec.ofNat 128 (d.toNat + a.toNat)) tad tr
      have resultEq : decide (Spec.balances s d a asrc adst) =
          (asrc == BitVec.ofNat 128 (s.toNat - a.toNat) &&
           adst == BitVec.ofNat 128 (d.toNat + a.toNat)) := by
        apply Bool.eq_iff_iff.mpr
        simp only [decide_eq_true_eq, Bool.and_eq_true, beq_iff_eq]
        simp only [Spec.balances, Spec.fits, enough, room, and_self, true_and,
          TransferArithmetic.source_eq_iff ts enough, TransferArithmetic.destination_eq_iff room]
      rw [resultEq]
      cases matched : (asrc == BitVec.ofNat 128 (s.toNat - a.toNat))
      all_goals run_transfer_steps
    · have carry : Spec.maximum - a.toNat < d.toNat := Nat.lt_of_not_ge (fun h => room ((TransferArithmetic.guard_iff ta).mp h))
      have rejected : decide (Spec.balances s d a asrc adst) = false := by simp [Spec.balances, Spec.fits, room]
      rw [rejected]
      run_transfer_steps
  · have bad : s.toNat < a.toNat := Nat.lt_of_not_ge enough
    have rejected : decide (Spec.balances s d a asrc adst) = false := by simp [Spec.balances, Spec.fits, enough]
    rw [rejected]
    run_transfer_steps

attribute [local semireducible] evalBinOp

public instance active_decidable (s p e c : BitVec 128) : Decidable (Spec.active s p e c) :=
  inferInstanceAs (Decidable (s.toNat = 1 ∧ p.toNat = 1 ∧ e = c))

macro "run_grant_steps" : tactic => `(tactic|
  repeat first
    | exact stepV1_exec_done rfl (by simp [*, mkState, Spec.active, Spec.fresh, Spec.maximum, Nat.lt_irrefl, Nat.le_refl, bne, unsigned_eq] <;> rfl)
    | (refine stepV1_exec_step (by rfl) ?_; try dsimp only)
    | (refine stepV1_exec_step (by
        simp [*, Captured.program, Captured.body_2, Captured.body_3, entryProgForBody,
          evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
          evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
          evalBinOp, BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
          Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
          beq_eq_false_iff_ne, bne, boolSwitch, isPrimitiveReadableTy,
          jumpToBlock, unsigned_eq]
        <;> rfl) ?_; try dsimp only))
set_option maxHeartbeats 4000000 in
private theorem grant_execution (s p e c : BitVec 128)
    (ts : truncateBits .i8 s = s) (tp : truncateBits .i8 p = p)
    (te : truncateBits .i64 e = e) (tc : truncateBits .i64 c = c) :
    execProg (entryProgForBody Captured.program 2) 128
      { args := [Spec.byte s, Spec.byte p, Spec.unsigned e, Spec.unsigned c] }
      (fun out => out = .returned ⟨.bool (decide (Spec.active s p e c)), ⟨[]⟩⟩) := by
  have cs : checkVal (Spec.byte s) (.int .i8 false) = true := checkVal_int_iff.mpr ⟨s,rfl,ts⟩
  have cp : checkVal (Spec.byte p) (.int .i8 false) = true := checkVal_int_iff.mpr ⟨p,rfl,tp⟩
  have ce : checkVal (Spec.unsigned e) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨e,rfl,te⟩
  have cc : checkVal (Spec.unsigned c) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨c,rfl,tc⟩
  have valid : ValidEntryArgs Captured.body_2 [Spec.byte s, Spec.byte p, Spec.unsigned e, Spec.unsigned c] := by
    change checkArgsMatch _ [.int .i8 false, .int .i8 false, .int .i64 false, .int .i64 false] = true
    simp [checkArgsMatch, cs,cp,ce,cc]
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_2) rfl rfl valid]
  have init : initLocalsLoop Captured.body_2 [Spec.byte s, Spec.byte p, Spec.unsigned e, Spec.unsigned c] 0 Captured.body_2.locals =
    [.immediate none, .immediate (some (Spec.byte s)), .immediate (some (Spec.byte p)),
    .immediate (some (Spec.unsigned e)), .immediate (some (Spec.unsigned c)), .dead,.dead,.dead,.dead,.dead,.dead] := rfl
  rw [init]
  have t1 : truncateBits .i8 (BitVec.ofNat 128 1) = BitVec.ofNat 128 1 := rfl
  have sc := unsigned_eq .i8 s (BitVec.ofNat 128 1) ts t1
  have pc := unsigned_eq .i8 p (BitVec.ofNat 128 1) tp t1
  have ec := unsigned_eq .i64 e c te tc
  have sn : s = BitVec.ofNat 128 1 ↔ s.toNat = 1 := by
    constructor
    · intro h; rw [h]; rfl
    · intro h; apply Anneal.BitVec.eq_of_toNat_eq; exact h
  have pn : p = BitVec.ofNat 128 1 ↔ p.toNat = 1 := by
    constructor
    · intro h; rw [h]; rfl
    · intro h; apply Anneal.BitVec.eq_of_toNat_eq; exact h
  by_cases hs : s.toNat = 1 <;> by_cases hp : p.toNat = 1 <;> by_cases he : e = c
  all_goals
    have hs' : (s == BitVec.ofNat 128 1) = decide (s.toNat = 1) := by
      apply Bool.eq_iff_iff.mpr; simp only [beq_iff_eq, decide_eq_true_eq]; exact sn
    have hp' : (p == BitVec.ofNat 128 1) = decide (p.toNat = 1) := by
      apply Bool.eq_iff_iff.mpr; simp only [beq_iff_eq, decide_eq_true_eq]; exact pn
    run_grant_steps

private theorem typed_le_max {x : BitVec 128} (hx : truncateBits .i64 x = x) :
    x.toNat ≤ Spec.maximum := by
  have hm := toNat_truncateBits .i64 x
  rw [hx] at hm
  have ht : x.toNat < intWidthModulus .i64 := by
    rw [hm]
    exact Nat.mod_lt _ (intWidth_modulus_pos .i64)
  exact Nat.le_of_lt_succ ht

public instance fresh_decidable (s t g : BitVec 128) : Decidable (Spec.fresh s t g) :=
  inferInstanceAs (Decidable (s = t ∧ s.toNat < Spec.maximum ∧ g.toNat < Spec.maximum))

set_option maxHeartbeats 4000000 in
private theorem sequence_execution (s t g : BitVec 128)
    (ts : truncateBits .i64 s = s) (tt : truncateBits .i64 t = t)
    (tg : truncateBits .i64 g = g) :
    execProg (entryProgForBody Captured.program 3) 128
      { args := [Spec.unsigned s, Spec.unsigned t, Spec.unsigned g] }
      (fun out => out = .returned ⟨.bool (decide (Spec.fresh s t g)), ⟨[]⟩⟩) := by
  have cs : checkVal (Spec.unsigned s) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨s,rfl,ts⟩
  have ct : checkVal (Spec.unsigned t) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨t,rfl,tt⟩
  have cg : checkVal (Spec.unsigned g) (.int .i64 false) = true := checkVal_int_iff.mpr ⟨g,rfl,tg⟩
  have valid : ValidEntryArgs Captured.body_3 [Spec.unsigned s, Spec.unsigned t, Spec.unsigned g] := by
    change checkArgsMatch _ [.int .i64 false, .int .i64 false, .int .i64 false] = true
    simp [checkArgsMatch, cs,ct,cg]
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_3) rfl rfl valid]
  have init : initLocalsLoop Captured.body_3 [Spec.unsigned s, Spec.unsigned t, Spec.unsigned g] 0 Captured.body_3.locals =
    [.immediate none, .immediate (some (Spec.unsigned s)), .immediate (some (Spec.unsigned t)),
    .immediate (some (Spec.unsigned g)), .dead,.dead,.dead,.dead,.dead,.dead] := rfl
  rw [init]
  have tm : truncateBits .i64 (BitVec.ofNat 128 18446744073709551615) = BitVec.ofNat 128 18446744073709551615 := rfl
  have st := unsigned_eq .i64 s t ts tt
  have sm := unsigned_eq .i64 s (BitVec.ofNat 128 18446744073709551615) ts tm
  have gm := unsigned_eq .i64 g (BitVec.ofNat 128 18446744073709551615) tg tm
  have sn : s = BitVec.ofNat 128 18446744073709551615 ↔ s.toNat = Spec.maximum := by
    constructor
    · intro h; rw [h]; rfl
    · intro h; apply Anneal.BitVec.eq_of_toNat_eq; exact h
  have gn : g = BitVec.ofNat 128 18446744073709551615 ↔ g.toNat = Spec.maximum := by
    constructor
    · intro h; rw [h]; rfl
    · intro h; apply Anneal.BitVec.eq_of_toNat_eq; exact h
  have sl : s.toNat < Spec.maximum ↔ s.toNat ≠ Spec.maximum := by
    constructor
    · exact Nat.ne_of_lt
    · exact Nat.lt_of_le_of_ne (typed_le_max ts)
  have gl : g.toNat < Spec.maximum ↔ g.toNat ≠ Spec.maximum := by
    constructor
    · exact Nat.ne_of_lt
    · exact Nat.lt_of_le_of_ne (typed_le_max tg)
  have sfl : (s.toNat < Spec.maximum) = (s ≠ BitVec.ofNat 128 18446744073709551615) := by
    apply propext
    exact sl.trans (not_congr sn).symm
  have gfl : (g.toNat < Spec.maximum) = (g ≠ BitVec.ofNat 128 18446744073709551615) := by
    apply propext
    exact gl.trans (not_congr gn).symm
  by_cases se : s = t <;> (try subst t)
  all_goals
    by_cases hs : s = BitVec.ofNat 128 18446744073709551615 <;>
      by_cases hg : g = BitVec.ofNat 128 18446744073709551615
    all_goals
      try subst s
      try subst g
      try have hsn : s.toNat ≠ Spec.maximum := (not_congr sn).mp hs
      try have hgn : g.toNat ≠ Spec.maximum := (not_congr gn).mp hg
      try have hsl : s.toNat < Spec.maximum := sl.mpr hsn
      try have hgl : g.toNat < Spec.maximum := gl.mpr hgn
      try have hsn' : s.toNat ≠ 18446744073709551615 := hsn
      try have hgn' : g.toNat ≠ 18446744073709551615 := hgn
      try have hsl' : s.toNat < 18446744073709551615 := hsl
      try have hgl' : g.toNat < 18446744073709551615 := hgl
      run_grant_steps
private theorem grant_totalCall_of_exec {program : Program} {id : DefId}
    {args : List Val} {post : TerminalOut → Prop} {fuel : Nat}
    (execution : execProg (entryProgForBody program id) fuel
      { args := args } post) : Spec.totalCall program id args post := by
  have ⟨sat, terminates, out, returned, result⟩ :=
    wellFormed_and_spec_of_wp (entryProgForBody program id)
      { args := args } fuel post (wpProg_of_execProg execution)
  exact ⟨sat, terminates, out, returned, result⟩

private theorem grant_totalCall_bool_of_exec {program : Program} {id : DefId}
    {args : List Val} {condition : Prop} {result : Bool} {fuel : Nat}
    (execution : execProg (entryProgForBody program id) fuel { args := args }
      (fun out => out = .returned ⟨.bool result, ⟨[]⟩⟩))
    (correct : result = true ↔ condition) :
    Spec.totalCall program id args (Spec.boolResult condition) := by
  have total := grant_totalCall_of_exec execution
  refine ⟨⟨total.1.1, ?_⟩, total.2.1, ?_⟩
  · intro out behavior
    exact ⟨result, total.1.2 out behavior, correct⟩
  · let ⟨out, behavior, returned⟩ := total.2.2
    exact ⟨out, behavior, result, returned, correct⟩



public theorem grant_total (s p e c : BitVec 128)
    (ts : truncateBits .i8 s = s) (tp : truncateBits .i8 p = p)
    (te : truncateBits .i64 e = e) (tc : truncateBits .i64 c = c) :
    Spec.totalCall Captured.program 2
      [Spec.byte s, Spec.byte p, Spec.unsigned e, Spec.unsigned c]
      (Spec.boolResult (Spec.active s p e c)) :=
  grant_totalCall_bool_of_exec (grant_execution s p e c ts tp te tc) (by simp)

public theorem sequence_total (s t g : BitVec 128)
    (ts : truncateBits .i64 s = s) (tt : truncateBits .i64 t = t)
    (tg : truncateBits .i64 g = g) :
    Spec.totalCall Captured.program 3
      [Spec.unsigned s, Spec.unsigned t, Spec.unsigned g]
      (Spec.boolResult (Spec.fresh s t g)) :=
  grant_totalCall_bool_of_exec (sequence_execution s t g ts tt tg) (by simp)


private theorem fit_total (s d a : BitVec 128)
    (ts : truncateBits .i64 s = s) (td : truncateBits .i64 d = d)
    (ta : truncateBits .i64 a = a) :
    Spec.totalCall Captured.program 0 [Spec.unsigned s, Spec.unsigned d, Spec.unsigned a]
      (Spec.boolResult (Spec.fits s d a)) := by
  have run := fit_execution_pre s d a (BitVec.ofNat 128 (Spec.maximum - a.toNat))
    ts td ta (TransferArithmetic.max_sub_canonical a) (TransferArithmetic.eval_max_sub ta)
  apply grant_totalCall_bool_of_exec run
  simp only [Bool.and_eq_true, decide_eq_true_eq, Spec.fits,
    TransferArithmetic.max_sub_toNat]
  exact and_congr Iff.rfl (TransferArithmetic.guard_iff ta)

private theorem balance_total (s d a asrc adst : BitVec 128)
    (ts : truncateBits .i64 s = s) (td : truncateBits .i64 d = d)
    (ta : truncateBits .i64 a = a) (tas : truncateBits .i64 asrc = asrc)
    (tad : truncateBits .i64 adst = adst) :
    Spec.totalCall Captured.program 1
      [Spec.unsigned s, Spec.unsigned d, Spec.unsigned a, Spec.unsigned asrc, Spec.unsigned adst]
      (Spec.boolResult (Spec.balances s d a asrc adst)) :=
  grant_totalCall_bool_of_exec (balance_execution s d a asrc adst ts td ta tas tad) (by simp)

public theorem self_alias_requires_zero {s a after : BitVec 128}
    (accepted : Spec.balances s s a after after) : a.toNat = 0 := by
  have same : (s.toNat + a.toNat) + a.toNat = s.toNat := by
    rw [← accepted.2.2]
    exact accepted.2.1
  have zero : a.toNat + a.toNat = 0 := Nat.add_left_cancel
    (show s.toNat + (a.toNat + a.toNat) = s.toNat + 0 from by
      simpa only [Nat.add_assoc, Nat.add_zero] using same)
  exact Nat.le_antisymm
    (Nat.le_trans (Nat.le_add_right _ _) (Nat.le_of_eq zero)) (Nat.zero_le _)

public theorem noncanonical_u64_rejected :
    ¬ truncateBits .i64 (BitVec.ofNat 128 18446744073709551616) =
      BitVec.ofNat 128 18446744073709551616 := by decide

public theorem noncanonical_u64_argument_rejected :
    checkVal (Spec.unsigned (BitVec.ofNat 128 18446744073709551616))
      (.int .i64 false) = false := by decide

private theorem body_0_verified :
    BodyVerified Captured.program 0 Captured.body_0 (fun _ => True) := by
  refine ⟨rfl, rfl, ?_⟩
  intro args valid _
  change checkArgsMatch args [.int .i64 false, .int .i64 false, .int .i64 false] = true at valid
  rw [checkArgsMatch_cons_iff] at valid
  let ⟨v0, r0, ha0, hv0, hr0⟩ := valid
  rw [checkArgsMatch_cons_iff] at hr0
  let ⟨v1, r1, ha1, hv1, hr1⟩ := hr0
  rw [checkArgsMatch_cons_iff] at hr1
  let ⟨v2, r2, ha2, hv2, hr2⟩ := hr1
  rw [checkArgsMatch_nil_iff] at hr2
  subst args
  subst r0
  subst r1
  subst r2
  let ⟨b0, heq, tb0⟩ := checkVal_int_iff.mp hv0
  subst heq
  let ⟨b1, heq, tb1⟩ := checkVal_int_iff.mp hv1
  subst heq
  let ⟨b2, heq, tb2⟩ := checkVal_int_iff.mp hv2
  subst heq
  exact (fit_total b0 b1 b2 tb0 tb1 tb2).1.1

private theorem body_1_verified :
    BodyVerified Captured.program 1 Captured.body_1 (fun _ => True) := by
  refine ⟨rfl, rfl, ?_⟩
  intro args valid _
  change checkArgsMatch args [.int .i64 false, .int .i64 false, .int .i64 false, .int .i64 false, .int .i64 false] = true at valid
  rw [checkArgsMatch_cons_iff] at valid
  let ⟨v0, r0, ha0, hv0, hr0⟩ := valid
  rw [checkArgsMatch_cons_iff] at hr0
  let ⟨v1, r1, ha1, hv1, hr1⟩ := hr0
  rw [checkArgsMatch_cons_iff] at hr1
  let ⟨v2, r2, ha2, hv2, hr2⟩ := hr1
  rw [checkArgsMatch_cons_iff] at hr2
  let ⟨v3, r3, ha3, hv3, hr3⟩ := hr2
  rw [checkArgsMatch_cons_iff] at hr3
  let ⟨v4, r4, ha4, hv4, hr4⟩ := hr3
  rw [checkArgsMatch_nil_iff] at hr4
  subst args
  subst r0
  subst r1
  subst r2
  subst r3
  subst r4
  let ⟨b0, heq, tb0⟩ := checkVal_int_iff.mp hv0
  subst heq
  let ⟨b1, heq, tb1⟩ := checkVal_int_iff.mp hv1
  subst heq
  let ⟨b2, heq, tb2⟩ := checkVal_int_iff.mp hv2
  subst heq
  let ⟨b3, heq, tb3⟩ := checkVal_int_iff.mp hv3
  subst heq
  let ⟨b4, heq, tb4⟩ := checkVal_int_iff.mp hv4
  subst heq
  exact (balance_total b0 b1 b2 b3 b4 tb0 tb1 tb2 tb3 tb4).1.1

private theorem body_2_verified :
    BodyVerified Captured.program 2 Captured.body_2 (fun _ => True) := by
  refine ⟨rfl, rfl, ?_⟩
  intro args valid _
  change checkArgsMatch args [.int .i8 false, .int .i8 false, .int .i64 false, .int .i64 false] = true at valid
  rw [checkArgsMatch_cons_iff] at valid
  let ⟨v0, r0, ha0, hv0, hr0⟩ := valid
  rw [checkArgsMatch_cons_iff] at hr0
  let ⟨v1, r1, ha1, hv1, hr1⟩ := hr0
  rw [checkArgsMatch_cons_iff] at hr1
  let ⟨v2, r2, ha2, hv2, hr2⟩ := hr1
  rw [checkArgsMatch_cons_iff] at hr2
  let ⟨v3, r3, ha3, hv3, hr3⟩ := hr2
  rw [checkArgsMatch_nil_iff] at hr3
  subst args
  subst r0
  subst r1
  subst r2
  subst r3
  let ⟨b0, heq, tb0⟩ := checkVal_int_iff.mp hv0
  subst heq
  let ⟨b1, heq, tb1⟩ := checkVal_int_iff.mp hv1
  subst heq
  let ⟨b2, heq, tb2⟩ := checkVal_int_iff.mp hv2
  subst heq
  let ⟨b3, heq, tb3⟩ := checkVal_int_iff.mp hv3
  subst heq
  exact (grant_total b0 b1 b2 b3 tb0 tb1 tb2 tb3).1.1

private theorem body_3_verified :
    BodyVerified Captured.program 3 Captured.body_3 (fun _ => True) := by
  refine ⟨rfl, rfl, ?_⟩
  intro args valid _
  change checkArgsMatch args [.int .i64 false, .int .i64 false, .int .i64 false] = true at valid
  rw [checkArgsMatch_cons_iff] at valid
  let ⟨v0, r0, ha0, hv0, hr0⟩ := valid
  rw [checkArgsMatch_cons_iff] at hr0
  let ⟨v1, r1, ha1, hv1, hr1⟩ := hr0
  rw [checkArgsMatch_cons_iff] at hr1
  let ⟨v2, r2, ha2, hv2, hr2⟩ := hr1
  rw [checkArgsMatch_nil_iff] at hr2
  subst args
  subst r0
  subst r1
  subst r2
  let ⟨b0, heq, tb0⟩ := checkVal_int_iff.mp hv0
  subst heq
  let ⟨b1, heq, tb1⟩ := checkVal_int_iff.mp hv1
  subst heq
  let ⟨b2, heq, tb2⟩ := checkVal_int_iff.mp hv2
  subst heq
  exact (sequence_total b0 b1 b2 tb0 tb1 tb2).1.1

public theorem verify : Expected.claim := by
  refine ⟨rfl, rfl, rfl, rfl, rfl, rfl, ?_, ?_⟩
  · intro id body found
    cases id with
    | zero =>
      have same : Captured.body_0 = body := Option.some.inj found
      subst body
      exact body_0_verified
    | succ id =>
      cases id with
      | zero =>
        have same : Captured.body_1 = body := Option.some.inj found
        subst body
        exact body_1_verified
      | succ id =>
        cases id with
        | zero =>
          have same : Captured.body_2 = body := Option.some.inj found
          subst body
          exact body_2_verified
        | succ id =>
          cases id with
          | zero =>
            have same : Captured.body_3 = body := Option.some.inj found
            subst body
            exact body_3_verified
          | succ id =>
            cases found
  · exact ⟨fit_total, balance_total, grant_total, sequence_total⟩

end Proof
