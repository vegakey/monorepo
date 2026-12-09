module
prelude
public import Spec
public import Captured
public import Anneal.MirWp.V2StepShield
public import Anneal.CallSummaryV2
public import Init.Omega
public import Init.Data.List.TakeDrop

set_option maxRecDepth 4096
set_option maxHeartbeats 2000000

@[expose] public section
namespace GrantPolicy.RecipientAllowed
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

/-- This file is bounded progress on the frozen six-root contract, not a
complete proof of its recipient clause or a new selected-unit target. -/
abbrev body := Captured.body_3
noncomputable abbrev program := entryProgForBody Captured.program 3

/-- Re-selecting the entry changes initialization, not the step relation.
This uses the unchanged original six-root Program, rather than the separate
private-root capture. -/
theorem step_entry_selection (s : State) :
    evalStepV2 program s = evalStepV2 (entryProgForBody Captured.program 7) s := by
  rfl

theorem captured_identity : body.identity = "rust-path-v1::recipient_allowed" := rfl

theorem captured_signature : body.argumentCount = 3 ∧
    body.locals.head? = some .bool ∧
    (body.locals.drop 1).take 3 = [Spec.u8Ty, Spec.bytesTy, Spec.keyTy] :=
  ⟨rfl, rfl, rfl⟩

theorem captured_admitted : BodyStaticAdmittedV2 program body = true := rfl

theorem captured_callee : Trusted.MirSemantics.getElem? program.bodies 7 =
    some Captured.body_7 := rfl

theorem captured_call :
    (Trusted.MirSemantics.getElem? body.basicBlocks 16).map (·.terminator) =
      some (.call 7 [.move ⟨33,[]⟩, .move ⟨34,[]⟩, .move ⟨36,[]⟩,
        .constant ⟨.int .isize false, .scalar (BitVec.ofNat 128 0)⟩,
        .constant ⟨.int .isize false, .scalar (BitVec.ofNat 128 32)⟩]
        ⟨32,[]⟩ (some 17) .continue_) := rfl

abbrev es (v : Val) : LocalSlot := .immediate (some v)
abbrev eu : LocalSlot := .immediate none
abbrev ed : LocalSlot := .dead
abbrev zero : Val := .scalar ⟨.i8, false, BitVec.ofNat 128 0⟩

noncomputable def stateAt (cm : CallerMemory) (b i : Nat)
    (ls : List LocalSlot) : State :=
  stateV2 (frameV2 3 b i ls) cm (entryMemoryWithCaller cm)

private theorem zero_of_typed_nat {v : Val}
    (ht : checkValV2 v Spec.u8Ty = true) (hn : Spec.scalarNat v 0) :
    v = zero := by
  obtain ⟨bits, hv, _⟩ := checkValV2_int_iff.mp ht
  subst v
  obtain ⟨sv, hs, hn⟩ := hn
  have hs' : (⟨.i8, false, bits⟩ : ScalarVal) = sv := Val.scalar.inj hs
  cases hs'
  have hb : BitVec.ofNat 128 bits.toNat = bits :=
    bitVec_eq_of_toNat_eq (toNat_bvOfNat_128 bits.toFin.isLt)
  rw [hn] at hb
  exact congrArg (fun b => Val.scalar ⟨.i8, false, b⟩) hb.symm


