module prelude
public import Anneal.MirWp.V2Memory
public import Spec
public import Init.Data.List.Lemmas

@[expose] public section
namespace AuthBinding.Memory
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

/-- Resolve a dynamic usize index without changing locals or memory. -/
theorem resolve_byte_index {tys : List MirTy} {locals : List LocalSlot}
    {mem : MemoryState} {ix : Nat} {sv : ScalarVal}
    (ht : Trusted.MirSemantics.getElem? tys ix = some (.int .isize false))
    (hv : Trusted.MirSemantics.getElem? locals ix = some (.immediate (some (.scalar sv))))
    (hw : sv.width = .isize) (hs : sv.signed = false) :
    resolveIndexProjsV2 tys locals mem [.index ix] =
      .ok [.constantIndex sv.bits.toNat (sv.bits.toNat + 1) false] := by
  simp [resolveIndexProjsV2, readIndexLocalV2, ht, hv, hw, hs,
    IntWidth.beq, consResolvedProjV2]

/-- The slice projection bridge uses actual provenance, bounds and load results. -/
theorem read_slice_byte {tys : List MirTy} {locals : List LocalSlot}
    {mem : MemoryState} {sl ix aid : Nat} {p : PtrVal} {len : UInt64}
    {sv : ScalarVal} {a : Allocation} {v : Option Val}
    (ht : Trusted.MirSemantics.getElem? tys sl = some (.ref .shared (.slice (.int .i8 false))))
    (hv : Trusted.MirSemantics.getElem? locals sl = some (.immediate (some (.slicePtr p len))))
    (hit : Trusted.MirSemantics.getElem? tys ix = some (.int .isize false))
    (hiv : Trusted.MirSemantics.getElem? locals ix = some (.immediate (some (.scalar sv))))
    (hw : sv.width = .isize) (hs : sv.signed = false)
    (hi : sv.bits.toNat < len.toNat)
    (hp : p.allocId = some aid)
    (ha : findAllocation aid mem.allocations = some a)
    (hl : a.live = true)
    (hb : isInBounds a (p.offsetBytes.toNat + sv.bits.toNat) 1 = true)
    (hal : isAligned a (p.offsetBytes.toNat + sv.bits.toNat) 0 = true)
    (hload : loadIndirectV2 mem (.int .i8 false)
      ⟨aid, p.offsetBytes.toNat + sv.bits.toNat⟩ = .ok v) :
    readPlaceV2 tys locals mem false ⟨sl, [.deref, .index ix]⟩ =
      .ok (.int .i8 false, v, locals, mem) := by
  have hle : sv.bits.toNat + 1 ≤ len.toNat := Nat.add_one_le_iff.mpr hi
  have hidx := resolve_byte_index hit hiv hw hs (mem := mem)
  have hc : constantIndexOffset len.toNat sv.bits.toNat (sv.bits.toNat+1) false = .ok sv.bits.toNat := by
    unfold constantIndexOffset
    rw [show Nat.ble (sv.bits.toNat+1) len.toNat = true from Nat.ble_eq.mpr hle,
      show Nat.blt sv.bits.toNat len.toNat = true from Nat.blt_eq.mpr hi]
    rfl
  unfold readPlaceV2
  rw [ht, hv]
  dsimp only
  rw [hidx]
  change readDerefProjectedV2 locals mem true (.slice (.int .i8 false))
    (.immediate (some (.slicePtr p len)))
    [.constantIndex sv.bits.toNat (sv.bits.toNat+1) false] = _
  unfold readDerefProjectedV2
  change readDerefSliceV2 locals mem (.slice (.int .i8 false))
    (.immediate (some (.slicePtr p len)))
    [.constantIndex sv.bits.toNat (sv.bits.toNat+1) false] = _
  unfold readDerefSliceV2
  dsimp only
  unfold sliceElemAddrV2
  rw [show layoutOfTyV2 (.int .i8 false) = some ⟨1,0⟩ from rfl]
  dsimp only
  rw [hc]
  dsimp only
  rw [show projectMemoryLayoutV2 (.int .i8 false) [] = .ok (.int .i8 false,0) from rfl]
  dsimp only
  rw [hp]
  dsimp only
  rw [ha]
  dsimp only
  rw [Nat.mul_one, Nat.add_zero, hl, hb, hal]
  change (match loadIndirectV2 mem (.int .i8 false)
    ⟨aid,p.offsetBytes.toNat+sv.bits.toNat⟩ with
    | .error k => .error k
    | .ok optVal => .ok (.int .i8 false,optVal,locals,mem) : Except FaultKind (MirTy × Option Val × List LocalSlot × MemoryState)) = _
  rw [hload]

end AuthBinding.Memory
