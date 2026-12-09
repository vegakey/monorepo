module
prelude
public import Expected
import Anneal.MirWp
import Anneal.BitVec
import Init.Data.Int.Order
import Init.Data.Bool
import Init.Classical
import Init.ByCases
-- Current-source capture and kernel replay pending; see ../STATUS.md.
namespace Proof
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
private theorem eval_signed_ge (a b : BitVec 128) :
  evalBinOp .ge (Spec.signed a) (Spec.signed b) =
    .ok (.bool (decide (Spec.timestamp b ≤ Spec.timestamp a))) := rfl
private theorem eval_signed_lt (a b : BitVec 128) :
  evalBinOp .lt (Spec.signed a) (Spec.signed b) =
    .ok (.bool (decide (Spec.timestamp a < Spec.timestamp b))) := rfl
private theorem eval_unsigned_gt (a b : BitVec 128)
  (ha : truncateBits .i64 a = a) (hb : truncateBits .i64 b = b) :
  evalBinOp .gt (Spec.unsigned a) (Spec.unsigned b) =
    .ok (.bool (decide (b.toNat < a.toNat))) := by
  simp [evalBinOp, Spec.unsigned, BinOp.isShift, IntWidth.beq, decodeScalar, ha, hb]


private theorem binary_rvalue (types : List MirTy) (ls ls1 ls2 : List LocalSlot)
    (mem mem1 mem2 : MemoryState) (ty : MirTy) (op : BinOp) (left right : Operand)
    (a b result : Val)
    (lhs : evalPrimitiveOperand types ls mem left = .ok (a, ls1, mem1))
    (rhs : evalPrimitiveOperand types ls1 mem1 right = .ok (b, ls2, mem2))
    (comp : evalBinOp op a b = .ok result) :
    evalRvalue types ls mem ty (.binaryOp op left right) = .ok (result, ls2, mem2) := by
  rw [evalRvalue, lhs]
  dsimp only
  rw [rhs]
  dsimp only
  rw [comp]

-- Fuel-bounded execution supplies safety, termination, and a returned witness.
private theorem totalCall_of_exec {program : Program} {id : DefId}
    {args : List Val} {post : TerminalOut → Prop} {fuel : Nat}
    (execution : execProg (entryProgForBody program id) fuel
      { args := args } post) : Spec.totalCall program id args post := by
  have ⟨sat, terminates, out, returned, result⟩ :=
    wellFormed_and_spec_of_wp (entryProgForBody program id)
      { args := args } fuel post (wpProg_of_execProg execution)
  exact ⟨sat, terminates, out, returned, result⟩

attribute [local irreducible] execOutcomeState

private theorem normalized_exec {p : Program} {onDone : TerminalOut → Prop}
    {onFault : FaultKind → Prop} {fuel : Nat} {s : State}
    (result : StepResult State TerminalOut) (step : evalStep p 0 s = result)
    (rest : match result with
      | .step next => execOutcomeState p onDone onFault fuel next
      | .done out => onDone out
      | .fault _ => False) :
    execOutcomeState p onDone onFault (fuel + 1) s := by
  cases result with
  | step next => exact stepV1_exec_step step rest
  | done out => exact stepV1_exec_done step rest
  | fault reason => exact False.elim rest

public theorem zero_limit_requires_zero {remaining : BitVec 128}
    (valid : Spec.counter remaining 0) : remaining = 0 := by
  apply Anneal.BitVec.eq_of_toNat_eq
  exact Nat.le_zero.mp valid


private theorem totalCall_bool_of_exec {program : Program} {id : DefId}
    {args : List Val} {condition : Prop} {result : Bool} {fuel : Nat}
    (execution : execProg (entryProgForBody program id) fuel { args := args }
      (fun out => out = .returned ⟨.bool result, ⟨[]⟩⟩))
    (correct : result = true ↔ condition) :
    Spec.totalCall program id args (Spec.boolResult condition) := by
  have total := totalCall_of_exec execution
  refine ⟨⟨total.1.1, ?_⟩, total.2.1, ?_⟩
  · intro out behavior
    exact ⟨result, total.1.2 out behavior, correct⟩
  · let ⟨out, behavior, returned⟩ := total.2.2
    exact ⟨out, behavior, result, returned, correct⟩


