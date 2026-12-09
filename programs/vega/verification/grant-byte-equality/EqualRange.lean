module
prelude
public import Spec
public import Captured
public import Anneal.MirWp.V2StepShield
public import Init.Data.List.Lemmas

set_option maxRecDepth 4096
set_option maxHeartbeats 1000000

@[expose] public section

namespace GrantByteEquality.EqualRange

open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

/- This module binds to the captured private Rust equal_range, source hash
cea451c240183a23ea139f3e31afc8a3234e2557fe79f33204c5f1723d8bb986.
Rebased for the actual private-root capture. EqualRangeTotal closes all valid
typed invocations using these checked transitions and the byte-memory bridge. -/

abbrev body := Captured.body_0
noncomputable abbrev program := entryProgForBody Captured.program 0

noncomputable def stateAt (cm : CallerMemory) (m : MemoryState)
    (b i : Nat) (locals : List LocalSlot) : State :=
  stateV2 (frameV2 0 b i locals) cm m

noncomputable def block (b : Nat) : BasicBlock :=
  (Trusted.MirSemantics.getElem? body.basicBlocks b).getD
    { statements := [], terminator := .unreachable }

theorem captured_body :
    Trusted.MirSemantics.getElem? program.bodies 0 = some body := rfl

theorem captured_identity : body.identity = "rust-path-v1::equal_range" := rfl

theorem captured_signature :
    body.argumentCount = 5 ∧ body.locals.head? = some .bool ∧
    (body.locals.drop 1).take 5 =
      [Spec.bytesTy, .int .isize false, Spec.bytesTy,
        .int .isize false, .int .isize false] := ⟨rfl, rfl, rfl⟩

theorem captured_admitted : BodyStaticAdmittedV2 program body = true := rfl

/-- Exact actual-body entry for every valid typed invocation. -/
theorem init_state {q : Query} (hValid : ValidEntryArgsV2 body q) :
    initStateV2 program q = .ok
      (stateAt q.callerMem (entryMemoryWithCaller q.callerMem) 0 0
        (initLocalsLoop body q.args 0 body.locals)) :=
  BodyCtx.initStateV2_ok_frameV2 ⟨Captured.program, 0, body⟩ rfl
    captured_admitted hValid rfl

def rangeFits (bytes : Spec.Bytes) (start len : Nat) : Prop :=
  start ≤ bytes.length ∧ len ≤ bytes.length - start

def condition (a : Spec.Bytes) (startA : Nat) (b : Spec.Bytes)
    (startB len : Nat) : Prop :=
  rangeFits a startA len ∧ rangeFits b startB len ∧
    (a.drop startA).take len = (b.drop startB).take len

/-- The subtraction guards imply the exact strict bound used by both captured
bounds-check assertions. No machine arithmetic is unfolded here. -/
theorem range_index_safe {bytes : Spec.Bytes} {start len i : Nat}
    (h : rangeFits bytes start len) (hi : i < len) :
    start + i < bytes.length := by
  have hle : start + len ≤ bytes.length := by
    have hadd := Nat.add_le_add_left h.2 start
    rw [Nat.add_sub_of_le h.1] at hadd
    exact hadd
  exact Nat.lt_of_lt_of_le (Nat.add_lt_add_left hi start) hle

theorem range_index_noWrap {bytes : Spec.Bytes} {start len i bound : Nat}
    (h : rangeFits bytes start len) (hi : i < len)
    (hsize : bytes.length < bound) : start + i < bound :=
  Nat.lt_trans (range_index_safe h hi) hsize

