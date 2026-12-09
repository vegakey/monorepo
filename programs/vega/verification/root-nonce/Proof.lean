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

private noncomputable def expectedStatus
    (global owner nonce expiry now kind : BitVec 128) : BitVec 128 := by
  classical
  exact
  if Spec.nonceFresh global owner nonce kind then
    if decodeScalar ⟨.i64, true, expiry⟩ < decodeScalar ⟨.i64, true, now⟩ then 2 else 0
  else 1

private theorem expectedStatus_correct
    (global owner nonce expiry now kind : BitVec 128) :
    Spec.statusCorrect global owner nonce expiry now kind
      (expectedStatus global owner nonce expiry now kind) := by
  classical
  by_cases fresh : Spec.nonceFresh global owner nonce kind
  · by_cases expired : decodeScalar ⟨.i64, true, expiry⟩ < decodeScalar ⟨.i64, true, now⟩
    · simp [expectedStatus, Spec.statusCorrect, fresh, expired, Int.not_le.mpr expired]
    · simp [expectedStatus, Spec.statusCorrect, fresh, expired, Int.not_lt.mp expired]
  · simp [expectedStatus, Spec.statusCorrect, fresh]

private theorem nonceFresh_iff_selected
    (global owner nonce kind : BitVec 128) :
    Spec.nonceFresh global owner nonce kind ↔
      global ≠ BitVec.ofNat 128 18446744073709551615 ∧
      owner ≠ BitVec.ofNat 128 18446744073709551615 ∧
      nonce = (if Spec.revocation kind then owner else global) := by
  cases selected : Spec.revocation kind <;> simp [Spec.nonceFresh, selected]

private theorem unsigned_eq (width : IntWidth) (a b : BitVec 128)
    (ha : truncateBits width a = a) (hb : truncateBits width b = b) :
    (decodeScalar ⟨width, false, a⟩ == decodeScalar ⟨width, false, b⟩) = (a == b) := by
  have ea : decodeScalar ⟨width, false, a⟩ = Int.ofNat a.toNat := by
    simp [decodeScalar, ha]
  have eb : decodeScalar ⟨width, false, b⟩ = Int.ofNat b.toNat := by
    simp [decodeScalar, hb]
  rw [ea, eb]
  apply Bool.eq_iff_iff.mpr
  simp only [beq_iff_eq]
  constructor
  · intro h
    exact Anneal.BitVec.eq_of_toNat_eq (Int.ofNat.inj h)
  · intro h
    rw [h]

-- Lift fuel-bounded execution to the frozen total-correctness contract.
private theorem totalCall_of_exec {program : Program} {id : DefId}
    {args : List Val} {post : TerminalOut → Prop} {fuel : Nat}
    (execution : execProg (entryProgForBody program id) fuel
      { args := args } post) : Spec.totalCall program id args post := by
  have ⟨sat, terminates, out, returned, result⟩ :=
    wellFormed_and_spec_of_wp (entryProgForBody program id)
      { args := args } fuel post (wpProg_of_execProg execution)
  exact ⟨sat, terminates, out, returned, result⟩

private theorem revocation_execution (kind : BitVec 128)
    (typed : truncateBits .i8 kind = kind) :
    execProg (entryProgForBody Captured.program 0) 128
      { args := [Spec.byte kind] }
      (fun out => out = .returned ⟨.bool (Spec.revocation kind), ⟨[]⟩⟩) := by
  have valid : ValidEntryArgs Captured.body_0 [Spec.byte kind] := by
    change checkArgsMatch [Spec.byte kind] [.int .i8 false] = true
    rw [checkArgsMatch_cons_iff]
    exact ⟨_, _, rfl, checkVal_int_iff.mpr ⟨kind, rfl, typed⟩, rfl⟩
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_0) rfl rfl valid]
  have init : initLocalsLoop Captured.body_0 [Spec.byte kind] 0 Captured.body_0.locals =
      [.immediate none, .immediate (some (Spec.byte kind)), .dead, .dead, .dead,
       .dead, .dead, .dead, .dead] := rfl
  rw [init]
  have hc : checkVal (Spec.byte kind) (.int .i8 false) = true :=
    checkVal_int_iff.mpr ⟨kind, rfl, typed⟩
  dsimp only
  have t13 : truncateBits .i8 (BitVec.ofNat 128 13) = BitVec.ofNat 128 13 := rfl
  have t19 : truncateBits .i8 (BitVec.ofNat 128 19) = BitVec.ofNat 128 19 := rfl
  have t21 : truncateBits .i8 (BitVec.ofNat 128 21) = BitVec.ofNat 128 21 := rfl
  repeat first
    | exact stepV1_exec_done rfl (by simp [Spec.revocation, mkState, t13, t19, t21, unsigned_eq, typed])
    | (refine stepV1_exec_step (by rfl) ?_; try dsimp only)
    | (refine stepV1_exec_step (by
    simp [Captured.program, Captured.body_0, entryProgForBody,
      evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
      evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
      evalBinOp, BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
      Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq, hc,
      unsigned_eq, typed]
    <;> rfl) ?_; try dsimp only)