private theorem eval_unsigned_eq_zero (a : BitVec 128)
    (ha : truncateBits .i64 a = a) :
    evalBinOp .eq (Spec.unsigned a) (Spec.unsigned 0) =
      .ok (.bool (decide (a.toNat = 0))) := by
  have z : truncateBits .i64 (BitVec.ofNat 128 0) = BitVec.ofNat 128 0 := rfl
  simp [evalBinOp, Spec.unsigned, BinOp.isShift, IntWidth.beq, decodeScalar, ha, z]
  change (Int.ofNat a.toNat == (0 : Int)) = decide (a.toNat = 0)
  apply Bool.eq_iff_iff.mpr
  simp only [beq_iff_eq, decide_eq_true_eq]
  constructor
  · exact Int.ofNat.inj
  · intro h; rw [h]; rfl
private theorem eval_unsigned_ne_zero (a : BitVec 128)
    (ha : truncateBits .i64 a = a) :
    evalBinOp .ne (Spec.unsigned a) (Spec.unsigned 0) =
      .ok (.bool (decide (0 < a.toNat))) := by
  have z : truncateBits .i64 (BitVec.ofNat 128 0) = BitVec.ofNat 128 0 := rfl
  simp [evalBinOp, Spec.unsigned, BinOp.isShift, IntWidth.beq, decodeScalar, ha, z,
    bne, Nat.pos_iff_ne_zero]
  change (Int.ofNat a.toNat == (0 : Int)) = decide (a.toNat = 0)
  apply Bool.eq_iff_iff.mpr
  simp only [beq_iff_eq, decide_eq_true_eq]
  constructor
  · exact Int.ofNat.inj
  · intro h; rw [h]; rfl


set_option linter.unusedSimpArgs false
set_option linter.constructorNameAsVariable false

private theorem wge_rvalue (n f l : BitVec 128) (b : Bool)
    (comp : evalBinOp .ge (Spec.signed n) (Spec.signed f) = .ok (.bool b)) :
    evalRvalue Captured.body_0.locals [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .dead, .dead] entryMemory .bool (.binaryOp .ge (.move ⟨5, []⟩) (.move ⟨6, []⟩)) = .ok (.bool b, [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .immediate none, .immediate none, .dead, .dead], entryMemory) := by
  have lhs : evalPrimitiveOperand Captured.body_0.locals [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .dead, .dead] entryMemory (.move ⟨5, []⟩) = .ok (Spec.signed n, [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .immediate none, .immediate (some (Spec.signed f)), .dead, .dead], entryMemory) := rfl
  have rhs : evalPrimitiveOperand Captured.body_0.locals [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .immediate none, .immediate (some (Spec.signed f)), .dead, .dead] entryMemory (.move ⟨6, []⟩) = .ok (Spec.signed f, [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .immediate none, .immediate none, .dead, .dead], entryMemory) := rfl
  rw [evalRvalue, lhs]
  dsimp only
  rw [rhs]
  dsimp only
  rw [comp]

private theorem wge_step (n f l : BitVec 128) (b : Bool)
    (comp : evalBinOp .ge (Spec.signed n) (Spec.signed f) = .ok (.bool b)) :
    evalStep (entryProgForBody Captured.program 0) 0
      (mkState 0 5 [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .dead, .dead] 0) =
    .step (mkState 0 6 [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate (some (.bool b)), .immediate none, .immediate none, .dead, .dead] 0) := by
  change attachCallers []
    (match evalRvalue Captured.body_0.locals [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .dead, .dead] entryMemory .bool (.binaryOp .ge (.move ⟨5, []⟩) (.move ⟨6, []⟩)) with
      | .error reason => .fault reason
      | .ok (v, ls, mem) =>
        match writePlace ls mem 4 .bool v with
        | .error reason => .fault reason
        | .ok (ls', mem') => .step {
            frames := [{ defId := 0, blockIdx := 0, stmtIdx := 6, locals := ls' }]
            callerMem := ⟨[]⟩
            mem := mem' }) = _
  rw [wge_rvalue n f l b comp]
  rfl

private theorem wlt_rvalue (n f l : BitVec 128) (b : Bool)
    (comp : evalBinOp .lt (Spec.signed n) (Spec.signed l) = .ok (.bool b)) :
    evalRvalue Captured.body_0.locals [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .dead, .dead, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed l))] entryMemory .bool (.binaryOp .lt (.move ⟨7, []⟩) (.move ⟨8, []⟩)) = .ok (.bool b, [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .dead, .dead, .immediate none, .immediate none], entryMemory) := by
  have lhs : evalPrimitiveOperand Captured.body_0.locals [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .dead, .dead, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed l))] entryMemory (.move ⟨7, []⟩) = .ok (Spec.signed n, [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .dead, .dead, .immediate none, .immediate (some (Spec.signed l))], entryMemory) := rfl
  have rhs : evalPrimitiveOperand Captured.body_0.locals [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .dead, .dead, .immediate none, .immediate (some (Spec.signed l))] entryMemory (.move ⟨8, []⟩) = .ok (Spec.signed l, [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .dead, .dead, .immediate none, .immediate none], entryMemory) := rfl
  rw [evalRvalue, lhs]
  dsimp only
  rw [rhs]
  dsimp only
  rw [comp]

