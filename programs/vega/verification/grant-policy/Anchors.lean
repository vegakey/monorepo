module
prelude
public import Spec
public import Captured

@[expose] public section

namespace GrantPolicyAnchors

open Trusted.MirAst Trusted.MirSemantics

set_option maxRecDepth 4096
set_option maxHeartbeats 2000000

/- Actual-source identity/type/static-admission evidence. This does not assert
runtime safety, termination or the functional correctness of any captured body. -/

theorem root_signatures : Spec.signatures Captured.program := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩
  · exact ⟨Captured.body_0, rfl, rfl, rfl, rfl, rfl, rfl⟩
  · exact ⟨Captured.body_1, rfl, rfl, rfl, rfl, rfl, rfl⟩
  · exact ⟨Captured.body_2, rfl, rfl, rfl, rfl, rfl, rfl⟩
  · exact ⟨Captured.body_3, rfl, rfl, rfl, rfl, rfl, rfl⟩
  · exact ⟨Captured.body_4, rfl, rfl, rfl, rfl, rfl, rfl⟩
  · exact ⟨Captured.body_5, rfl, rfl, rfl, rfl, rfl, rfl⟩

theorem less_range_static : BodyStaticAdmittedV2 Captured.program Captured.body_6 = true := rfl

theorem equal_range_static : BodyStaticAdmittedV2 Captured.program Captured.body_7 = true := rfl

end GrantPolicyAnchors
end