private theorem boolSwitch (b : Bool) (yes no : Nat) :
    evalBoolSwitchBranches b no [(BitVec.ofNat 128 0, yes)] =
      .ok (if b then no else yes) := by cases b <;> rfl

macro "run_nonce_steps" : tactic => `(tactic|
  repeat first
    | exact stepV1_exec_done rfl (by
        simp [*, Spec.byte, expectedStatus, nonceFresh_iff_selected, mkState] <;> rfl)
    | (refine stepV1_exec_step (by rfl) ?_; try dsimp only)
    | (refine stepV1_exec_step (by
        simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
          evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
          evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
          evalBinOp, BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
          Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
          beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
          evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
          jumpToBlock]
        <;> rfl) ?_; try dsimp only))

set_option maxHeartbeats 2000000 in
private theorem root_global_max (global owner nonce expiry now kind : BitVec 128)
    (tg : truncateBits .i64 global = global)
    (to : truncateBits .i64 owner = owner)
    (tn : truncateBits .i64 nonce = nonce)
    (te : truncateBits .i64 expiry = expiry)
    (tt : truncateBits .i64 now = now)
    (tk : truncateBits .i8 kind = kind)
    (gm : global = BitVec.ofNat 128 18446744073709551615) :
    execProg (entryProgForBody Captured.program 1) 128
      { args := Spec.rootArgs global owner nonce expiry now kind }
      (fun out => out = .returned
        ⟨Spec.byte (expectedStatus global owner nonce expiry now kind), ⟨[]⟩⟩) := by
  have cg : checkVal (Spec.unsigned global) (.int .i64 false) = true := (checkVal_int_iff (w := .i64) (s := false)).mpr ⟨global, rfl, tg⟩
  have co : checkVal (Spec.unsigned owner) (.int .i64 false) = true := (checkVal_int_iff (w := .i64) (s := false)).mpr ⟨owner, rfl, to⟩
  have cn : checkVal (Spec.unsigned nonce) (.int .i64 false) = true := (checkVal_int_iff (w := .i64) (s := false)).mpr ⟨nonce, rfl, tn⟩
  have ce : checkVal (Spec.signed expiry) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨expiry, rfl, te⟩
  have ct : checkVal (Spec.signed now) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨now, rfl, tt⟩
  have ck : checkVal (Spec.byte kind) (.int .i8 false) = true := (checkVal_int_iff (w := .i8) (s := false)).mpr ⟨kind, rfl, tk⟩
  have valid : ValidEntryArgs Captured.body_1
      (Spec.rootArgs global owner nonce expiry now kind) := by
    change checkArgsMatch (Spec.rootArgs global owner nonce expiry now kind)
      [.int .i64 false, .int .i64 false, .int .i64 false,
       .int .i64 true, .int .i64 true, .int .i8 false] = true
    simp [checkArgsMatch, Spec.rootArgs,
      cg, co, cn, ce, ct, ck]
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_1) rfl rfl valid]
  have init : initLocalsLoop Captured.body_1
      (Spec.rootArgs global owner nonce expiry now kind) 0 Captured.body_1.locals =
    [.immediate none, .immediate (some (Spec.unsigned global)),
     .immediate (some (Spec.unsigned owner)), .immediate (some (Spec.unsigned nonce)),
     .immediate (some (Spec.signed expiry)), .immediate (some (Spec.signed now)),
     .immediate (some (Spec.byte kind)), .dead, .dead, .dead, .dead, .dead,
     .immediate none, .dead, .dead, .dead, .dead, .dead, .dead, .dead,
     .immediate none, .dead, .dead, .dead, .dead, .immediate none] := rfl
  rw [init]
  have tmax : truncateBits .i64 (BitVec.ofNat 128 18446744073709551615) =
      BitVec.ofNat 128 18446744073709551615 := rfl
  have t13 : truncateBits .i8 (BitVec.ofNat 128 13) = BitVec.ofNat 128 13 := rfl
  have t19 : truncateBits .i8 (BitVec.ofNat 128 19) = BitVec.ofNat 128 19 := rfl
  have t21 : truncateBits .i8 (BitVec.ofNat 128 21) = BitVec.ofNat 128 21 := rfl
  have gcmp := unsigned_eq .i64 global (BitVec.ofNat 128 18446744073709551615) tg tmax
  have ocmp := unsigned_eq .i64 owner (BitVec.ofNat 128 18446744073709551615) to tmax
  have ngcmp := unsigned_eq .i64 nonce global tn tg
  have nocmp := unsigned_eq .i64 nonce owner tn to
  have k13 := unsigned_eq .i8 kind (BitVec.ofNat 128 13) tk t13
  have k19 := unsigned_eq .i8 kind (BitVec.ofNat 128 19) tk t19
  have k21 := unsigned_eq .i8 kind (BitVec.ofNat 128 21) tk t21
  have rev : (kind == BitVec.ofNat 128 13 ||
      kind == BitVec.ofNat 128 19 || kind == BitVec.ofNat 128 21) = Spec.revocation kind := rfl
  have boolSwitch (b : Bool) (yes no : Nat) :
      evalBoolSwitchBranches b no [(BitVec.ofNat 128 0, yes)] =
        .ok (if b then no else yes) := by cases b <;> rfl
  run_nonce_steps
set_option maxHeartbeats 2000000 in
private theorem root_owner_max (global owner nonce expiry now kind : BitVec 128)
    (tg : truncateBits .i64 global = global)
    (to : truncateBits .i64 owner = owner)
    (tn : truncateBits .i64 nonce = nonce)
    (te : truncateBits .i64 expiry = expiry)
    (tt : truncateBits .i64 now = now)
    (tk : truncateBits .i8 kind = kind)
    (gm : global ≠ BitVec.ofNat 128 18446744073709551615)
    (om : owner = BitVec.ofNat 128 18446744073709551615) :
    execProg (entryProgForBody Captured.program 1) 128
      { args := Spec.rootArgs global owner nonce expiry now kind }
      (fun out => out = .returned
        ⟨Spec.byte (expectedStatus global owner nonce expiry now kind), ⟨[]⟩⟩) := by
  have cg : checkVal (Spec.unsigned global) (.int .i64 false) = true := (checkVal_int_iff (w := .i64) (s := false)).mpr ⟨global, rfl, tg⟩
  have co : checkVal (Spec.unsigned owner) (.int .i64 false) = true := (checkVal_int_iff (w := .i64) (s := false)).mpr ⟨owner, rfl, to⟩
  have cn : checkVal (Spec.unsigned nonce) (.int .i64 false) = true := (checkVal_int_iff (w := .i64) (s := false)).mpr ⟨nonce, rfl, tn⟩
  have ce : checkVal (Spec.signed expiry) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨expiry, rfl, te⟩
  have ct : checkVal (Spec.signed now) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨now, rfl, tt⟩
  have ck : checkVal (Spec.byte kind) (.int .i8 false) = true := (checkVal_int_iff (w := .i8) (s := false)).mpr ⟨kind, rfl, tk⟩
  have valid : ValidEntryArgs Captured.body_1
      (Spec.rootArgs global owner nonce expiry now kind) := by
    change checkArgsMatch (Spec.rootArgs global owner nonce expiry now kind)
      [.int .i64 false, .int .i64 false, .int .i64 false,
       .int .i64 true, .int .i64 true, .int .i8 false] = true
    simp [checkArgsMatch, Spec.rootArgs,
      cg, co, cn, ce, ct, ck]
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_1) rfl rfl valid]
  have init : initLocalsLoop Captured.body_1
      (Spec.rootArgs global owner nonce expiry now kind) 0 Captured.body_1.locals =
    [.immediate none, .immediate (some (Spec.unsigned global)),
     .immediate (some (Spec.unsigned owner)), .immediate (some (Spec.unsigned nonce)),
     .immediate (some (Spec.signed expiry)), .immediate (some (Spec.signed now)),
     .immediate (some (Spec.byte kind)), .dead, .dead, .dead, .dead, .dead,
     .immediate none, .dead, .dead, .dead, .dead, .dead, .dead, .dead,
     .immediate none, .dead, .dead, .dead, .dead, .immediate none] := rfl
  rw [init]
  have tmax : truncateBits .i64 (BitVec.ofNat 128 18446744073709551615) =
      BitVec.ofNat 128 18446744073709551615 := rfl
  have t13 : truncateBits .i8 (BitVec.ofNat 128 13) = BitVec.ofNat 128 13 := rfl
  have t19 : truncateBits .i8 (BitVec.ofNat 128 19) = BitVec.ofNat 128 19 := rfl
  have t21 : truncateBits .i8 (BitVec.ofNat 128 21) = BitVec.ofNat 128 21 := rfl
  have gcmp := unsigned_eq .i64 global (BitVec.ofNat 128 18446744073709551615) tg tmax
  have ocmp := unsigned_eq .i64 owner (BitVec.ofNat 128 18446744073709551615) to tmax
  have ngcmp := unsigned_eq .i64 nonce global tn tg
  have nocmp := unsigned_eq .i64 nonce owner tn to
  have k13 := unsigned_eq .i8 kind (BitVec.ofNat 128 13) tk t13
  have k19 := unsigned_eq .i8 kind (BitVec.ofNat 128 19) tk t19
  have k21 := unsigned_eq .i8 kind (BitVec.ofNat 128 21) tk t21
  have rev : (kind == BitVec.ofNat 128 13 ||
      kind == BitVec.ofNat 128 19 || kind == BitVec.ofNat 128 21) = Spec.revocation kind := rfl
  have boolSwitch (b : Bool) (yes no : Nat) :
      evalBoolSwitchBranches b no [(BitVec.ofNat 128 0, yes)] =
        .ok (if b then no else yes) := by cases b <;> rfl
  run_nonce_steps

-- Clients may consume both counters after acceptance. This uses the public
-- specification alone, independently of the captured program or its proof.
public theorem acceptance_has_counter_room
    {global owner nonce expiry now kind status : BitVec 128}
    (contract : Spec.statusCorrect global owner nonce expiry now kind status)
    (accepted : status = BitVec.ofNat 128 0) :
    global ≠ BitVec.ofNat 128 18446744073709551615 ∧
      owner ≠ BitVec.ofNat 128 18446744073709551615 := by
  have fresh := (contract.1.mp accepted).1
  exact ⟨fresh.1, fresh.2.1⟩

public theorem acceptance_is_unexpired
    {global owner nonce expiry now kind status : BitVec 128}
    (contract : Spec.statusCorrect global owner nonce expiry now kind status)
    (accepted : status = BitVec.ofNat 128 0) :
    decodeScalar ⟨.i64, true, now⟩ ≤ decodeScalar ⟨.i64, true, expiry⟩ :=
  (contract.1.mp accepted).2

set_option linter.unusedSimpArgs false
set_option linter.constructorNameAsVariable false

private theorem eval_signed_lt (e t : BitVec 128) :
    evalBinOp .lt (Spec.signed e) (Spec.signed t) =
      .ok (.bool (decide (decodeScalar ⟨.i64, true, e⟩ < decodeScalar ⟨.i64, true, t⟩))) := rfl

private def cmpLocals (g o n e t k lane : BitVec 128)
    (res left right : Option Val) : List LocalSlot :=
    [.immediate none, .immediate (some (Spec.unsigned g)),
     .immediate (some (Spec.unsigned o)), .immediate (some (Spec.unsigned n)),
     .immediate (some (Spec.signed e)), .immediate (some (Spec.signed t)),
     .immediate (some (Spec.byte k)), .dead, .dead, .dead, .dead, .dead,
     .immediate none, .immediate (some (Spec.unsigned lane)), .dead, .dead,
     .dead, .dead, .dead, .dead, .immediate none, .immediate (some .unit),
     .immediate res, .immediate left, .immediate right, .immediate none]

private theorem cmp_rvalue (g o n e t k lane : BitVec 128) (b : Bool)
    (comp : evalBinOp .lt (Spec.signed e) (Spec.signed t) = .ok (.bool b)) :
    evalRvalue Captured.body_1.locals
      (cmpLocals g o n e t k lane none (some (Spec.signed e)) (some (Spec.signed t)))
      entryMemory .bool (.binaryOp .lt (.move ⟨23, []⟩) (.move ⟨24, []⟩)) =
    .ok (.bool b, cmpLocals g o n e t k lane none none none, entryMemory) := by
  have lhs : evalPrimitiveOperand Captured.body_1.locals
      (cmpLocals g o n e t k lane none (some (Spec.signed e)) (some (Spec.signed t)))
      entryMemory (.move ⟨23, []⟩) =
      .ok (Spec.signed e, cmpLocals g o n e t k lane none none (some (Spec.signed t)), entryMemory) := rfl
  have rhs : evalPrimitiveOperand Captured.body_1.locals
      (cmpLocals g o n e t k lane none none (some (Spec.signed t)))
      entryMemory (.move ⟨24, []⟩) =
      .ok (Spec.signed t, cmpLocals g o n e t k lane none none none, entryMemory) := rfl
  rw [evalRvalue, lhs]
  dsimp only
  rw [rhs]
  dsimp only
  rw [comp]

private theorem cmp_step (g o n e t k lane : BitVec 128) (b : Bool)
    (comp : evalBinOp .lt (Spec.signed e) (Spec.signed t) = .ok (.bool b)) :
    evalStep (entryProgForBody Captured.program 1) 0
      (mkState 11 11
        (cmpLocals g o n e t k lane none (some (Spec.signed e)) (some (Spec.signed t))) 1) =
      .step (mkState 11 12 (cmpLocals g o n e t k lane (some (.bool b)) none none) 1) := by
  change attachCallers []
    (match evalRvalue Captured.body_1.locals
        (cmpLocals g o n e t k lane none (some (Spec.signed e)) (some (Spec.signed t)))
        entryMemory .bool (.binaryOp .lt (.move ⟨23, []⟩) (.move ⟨24, []⟩)) with
      | .error reason => .fault reason
      | .ok (v, ls, mem) =>
        match writePlace ls mem 22 .bool v with
        | .error reason => .fault reason
        | .ok (ls', mem') => .step {
            frames := [{ defId := 1, blockIdx := 11, stmtIdx := 12, locals := ls' }]
            callerMem := ⟨[]⟩
            mem := mem' }) = _
  rw [cmp_rvalue g o n e t k lane b comp]
  rfl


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

macro "run_suffix_steps" : tactic => `(tactic|
  repeat first
    | (solve | simp only [Spec.byte, eq_self_iff_true, True.intro])
    | (refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
          evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
          evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
          BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
          Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
          beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
          evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
          jumpToBlock, mkState] <;> rfl) ?_; try dsimp only)
    | (solve | (simp [*, Spec.byte, expectedStatus, nonceFresh_iff_selected, mkState] <;> rfl)))

