module
prelude
public import Spec
public import Captured
public import Anneal.MirWp.V2StepShield
public import Anneal.MirWp.Scalars
public import Anneal.InitLemmas
public import Init.Data.List.Lemmas
@[expose] public section

/- Checked stepping scaffold for the captured production less_range, body 6.
Capture: native-x86/p0-policy-core-guarded; policy_core.rs SHA-256:
cea451c240183a23ea139f3e31afc8a3234e2557fe79f33204c5f1723d8bb986.
This module proves actual Profile-v2 entry/header/increment/return steps.
It does not prove the guard-to-header path, the byte-comparison branches,
or a universal functional-correctness/termination theorem for less_range.
-/

set_option maxRecDepth 4096
set_option maxHeartbeats 2000000
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
namespace GrantPolicyLexRange
noncomputable abbrev program := entryProgForBody Captured.program 6
abbrev slot (v : Val) : LocalSlot := .immediate (some v)
abbrev blank : LocalSlot := .immediate none
-- Data form of the loop header's relevant locals; surrounding slots remain parameters.
def headerLocals (ret : LocalSlot) (a left right len idx : Val) (s28 s29 s30 s31 s32 : LocalSlot)
    (tail : List LocalSlot) : List LocalSlot :=
  [ret, slot a, slot left, slot right, slot len] ++
  List.replicate 22 .dead ++ [slot idx, s28, s29, s30, s31, s32] ++ tail
abbrev stateAt (b i : Nat) (l : List LocalSlot) (cm : CallerMemory) (m : MemoryState) :=
  stateV2 (frameV2 6 b i l) cm m

theorem header_live30 (ret : LocalSlot) (a left right len idx : Val) (s28 s29 : LocalSlot)
    (tail : List LocalSlot) (cm : CallerMemory) (m : MemoryState) :
    evalStepV2 program (stateAt 14 0 (headerLocals ret a left right len idx s28 s29 .dead .dead .dead tail) cm m) =
    .step (stateAt 14 1 (headerLocals ret a left right len idx s28 s29 blank .dead .dead tail) cm m) := by
  apply evalStepV2_storageLive (body := Captured.body_6) <;> rfl

theorem header_live31 (ret : LocalSlot) (a left right len idx : Val) (s28 s29 : LocalSlot)
    (tail : List LocalSlot) (cm : CallerMemory) (m : MemoryState) :
    evalStepV2 program (stateAt 14 1 (headerLocals ret a left right len idx s28 s29 blank .dead .dead tail) cm m) =
    .step (stateAt 14 2 (headerLocals ret a left right len idx s28 s29 blank blank .dead tail) cm m) := by
  apply evalStepV2_storageLive (body := Captured.body_6) <;> rfl

theorem header_copy_idx (ret : LocalSlot) (a left right len idx : Val) (s28 s29 : LocalSlot)
    (tail : List LocalSlot) (cm : CallerMemory) (m : MemoryState)
    (hIdx : checkValV2 idx (.int .isize false) = true) :
    evalStepV2 program (stateAt 14 2 (headerLocals ret a left right len idx s28 s29 blank blank .dead tail) cm m) =
    .step (stateAt 14 3 (headerLocals ret a left right len idx s28 s29 blank (slot idx) .dead tail) cm m) := by
  apply evalStepV2_assign_local (body := Captured.body_6) (lid := 31)
    (rv := .use (.copy ⟨27, []⟩)) (ty := .int .isize false) (v := idx)
  · rfl
  · rfl
  · rfl
  · rfl
  · exact evalRvalueV2_use_copy_ok rfl rfl rfl
  · apply writePlaceDestV2_immediate_ok hIdx <;> rfl

theorem header_live32 (ret : LocalSlot) (a left right len idx : Val) (s28 s29 : LocalSlot)
    (tail : List LocalSlot) (cm : CallerMemory) (m : MemoryState) :
    evalStepV2 program (stateAt 14 3 (headerLocals ret a left right len idx s28 s29 blank (slot idx) .dead tail) cm m) =
    .step (stateAt 14 4 (headerLocals ret a left right len idx s28 s29 blank (slot idx) blank tail) cm m) := by
  apply evalStepV2_storageLive (body := Captured.body_6) <;> rfl

theorem header_copy_len (ret : LocalSlot) (a left right len idx : Val) (s28 s29 : LocalSlot)
    (tail : List LocalSlot) (cm : CallerMemory) (m : MemoryState)
    (hLen : checkValV2 len (.int .isize false) = true) :
    evalStepV2 program (stateAt 14 4 (headerLocals ret a left right len idx s28 s29 blank (slot idx) blank tail) cm m) =
    .step (stateAt 14 5 (headerLocals ret a left right len idx s28 s29 blank (slot idx) (slot len) tail) cm m) := by
  apply evalStepV2_assign_local (body := Captured.body_6) (lid := 32)
    (rv := .use (.copy ⟨4, []⟩)) (ty := .int .isize false) (v := len)
  · rfl
  · rfl
  · rfl
  · rfl
  · exact evalRvalueV2_use_copy_ok rfl rfl rfl
  · apply writePlaceDestV2_immediate_ok hLen <;> rfl