private theorem wlt_step (n f l : BitVec 128) (b : Bool)
    (comp : evalBinOp .lt (Spec.signed n) (Spec.signed l) = .ok (.bool b)) :
    evalStep (entryProgForBody Captured.program 0) 0
      (mkState 1 6 [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .dead, .dead, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed l))] 0) =
    .step (mkState 1 7 [.immediate (some (.bool b)), .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .dead, .dead, .immediate none, .immediate none] 0) := by
  change attachCallers []
    (match evalRvalue Captured.body_0.locals [.immediate none, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)), .immediate none, .dead, .dead, .immediate (some (Spec.signed n)), .immediate (some (Spec.signed l))] entryMemory .bool (.binaryOp .lt (.move ⟨7, []⟩) (.move ⟨8, []⟩)) with
      | .error reason => .fault reason
      | .ok (v, ls, mem) =>
        match writePlace ls mem 0 .bool v with
        | .error reason => .fault reason
        | .ok (ls', mem') => .step {
            frames := [{ defId := 0, blockIdx := 1, stmtIdx := 7, locals := ls' }]
            callerMem := ⟨[]⟩
            mem := mem' }) = _
  rw [wlt_rvalue n f l b comp]
  rfl

private theorem ceq_rvalue (v l : BitVec 128) (b : Bool)
    (comp : evalBinOp .eq (Spec.unsigned l) (Spec.unsigned 0) = .ok (.bool b)) :
    evalRvalue Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .immediate (some (Spec.unsigned l)), .dead, .dead, .dead, .dead, .dead, .dead] entryMemory .bool (.binaryOp .eq (.move ⟨5, []⟩) (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 0)⟩)) = .ok (.bool b, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .immediate none, .dead, .dead, .dead, .dead, .dead, .dead], entryMemory) := by
  have lhs : evalPrimitiveOperand Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .immediate (some (Spec.unsigned l)), .dead, .dead, .dead, .dead, .dead, .dead] entryMemory (.move ⟨5, []⟩) = .ok (Spec.unsigned l, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .immediate none, .dead, .dead, .dead, .dead, .dead, .dead], entryMemory) := rfl
  have rhs : evalPrimitiveOperand Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .immediate none, .dead, .dead, .dead, .dead, .dead, .dead] entryMemory (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 0)⟩) = .ok (Spec.unsigned 0, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .immediate none, .dead, .dead, .dead, .dead, .dead, .dead], entryMemory) := rfl
  rw [evalRvalue, lhs]
  dsimp only
  rw [rhs]
  dsimp only
  rw [comp]

