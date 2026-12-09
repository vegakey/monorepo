prelude
import Anneal.MirWp.V2ReturnMem
import Anneal.MirWp.V2StepShield
import Anneal.InitLemmas
import Init.Data.Nat.Lemmas
import Init.Data.BitVec.Lemmas
import Init.Data.List.Lemmas

open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
namespace AuthBinding.HeaderProof

abbrev U8 : MirTy := .int .i8 false
abbrev USize : MirTy := .int .isize false
abbrev val (v : Val) : LocalSlot := .immediate (some v)

-- The MIR resolves a dynamic index by reading its usize local exactly once.
theorem resolve_index (tys : List MirTy) (ls : List LocalSlot) (m : MemoryState)
    (idx : Nat) (bits : BitVec 128)
    (ht : Trusted.MirSemantics.getElem? tys idx = some USize)
    (hl : Trusted.MirSemantics.getElem? ls idx = some (val (.scalar ⟨.isize,false,bits⟩))) :
    resolveIndexProjsV2 tys ls m [.index idx] =
      .ok [.constantIndex bits.toNat (bits.toNat+1) false] := by
  unfold resolveIndexProjsV2 readIndexLocalV2
  rw [ht,hl]
  rfl

theorem constant_index (i n : Nat) (hi : i < n) :
    constantIndexOffset n i (i+1) false = .ok i := by
  unfold constantIndexOffset
  rw [show Nat.ble (i+1) n = true from Nat.ble_eq.mpr hi,
    show Nat.blt i n = true from Nat.blt_eq.mpr hi]
  rfl

-- This lemma has no disjointness hypothesis: all three header input references
-- may share an allocation and overlap at arbitrary valid byte offsets.
theorem read_array_index (tys : List MirTy) (ls : List LocalSlot) (m : MemoryState)
    (lid idx n : Nat) (bits : BitVec 128) (p : PtrVal)
    (aid : AllocId) (a : Allocation) (v : Val)
    (ht : Trusted.MirSemantics.getElem? tys lid = some (.ref .shared (.array U8 n)))
    (hl : Trusted.MirSemantics.getElem? ls lid = some (val (.ptr p)))
    (hit : Trusted.MirSemantics.getElem? tys idx = some USize)
    (hil : Trusted.MirSemantics.getElem? ls idx = some (val (.scalar ⟨.isize,false,bits⟩)))
    (hi : bits.toNat < n)
    (hp : p.allocId = some aid)
    (ha : findAllocation aid m.allocations = some a)
    (hlive : a.live = true)
    (hb : isInBounds a p.offsetBytes.toNat n = true)
    (hal : isAligned a p.offsetBytes.toNat 0 = true)
    (haddr : p.offsetBytes.toNat + bits.toNat < 2^64)
    (hload : loadIndirectV2 m U8 ⟨aid,p.offsetBytes.toNat+bits.toNat⟩ = .ok (some v)) :
    readPlaceV2 tys ls m false ⟨lid,[.deref,.index idx]⟩ =
      .ok (U8,some v,ls,m) := by
  unfold readPlaceV2
  rw [ht,hl]
  dsimp only
  rw [resolve_index tys ls m idx bits hit hil]
  change readDerefProjectedV2 ls m true (.array U8 n) (val (.ptr p))
    [.constantIndex bits.toNat (bits.toNat+1) false] = _
  have hproj : projectMemoryLayoutV2 (.array U8 n)
      [.constantIndex bits.toNat (bits.toNat+1) false] = .ok (U8,bits.toNat) := by
    unfold projectMemoryLayoutV2
    rw [constant_index bits.toNat n hi]
    change (Except.ok (U8,bits.toNat*1+0) : Except FaultKind (MirTy × Nat)) = _
    rw [Nat.mul_one,Nat.add_zero]
  unfold readDerefProjectedV2
  change (match projectMemoryLayoutV2 (.array U8 n)
      [.constantIndex bits.toNat (bits.toNat+1) false] with
    | .error k => _
    | .ok (leafTy,subOff) => _) = _
  rw [hproj]
  dsimp only
  rw [hp,show layoutOfTyV2 U8 = some ⟨1,0⟩ from rfl]
  dsimp only
  simp only [Bool.true_and,Bool.false_and,Bool.not_true,Bool.or_false]
  change (match findAllocation aid m.allocations with
    | none => .error .undefined
    | some a => if !isAligned a p.offsetBytes.toNat 0 ||
        (!a.live || !isInBounds a p.offsetBytes.toNat (n*1)) ||
        !Nat.blt (p.offsetBytes.toNat+bits.toNat) (2^64) then .error .undefined
      else match loadIndirectV2 m U8 ⟨aid,p.offsetBytes.toNat+bits.toNat⟩ with
        | .error k => .error k
        | .ok optVal => .ok (U8,optVal,ls,m) : Except FaultKind (MirTy × Option Val × List LocalSlot × MemoryState)) = _
  rw [ha]
  dsimp only
  rw [Nat.mul_one,hlive,hb,hal,show Nat.blt (p.offsetBytes.toNat+bits.toNat) (2^64) = true from Nat.blt_eq.mpr haddr]
  change (match loadIndirectV2 m U8 ⟨aid,p.offsetBytes.toNat+bits.toNat⟩ with
    | .error k => .error k | .ok optVal => .ok (U8,optVal,ls,m) : Except FaultKind (MirTy × Option Val × List LocalSlot × MemoryState)) = _
  rw [hload]