private theorem step_switch {cm : CallerMemory} {m : MemoryState}
    {l l' : List LocalSlot} {b i lid zeroTarget trueTarget : Nat} {value : Bool}
    (hBB : Trusted.MirSemantics.getElem? body.basicBlocks b = some (block b))
    (hStmt : Trusted.MirSemantics.getElem? (block b).statements i = none)
    (hEnd : Nat.beq i (block b).statements.length = true)
    (hTerm : (block b).terminator = .switchInt (.move ⟨lid, []⟩)
      ⟨[(BitVec.ofNat 128 0, zeroTarget)], trueTarget⟩)
    (hOp : evalPrimitiveOperandV2 body.locals l m (.move ⟨lid, []⟩) =
      .ok (.bool value, l', m)) :
    evalStepV2 program (stateAt cm m b i l) =
      .step (stateAt cm m (if value then trueTarget else zeroTarget) 0 l') := by
  unfold stateAt
  rw [evalStepV2_term captured_body hBB hStmt hEnd
    (by rw [hTerm]; rfl)]
  unfold evalTerminatorV2
  rw [hTerm]
  dsimp only [frameV2]
  rw [hOp]
  cases value <;> rfl

/-- The actual loop header branches on `_31 = (_28 < _5)`. The hypothesis
is only evaluation of its moved discriminator; the target PCs are checked
against the capture rather than supplied by a caller. -/
theorem step_loop_test {cm : CallerMemory} {m : MemoryState}
    {l l' : List LocalSlot} {value : Bool}
    (hOp : evalPrimitiveOperandV2 body.locals l m (.move ⟨31, []⟩) =
      .ok (.bool value, l', m)) :
    evalStepV2 program (stateAt cm m 14 6 l) =
      .step (stateAt cm m (if value then 15 else 20) 0 l') :=
  step_switch rfl rfl rfl rfl hOp

/-- The byte inequality branches to early false or to the increment block. -/
theorem step_byte_test {cm : CallerMemory} {m : MemoryState}
    {l l' : List LocalSlot} {mismatch : Bool}
    (hOp : evalPrimitiveOperandV2 body.locals l m (.move ⟨35, []⟩) =
      .ok (.bool mismatch, l', m)) :
    evalStepV2 program (stateAt cm m 17 2 l) =
      .step (stateAt cm m (if mismatch then 18 else 19) 0 l') :=
  step_switch rfl rfl rfl rfl hOp

private theorem step_assert {cm : CallerMemory} {m : MemoryState}
    {l l' : List LocalSlot} {b i lid target : Nat}
    (hBB : Trusted.MirSemantics.getElem? body.basicBlocks b = some (block b))
    (hStmt : Trusted.MirSemantics.getElem? (block b).statements i = none)
    (hEnd : Nat.beq i (block b).statements.length = true)
    (hTerm : (block b).terminator = .assert (.move ⟨lid, []⟩) true
      .boundsCheck target .continue_)
    (hOp : evalPrimitiveOperandV2 body.locals l m (.move ⟨lid, []⟩) =
      .ok (.bool true, l', m)) :
    evalStepV2 program (stateAt cm m b i l) = .step (stateAt cm m target 0 l') := by
  unfold stateAt
  rw [evalStepV2_term captured_body hBB hStmt hEnd
    (by rw [hTerm]; rfl)]
  unfold evalTerminatorV2
  rw [hTerm]
  dsimp only [frameV2]
  rw [hOp]
  rfl

theorem step_left_bounds {cm : CallerMemory} {m : MemoryState}
    {l l' : List LocalSlot}
    (hOp : evalPrimitiveOperandV2 body.locals l m (.move ⟨41, []⟩) =
      .ok (.bool true, l', m)) :
    evalStepV2 program (stateAt cm m 15 15 l) = .step (stateAt cm m 16 0 l') :=
  step_assert rfl rfl rfl rfl hOp

theorem step_right_bounds {cm : CallerMemory} {m : MemoryState}
    {l l' : List LocalSlot}
    (hOp : evalPrimitiveOperandV2 body.locals l m (.move ⟨47, []⟩) =
      .ok (.bool true, l', m)) :
    evalStepV2 program (stateAt cm m 16 12 l) = .step (stateAt cm m 17 0 l') :=
  step_assert rfl rfl rfl rfl hOp

theorem step_increment_goto (cm : CallerMemory) (m : MemoryState)
    (l : List LocalSlot) :
    evalStepV2 program (stateAt cm m 19 10 l) = .step (stateAt cm m 14 0 l) :=
  evalStepV2_goto captured_body rfl rfl rfl rfl

theorem step_guard_failure_goto (cm : CallerMemory) (m : MemoryState)
    (l : List LocalSlot) :
    evalStepV2 program (stateAt cm m 12 6 l) = .step (stateAt cm m 21 0 l) :=
  evalStepV2_goto captured_body rfl rfl rfl rfl

theorem step_mismatch_goto (cm : CallerMemory) (m : MemoryState)
    (l : List LocalSlot) :
    evalStepV2 program (stateAt cm m 18 10 l) = .step (stateAt cm m 21 0 l) :=
  evalStepV2_goto captured_body rfl rfl rfl rfl

theorem step_success_goto (cm : CallerMemory) (m : MemoryState)
    (l : List LocalSlot) :
    evalStepV2 program (stateAt cm m 20 9 l) = .step (stateAt cm m 21 0 l) :=
  evalStepV2_goto captured_body rfl rfl rfl rfl

/-- Actual final captured return preserves arbitrary valid caller memory. -/
theorem step_return {cm : CallerMemory} {l : List LocalSlot} {value : Bool}
    (hCM : validCallerMemory cm = true)
    (hRet : Trusted.MirSemantics.getElem? l 0 =
      some (.immediate (some (.bool value)))) :
    evalStepV2 program (stateAt cm (entryMemoryWithCaller cm) 21 0 l) =
      .done (.returned ⟨.bool value, cm⟩) :=
  evalStepV2_return_entry_ok hCM captured_body rfl rfl rfl rfl rfl rfl
    hRet rfl rfl rfl

/-- An initialized immediate Boolean operand is moved without touching memory. -/
theorem move_bool {localsTy : List MirTy} {l l' : List LocalSlot}
    {m : MemoryState} {lid : Nat} {value : Bool}
    (hTy : Trusted.MirSemantics.getElem? localsTy lid = some .bool)
    (hSlot : Trusted.MirSemantics.getElem? l lid =
      some (.immediate (some (.bool value))))
    (hSet : setElem? l lid (.immediate none) = some l') :
    evalPrimitiveOperandV2 localsTy l m (.move ⟨lid, []⟩) =
      .ok (.bool value, l', m) := by
  unfold evalPrimitiveOperandV2 evalOperandToSlotV2
  dsimp only
  rw [readPlaceV2_move_local hTy hSlot rfl hSet]
  rfl

theorem step_loop_test_slots {cm : CallerMemory} {m : MemoryState}
    {l l' : List LocalSlot} {value : Bool}
    (hSlot : Trusted.MirSemantics.getElem? l 31 =
      some (.immediate (some (.bool value))))
    (hSet : setElem? l 31 (.immediate none) = some l') :
    evalStepV2 program (stateAt cm m 14 6 l) =
      .step (stateAt cm m (if value then 15 else 20) 0 l') :=
  step_loop_test (move_bool rfl hSlot hSet)

/-- Actual counter increment at bb19 statement 7, below the usize limit. -/
theorem step_counter_add {cm : CallerMemory} {m : MemoryState}
    {l l' : List LocalSlot} {bits : BitVec 128}
    (hBound : bits.toNat + 1 < intWidthModulus .isize)
    (hSlot : Trusted.MirSemantics.getElem? l 28 =
      some (.immediate (some (.scalar ⟨.isize, false, bits⟩))))
    (hSet : setElem? l 28
      (.immediate (some (.scalar ⟨.isize, false,
        BitVec.ofNat 128 (bits.toNat + 1)⟩))) = some l') :
    evalStepV2 program (stateAt cm m 19 7 l) =
      .step (stateAt cm m 19 8 l') := by
  have hRead := readPlaceV2_copy_local (mem := m)
    (show Trusted.MirSemantics.getElem? body.locals 28 =
      some (.int .isize false) from rfl) hSlot rfl
  have hOp : evalPrimitiveOperandV2 body.locals l m (.copy ⟨28, []⟩) =
      .ok (.scalar ⟨.isize, false, bits⟩, l, m) := by
    unfold evalPrimitiveOperandV2 evalOperandToSlotV2
    dsimp only
    rw [hRead]
    rfl
  have hAdd : evalBinOp .add (.scalar ⟨.isize, false, bits⟩)
      (.scalar ⟨.isize, false, BitVec.ofNat 128 1⟩) =
      .ok (.scalar ⟨.isize, false, BitVec.ofNat 128 (bits.toNat + 1)⟩) := by
    have hb := Nat.lt_trans (Nat.lt_succ_self bits.toNat) hBound
    have ha := evalBinOp_add_unsigned_eq .isize hb
      (by decide : (BitVec.ofNat 128 1).toNat < intWidthModulus .isize)
    rw [show (BitVec.ofNat 128 1).toNat = 1 from rfl] at ha
    have hMod : Nat.mod (bits.toNat + 1) (intWidthModulus .isize) =
        bits.toNat + 1 := Nat.mod_eq_of_lt hBound
    rw [hMod] at ha
    exact ha
  have hCheck : checkValV2
      (.scalar ⟨.isize, false, BitVec.ofNat 128 (bits.toNat + 1)⟩)
      (.int .isize false) = true :=
    checkValV2_int_iff.mpr ⟨_, rfl, truncateBits_ofNat_of_lt .isize hBound⟩
  have hRv : evalRvalueV2 body.locals l m (.int .isize false)
      (.binaryOp .add (.copy ⟨28, []⟩)
        (.constant ⟨.int .isize false, .scalar (BitVec.ofNat 128 1)⟩)) =
      .ok (.scalar ⟨.isize, false, BitVec.ofNat 128 (bits.toNat + 1)⟩, l, m) := by
    unfold evalRvalueV2
    dsimp only
    rw [hOp]
    dsimp only
    have hConst : evalPrimitiveOperandV2 body.locals l m
        (.constant ⟨.int .isize false, .scalar (BitVec.ofNat 128 1)⟩) =
        .ok (.scalar ⟨.isize, false, BitVec.ofNat 128 1⟩, l, m) := rfl
    rw [hConst]
    dsimp only
    rw [hAdd]
  exact evalStepV2_assign_local captured_body rfl rfl rfl hRv
    (writePlaceDestV2_immediate_ok hCheck hSlot hSet)

/-- Finite exact runs of this actual captured body establish all three
parts of the specification's totalCall, including non-divergence. This is
only a packaging lemma; it does not assume or assert a byte-loop refinement. -/
theorem totalCall_of_run {q : Query} {s : State} {out : TerminalOut}
    {post : TerminalOut → Prop}
    (hInit : initStateV2 program q = .ok s)
    (hRun : RunsV2 program (fun o => o = out) s) (hPost : post out) :
    Spec.totalCall Captured.program 0 q post := by
  let ⟨_, hExec⟩ := execProgV2_of_runsV2 hInit hRun
  let ⟨_, hBeh, hNoDiv, hSat⟩ := spec_and_behaviorV2_of_exec_eq hExec
  exact ⟨hSat post hPost, hNoDiv, out, hBeh, hPost⟩

end GrantByteEquality.EqualRange
end