private def zeroSlots (rv pv : Val) : Nat → List LocalSlot
  | 0 => [eu, es zero, es rv, es pv, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 1 => [eu, es zero, es rv, es pv, es .unit, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 2 => [eu, es zero, es rv, es pv, es .unit, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 3 => [eu, es zero, es rv, es pv, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 4 => [eu, es zero, es rv, es pv, es .unit, eu, es zero, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 5 => [eu, es zero, es rv, es pv, es .unit, es (.bool true), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 6 => [eu, es zero, es rv, es pv, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 7 => [eu, es zero, es rv, es pv, es .unit, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 8 => [es (.bool true), es zero, es rv, es pv, es .unit, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 9 => [es (.bool true), es zero, es rv, es pv, es .unit, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 10 => [es (.bool true), es zero, es rv, es pv, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | 11 => [es (.bool true), es zero, es rv, es pv, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, eu]
  | _ => []

/-- The real kind=0 path executes without reading either reference. Every
caller allocation, alias and offset admitted at entry is retained unchanged. -/
theorem kind_zero_run (cm : CallerMemory) (rv pv : Val)
    (hCM : validCallerMemory cm = true) :
    RunsV2 program (fun o => o = .returned ⟨.bool true, cm⟩)
      (stateAt cm 0 0 (initLocalsLoop body [zero, rv, pv] 0 body.locals)) := by
  change RunsV2 program (fun o => o = .returned ⟨.bool true, cm⟩)
    (stateAt cm 0 0 (zeroSlots rv pv 0))
  have h0 : evalStepV2 program (stateAt cm 0 0 (zeroSlots rv pv 0)) =
      .step (stateAt cm 0 1 (zeroSlots rv pv 1)) := by
    unfold stateAt
    exact evalStepV2_storageLive rfl rfl rfl rfl rfl rfl rfl
  have h1 : evalStepV2 program (stateAt cm 0 1 (zeroSlots rv pv 1)) =
      .step (stateAt cm 0 2 (zeroSlots rv pv 2)) := by
    unfold stateAt
    exact evalStepV2_storageLive rfl rfl rfl rfl rfl rfl rfl
  have h2 : evalStepV2 program (stateAt cm 0 2 (zeroSlots rv pv 2)) =
      .step (stateAt cm 0 3 (zeroSlots rv pv 3)) := by
    unfold stateAt
    exact evalStepV2_storageLive rfl rfl rfl rfl rfl rfl rfl
  have h3 : evalStepV2 program (stateAt cm 0 3 (zeroSlots rv pv 3)) =
      .step (stateAt cm 0 4 (zeroSlots rv pv 4)) := by
    unfold stateAt
    exact evalStepV2_assign_local rfl rfl rfl rfl rfl
      (writePlaceDestV2_immediate_ok (by decide) rfl rfl)
  have h4 : evalStepV2 program (stateAt cm 0 4 (zeroSlots rv pv 4)) =
      .step (stateAt cm 0 5 (zeroSlots rv pv 5)) := by
    unfold stateAt
    exact evalStepV2_assign_local rfl rfl rfl rfl rfl
      (writePlaceDestV2_immediate_ok (by decide) rfl rfl)
  have h5 : evalStepV2 program (stateAt cm 0 5 (zeroSlots rv pv 5)) =
      .step (stateAt cm 1 0 (zeroSlots rv pv 6)) := by
    unfold stateAt
    rw [evalStepV2_term (body := body) rfl rfl rfl rfl rfl]
    rfl
  have h6 : evalStepV2 program (stateAt cm 1 0 (zeroSlots rv pv 6)) =
      .step (stateAt cm 1 1 (zeroSlots rv pv 7)) := by
    unfold stateAt
    exact evalStepV2_storageDead rfl rfl rfl rfl rfl rfl rfl
  have h7 : evalStepV2 program (stateAt cm 1 1 (zeroSlots rv pv 7)) =
      .step (stateAt cm 1 2 (zeroSlots rv pv 8)) := by
    unfold stateAt
    exact evalStepV2_assign_local rfl rfl rfl rfl rfl
      (writePlaceDestV2_immediate_ok (by decide) rfl rfl)
  have h8 : evalStepV2 program (stateAt cm 1 2 (zeroSlots rv pv 8)) =
      .step (stateAt cm 1 3 (zeroSlots rv pv 9)) := by
    unfold stateAt
    exact evalStepV2_storageDead rfl rfl rfl rfl rfl rfl rfl
  have h9 : evalStepV2 program (stateAt cm 1 3 (zeroSlots rv pv 9)) =
      .step (stateAt cm 1 4 (zeroSlots rv pv 10)) := by
    unfold stateAt
    exact evalStepV2_storageDead rfl rfl rfl rfl rfl rfl rfl
  have h10 : evalStepV2 program (stateAt cm 1 4 (zeroSlots rv pv 10)) =
      .step (stateAt cm 21 0 (zeroSlots rv pv 11)) := by
    unfold stateAt
    exact evalStepV2_goto rfl rfl rfl rfl rfl
  have hRet : evalStepV2 program (stateAt cm 21 0 (zeroSlots rv pv 11)) =
      .done (.returned ⟨.bool true, cm⟩) := by
    unfold stateAt
    exact evalStepV2_return_entry_ok hCM rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl
  exact runsV2_step h0 <| runsV2_step h1 <| runsV2_step h2 <| runsV2_step h3 <| runsV2_step h4 <| runsV2_step h5 <| runsV2_step h6 <| runsV2_step h7 <| runsV2_step h8 <| runsV2_step h9 <| runsV2_step h10 <| runsV2_done hRet rfl

abbrev usize (n : Nat) : Val := .scalar ⟨.isize, false, BitVec.ofNat 128 n⟩

/-- The live operands and destination at the actual bb16 call site. This
local transfer lemma does not assert reachability from recipient entry. -/
def callSlots (av sav bv : Val) (moved : Bool) (ret : Option Bool := none) : List LocalSlot :=
  [ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed,
   ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed,
   .immediate (ret.map Val.bool), if moved then eu else es av, if moved then eu else es sav, ed,
   if moved then eu else es bv, ed, ed, ed, ed, ed]

/-- The actual ordinary call pushes original body7 above the original
recipient frame. Operand evaluation and moves are proved here; validity
supplies only the callee's typed-reference checks. Caller memory and every
lower frame are identical, including legal aliases and nonzero offsets. -/
theorem call_push (cm : CallerMemory) (av sav bv : Val)
    (callers : List FrameState)
    (hValid : ValidEntryArgsV2 Captured.body_7
      ⟨[av, sav, bv, usize 0, usize 32], cm⟩) :
    evalStepV2 program
      (stackStateV2 (frameV2 3 16 16 (callSlots av sav bv false) :: callers)
        cm (entryMemoryWithCaller cm)) =
      .step (stackStateV2
        (Anneal.CallSummaryV2.calleeFrameV2 7
          (initLocalsLoop Captured.body_7 [av, sav, bv, usize 0, usize 32]
            0 Captured.body_7.locals) ⟨32, []⟩ 17 ::
          frameV2 3 16 16 (callSlots av sav bv true) :: callers)
        cm (entryMemoryWithCaller cm)) := by
  exact evalStepV2_call_ok_imm
    (typedArgs := [(Spec.bytesTy, av), (.int .isize false, sav),
      (Spec.bytesTy, bv), (.int .isize false, usize 0),
      (.int .isize false, usize 32)])
    rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl hValid.2.1 hValid.2.2.1 hValid.2.2.2 rfl rfl rfl rfl

/-- The return half of the actual call boundary. This is conditional on a
callee checkpoint, not an assertion that the callee reaches it. The remaining
summary obligation must establish both premises from the call's inputs. -/
theorem call_resume (cm : CallerMemory) (m : MemoryState)
    (av sav bv : Val) (callers : List FrameState) (ls : List LocalSlot)
    (accepted : Bool)
    (hRet : Trusted.MirSemantics.getElem? ls 0 =
      some (.immediate (some (.bool accepted))))
    (hDealloc : deallocateFrameLocalsV2 m ls = .ok m) :
    evalStepV2 program
      (stackStateV2
        ({ defId := 7, blockIdx := 21, stmtIdx := 0, locals := ls,
           retDst? := some ⟨32, []⟩, retTarget? := some 17 } ::
         frameV2 3 16 16 (callSlots av sav bv true) :: callers) cm m) =
      .step (stackStateV2
        (frameV2 3 17 0 (callSlots av sav bv true (some accepted)) :: callers)
        cm m) := by
  exact evalStepV2_return_call_ok rfl rfl rfl rfl rfl rfl rfl hRet hDealloc
    rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl

/-- The frozen recipient-allowed clause for its unrestricted kind=0 branch.
No byte-read, fitting-range, callee-execution or loop-result premise is used. -/
theorem kind_zero_total (q : Query) (kv rv pv : Val) (raw key : Spec.Bytes)
    (hArgs : q.args = [kv, rv, pv]) (hValid : ValidEntryArgsV2 body q)
    (hKind : Spec.scalarNat kv 0) :
    Spec.totalCall Captured.program 3 q
      (Spec.boolPost q.callerMem (Spec.recipientAllowed 0 raw key)) := by
  have hTyped : checkArgsMatchV2 q.args [Spec.u8Ty, Spec.bytesTy, Spec.keyTy] = true :=
    hValid.2.1
  rw [hArgs] at hTyped
  have hk : checkValV2 kv Spec.u8Ty = true := by
    obtain ⟨v, rest, he, hv, _⟩ := checkArgsMatchV2_cons_iff.mp hTyped
    have hh : kv = v := (List.cons.inj he).1
    cases hh
    exact hv
  have hz := zero_of_typed_nat hk hKind
  have hInit := BodyCtx.initStateV2_ok_frameV2
    (⟨Captured.program, 3, body⟩ : BodyCtx) rfl captured_admitted hValid rfl
  rw [hArgs, hz] at hInit
  have hRun := kind_zero_run q.callerMem rv pv hValid.1
  obtain ⟨_, hExec⟩ := execProgV2_of_runsV2 hInit hRun
  obtain ⟨_, hBeh, hNoDiv, hSat⟩ := spec_and_behaviorV2_of_exec_eq hExec
  have hPost : Spec.boolPost q.callerMem (Spec.recipientAllowed 0 raw key)
      (.returned ⟨.bool true, q.callerMem⟩) :=
    ⟨true, rfl, ⟨fun _ => Or.inl rfl, fun _ => rfl⟩⟩
  exact ⟨hSat _ hPost, hNoDiv, _, hBeh, hPost⟩

/-- The exact frozen entry-validity predicate suffices for the kind=0
clause. The omitted byte witnesses and shape constraint are unnecessary on
this implementation branch. -/
theorem kind_zero_clause (q : Query) (kv rv pv : Val) (raw key : Spec.Bytes)
    (hArgs : q.args = [kv, rv, pv])
    (hEntry : Spec.entryValid Captured.program 3 q)
    (hKind : Spec.scalarNat kv 0) :
    Spec.totalCall Captured.program 3 q
      (Spec.boolPost q.callerMem (Spec.recipientAllowed 0 raw key)) := by
  obtain ⟨b, hBody, hValid⟩ := hEntry
  have hb : body = b := Option.some.inj hBody
  cases hb
  exact kind_zero_total q kv rv pv raw key hArgs hValid hKind

/-- Shape fixes the finite loop bound without any sorting or nonempty
condition. The actual loop uses count=raw.length/32 and i*32. -/
theorem shape_count_bound {raw : Spec.Bytes} (h : Spec.recipientShape raw) :
    raw.length / 32 ≤ 8 := by
  unfold Spec.recipientShape at h
  omega

theorem record_range_fits {raw : Spec.Bytes} {i : Nat}
    (hi : i < raw.length / 32) : i * 32 + 32 ≤ raw.length := by
  omega

private theorem take_length_fit {α : Type} (xs : List α) (n : Nat)
    (h : n ≤ xs.length) : (xs.take n).length = n := by
  induction n generalizing xs with
  | zero => rfl
  | succ n ih =>
    cases xs with
    | nil => simp only [List.length_nil] at h; omega
    | cons x xs =>
      change (xs.take n).length + 1 = n + 1
      rw [ih xs (by simpa only [List.length_cons] using Nat.le_of_succ_le_succ h)]

/-- The frozen aligned-subsequence predicate is exactly the record test used
by the actual bounded loop. No ordering or uniqueness assumption is needed. -/
theorem recipient_member_iff_record (raw key : Spec.Bytes)
    (hk : key.length = 32) :
    Spec.recipientMember raw key ↔
      ∃ i, i < raw.length / 32 ∧ (raw.drop (i * 32)).take 32 = key := by
  constructor
  · rintro ⟨before, after, hRaw, hAlign, _⟩
    have hStart : before.length / 32 * 32 = before.length := by omega
    have hLen : raw.length = before.length + 32 + after.length := by
      rw [hRaw, List.length_append, List.length_append, hk]
    refine ⟨before.length / 32, by omega, ?_⟩
    rw [hStart, hRaw, List.append_assoc, List.drop_left, List.take_left' hk]
  · rintro ⟨i, hi, hRecord⟩
    have hFit := record_range_fits hi
    refine ⟨raw.take (i * 32), raw.drop (i * 32 + 32), ?_, ?_, hk⟩
    · calc
        raw = raw.take (i * 32) ++ raw.drop (i * 32) :=
          (List.take_append_drop _ _).symm
        _ = raw.take (i * 32) ++
            ((raw.drop (i * 32)).take 32 ++ (raw.drop (i * 32)).drop 32) :=
          congrArg (fun xs => raw.take (i * 32) ++ xs)
            (List.take_append_drop 32 (raw.drop (i * 32))).symm
        _ = raw.take (i * 32) ++ key ++ raw.drop (i * 32 + 32) := by
          rw [hRecord, List.drop_drop, List.append_assoc]
    · rw [take_length_fit raw _ (by omega)]
      omega

theorem recipient_kind_zero (raw key : Spec.Bytes) :
    Spec.recipientAllowed 0 raw key := Or.inl rfl

theorem recipient_other_kind {kind : Nat} (h0 : kind ≠ 0) (h1 : kind ≠ 1)
    (raw key : Spec.Bytes) : ¬ Spec.recipientAllowed kind raw key := by
  rintro (h | ⟨h, _⟩)
  · exact h0 h
  · exact h1 h

end GrantPolicy.RecipientAllowed
end
