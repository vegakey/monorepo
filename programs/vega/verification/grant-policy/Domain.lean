module
prelude
public import Spec
public import Init.Data.Nat.Lemmas

@[expose] public section

namespace GrantPolicyDomain

open Spec

/- These are mathematical consequences of the independent byte grammar. They
are supporting lemmas, not a refinement theorem for the captured MIR. -/

theorem trusted_canonical_establishes_decision_shape {raw : Bytes}
    (h : trustedCanonical raw) : trustedShape raw := by
  exact h.elim fun records hrec =>
    ⟨records, hrec.1, hrec.2.2.1,
      fun r hr => ⟨(hrec.2.2.2.1 r hr).1, (hrec.2.2.2.1 r hr).2.1⟩⟩

theorem prefix_end_within_record {record : Bytes} (h : trustedRecord record) :
    33 + byteAt record 32 ≤ record.length := by
  rw [h.1]
  exact Nat.add_le_add_left h.2.1 33

theorem prefix_byte_within_record {record : Bytes} {index : Nat}
    (h : trustedRecord record) (hi : index < byteAt record 32) :
    33 + index < record.length :=
  Nat.lt_of_lt_of_le (Nat.add_lt_add_left hi 33) (prefix_end_within_record h)

theorem exact_index_within_budget_slots {selector mask kind index : Nat}
    {raw mint : Bytes} (h : exactTokenAt selector mask raw kind mint index) :
    3 + index < 11 :=
  Nat.add_lt_add_left h.2.2.1 3

theorem exact_index_binds_program_and_mint {selector mask kind index : Nat}
    {raw mint : Bytes} (h : exactTokenAt selector mask raw kind mint index) :
    ∃ record : Bytes, record.length = 42 ∧
      (raw.drop (index * 42)).take 42 = record ∧
      byteAt record 0 = kind ∧ (record.drop 1).take 32 = mint :=
  h.2.2.2

theorem wildcard_cannot_authorize_native {selector mask kind : Nat} {mint : Bytes} :
    ¬ wildcardToken selector mask kind mint mint := by
  intro h
  exact h.2.2 rfl

end GrantPolicyDomain
end
