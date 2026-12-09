module
prelude
public import Spec
public import Captured
public import Anneal.MirWp.V2StepShield

set_option maxRecDepth 4096
set_option maxHeartbeats 2000000

@[expose] public section

namespace GrantPolicyFullMode

open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

/- A partial actual-MIR result for the full grant mode. This does not prove
the trusted-mode loop or any other public root's contract. -/

noncomputable abbrev program := entryProgForBody Captured.program 1
abbrev slot (v : Val) : LocalSlot := .immediate (some v)
abbrev mode : Val := .scalar ⟨.i8, false, BitVec.ofNat 128 2⟩
noncomputable abbrev stateAt (cm : CallerMemory) (b i : Nat) (locals : List LocalSlot) :=
  stateV2 (frameV2 1 b i locals) cm (entryMemoryWithCaller cm)

noncomputable def localsAt (r p d : Val) (ret a b c : LocalSlot) : List LocalSlot :=
  [ret, slot mode, slot r, slot p, slot d, a, b, c] ++
    (initLocalsLoop Captured.body_1 [mode, r, p, d] 0 Captured.body_1.locals).drop 8

theorem full_mode_steps (cm : CallerMemory) (r p d : Val) :
    RunsToV2 program
      (stateAt cm 0 0 (localsAt r p d (.immediate none) .dead .dead .dead))
      (stateAt cm 32 0 (localsAt r p d (slot (.bool true)) .dead .dead .dead)) := by
  apply RunsToV2.step (s' := stateAt cm 0 1
    (localsAt r p d (.immediate none) (slot .unit) .dead .dead)) rfl
  apply RunsToV2.step (s' := stateAt cm 0 2
    (localsAt r p d (.immediate none) (slot .unit) (.immediate none) .dead)) rfl
  apply RunsToV2.step (s' := stateAt cm 0 3
    (localsAt r p d (.immediate none) (slot .unit) (.immediate none) (.immediate none))) rfl
  apply RunsToV2.step (s' := stateAt cm 0 4
    (localsAt r p d (.immediate none) (slot .unit) (.immediate none) (slot mode))) rfl
  apply RunsToV2.step (s' := stateAt cm 0 5
    (localsAt r p d (.immediate none) (slot .unit) (slot (.bool true)) (.immediate none))) rfl
  apply RunsToV2.step (s' := stateAt cm 1 0
    (localsAt r p d (.immediate none) (slot .unit) (.immediate none) (.immediate none))) rfl
  apply RunsToV2.step (s' := stateAt cm 1 1
    (localsAt r p d (.immediate none) (slot .unit) (.immediate none) .dead)) rfl
  apply RunsToV2.step (s' := stateAt cm 1 2
    (localsAt r p d (slot (.bool true)) (slot .unit) (.immediate none) .dead)) rfl
  apply RunsToV2.step (s' := stateAt cm 1 3
    (localsAt r p d (slot (.bool true)) (slot .unit) .dead .dead)) rfl
  apply RunsToV2.step (s' := stateAt cm 1 4
    (localsAt r p d (slot (.bool true)) .dead .dead .dead)) rfl
  apply RunsToV2.step (s' := stateAt cm 32 0
    (localsAt r p d (slot (.bool true)) .dead .dead .dead)) rfl
  exact .refl _

theorem full_mode_return (cm : CallerMemory) (r p d : Val)
    (hCM : validCallerMemory cm = true) :
    evalStepV2 program
      (stateAt cm 32 0 (localsAt r p d (slot (.bool true)) .dead .dead .dead)) =
      .done (.returned ⟨.bool true, cm⟩) := by
  exact evalStepV2_return_entry_ok hCM (body := Captured.body_1) (retVal := .bool true)
    rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl

/-- Every legal captured invocation in full mode returns true, terminates,
and preserves its arbitrary caller memory. No byte interpretation premise is
needed because this actual branch does not read the reference arguments. -/
theorem full_mode_total {q : Query} {r p d : Val}
    (hValid : ValidEntryArgsV2 Captured.body_1 q)
    (hArgs : q.args = [mode, r, p, d]) :
    Spec.totalCall Captured.program 1 q
      (fun out => out = .returned ⟨.bool true, q.callerMem⟩) := by
  have hInit := BodyCtx.initStateV2_ok_frameV2
    ⟨Captured.program, 1, Captured.body_1⟩
    rfl rfl hValid rfl
  rw [hArgs] at hInit
  change initStateV2 program q = .ok
    (stateAt q.callerMem 0 0
      (localsAt r p d (.immediate none) .dead .dead .dead)) at hInit
  have hRun : RunsV2 program
      (fun out => out = .returned ⟨.bool true, q.callerMem⟩)
      (stateAt q.callerMem 0 0
        (localsAt r p d (.immediate none) .dead .dead .dead)) :=
    runsToV2_runsV2 (full_mode_steps q.callerMem r p d)
    (runsV2_done (full_mode_return q.callerMem r p d hValid.1) rfl)
  let ⟨_, hExec⟩ := execProgV2_of_runsV2 hInit hRun
  let ⟨_, hBeh, hNoDiv, hSat⟩ := spec_and_behaviorV2_of_exec_eq hExec
  exact ⟨hSat _ rfl, hNoDiv, _, hBeh, rfl⟩

end GrantPolicyFullMode
end