theorem header_cmp (ret : LocalSlot) (a left right len idx : Val) (s28 s29 : LocalSlot)
    (tail : List LocalSlot) (cm : CallerMemory) (m : MemoryState) (b : Bool)
    (hCmp : evalBinOp .lt idx len = .ok (.bool b)) :
    evalStepV2 program (stateAt 14 5 (headerLocals ret a left right len idx s28 s29 blank (slot idx) (slot len) tail) cm m) =
    .step (stateAt 14 6 (headerLocals ret a left right len idx s28 s29 (slot (.bool b)) blank blank tail) cm m) := by
  apply evalStepV2_assign_local (body := Captured.body_6) (lid := 30)
    (rv := .binaryOp .lt (.move ⟨31, []⟩) (.move ⟨32, []⟩)) (ty := .bool) (v := .bool b)
    (l1 := headerLocals ret a left right len idx s28 s29 blank blank blank tail) (m1 := m)
  · rfl
  · rfl
  · rfl
  · rfl
  · have hOp1 : evalPrimitiveOperandV2 Captured.body_6.locals
        (headerLocals ret a left right len idx s28 s29 blank (slot idx) (slot len) tail) m (.move ⟨31, []⟩) =
        .ok (idx, headerLocals ret a left right len idx s28 s29 blank blank (slot len) tail, m) := rfl
    have hOp2 : evalPrimitiveOperandV2 Captured.body_6.locals
        (headerLocals ret a left right len idx s28 s29 blank blank (slot len) tail) m (.move ⟨32, []⟩) =
        .ok (len, headerLocals ret a left right len idx s28 s29 blank blank blank tail, m) := rfl
    dsimp only [evalRvalueV2]
    rw [hOp1]
    dsimp only
    rw [hOp2]
    dsimp only
    rw [hCmp]
  · apply writePlaceDestV2_immediate_ok (by cases b <;> rfl) <;> rfl

theorem header_switch (ret : LocalSlot) (a left right len idx : Val) (s28 s29 : LocalSlot)
    (tail : List LocalSlot) (cm : CallerMemory) (m : MemoryState) (b : Bool) :
    evalStepV2 program (stateAt 14 6 (headerLocals ret a left right len idx s28 s29 (slot (.bool b)) blank blank tail) cm m) =
    .step (stateAt (if b then 15 else 22) 0 (headerLocals ret a left right len idx s28 s29 blank blank blank tail) cm m) := by
  cases b <;> rfl

/-- Actual captured loop header: seven transitions, preserving memory. The only
    scalar fact needed here is the comparison equation, supplied below for usize. -/
theorem header_runs (ret : LocalSlot) (a left right len idx : Val) (s28 s29 : LocalSlot)
    (tail : List LocalSlot) (cm : CallerMemory) (m : MemoryState) (b : Bool)
    (hIdx : checkValV2 idx (.int .isize false) = true)
    (hLen : checkValV2 len (.int .isize false) = true)
    (hCmp : evalBinOp .lt idx len = .ok (.bool b)) :
    RunsToV2 program
      (stateAt 14 0 (headerLocals ret a left right len idx s28 s29 .dead .dead .dead tail) cm m)
      (stateAt (if b then 15 else 22) 0 (headerLocals ret a left right len idx s28 s29 blank blank blank tail) cm m) := by
  exact .step (header_live30 ..) (.step (header_live31 ..)
    (.step (header_copy_idx ret a left right len idx s28 s29 tail cm m hIdx)
      (.step (header_live32 ..)
        (.step (header_copy_len ret a left right len idx s28 s29 tail cm m hLen)
          (.step (header_cmp ret a left right len idx s28 s29 tail cm m b hCmp)
            (.step (header_switch ..) (.refl _)))))))

/-- The real return block returns a Boolean and the original arbitrary valid
    caller memory; the local list is otherwise unrestricted. -/
theorem return_bool (cm : CallerMemory) (hCM : validCallerMemory cm = true)
    (l : List LocalSlot) (b : Bool)
    (hRet : Trusted.MirSemantics.getElem? l 0 = some (slot (.bool b))) :
    evalStepV2 program (stateAt 23 0 l cm (entryMemoryWithCaller cm)) =
      .done (.returned ⟨.bool b, cm⟩) := by
  apply evalStepV2_return_entry_ok (body := Captured.body_6)
    (retTy := .bool) hCM
  · rfl
  · rfl
  · rfl
  · rfl
  · rfl
  · rfl
  · rfl
  · exact hRet
  · cases b <;> rfl
  · cases b <;> rfl
  · cases b <;> rfl

/-- An actual run to the captured return block suffices to establish the exact
    total-call contract, including absence of divergence and memory preservation. -/