-- Projection and update of the immediate arrays used by body_0 do not
-- allocate, promote a stack slot, or modify any caller allocation.
theorem read_immediate_array_index (tys : List MirTy) (ls : List LocalSlot)
    (m : MemoryState) (lid idx n : Nat) (bits : BitVec 128)
    (vs : List Val) (v : Val)
    (ht : Trusted.MirSemantics.getElem? tys lid = some (.array U8 n))
    (hl : Trusted.MirSemantics.getElem? ls lid = some (val (.array vs)))
    (hit : Trusted.MirSemantics.getElem? tys idx = some USize)
    (hil : Trusted.MirSemantics.getElem? ls idx = some (val (.scalar ⟨.isize,false,bits⟩)))
    (hlen : vs.length = n) (hi : bits.toNat < n)
    (hv : Trusted.MirSemantics.getElem? vs bits.toNat = some v) :
    readPlaceV2 tys ls m false ⟨lid,[.index idx]⟩ = .ok (U8,some v,ls,m) := by
  unfold readPlaceV2
  rw [ht,hl]
  dsimp only
  rw [resolve_index tys ls m idx bits hit hil]
  change (match projectValFieldV2 (.array U8 n) (.array vs)
      [.constantIndex bits.toNat (bits.toNat+1) false] with
    | .error k => .error k | .ok (fty,fv) => .ok (fty,some fv,ls,m) :
      Except FaultKind (MirTy × Option Val × List LocalSlot × MemoryState)) = _
  unfold projectValFieldV2 projectOneElemV2
  dsimp only
  rw [hlen,show Nat.beq n n = true from Nat.beq_eq.mpr rfl]
  rw [constant_index _ _ hi]
  dsimp only
  rw [hv]
  rfl

theorem update_immediate_array (ls ls' : List LocalSlot) (m : MemoryState)
    (lid n i : Nat) (vs vs' : List Val) (old v : Val)
    (hlen : vs.length = n) (hi : i < n)
    (hv : Trusted.MirSemantics.getElem? vs i = some old)
    (hvs : Trusted.MirSemantics.setElem? vs i v = some vs')
    (hls : Trusted.MirSemantics.getElem? ls lid = some (val (.array vs)))
    (hset : Trusted.MirSemantics.setElem? ls lid (val (.array vs')) = some ls')
    (hcheck : checkValV2 v U8 = true) :
    writePlaceDestV2 ls m (.localProj lid (.array U8 n)
      [.constantIndex i (i+1) false]) U8 v = .ok (ls',m) := by
  unfold writePlaceDestV2
  rw [hcheck]
  dsimp only
  rw [hls]
  dsimp only [val]
  unfold updateValAtProjV2
  rw [hlen,show Nat.beq n n = true from Nat.beq_eq.mpr rfl]
  rw [constant_index _ _ hi]
  dsimp only
  rw [hv]
  simp only [Bool.not_true, Bool.false_eq_true, ↓reduceIte]
  have hu : updateValAtProjV2 U8 old [] v = .ok v := by
    unfold updateValAtProjV2
    rw [hcheck]
    rfl
  rw [hu]
  dsimp only
  rw [hvs]
  dsimp only
  rw [hset]

private theorem no_ref_ids (vs : List Val) : refAllocIdsArray U8 vs = [] := by
  induction vs with
  | nil => rfl
  | cons v vs ih =>
    cases v <;> change [] ++ refAllocIdsArray U8 vs = []
    <;> rw [ih] <;> rfl

private theorem no_ref_spans (vs : List Val) : refAccessSpansArray U8 vs = [] := by
  induction vs with
  | nil => rfl
  | cons v vs ih =>
    cases v <;> change [] ++ refAccessSpansArray U8 vs = []
    <;> rw [ih] <;> rfl

end AuthBinding.HeaderProof
