module
prelude
public import Trusted.MirSemantics
public import Init.Data.List.Basic
public import Init.NotationExtra

@[expose] public section

namespace Spec

open Trusted.MirAst Trusted.MirSemantics

/- Spec-Change: initial. See CONTRACT.md for body-last evidence and all six
client clauses. This specification covers the production record validators and
decisions, not the complete policy decoder or executor. No MIR refinement proof
is claimed until Expected.claim is proved. Canonicality is a POSTcondition of
the validators; decision preconditions are the parser's structural invariants.
All public calls must return (not abort), terminate, and preserve caller memory.
-/

abbrev Bytes := List UInt8

def byteAt (bs : Bytes) (i : Nat) : Nat := ((bs[i]?).getD 0).toNat

def prefixOf (head data : Bytes) : Prop := ∃ tail, data = head ++ tail

def lexLess : Bytes → Bytes → Prop
  | [], [] => False
  | [], _ :: _ => True
  | _ :: _, [] => False
  | x :: xs, y :: ys => x.toNat < y.toNat ∨ (x = y ∧ lexLess xs ys)

def trustedPrefix (record : Bytes) : Bytes := (record.drop 33).take (byteAt record 32)

def trustedRecord (record : Bytes) : Prop :=
  record.length = 41 ∧ byteAt record 32 ≤ 8 ∧
  ∀ b, b ∈ record.drop (33 + byteAt record 32) → b = 0

def trustedShape (raw : Bytes) : Prop :=
  ∃ records : List Bytes, raw = records.flatten ∧ records.length ≤ 8 ∧
    ∀ r, r ∈ records → r.length = 41 ∧ byteAt r 32 ≤ 8

def trustedCanonical (raw : Bytes) : Prop :=
  ∃ records : List Bytes, raw = records.flatten ∧
    1 ≤ records.length ∧ records.length ≤ 8 ∧
    (∀ r, r ∈ records → trustedRecord r) ∧
    records.Pairwise lexLess ∧
    records.Pairwise (fun a b => a.take 32 = b.take 32 →
      ¬ prefixOf (trustedPrefix a) (trustedPrefix b) ∧
      ¬ prefixOf (trustedPrefix b) (trustedPrefix a))

def targetMember (raw program data : Bytes) : Prop :=
  ∃ before record after : Bytes,
    raw = before ++ record ++ after ∧ before.length % 41 = 0 ∧
    record.length = 41 ∧ record.take 32 = program ∧
    prefixOf (trustedPrefix record) data

def targetAllowed (mode : Nat) (raw program data : Bytes) : Prop :=
  mode = 2 ∨ (mode = 1 ∧ targetMember raw program data)

def recipientShape (raw : Bytes) : Prop := raw.length ≤ 8 * 32 ∧ raw.length % 32 = 0

def recipientCanonical (kind : Nat) (raw : Bytes) : Prop :=
  (kind = 0 ∧ raw = []) ∨
  (kind = 1 ∧ ∃ keys : List Bytes, raw = keys.flatten ∧
    1 ≤ keys.length ∧ keys.length ≤ 8 ∧
    (∀ key, key ∈ keys → key.length = 32) ∧ keys.Pairwise lexLess)

def recipientMember (raw key : Bytes) : Prop :=
  ∃ before after : Bytes,
    raw = before ++ key ++ after ∧ before.length % 32 = 0 ∧ key.length = 32

def recipientAllowed (kind : Nat) (raw key : Bytes) : Prop :=
  kind = 0 ∨ (kind = 1 ∧ recipientMember raw key)

def tokenRecord (record : Bytes) : Prop :=
  record.length = 42 ∧ byteAt record 0 ≤ 1 ∧
  ((byteAt record 33 = 1 ∧ ∀ b, b ∈ record.drop 34 → b = 0) ∨
   (byteAt record 33 = 2 ∧ ∃ b, b ∈ record.drop 34 ∧ b ≠ 0))

def tokenMask (records : List Bytes) : Nat :=
  (if records.any (fun r => byteAt r 0 == 0) then 1 else 0) +
  (if records.any (fun r => byteAt r 0 == 1) then 2 else 0)

def tokenCanonical (selector mask : Nat) (raw : Bytes) : Prop :=
  ∃ records : List Bytes, raw = records.flatten ∧ records.length ≤ 8 ∧ mask ≤ 3 ∧
    (∀ r, r ∈ records → tokenRecord r) ∧
    records.Pairwise (fun a b => lexLess (a.take 33) (b.take 33)) ∧
    ((selector = 0 ∧ records = [] ∧ mask = 0) ∨
     (selector = 1 ∧ records ≠ [] ∧ mask = tokenMask records) ∨
     (selector = 2 ∧ records = [] ∧ 0 < mask))

def programEnabled (mask kind : Nat) : Prop :=
  (kind = 0 ∧ mask % 2 = 1) ∨ (kind = 1 ∧ (mask / 2) % 2 = 1)

def exactTokenAt (selector mask : Nat) (raw : Bytes) (kind : Nat) (mint : Bytes)
    (index : Nat) : Prop :=
  selector = 1 ∧ programEnabled mask kind ∧ index < 8 ∧
  ∃ record : Bytes, record.length = 42 ∧
    (raw.drop (index * 42)).take 42 = record ∧
    byteAt record 0 = kind ∧ (record.drop 1).take 32 = mint

def wildcardToken (selector mask : Nat) (kind : Nat) (mint nativeMint : Bytes) : Prop :=
  selector = 2 ∧ programEnabled mask kind ∧ mint ≠ nativeMint