private noncomputable def suffixState (global owner nonce expiry now kind lane : BitVec 128) : State :=
  mkState (if nonce = lane then 11 else 10) 0
    [.immediate none, .immediate (some (Spec.unsigned global)),
     .immediate (some (Spec.unsigned owner)), .immediate (some (Spec.unsigned nonce)),
     .immediate (some (Spec.signed expiry)), .immediate (some (Spec.signed now)),
     .immediate (some (Spec.byte kind)), .dead, .dead, .dead, .dead, .dead,
     .immediate none, .immediate (some (Spec.unsigned lane)), .dead, .dead,
     .immediate (some .unit), .immediate none, .immediate none, .immediate none,
     .immediate none, .dead, .dead, .dead, .dead, .immediate none] 1

private theorem before_cmp (g o n e t k lane : BitVec 128)
    (te : truncateBits .i64 e = e) (tt : truncateBits .i64 t = t)
    {post : TerminalOut → Prop}
    (rest : execOutcomeState (entryProgForBody Captured.program 1) post (fun _ => False) 50
      (mkState 11 11 (cmpLocals g o n e t k lane none (some (Spec.signed e)) (some (Spec.signed t))) 1)) :
    execOutcomeState (entryProgForBody Captured.program 1) post (fun _ => False) 61
      (mkState 11 0
      [.immediate none, .immediate (some (Spec.unsigned g)),
       .immediate (some (Spec.unsigned o)), .immediate (some (Spec.unsigned n)),
       .immediate (some (Spec.signed e)), .immediate (some (Spec.signed t)),
       .immediate (some (Spec.byte k)), .dead, .dead, .dead, .dead, .dead,
       .immediate none, .immediate (some (Spec.unsigned lane)), .dead, .dead,
       .immediate (some .unit), .immediate none, .immediate none, .immediate none,
       .immediate none, .dead, .dead, .dead, .dead, .immediate none] 1) := by
  dsimp only [mkState, cmpLocals] at rest
  have ce : checkVal (Spec.signed e) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨e, rfl, te⟩
  have ct : checkVal (Spec.signed t) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨t, rfl, tt⟩
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  refine normalized_exec _ (by simp [*, Captured.program, Captured.body_0, Captured.body_1, entryProgForBody,
        evalStep, activeFrameBody, attachCallers, evalStatement, evalTerminator,
        evalRvalue, evalOperandToSlot, evalPrimitiveOperand, evalConstLit,
        BinOp.isShift, writePlace, liveUninitSlot, deallocateLocal,
        Trusted.MirSemantics.getElem?, setElem?, MirTy.beq, IntWidth.beq,
        beq_eq_false_iff_ne, bne, evalCallTerminator, evalCallArgs, evalCallArg,
        evalNonRootReturn, localsHaveIndirect, boolSwitch, isPrimitiveReadableTy,
        jumpToBlock, mkState] <;> rfl) ?_
  try dsimp only
  exact rest