theorem totalCall_of_return_run (q : Query) (s₀ : State)
    (hInit : initStateV2 program q = .ok s₀)
    (hCM : validCallerMemory q.callerMem = true)
    (l : List LocalSlot) (b : Bool)
    (hRet : Trusted.MirSemantics.getElem? l 0 = some (slot (.bool b)))
    (hRun : RunsToV2 program s₀
      (stateAt 23 0 l q.callerMem (entryMemoryWithCaller q.callerMem)))
    (condition : Prop) (hBool : b = true ↔ condition) :
    Spec.totalCall Captured.program 6 q (Spec.boolPost q.callerMem condition) := by
  have run : RunsV2 program (fun o => o = .returned ⟨.bool b, q.callerMem⟩) s₀ :=
    runsToV2_runsV2 hRun (runsV2_done (return_bool q.callerMem hCM l b hRet) rfl)
  obtain ⟨_, hExec⟩ := execProgV2_of_runsV2 hInit run
  obtain ⟨_, hBeh, hNoDiv, hSat⟩ := spec_and_behaviorV2_of_exec_eq hExec
  have post : Spec.boolPost q.callerMem condition (.returned ⟨.bool b, q.callerMem⟩) :=
    ⟨b, rfl, hBool⟩
  exact ⟨hSat _ post, hNoDiv, _, hBeh, post⟩

/-- Width-normalized comparison of arbitrary well-bounded usize bit patterns. -/
theorem usize_lt (idx len : BitVec 128)
    (hIdx : idx.toNat < intWidthModulus .isize)
    (hLen : len.toNat < intWidthModulus .isize) :
    evalBinOp .lt (.scalar ⟨.isize, false, idx⟩) (.scalar ⟨.isize, false, len⟩) =
      .ok (.bool (decide (idx.toNat < len.toNat))) := by
  rw [(evalBinOp_cmp_eq .isize false idx len).2.2.1,
    decodeScalar_unsigned_of_lt hIdx, decodeScalar_unsigned_of_lt hLen]
  simp only [Anneal.InitLemmas.int_ofNat_lt_iff]

/-- The actual increment instruction in bb21; it changes only local 27.
    This statement does not assume anything about unused byte scratch locals. -/
theorem increment_idx (ret : LocalSlot) (a left right len idx next : Val)
    (s28 s29 s30 s31 s32 : LocalSlot) (tail : List LocalSlot)
    (cm : CallerMemory) (m : MemoryState)
    (hAdd : evalBinOp .add idx (.scalar ⟨.isize, false, BitVec.ofNat 128 1⟩) = .ok next)
    (hNext : checkValV2 next (.int .isize false) = true) :
    evalStepV2 program (stateAt 21 7
      (headerLocals ret a left right len idx s28 s29 s30 s31 s32 tail) cm m) =
    .step (stateAt 21 8
      (headerLocals ret a left right len next s28 s29 s30 s31 s32 tail) cm m) := by
  apply evalStepV2_assign_local (body := Captured.body_6) (lid := 27)
    (rv := .binaryOp .add (.copy ⟨27, []⟩)
      (.constant ⟨.int .isize false, .scalar (BitVec.ofNat 128 1)⟩))
    (ty := .int .isize false) (v := next)
    (l1 := headerLocals ret a left right len idx s28 s29 s30 s31 s32 tail) (m1 := m)
  · rfl
  · rfl
  · rfl
  · rfl
  · have hOp1 : evalPrimitiveOperandV2 Captured.body_6.locals
        (headerLocals ret a left right len idx s28 s29 s30 s31 s32 tail) m (.copy ⟨27, []⟩) =
        .ok (idx, headerLocals ret a left right len idx s28 s29 s30 s31 s32 tail, m) := rfl
    have hOp2 : evalPrimitiveOperandV2 Captured.body_6.locals
        (headerLocals ret a left right len idx s28 s29 s30 s31 s32 tail) m
        (.constant ⟨.int .isize false, .scalar (BitVec.ofNat 128 1)⟩) =
        .ok (.scalar ⟨.isize, false, BitVec.ofNat 128 1⟩,
          headerLocals ret a left right len idx s28 s29 s30 s31 s32 tail, m) := rfl
    dsimp only [evalRvalueV2]
    rw [hOp1]
    dsimp only
    rw [hOp2]
    dsimp only
    rw [hAdd]
  · apply writePlaceDestV2_immediate_ok hNext <;> rfl

/-- Actual entry initialization for all valid typed arguments of body 6. -/
theorem entry_state (q : Query) (hValid : ValidEntryArgsV2 Captured.body_6 q) :
    initStateV2 program q = .ok (stateAt 0 0
      (initLocalsLoop Captured.body_6 q.args 0 Captured.body_6.locals)
      q.callerMem (entryMemoryWithCaller q.callerMem)) := by
  exact BodyCtx.initStateV2_ok_frameV2
    ⟨Captured.program, 6, Captured.body_6⟩ rfl rfl hValid rfl

end GrantPolicyLexRange

end