def tokenResult (selector mask : Nat) (raw : Bytes) (kind : Nat)
    (mint nativeMint : Bytes) (result : Nat) : Prop :=
  exactTokenAt selector mask raw kind mint result ∨
  (result = 8 ∧ wildcardToken selector mask kind mint nativeMint) ∨
  (result = 9 ∧ (¬ ∃ index, exactTokenAt selector mask raw kind mint index) ∧
    ¬ wildcardToken selector mask kind mint nativeMint)

-- Byte decoding preserves arbitrary initialized-byte provenance. It does not
-- silently restrict valid shared byte references to provenance-free memory.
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

noncomputable def keyBytes (cm : CallerMemory) (value : Val) (bytes : Bytes) : Prop :=
  match value with
  | .ptr ptr => memoryBytes cm ptr 32 bytes
  | _ => False

def scalarNat (value : Val) (n : Nat) : Prop :=
  ∃ scalar : ScalarVal, value = .scalar scalar ∧ scalar.bits.toNat = n

def boolPost (cm : CallerMemory) (condition : Prop) (out : TerminalOut) : Prop :=
  ∃ b : Bool, out = .returned ⟨.bool b, cm⟩ ∧ (b = true ↔ condition)

def indexPost (cm : CallerMemory) (condition : Nat → Prop) (out : TerminalOut) : Prop :=
  ∃ scalar : ScalarVal, out = .returned ⟨.scalar scalar, cm⟩ ∧
    scalar.width = .isize ∧ scalar.signed = false ∧ condition scalar.bits.toNat

noncomputable def totalCall (p : Program) (id : DefId) (q : Query)
    (post : TerminalOut → Prop) : Prop :=
  SatisfiesPostV2 (entryProgForBody p id) q post ∧
  (¬ DivergesV2 (entryProgForBody p id) q) ∧
  ∃ out, BehaviorV2 (entryProgForBody p id) q out ∧ post out

noncomputable def entryValid (p : Program) (id : DefId) (q : Query) : Prop :=
  ∃ body, Trusted.MirSemantics.getElem? p.bodies id = some body ∧ ValidEntryArgsV2 body q

def u8Ty : MirTy := .int .i8 false
def bytesTy : MirTy := .ref .shared (.slice u8Ty)
def keyTy : MirTy := .ref .shared (.array u8Ty 32)

noncomputable def signature (p : Program) (id : DefId) (name : String)
    (args : List MirTy) (result : MirTy) : Prop :=
  ∃ body, Trusted.MirSemantics.getElem? p.bodies id = some body ∧
    body.identity = name ∧ body.argumentCount = args.length ∧
    body.locals.head? = some result ∧
    (body.locals.drop 1).take body.argumentCount = args ∧
    BodyStaticAdmittedV2 p body = true

noncomputable def signatures (p : Program) : Prop :=
  signature p 0 "rust-path-v1::trusted_records_canonical" [bytesTy] .bool ∧
  signature p 1 "rust-path-v1::trusted_target_allowed" [u8Ty, bytesTy, keyTy, bytesTy] .bool ∧
  signature p 2 "rust-path-v1::recipients_canonical" [u8Ty, bytesTy] .bool ∧
  signature p 3 "rust-path-v1::recipient_allowed" [u8Ty, bytesTy, keyTy] .bool ∧
  signature p 4 "rust-path-v1::token_rules_canonical" [u8Ty, u8Ty, bytesTy] .bool ∧
  signature p 5 "rust-path-v1::token_rule_index" [u8Ty, u8Ty, bytesTy, u8Ty, keyTy, keyTy]
    (.int .isize false)

noncomputable def property (p : Program) : Prop :=
  signatures p ∧
  (∀ q value raw, q.args = [value] → entryValid p 0 q →
    sliceBytes q.callerMem value raw →
    totalCall p 0 q (boolPost q.callerMem (trustedCanonical raw))) ∧
  (∀ q mv rv pv dv mode raw program data,
    q.args = [mv, rv, pv, dv] → entryValid p 1 q → scalarNat mv mode →
    sliceBytes q.callerMem rv raw → keyBytes q.callerMem pv program →
    sliceBytes q.callerMem dv data → trustedShape raw →
    totalCall p 1 q (boolPost q.callerMem (targetAllowed mode raw program data))) ∧
  (∀ q kv rv kind raw, q.args = [kv, rv] → entryValid p 2 q → scalarNat kv kind →
    sliceBytes q.callerMem rv raw →
    totalCall p 2 q (boolPost q.callerMem (recipientCanonical kind raw))) ∧
  (∀ q kv rv pv kind raw key,
    q.args = [kv, rv, pv] → entryValid p 3 q → scalarNat kv kind →
    sliceBytes q.callerMem rv raw → keyBytes q.callerMem pv key → recipientShape raw →
    totalCall p 3 q (boolPost q.callerMem (recipientAllowed kind raw key))) ∧
  (∀ q sv mv rv selector mask raw,
    q.args = [sv, mv, rv] → entryValid p 4 q → scalarNat sv selector → scalarNat mv mask →
    sliceBytes q.callerMem rv raw →
    totalCall p 4 q (boolPost q.callerMem (tokenCanonical selector mask raw))) ∧
  (∀ q sv mv rv kv iv nv selector mask raw kind mint nativeMint,
    q.args = [sv, mv, rv, kv, iv, nv] → entryValid p 5 q →
    scalarNat sv selector → scalarNat mv mask → scalarNat kv kind →
    sliceBytes q.callerMem rv raw → keyBytes q.callerMem iv mint →
    keyBytes q.callerMem nv nativeMint → tokenCanonical selector mask raw →
    totalCall p 5 q (indexPost q.callerMem
      (tokenResult selector mask raw kind mint nativeMint)))

noncomputable def specs : SpecsV2 := ⟨fun _ _ => True, property⟩

end Spec
end