private theorem ceq_step (v l : BitVec 128) (b : Bool)
    (comp : evalBinOp .eq (Spec.unsigned l) (Spec.unsigned 0) = .ok (.bool b)) :
    evalStep (entryProgForBody Captured.program 1) 0
      (mkState 0 4 [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .immediate (some (Spec.unsigned l)), .dead, .dead, .dead, .dead, .dead, .dead] 1) =
    .step (mkState 0 5 [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate (some (.bool b)), .immediate none, .dead, .dead, .dead, .dead, .dead, .dead] 1) := by
  change attachCallers []
    (match evalRvalue Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .immediate (some (Spec.unsigned l)), .dead, .dead, .dead, .dead, .dead, .dead] entryMemory .bool (.binaryOp .eq (.move ⟨5, []⟩) (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 0)⟩)) with
      | .error reason => .fault reason
      | .ok (v, ls, mem) =>
        match writePlace ls mem 4 .bool v with
        | .error reason => .fault reason
        | .ok (ls', mem') => .step {
            frames := [{ defId := 1, blockIdx := 0, stmtIdx := 5, locals := ls' }]
            callerMem := ⟨[]⟩
            mem := mem' }) = _
  rw [ceq_rvalue v l b comp]
  rfl

private theorem cvne_rvalue (v l : BitVec 128) (b : Bool)
    (comp : evalBinOp .ne (Spec.unsigned v) (Spec.unsigned 0) = .ok (.bool b)) :
    evalRvalue Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .immediate none, .immediate (some (Spec.unsigned v)), .dead, .dead, .dead, .dead] entryMemory .bool (.binaryOp .ne (.move ⟨7, []⟩) (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 0)⟩)) = .ok (.bool b, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .immediate none, .immediate none, .dead, .dead, .dead, .dead], entryMemory) := by
  have lhs : evalPrimitiveOperand Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .immediate none, .immediate (some (Spec.unsigned v)), .dead, .dead, .dead, .dead] entryMemory (.move ⟨7, []⟩) = .ok (Spec.unsigned v, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .immediate none, .immediate none, .dead, .dead, .dead, .dead], entryMemory) := rfl
  have rhs : evalPrimitiveOperand Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .immediate none, .immediate none, .dead, .dead, .dead, .dead] entryMemory (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 0)⟩) = .ok (Spec.unsigned 0, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .immediate none, .immediate none, .dead, .dead, .dead, .dead], entryMemory) := rfl
  rw [evalRvalue, lhs]
  dsimp only
  rw [rhs]
  dsimp only
  rw [comp]

private theorem cvne_step (v l : BitVec 128) (b : Bool)
    (comp : evalBinOp .ne (Spec.unsigned v) (Spec.unsigned 0) = .ok (.bool b)) :
    evalStep (entryProgForBody Captured.program 1) 0
      (mkState 1 4 [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .immediate none, .immediate (some (Spec.unsigned v)), .dead, .dead, .dead, .dead] 1) =
    .step (mkState 1 5 [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .immediate (some (.bool b)), .immediate none, .dead, .dead, .dead, .dead] 1) := by
  change attachCallers []
    (match evalRvalue Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .immediate none, .immediate (some (Spec.unsigned v)), .dead, .dead, .dead, .dead] entryMemory .bool (.binaryOp .ne (.move ⟨7, []⟩) (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 0)⟩)) with
      | .error reason => .fault reason
      | .ok (v, ls, mem) =>
        match writePlace ls mem 6 .bool v with
        | .error reason => .fault reason
        | .ok (ls', mem') => .step {
            frames := [{ defId := 1, blockIdx := 1, stmtIdx := 5, locals := ls' }]
            callerMem := ⟨[]⟩
            mem := mem' }) = _
  rw [cvne_rvalue v l b comp]
  rfl

private theorem clne_rvalue (v l : BitVec 128) (q6 q7 : LocalSlot) (b : Bool)
    (comp : evalBinOp .ne (Spec.unsigned l) (Spec.unsigned 0) = .ok (.bool b)) :
    evalRvalue Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, q6, q7, .immediate none, .immediate (some (Spec.unsigned l)), .dead, .dead] entryMemory .bool (.binaryOp .ne (.move ⟨9, []⟩) (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 0)⟩)) = .ok (.bool b, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, q6, q7, .immediate none, .immediate none, .dead, .dead], entryMemory) := by
  have lhs : evalPrimitiveOperand Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, q6, q7, .immediate none, .immediate (some (Spec.unsigned l)), .dead, .dead] entryMemory (.move ⟨9, []⟩) = .ok (Spec.unsigned l, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, q6, q7, .immediate none, .immediate none, .dead, .dead], entryMemory) := rfl
  have rhs : evalPrimitiveOperand Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, q6, q7, .immediate none, .immediate none, .dead, .dead] entryMemory (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 0)⟩) = .ok (Spec.unsigned 0, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, q6, q7, .immediate none, .immediate none, .dead, .dead], entryMemory) := rfl
  rw [evalRvalue, lhs]
  dsimp only
  rw [rhs]
  dsimp only
  rw [comp]

