module
prelude
public import Trusted.MirSemantics

@[expose] public section
namespace Spec
open Trusted.MirAst Trusted.MirSemantics

-- Spec-Change: initial. Intent precedes body inspection in session scratch
-- initial-auth-contract.md. Independent evidence: wallet-control-map.md,
-- onchain-reference.mdx:665-697, authorization.rs SDK fixture and all-byte
-- mutations, native_authorities.rs, signature-verification.mdx. No cryptographic
-- digest injectivity or runtime-account authenticity is assumed or concluded.

-- A relation to ACTUAL caller allocation bytes at the supplied pointer/offset.
-- No key-equality, trusted digest, canonical grant or is_signer assumption.
def region (cm : CallerMemory) (ptr : PtrVal) (n : Nat) (bytes : List UInt8) : Prop :=
  bytes.length = n ∧ ∀ j, j < n →
    ∃ (aid : AllocId) (a : Allocation) (b : UInt8) (prov : Option AllocId),
      ptr.allocId = some aid ∧ findAllocation aid cm.allocations = some a ∧
      bytes[j]? = some b ∧
      a.bytes[ptr.offsetBytes.toNat + j]? = some (.init b prov)

def byteVal (b : UInt8) : Val := .scalar ⟨.i8, false, BitVec.ofNat 128 b.toNat⟩

-- Declarative protocol layout, independent of encoder loops and branch order.
-- Expiry is its full 64-bit two's-complement payload, not Int.toNat truncation.
noncomputable def headerBytes (program wallet deployment : List UInt8)
    (nonce expiry kind actionLen : Nat) : List UInt8 :=
  program ++ wallet ++ deployment ++ leBytesOfNat 8 nonce ++
    leBytesOfNat 8 expiry ++ [UInt8.ofNat kind] ++ leBytesOfNat 2 actionLen

-- Spec-Change: refactor (HeaderParts). Only the return representation changes.
-- Seven logical fields replace one array; the protocol byte view remains the
-- same 115 bytes. Never serialize the Rust struct's physical storage layout.
-- Actual regions, every ValidEntryArgsV2 input, totality, noAbort, noDiverges,
-- exact caller frame, and the native/prefix clauses below are unchanged.
def headerView (ret : Val) : Option (List Val) :=
  match ret with
  | .tuple [.array program, .array wallet, .array deployment, .array nonce,
      .array expiry, kind, .array len] =>
    some (program ++ wallet ++ deployment ++ nonce ++ expiry ++ [kind] ++ len)
  | _ => none

noncomputable def headerFields (program wallet deployment : List UInt8)
    (nonce expiry kind actionLen : Nat) : List Val :=
  [.array (program.map byteVal), .array (wallet.map byteVal),
    .array (deployment.map byteVal), .array ((leBytesOfNat 8 nonce).map byteVal),
    .array ((leBytesOfNat 8 expiry).map byteVal), byteVal (UInt8.ofNat kind),
    .array ((leBytesOfNat 2 actionLen).map byteVal)]

noncomputable def headerPost (q : Query) (out : Out) : Prop :=
  match q.args with
  | [.ptr pp, .ptr wp, .ptr dp, .scalar nonce, .scalar expiry,
      .scalar kind, .scalar len] =>
    ∃ program wallet deployment : List UInt8,
      region q.callerMem pp 32 program ∧ region q.callerMem wp 32 wallet ∧
      region q.callerMem dp 32 deployment ∧
      out.ret = .tuple (headerFields program wallet deployment
        nonce.bits.toNat expiry.bits.toNat kind.bits.toNat len.bits.toNat) ∧
      headerView out.ret = some ((headerBytes program wallet deployment
        nonce.bits.toNat expiry.bits.toNat kind.bits.toNat len.bits.toNat).map byteVal) ∧
      out.callerMem = q.callerMem
  | _ => False

noncomputable def nativePost (q : Query) (out : Out) : Prop :=
  match q.args, out.ret with
  | [.ptr actualPtr, .slicePtr enrolledPtr n], .bool accepted =>
    ∃ actual enrolled : List UInt8,
      region q.callerMem actualPtr 32 actual ∧
      region q.callerMem enrolledPtr n.toNat enrolled ∧
      (accepted = true ↔ enrolled.length = 32 ∧ actual = enrolled) ∧
      out.callerMem = q.callerMem
  | _, _ => False

noncomputable def prefixPost (q : Query) (out : Out) : Prop :=
  match q.args, out.ret with
  | [.ptr recordPtr, .slicePtr actionPtr n, .bool activation], .bool accepted =>
    ∃ record action : List UInt8,
      region q.callerMem recordPtr 32 record ∧
      region q.callerMem actionPtr n.toNat action ∧
      (accepted = true ↔ 32 ≤ action.length ∧ action.take 32 = record ∧
        (activation = true → action.length = 32)) ∧
      out.callerMem = q.callerMem
  | _, _ => False

noncomputable def contract (post : Query → Out → Prop) : SafeContractV2 := {
  behaviorPre := fun _ => True
  effects := EffectMaskV2.noAbort
  postReturn := post
}

-- Every well-typed, valid reference is admitted, including unequal keys and
-- all slice lengths. In addition to no faults/aborts, require a normal return
-- and absence of divergence. Inputs may alias where ValidEntryArgsV2 permits.
noncomputable def targetProperty (p : Program) (identity : String)
    (post : Query → Out → Prop) : Prop :=
  ∃ (defId : DefId) (body : Body),
    Trusted.MirSemantics.getElem? p.bodies defId = some body ∧
    body.identity = identity ∧
    BodySatisfiesSafeContractV2 p defId body (contract post) ∧
    ∀ q : Query, ValidEntryArgsV2 body q →
      ¬ DivergesV2 (entryProgForBody p defId) q ∧
      ∃ out : Out, BehaviorV2 (entryProgForBody p defId) q (.returned out) ∧ post q out

noncomputable def property (p : Program) : Prop :=
  targetProperty p "rust-path-v1::challenge_header" headerPost ∧
  targetProperty p "rust-path-v1::native_key_matches" nativePost ∧
  targetProperty p "rust-path-v1::signer_action_matches" prefixPost

noncomputable def specs : SpecsV2 := ⟨fun _ _ => True, property⟩
end Spec
end
