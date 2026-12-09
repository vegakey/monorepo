module
prelude
public import Init.Data.Nat.Lemmas
public import Init.Data.List.Lemmas
public import Init.Data.Bool
public import Init.ByCases
public import Spec

@[expose] public section

/-!
Pure client algebra for repeated grant-budget charges. This file models a
sequence of successful calls and a local counter published only on success.
It does not verify execute.rs, account writes, or Solana transaction rollback.
Amounts and totals are natural numbers; totals never wrap at the u64 bound.
-/
namespace GrantBudgetModel

def total : List Nat → Nat
  | [] => 0
  | amount :: rest => amount + total rest

def charge (limited : Bool) (initial amount final : Nat) : Prop :=
  if limited then final + amount = initial else final = initial

def batch (limited : Bool) (initial : Nat) : List Nat → Nat → Prop
  | [], final => final = initial
  | amount :: rest, final =>
      ∃ working, charge limited initial amount working ∧ batch limited working rest final

def succeeds (limited : Bool) (initial : Nat) (amounts : List Nat) : Prop :=
  ∃ final, batch limited initial amounts final

/- Each modeled successful step is exactly the mathematical relation used by
   Spec.chargePost, rather than an assumption about a Rust caller's loop. -/
theorem charge_iff_spec (limited : Bool) (initial amount final : Nat) :
    charge limited initial amount final ↔
      Spec.chargeRelation limited initial amount true final := by
  cases limited with
  | false => simp [charge, Spec.chargeRelation, Spec.chargeAccepted, Spec.chargeNext]
  | true =>
    constructor
    · intro h
      change final + amount = initial at h
      have hle : amount ≤ initial := by
        rw [← h]
        exact Nat.le_add_left _ _
      have hfinal : final = initial - amount := by
        rw [← h, Nat.add_sub_cancel]
      simp [Spec.chargeRelation, Spec.chargeAccepted, Spec.chargeNext, hle, hfinal,
        Nat.sub_add_cancel hle]
    · intro h
      exact h.2.2.1 rfl rfl

def specBatch (limited : Bool) (initial : Nat) : List Nat → Nat → Prop
  | [], final => final = initial
  | amount :: rest, final =>
      ∃ working, Spec.chargeRelation limited initial amount true working ∧
        specBatch limited working rest final

theorem batch_iff_specBatch (limited : Bool) (initial final : Nat) (amounts : List Nat) :
    batch limited initial amounts final ↔ specBatch limited initial amounts final := by
  induction amounts generalizing initial with
  | nil => exact Iff.rfl
  | cons amount rest ih =>
    simp only [batch, specBatch, ← charge_iff_spec, ← ih]

theorem total_append (left right : List Nat) :
    total (left ++ right) = total left + total right := by
  induction left with
  | nil => simp [total]
  | cons amount rest ih => simp [total, ih, Nat.add_assoc]

theorem batch_exact (limited : Bool) (initial final : Nat) (amounts : List Nat) :
    batch limited initial amounts final ↔
      if limited then final + total amounts = initial else final = initial := by
  induction amounts generalizing initial with
  | nil => cases limited <;> simp [batch, total]
  | cons amount rest ih =>
    cases limited with
    | false =>
      simp only [batch, charge, Bool.false_eq_true, ↓reduceIte]
      constructor
      · intro ⟨working, hs, hr⟩
        exact (ih working).mp hr |>.trans hs
      · intro h
        exact ⟨initial, rfl, (ih initial).mpr h⟩
    | true =>
      simp only [batch, charge, ↓reduceIte]
      constructor
      · intro ⟨working, hs, hr⟩
        have hrest := (ih working).mp hr
        change final + (amount + total rest) = initial
        calc
          final + (amount + total rest) = (final + total rest) + amount := by
            rw [Nat.add_comm amount (total rest), Nat.add_assoc]
          _ = working + amount := by rw [hrest]
          _ = initial := hs
      · intro h
        refine ⟨final + total rest, ?_, (ih _).mpr rfl⟩
        change (final + total rest) + amount = initial
        calc
          (final + total rest) + amount = final + (amount + total rest) := by
            rw [Nat.add_assoc, Nat.add_comm (total rest) amount]
          _ = initial := h