private theorem clne_step (v l : BitVec 128) (q6 q7 : LocalSlot) (b : Bool)
    (comp : evalBinOp .ne (Spec.unsigned l) (Spec.unsigned 0) = .ok (.bool b)) :
    evalStep (entryProgForBody Captured.program 1) 0
      (mkState 5 3 [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, q6, q7, .immediate none, .immediate (some (Spec.unsigned l)), .dead, .dead] 1) =
    .step (mkState 5 4 [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, q6, q7, .immediate (some (.bool b)), .immediate none, .dead, .dead] 1) := by
  change attachCallers []
    (match evalRvalue Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, q6, q7, .immediate none, .immediate (some (Spec.unsigned l)), .dead, .dead] entryMemory .bool (.binaryOp .ne (.move ⟨9, []⟩) (.constant ⟨.int .i64 false, .scalar (BitVec.ofNat 128 0)⟩)) with
      | .error reason => .fault reason
      | .ok (v, ls, mem) =>
        match writePlace ls mem 8 .bool v with
        | .error reason => .fault reason
        | .ok (ls', mem') => .step {
            frames := [{ defId := 1, blockIdx := 5, stmtIdx := 4, locals := ls' }]
            callerMem := ⟨[]⟩
            mem := mem' }) = _
  rw [clne_rvalue v l q6 q7 b comp]
  rfl

private theorem cgt_rvalue (v l : BitVec 128) (b : Bool)
    (comp : evalBinOp .gt (Spec.unsigned v) (Spec.unsigned l) = .ok (.bool b)) :
    evalRvalue Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .dead, .dead, .immediate none, .dead, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l))] entryMemory .bool (.binaryOp .gt (.move ⟨10, []⟩) (.move ⟨11, []⟩)) = .ok (.bool b, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .dead, .dead, .immediate none, .dead, .immediate none, .immediate none], entryMemory) := by
  have lhs : evalPrimitiveOperand Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .dead, .dead, .immediate none, .dead, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l))] entryMemory (.move ⟨10, []⟩) = .ok (Spec.unsigned v, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .dead, .dead, .immediate none, .dead, .immediate none, .immediate (some (Spec.unsigned l))], entryMemory) := rfl
  have rhs : evalPrimitiveOperand Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .dead, .dead, .immediate none, .dead, .immediate none, .immediate (some (Spec.unsigned l))] entryMemory (.move ⟨11, []⟩) = .ok (Spec.unsigned l, [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .dead, .dead, .immediate none, .dead, .immediate none, .immediate none], entryMemory) := rfl
  rw [evalRvalue, lhs]
  dsimp only
  rw [rhs]
  dsimp only
  rw [comp]