set_option maxHeartbeats 200000 in
private theorem suffix_execution (global owner nonce expiry now kind lane : BitVec 128)
    (te : truncateBits .i64 expiry = expiry)
    (tt : truncateBits .i64 now = now) :
    execOutcomeState (entryProgForBody Captured.program 1)
      (fun out => out = .returned ⟨Spec.byte (if nonce = lane then
        if decodeScalar ⟨.i64, true, expiry⟩ < decodeScalar ⟨.i64, true, now⟩ then 2 else 0
        else 1), ⟨[]⟩⟩) (fun _ => False) 61
      (suffixState global owner nonce expiry now kind lane) := by
  classical
  have ce : checkVal (Spec.signed expiry) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨expiry, rfl, te⟩
  have ct : checkVal (Spec.signed now) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨now, rfl, tt⟩
  unfold suffixState
  by_cases matched : nonce = lane
  · by_cases expired : decodeScalar ⟨.i64, true, expiry⟩ < decodeScalar ⟨.i64, true, now⟩
    · simp only [matched, expired, ite_true, ite_false]
      apply before_cmp global owner lane expiry now kind lane te tt
      have comp : evalBinOp .lt (Spec.signed expiry) (Spec.signed now) = .ok (.bool true) := by
        rw [eval_signed_lt]
        simp only [expired, decide_true]
      refine stepV1_exec_step (cmp_step global owner lane expiry now kind lane true comp) ?_
      run_suffix_steps
    · simp only [matched, expired, ite_true, ite_false]
      apply before_cmp global owner lane expiry now kind lane te tt
      have comp : evalBinOp .lt (Spec.signed expiry) (Spec.signed now) = .ok (.bool false) := by
        rw [eval_signed_lt]
        simp only [expired, decide_false]
      refine stepV1_exec_step (cmp_step global owner lane expiry now kind lane false comp) ?_
      run_suffix_steps
  · simp only [matched, ite_false]
    run_suffix_steps


