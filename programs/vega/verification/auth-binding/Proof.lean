prelude
import Expected
import HeaderProof
import NativeProof
import PrefixTotal
import Client

namespace Proof
open Trusted.MirAst Trusted.MirSemantics

private def identityIndex (identity : String) : Option Nat :=
  if identity = "rust-path-v1::challenge_header" then some 0
  else if identity = "rust-path-v1::native_key_matches" then some 1
  else if identity = "rust-path-v1::signer_action_matches" then some 2
  else none

private theorem index_of_body (id : DefId) (body : Body)
    (found : Trusted.MirSemantics.getElem? Captured.program.bodies id = some body) :
    identityIndex body.identity = some id := by
  match id with
  | 0 =>
    have same : Captured.body_0 = body := Option.some.inj found
    subst body
    rfl
  | 1 =>
    have same : Captured.body_1 = body := Option.some.inj found
    subst body
    rfl
  | 2 =>
    have same : Captured.body_2 = body := Option.some.inj found
    subst body
    rfl
  | _ + 3 => cases found

private theorem contract_at (id : DefId) (body : Body) (identity : String)
    (post : Query → Out → Prop)
    (found : Trusted.MirSemantics.getElem? Captured.program.bodies id = some body)
    (indexed : identityIndex identity = some id)
    (target : Spec.targetProperty Captured.program identity post) :
    BodySatisfiesSafeContractV2 Captured.program id body (Spec.contract post) := by
  obtain ⟨targetId, targetBody, targetFound, named, contract, _⟩ := target
  have index := index_of_body targetId targetBody targetFound
  rw [named, indexed] at index
  have sameId : id = targetId := Option.some.inj index
  subst targetId
  have sameBody : targetBody = body := Option.some.inj (targetFound.symm.trans found)
  subst targetBody
  exact contract

private theorem verified_of_contract (id : DefId) (body : Body)
    (post : Query → Out → Prop)
    (contract : BodySatisfiesSafeContractV2 Captured.program id body (Spec.contract post)) :
    BodyVerifiedV2 Captured.program id body (fun _ => True) := by
  refine ⟨contract.1, contract.2.1, ?_⟩
  intro q valid _
  exact (contract.2.2 q valid True.intro).1

theorem verify : Expected.claim := by
  refine ⟨rfl, rfl, rfl, rfl, rfl, rfl, ?_, ?_⟩
  · intro id body found
    match id with
    | 0 =>
      exact verified_of_contract 0 body Spec.headerPost
        (contract_at 0 body _ _ found rfl AuthBinding.HeaderProof.target)
    | 1 =>
      exact verified_of_contract 1 body Spec.nativePost
        (contract_at 1 body _ _ found rfl AuthBinding.NativeProof.target)
    | 2 =>
      exact verified_of_contract 2 body Spec.prefixPost
        (contract_at 2 body _ _ found rfl AuthBinding.PrefixProof.target)
    | _ + 3 => cases found
  · exact ⟨AuthBinding.HeaderProof.target,
      AuthBinding.NativeProof.target, AuthBinding.PrefixProof.target⟩

end Proof
