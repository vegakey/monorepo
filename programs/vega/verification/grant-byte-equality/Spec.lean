module
prelude
public import Trusted.MirSemantics
public import Init.Data.List.Basic
public import Init.NotationExtra

@[expose] public section
namespace Spec
open Trusted.MirAst Trusted.MirSemantics

/- Spec-Change: initial. This unit specifies only the actual production private
byte-equality helper. All legal typed invocations are included. See CONTRACT.md.
Mathematical addition states the bounds independently of the implementation's
subtraction guards. Neither a fitting range nor byte equality is a precondition. -/
abbrev Bytes := List UInt8

def byteValues : List AllocByte → Option Bytes
  | [] => some []
  | .uninit :: _ => none
  | .init b _ :: rest => (byteValues rest).map (b :: ·)

noncomputable def memoryBytes (cm : CallerMemory) (ptr : PtrVal) (size : Nat)
    (bytes : Bytes) : Prop :=
  bytes.length = size ∧ (size = 0 ∨ ∃ aid cells,
    ptr.allocId = some aid ∧
    readBytes (entryMemoryWithCaller cm) ⟨aid, ptr.offsetBytes.toNat⟩ size 0 = .ok cells ∧
    byteValues cells = some bytes)

noncomputable def sliceBytes (cm : CallerMemory) (value : Val) (bytes : Bytes) : Prop :=
  match value with
  | .slicePtr ptr len => memoryBytes cm ptr len.toNat bytes
  | _ => False

def scalarNat (value : Val) (n : Nat) : Prop :=
  ∃ scalar : ScalarVal, value = .scalar scalar ∧ scalar.bits.toNat = n

def equalSelection (a : Bytes) (sa : Nat) (b : Bytes) (sb n : Nat) : Prop :=
  sa + n ≤ a.length ∧ sb + n ≤ b.length ∧
    (a.drop sa).take n = (b.drop sb).take n

def boolPost (cm : CallerMemory) (condition : Prop) (out : TerminalOut) : Prop :=
  ∃ b : Bool, out = .returned ⟨.bool b, cm⟩ ∧ (b = true ↔ condition)

noncomputable def totalCall (p : Program) (id : DefId) (q : Query)
    (post : TerminalOut → Prop) : Prop :=
  SatisfiesPostV2 (entryProgForBody p id) q post ∧
  (¬ DivergesV2 (entryProgForBody p id) q) ∧
  ∃ out, BehaviorV2 (entryProgForBody p id) q out ∧ post out

noncomputable def entryValid (p : Program) (id : DefId) (q : Query) : Prop :=
  ∃ body, Trusted.MirSemantics.getElem? p.bodies id = some body ∧ ValidEntryArgsV2 body q

def u8Ty : MirTy := .int .i8 false
def bytesTy : MirTy := .ref .shared (.slice u8Ty)

noncomputable def signature (p : Program) : Prop :=
  ∃ body, Trusted.MirSemantics.getElem? p.bodies 0 = some body ∧
    body.identity = "rust-path-v1::equal_range" ∧ body.argumentCount = 5 ∧
    body.locals.head? = some .bool ∧
    (body.locals.drop 1).take 5 =
      [bytesTy, .int .isize false, bytesTy, .int .isize false, .int .isize false] ∧
    BodyStaticAdmittedV2 p body = true

noncomputable def decodedCall (p : Program) (q : Query)
    (av sav bv sbv nv : Val) (a b : Bytes) (sa sb n : Nat) : Prop :=
  q.args = [av, sav, bv, sbv, nv] ∧
  sliceBytes q.callerMem av a ∧ sliceBytes q.callerMem bv b ∧
  scalarNat sav sa ∧ scalarNat sbv sb ∧ scalarNat nv n ∧
  totalCall p 0 q (boolPost q.callerMem (equalSelection a sa b sb n))

noncomputable def property (p : Program) : Prop :=
  signature p ∧
  (∀ q, entryValid p 0 q →
    ∃ av sav bv sbv nv a b sa sb n, decodedCall p q av sav bv sbv nv a b sa sb n) ∧
  (∀ q av sav bv sbv nv a b sa sb n,
    q.args = [av, sav, bv, sbv, nv] → entryValid p 0 q →
    sliceBytes q.callerMem av a → sliceBytes q.callerMem bv b →
    scalarNat sav sa → scalarNat sbv sb → scalarNat nv n →
    totalCall p 0 q (boolPost q.callerMem (equalSelection a sa b sb n)))

noncomputable def specs : SpecsV2 := ⟨fun _ _ => True, property⟩

end Spec
end