set_option maxHeartbeats 2000000 in
private theorem root_regular (global owner nonce expiry now kind : BitVec 128)
    (tg : truncateBits .i64 global = global)
    (to : truncateBits .i64 owner = owner)
    (tn : truncateBits .i64 nonce = nonce)
    (te : truncateBits .i64 expiry = expiry)
    (tt : truncateBits .i64 now = now)
    (tk : truncateBits .i8 kind = kind)
    (gm : global ≠ BitVec.ofNat 128 18446744073709551615)
    (om : owner ≠ BitVec.ofNat 128 18446744073709551615) :
    execProg (entryProgForBody Captured.program 1) 128
      { args := Spec.rootArgs global owner nonce expiry now kind }
      (fun out => out = .returned
        ⟨Spec.byte (expectedStatus global owner nonce expiry now kind), ⟨[]⟩⟩) := by
  have cg : checkVal (Spec.unsigned global) (.int .i64 false) = true := (checkVal_int_iff (w := .i64) (s := false)).mpr ⟨global, rfl, tg⟩
  have co : checkVal (Spec.unsigned owner) (.int .i64 false) = true := (checkVal_int_iff (w := .i64) (s := false)).mpr ⟨owner, rfl, to⟩
  have cn : checkVal (Spec.unsigned nonce) (.int .i64 false) = true := (checkVal_int_iff (w := .i64) (s := false)).mpr ⟨nonce, rfl, tn⟩
  have ce : checkVal (Spec.signed expiry) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨expiry, rfl, te⟩
  have ct : checkVal (Spec.signed now) (.int .i64 true) = true := (checkVal_int_iff (w := .i64) (s := true)).mpr ⟨now, rfl, tt⟩
  have ck : checkVal (Spec.byte kind) (.int .i8 false) = true := (checkVal_int_iff (w := .i8) (s := false)).mpr ⟨kind, rfl, tk⟩
  have valid : ValidEntryArgs Captured.body_1
      (Spec.rootArgs global owner nonce expiry now kind) := by
    change checkArgsMatch (Spec.rootArgs global owner nonce expiry now kind)
      [.int .i64 false, .int .i64 false, .int .i64 false,
       .int .i64 true, .int .i64 true, .int .i8 false] = true
    simp [checkArgsMatch, Spec.rootArgs,
      cg, co, cn, ce, ct, ck]
  unfold execProg
  rw [initState_eq_ok (body := Captured.body_1) rfl rfl valid]
  have init : initLocalsLoop Captured.body_1
      (Spec.rootArgs global owner nonce expiry now kind) 0 Captured.body_1.locals =
    [.immediate none, .immediate (some (Spec.unsigned global)),
     .immediate (some (Spec.unsigned owner)), .immediate (some (Spec.unsigned nonce)),
     .immediate (some (Spec.signed expiry)), .immediate (some (Spec.signed now)),
     .immediate (some (Spec.byte kind)), .dead, .dead, .dead, .dead, .dead,
     .immediate none, .dead, .dead, .dead, .dead, .dead, .dead, .dead,
     .immediate none, .dead, .dead, .dead, .dead, .immediate none] := rfl
  rw [init]
  have tmax : truncateBits .i64 (BitVec.ofNat 128 18446744073709551615) =
      BitVec.ofNat 128 18446744073709551615 := rfl
  have t13 : truncateBits .i8 (BitVec.ofNat 128 13) = BitVec.ofNat 128 13 := rfl
  have t19 : truncateBits .i8 (BitVec.ofNat 128 19) = BitVec.ofNat 128 19 := rfl
  have t21 : truncateBits .i8 (BitVec.ofNat 128 21) = BitVec.ofNat 128 21 := rfl
  have gcmp := unsigned_eq .i64 global (BitVec.ofNat 128 18446744073709551615) tg tmax
  have ocmp := unsigned_eq .i64 owner (BitVec.ofNat 128 18446744073709551615) to tmax
  have ngcmp := unsigned_eq .i64 nonce global tn tg
  have nocmp := unsigned_eq .i64 nonce owner tn to
  have k13 := unsigned_eq .i8 kind (BitVec.ofNat 128 13) tk t13
  have k19 := unsigned_eq .i8 kind (BitVec.ofNat 128 19) tk t19
  have k21 := unsigned_eq .i8 kind (BitVec.ofNat 128 21) tk t21
  have rev : (kind == BitVec.ofNat 128 13 ||
      kind == BitVec.ofNat 128 19 || kind == BitVec.ofNat 128 21) = Spec.revocation kind := rfl
  have boolSwitch (b : Bool) (yes no : Nat) :
      evalBoolSwitchBranches b no [(BitVec.ofNat 128 0, yes)] =
        .ok (if b then no else yes) := by cases b <;> rfl
  have status_eq : expectedStatus global owner nonce expiry now kind =
      (if nonce = (if Spec.revocation kind then owner else global) then
        if decodeScalar ⟨.i64, true, expiry⟩ < decodeScalar ⟨.i64, true, now⟩ then 2 else 0
       else 1) := by
    classical
    simp [expectedStatus, nonceFresh_iff_selected, gm, om]
  rw [status_eq]
  run_nonce_steps
  cases rk : Spec.revocation kind
  all_goals run_nonce_steps
  · have suffix := suffix_execution global owner nonce expiry now kind global te tt
    simpa only [suffixState, mkState, rk, Bool.false_eq_true, ite_false] using suffix
  · have suffix := suffix_execution global owner nonce expiry now kind owner te tt
    simpa only [suffixState, mkState, rk, ite_true] using suffix