theorem success_iff (limited : Bool) (initial : Nat) (amounts : List Nat) :
    succeeds limited initial amounts ↔ (limited = true → total amounts ≤ initial) := by
  cases limited with
  | false =>
    simp only [succeeds, batch_exact, Bool.false_eq_true, ↓reduceIte]
    exact ⟨fun _ h => False.elim h, fun _ => ⟨initial, rfl⟩⟩
  | true =>
    simp only [succeeds, batch_exact, ↓reduceIte]
    constructor
    · intro ⟨final, h⟩ _
      rw [← h]
      exact Nat.le_add_left _ _
    · intro h
      exact ⟨initial - total amounts, Nat.sub_add_cancel (h True.intro)⟩

theorem limited_conservation {initial final : Nat} {amounts : List Nat}
    (h : batch true initial amounts final) : final + total amounts = initial :=
  (batch_exact true initial final amounts).mp h

theorem unlimited_unchanged {initial final : Nat} {amounts : List Nat}
    (h : batch false initial amounts final) : final = initial :=
  (batch_exact false initial final amounts).mp h

theorem nonincreasing {limited : Bool} {initial final : Nat} {amounts : List Nat}
    (h : batch limited initial amounts final) : final ≤ initial := by
  cases limited with
  | false => exact Nat.le_of_eq (unlimited_unchanged h)
  | true =>
    rw [← limited_conservation h]
    exact Nat.le_add_right _ _

theorem final_unique {limited : Bool} {initial left right : Nat} {amounts : List Nat}
    (hl : batch limited initial amounts left) (hr : batch limited initial amounts right) :
    left = right := by
  cases limited with
  | false => exact (unlimited_unchanged hl).trans (unlimited_unchanged hr).symm
  | true => exact Nat.add_right_cancel ((limited_conservation hl).trans (limited_conservation hr).symm)

theorem batch_append (limited : Bool) (initial final : Nat) (left right : List Nat) :
    batch limited initial (left ++ right) final ↔
      ∃ working, batch limited initial left working ∧ batch limited working right final := by
  induction left generalizing initial with
  | nil =>
    simp only [List.nil_append, batch]
    exact ⟨fun h => ⟨initial, rfl, h⟩, fun ⟨working, h, hr⟩ => h ▸ hr⟩
  | cons amount rest ih =>
    simp only [List.cons_append, batch]
    constructor
    · intro ⟨first, hs, hr⟩
      exact Exists.elim ((ih first).mp hr) (fun working h =>
        ⟨working, ⟨first, hs, h.1⟩, h.2⟩)
    · intro ⟨working, ⟨first, hs, hleft⟩, hright⟩
      exact ⟨first, hs, (ih first).mpr ⟨working, hleft, hright⟩⟩

theorem specBatch_exact (limited : Bool) (initial final : Nat) (amounts : List Nat) :
    specBatch limited initial amounts final ↔
      if limited then final + total amounts = initial else final = initial := by
  rw [← batch_iff_specBatch, batch_exact]

theorem prefix_consumption_safe {initial final : Nat} {earlier later : List Nat}
    (h : batch true initial (earlier ++ later) final) : total earlier ≤ initial := by
  exact Exists.elim ((batch_append true initial final earlier later).mp h) (fun working hw =>
    (success_iff true initial earlier).mp ⟨working, hw.1⟩ rfl)

def maximum : Nat := 18446744073709551615

/- Admission to the u64 interface bounds individual inputs, not the Nat total. -/
def admissible (initial : Nat) (amounts : List Nat) : Prop :=
  initial ≤ maximum ∧ ∀ amount, amount ∈ amounts → amount ≤ maximum

theorem final_admissible {limited : Bool} {initial final : Nat} {amounts : List Nat}
    (inputs : admissible initial amounts) (h : batch limited initial amounts final) :
    final ≤ maximum := Nat.le_trans (nonincreasing h) inputs.1

theorem zero_allowed (initial : Nat) : batch true initial [0] initial := by
  simp [batch_exact, total]