private theorem cgt_step (v l : BitVec 128) (b : Bool)
    (comp : evalBinOp .gt (Spec.unsigned v) (Spec.unsigned l) = .ok (.bool b)) :
    evalStep (entryProgForBody Captured.program 1) 0
      (mkState 6 5 [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .dead, .dead, .immediate none, .dead, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l))] 1) =
    .step (mkState 6 6 [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate (some (.bool b)), .immediate none, .dead, .dead, .dead, .immediate none, .dead, .immediate none, .immediate none] 1) := by
  change attachCallers []
    (match evalRvalue Captured.body_1.locals [.immediate none, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l)), .immediate none, .immediate none, .dead, .dead, .dead, .immediate none, .dead, .immediate (some (Spec.unsigned v)), .immediate (some (Spec.unsigned l))] entryMemory .bool (.binaryOp .gt (.move ⟨10, []⟩) (.move ⟨11, []⟩)) with
      | .error reason => .fault reason
      | .ok (v, ls, mem) =>
        match writePlace ls mem 3 .bool v with
        | .error reason => .fault reason
        | .ok (ls', mem') => .step {
            frames := [{ defId := 1, blockIdx := 6, stmtIdx := 6, locals := ls' }]
            callerMem := ⟨[]⟩
            mem := mem' }) = _
  rw [cgt_rvalue v l b comp]
  rfl


attribute [local irreducible] evalBinOp

private theorem boolSwitch (b : Bool) (yes no : Nat) :
    evalBoolSwitchBranches b no [(BitVec.ofNat 128 0, yes)] =
      .ok (if b then no else yes) := by cases b <;> rfl

macro "run_policy_steps" : tactic => `(tactic|
  repeat first
    | (solve | simp only [Bool.and_false, Bool.not_false, eq_self_iff_true, True.intro])
    | (refine normalized_exec _ (by first
        | (apply wge_step; assumption)
        | (apply wlt_step; assumption)
        | (apply ceq_step; assumption)
        | (apply cvne_step; assumption)
        | (apply clne_step; assumption)
        | (apply cgt_step; assumption)
        | (simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
          evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
          evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
          BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
          Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
          beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
          evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
          jumpToBlock, mkState, evalUnOp] <;> rfl)) ?_; try dsimp only))

set_option maxHeartbeats 1000000 in
private theorem window_execution (n f l : BitVec 128)
    (tn : truncateBits .i64 n = n) (tf : truncateBits .i64 f = f)
    (tl : truncateBits .i64 l = l) :
    execProg (entryProgForBody Captured.program 0) 64
      { args := [Spec.signed n, Spec.signed f, Spec.signed l] }
      (fun out => out = .returned ⟨.bool
        (decide (Spec.timestamp f ≤ Spec.timestamp n) &&
         decide (Spec.timestamp n < Spec.timestamp l)), ⟨[]⟩⟩) := by
  have cn : checkVal (Spec.signed n) (.int .i64 true) = true :=
    checkVal_int_iff.mpr ⟨n, rfl, tn⟩
  have cf : checkVal (Spec.signed f) (.int .i64 true) = true :=
    checkVal_int_iff.mpr ⟨f, rfl, tf⟩
  have cl : checkVal (Spec.signed l) (.int .i64 true) = true :=
    checkVal_int_iff.mpr ⟨l, rfl, tl⟩
  have valid : ValidEntryArgs Captured.body_0
      [Spec.signed n, Spec.signed f, Spec.signed l] := by
    change checkArgsMatch _ [.int .i64 true, .int .i64 true, .int .i64 true] = true
    simp [checkArgsMatch, cn, cf, cl]
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_0) rfl rfl valid]
  have init : initLocalsLoop Captured.body_0
      [Spec.signed n, Spec.signed f, Spec.signed l] 0 Captured.body_0.locals =
    [.immediate none, .immediate (some (Spec.signed n)),
     .immediate (some (Spec.signed f)), .immediate (some (Spec.signed l)),
     .dead, .dead, .dead, .dead, .dead] := rfl
  rw [init]
  dsimp only
  have ge := eval_signed_ge n f
  have lt := eval_signed_lt n l
  by_cases start : Spec.timestamp f ≤ Spec.timestamp n <;>
    by_cases expiry : Spec.timestamp n < Spec.timestamp l
  all_goals simp only [start, expiry, decide_true, decide_false,
    Bool.true_and, Bool.false_and] at ge lt ⊢
  all_goals run_policy_steps

private def counterResult (v l : BitVec 128) : Bool :=
  !((decide (l.toNat = 0) && decide (0 < v.toNat)) ||
    (decide (0 < l.toNat) && decide (l.toNat < v.toNat)))

private theorem counterResult_correct (v l : BitVec 128) :
    counterResult v l = true ↔ Spec.counter v l := by
  by_cases zero : l.toNat = 0
  · by_cases positive : 0 < v.toNat
    · have rejected : ¬ v.toNat ≤ l.toNat := by
        rw [zero]
        exact Nat.not_le.mpr positive
      have valueNonzero : v.toNat ≠ 0 := Nat.ne_of_gt positive
      simp [counterResult, Spec.counter, zero, positive, rejected, valueNonzero]
    · have valueZero : v.toNat = 0 := Nat.eq_zero_of_not_pos positive
      simp [counterResult, Spec.counter, zero, valueZero]
  · have positive : 0 < l.toNat := Nat.pos_of_ne_zero zero
    by_cases over : l.toNat < v.toNat
    · have rejected : ¬ v.toNat ≤ l.toNat := Nat.not_le.mpr over
      simp [counterResult, Spec.counter, zero, positive, over, rejected]
    · have fits : v.toNat ≤ l.toNat := Nat.le_of_not_gt over
      simp [counterResult, Spec.counter, zero, positive, over, fits]

set_option maxHeartbeats 2000000 in
private theorem counter_execution (v l : BitVec 128)
    (tv : truncateBits .i64 v = v) (tl : truncateBits .i64 l = l) :
    execProg (entryProgForBody Captured.program 1) 96
      { args := [Spec.unsigned v, Spec.unsigned l] }
      (fun out => out = .returned ⟨.bool (counterResult v l), ⟨[]⟩⟩) := by
  have cv : checkVal (Spec.unsigned v) (.int .i64 false) = true :=
    checkVal_int_iff.mpr ⟨v, rfl, tv⟩
  have cl : checkVal (Spec.unsigned l) (.int .i64 false) = true :=
    checkVal_int_iff.mpr ⟨l, rfl, tl⟩
  have valid : ValidEntryArgs Captured.body_1 [Spec.unsigned v, Spec.unsigned l] := by
    change checkArgsMatch _ [.int .i64 false, .int .i64 false] = true
    simp [checkArgsMatch, cv, cl]
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_1) rfl rfl valid]
  have init : initLocalsLoop Captured.body_1
      [Spec.unsigned v, Spec.unsigned l] 0 Captured.body_1.locals =
    [.immediate none, .immediate (some (Spec.unsigned v)),
     .immediate (some (Spec.unsigned l)), .dead, .dead, .dead,
     .dead, .dead, .dead, .dead, .dead, .dead] := rfl
  rw [init]
  dsimp only
  have eq := eval_unsigned_eq_zero l tl
  have neV := eval_unsigned_ne_zero v tv
  have neL := eval_unsigned_ne_zero l tl
  have gt := eval_unsigned_gt v l tv tl
  unfold counterResult
  by_cases zero : l.toNat = 0
  · have positiveL : ¬ 0 < l.toNat := by simp [zero]
    by_cases positiveV : 0 < v.toNat
    all_goals simp only [zero, positiveL, positiveV, decide_true, decide_false,
      Bool.true_and, Bool.false_and, Bool.true_or, Bool.false_or,
      Bool.not_true, Bool.not_false] at eq neV neL gt ⊢
    all_goals run_policy_steps
  · have positiveL : 0 < l.toNat := Nat.pos_of_ne_zero zero
    by_cases over : l.toNat < v.toNat
    all_goals simp only [zero, positiveL, over, decide_true, decide_false,
      Bool.true_and, Bool.false_and, Bool.true_or, Bool.false_or,
      Bool.not_true, Bool.not_false] at eq neV neL gt ⊢
    all_goals run_policy_steps

private theorem body_0_verified :
    BodyVerified Captured.program 0 Captured.body_0 (fun _ => True) := by
  refine ⟨rfl, rfl, ?_⟩
  intro args valid _
  change checkArgsMatch args [.int .i64 true, .int .i64 true, .int .i64 true] = true at valid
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
  let ⟨n, heq, tn⟩ := checkVal_int_iff.mp hv0
  subst heq
  let ⟨f, heq, tf⟩ := checkVal_int_iff.mp hv1
  subst heq
  let ⟨l, heq, tl⟩ := checkVal_int_iff.mp hv2
  subst heq
  exact (totalCall_of_exec (window_execution n f l tn tf tl)).1.1

private theorem body_1_verified :
    BodyVerified Captured.program 1 Captured.body_1 (fun _ => True) := by
  refine ⟨rfl, rfl, ?_⟩
  intro args valid _
  change checkArgsMatch args [.int .i64 false, .int .i64 false] = true at valid
  rw [checkArgsMatch_cons_iff] at valid
  let ⟨v0, r0, ha0, hv0, hr0⟩ := valid
  rw [checkArgsMatch_cons_iff] at hr0
  let ⟨v1, r1, ha1, hv1, hr1⟩ := hr0
  rw [checkArgsMatch_nil_iff] at hr1
  subst args
  subst r0
  subst r1
  let ⟨v, heq, tv⟩ := checkVal_int_iff.mp hv0
  subst heq
  let ⟨l, heq, tl⟩ := checkVal_int_iff.mp hv1
  subst heq
  exact (totalCall_of_exec (counter_execution v l tv tl)).1.1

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
      | succ id => cases found
  · constructor
    · intro n f l tn tf tl
      apply totalCall_bool_of_exec (window_execution n f l tn tf tl)
      simp [Spec.window]
    · intro v l tv tl
      exact totalCall_bool_of_exec (counter_execution v l tv tl)
        (counterResult_correct v l)
end Proof