private theorem root_execution (g o n e t k : BitVec 128)
    (tg : truncateBits .i64 g = g) (to : truncateBits .i64 o = o)
    (tn : truncateBits .i64 n = n) (te : truncateBits .i64 e = e)
    (tt : truncateBits .i64 t = t) (tk : truncateBits .i8 k = k) :
    execProg (entryProgForBody Captured.program 1) 128
      { args := Spec.rootArgs g o n e t k }
      (fun out => out = .returned ⟨Spec.byte (expectedStatus g o n e t k), ⟨[]⟩⟩) := by
  classical
  by_cases gm : g = BitVec.ofNat 128 18446744073709551615
  · exact root_global_max g o n e t k tg to tn te tt tk gm
  · by_cases om : o = BitVec.ofNat 128 18446744073709551615
    · exact root_owner_max g o n e t k tg to tn te tt tk gm om
    · exact root_regular g o n e t k tg to tn te tt tk gm om

private theorem body_0_verified :
    BodyVerified Captured.program 0 Captured.body_0 (fun _ => True) := by
  refine ⟨rfl, rfl, ?_⟩
  intro args valid _
  change checkArgsMatch args [.int .i8 false] = true at valid
  rw [checkArgsMatch_cons_iff] at valid
  let ⟨v, rest, hargs, hv, hrest⟩ := valid
  rw [checkArgsMatch_nil_iff] at hrest
  subst args; subst rest
  let ⟨k, heq, tk⟩ := checkVal_int_iff.mp hv
  subst heq
  exact (totalCall_of_exec (revocation_execution k tk)).1.1