theorem maximum_allowed :
    admissible maximum [maximum] ∧ batch true maximum [maximum] 0 := by
  constructor
  · simp [admissible]
  · simp [batch_exact, total]

theorem over_maximum_total_rejected :
    admissible maximum [maximum, 1] ∧ ¬ succeeds true maximum [maximum, 1] := by
  constructor
  · simp [admissible, maximum]
  · simp [success_iff, total]

/- Staging is an explicit model contract: failed local work is not published. -/
def publish (initial working : Nat) (accepted : Bool) : Nat :=
  if accepted then working else initial

def staged (limited : Bool) (initial : Nat) (amounts : List Nat)
    (accepted : Bool) (external : Nat) : Prop :=
  if accepted then batch limited initial amounts external
  else ¬ succeeds limited initial amounts ∧ external = initial

theorem staged_commit {limited : Bool} {initial working : Nat} {amounts : List Nat}
    (h : batch limited initial amounts working) :
    staged limited initial amounts true (publish initial working true) := h

/- The candidate can include any partial local debits; rejection discards it. -/
theorem staged_discard {limited : Bool} {initial : Nat} {amounts : List Nat}
    (working : Nat) (h : ¬ succeeds limited initial amounts) :
    staged limited initial amounts false (publish initial working false) := ⟨h, rfl⟩

theorem rejected_candidate_ignored (initial working other : Nat) :
    publish initial working false = initial ∧
      publish initial working false = publish initial other false := ⟨rfl, rfl⟩

theorem rejected_external_unchanged {limited : Bool} {initial external : Nat}
    {amounts : List Nat} (h : staged limited initial amounts false external) :
    external = initial := h.2

theorem rejected_iff_over_budget (initial external : Nat) (amounts : List Nat) :
    staged true initial amounts false external ↔
      ¬ total amounts ≤ initial ∧ external = initial := by
  simp only [staged, Bool.false_eq_true, ↓reduceIte, success_iff]
  constructor
  · intro ⟨h, he⟩
    exact ⟨fun ht => h (fun _ => ht), he⟩
  · intro ⟨h, he⟩
    exact ⟨fun ht => h (ht True.intro), he⟩

/- Transaction count costs one per invocation; the asset charge list is separate. -/
def invocation (txLimited assetLimited : Bool) (txInitial assetInitial : Nat)
    (assetCalls : List Nat) (txFinal assetFinal : Nat) : Prop :=
  charge txLimited txInitial 1 txFinal ∧
    batch assetLimited assetInitial assetCalls assetFinal

theorem transaction_cost_one {txLimited assetLimited : Bool}
    {txInitial assetInitial txFinal assetFinal : Nat} {assetCalls : List Nat}
    (h : invocation txLimited assetLimited txInitial assetInitial assetCalls txFinal assetFinal) :
    if txLimited then txFinal + 1 = txInitial else txFinal = txInitial := h.1

theorem invocation_success_iff (txLimited assetLimited : Bool)
    (txInitial assetInitial : Nat) (assetCalls : List Nat) :
    (∃ txFinal assetFinal,
      invocation txLimited assetLimited txInitial assetInitial assetCalls txFinal assetFinal) ↔
    (txLimited = true → 1 ≤ txInitial) ∧
      (assetLimited = true → total assetCalls ≤ assetInitial) := by
  have one : ∀ final, charge txLimited txInitial 1 final ↔ batch txLimited txInitial [1] final := by
    intro final
    rw [batch_exact]
    simp [charge, total]
  constructor
  · intro ⟨txFinal, assetFinal, htx, ha⟩
    exact ⟨(success_iff txLimited txInitial [1]).mp ⟨txFinal, (one _).mp htx⟩,
      (success_iff assetLimited assetInitial assetCalls).mp ⟨assetFinal, ha⟩⟩
  · intro ⟨htx, ha⟩
    exact Exists.elim ((success_iff txLimited txInitial [1]).mpr htx) (fun txFinal ht =>
      Exists.elim ((success_iff assetLimited assetInitial assetCalls).mpr ha) (fun assetFinal hs =>
        ⟨txFinal, assetFinal, (one _).mpr ht, hs⟩))

end GrantBudgetModel
end
