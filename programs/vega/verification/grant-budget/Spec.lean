module
prelude
public import Trusted.MirSemantics

@[expose] public section

namespace Spec

open Trusted.MirAst Trusted.MirSemantics

-- Intent: docs/wallet-control-map.md (gross cumulative budgets, one transaction
-- per batch), and tests/permissions/{native,tokens}.rs (exhaustion and shared
-- budgets). These definitions specify a single counter; account binding and
-- publication of the executor's working counters are separate obligations.
-- Spec-Change: initial specification, nine intent clauses: valid-reference
-- domain, acceptance equivalence, bounded conservation, failure preservation,
-- unlimited preservation, full frame, written byte encoding, no fault/abort,
-- and total termination. No earlier grant-budget specification is replaced.

def chargeIdentity : String := "rust-path-v1::charge_budget"

def chargeAccepted (limited : Bool) (initial amount : Nat) : Bool :=
  !limited || decide (amount ≤ initial)

def chargeNext (limited : Bool) (initial amount : Nat) : Nat :=
  if limited && decide (amount ≤ initial) then initial - amount else initial

def chargeRelation (limited : Bool) (initial amount : Nat)
    (accepted : Bool) (final : Nat) : Prop :=
  accepted = chargeAccepted limited initial amount ∧
  final = chargeNext limited initial amount ∧
  (limited = true → accepted = true → final + amount = initial) ∧
  (accepted = false ∨ limited = false → final = initial)

-- Reading a typed value states what the input/output slot represents. The
-- mathematical transition above is independent of the MIR memory operations.
noncomputable def slotValue (cm : CallerMemory) (aid : AllocId)
    (offset n : Nat) : Prop :=
  ∃ sv : ScalarVal,
    loadIndirectV2 (entryMemoryWithCaller cm) (.int .i64 false)
      ⟨aid, offset⟩ = .ok (some (.scalar sv)) ∧
    sv.width = .i64 ∧ sv.signed = false ∧ sv.bits.toNat = n

-- Exact encoding after a real write, including initialization and provenance.
def slotBytes (cm : CallerMemory) (aid : AllocId) (offset n : Nat) : Prop :=
  ∃ a : Allocation,
    findAllocation aid cm.allocations = some a ∧
    ∀ j : Nat, j < 8 →
      a.bytes[offset + j]? =
        some (.init (UInt8.ofNat ((n / 256 ^ j) % 256)) none)

-- Preserve allocation order and every metadata field, size and byte outside
-- the eight-byte counter, including other bytes in the counter's allocation.
def preservesFrame (before after : CallerMemory) (aid : AllocId)
    (offset : Nat) : Prop :=
  after.allocations.length = before.allocations.length ∧
  ∀ (i : Nat) (a : Allocation), before.allocations[i]? = some a →
    ∃ a' : Allocation,
      after.allocations[i]? = some a' ∧
      a'.allocId = a.allocId ∧ a'.alignLog2 = a.alignLog2 ∧
      a'.mutability = a.mutability ∧ a'.live = a.live ∧
      a'.bytes.length = a.bytes.length ∧
      ∀ j : Nat, (a.allocId ≠ aid ∨ j < offset ∨ offset + 8 ≤ j) →
        a'.bytes[j]? = a.bytes[j]?

noncomputable def chargePost (q : Query) (out : Out) : Prop :=
  match q.args, out.ret with
  | [.ptr pv, .scalar amount, .bool limited], .bool accepted =>
    ∃ (aid : AllocId) (initial final : Nat),
      pv.allocId = some aid ∧
      amount.width = .i64 ∧ amount.signed = false ∧
      initial < 2 ^ 64 ∧ amount.bits.toNat < 2 ^ 64 ∧ final < 2 ^ 64 ∧
      slotValue q.callerMem aid pv.offsetBytes.toNat initial ∧
      slotValue out.callerMem aid pv.offsetBytes.toNat final ∧
      chargeRelation limited initial amount.bits.toNat accepted final ∧
      preservesFrame q.callerMem out.callerMem aid pv.offsetBytes.toNat ∧
      (accepted = false ∨ limited = false → out.callerMem = q.callerMem) ∧
      (limited = true → accepted = true →
        slotBytes out.callerMem aid pv.offsetBytes.toNat final)
  | _, _ => False

noncomputable def chargeContract : SafeContractV2 := {
  behaviorPre := fun _ => True
  effects := EffectMaskV2.noAbort
  postReturn := chargePost
}

-- SafeContractV2 alone is partial correctness. The second conjunct requires
-- an actual normal return for every valid Rust reference and scalar input.
noncomputable def property (p : Program) : Prop :=
  ∃ (defId : DefId) (body : Body),
    Trusted.MirSemantics.getElem? p.bodies defId = some body ∧
    body.identity = chargeIdentity ∧
    BodySatisfiesSafeContractV2 p defId body chargeContract ∧
    ∀ q : Query, ValidEntryArgsV2 body q →
      ¬ DivergesV2 (entryProgForBody p defId) q ∧
      ∃ out : Out,
        BehaviorV2 (entryProgForBody p defId) q (.returned out) ∧ chargePost q out

noncomputable def specs : SpecsV2 := ⟨fun _ _ => True, property⟩

-- Independent intent witnesses exercise exact exhaustion, rejection and an
-- unlimited counter whose input is nonzero (no canonical-zero precondition).
theorem exact_budget_accepted : chargeRelation true 7 7 true 0 := by
  unfold chargeRelation chargeAccepted chargeNext; decide
theorem overspend_rejected : chargeRelation true 7 8 false 7 := by
  unfold chargeRelation chargeAccepted chargeNext; decide
theorem unlimited_preserved : chargeRelation false 7 12 true 7 := by
  unfold chargeRelation chargeAccepted chargeNext; decide
theorem zero_charge_preserved : chargeRelation true 7 0 true 7 := by
  unfold chargeRelation chargeAccepted chargeNext; decide
theorem overspend_cannot_accept : ¬ chargeRelation true 7 8 true 0 := by
  unfold chargeRelation chargeAccepted chargeNext; decide

end Spec

end