private theorem body_1_verified :
    BodyVerified Captured.program 1 Captured.body_1 (fun _ => True) := by
  refine ⟨rfl, rfl, ?_⟩
  intro args valid _
  change checkArgsMatch args
    [.int .i64 false, .int .i64 false, .int .i64 false,
     .int .i64 true, .int .i64 true, .int .i8 false] = true at valid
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
  rw [checkArgsMatch_cons_iff] at hr4
  let ⟨v5, r5, ha5, hv5, hr5⟩ := hr4
  rw [checkArgsMatch_nil_iff] at hr5
  subst args
  subst r0
  subst r1
  subst r2
  subst r3
  subst r4
  subst r5
  let ⟨g, heq, tg⟩ := checkVal_int_iff.mp hv0
  subst heq
  let ⟨o, heq, to⟩ := checkVal_int_iff.mp hv1
  subst heq
  let ⟨n, heq, tn⟩ := checkVal_int_iff.mp hv2
  subst heq
  let ⟨e, heq, te⟩ := checkVal_int_iff.mp hv3
  subst heq
  let ⟨t, heq, tt⟩ := checkVal_int_iff.mp hv4
  subst heq
  let ⟨k, heq, tk⟩ := checkVal_int_iff.mp hv5
  subst heq
  exact (totalCall_of_exec (root_execution g o n e t k tg to tn te tt tk)).1.1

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
    · intro k tk
      exact totalCall_of_exec (revocation_execution k tk)
    · intro g o n e t k tg to tn te tt tk
      have total := totalCall_of_exec (root_execution g o n e t k tg to tn te tt tk)
      refine ⟨⟨total.1.1, ?_⟩, total.2.1, ?_⟩
      · intro out behavior
        exact ⟨expectedStatus g o n e t k, total.1.2 out behavior,
          expectedStatus_correct g o n e t k⟩
      · let ⟨out, behavior, result⟩ := total.2.2
        exact ⟨out, behavior, expectedStatus g o n e t k, result,
          expectedStatus_correct g o n e t k⟩

end Proof
