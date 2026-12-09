module
prelude
public import EqualRangeEntry
public import GrantMemory
public import EqualRangeBytes
public import Anneal.InitLemmas
public import Init.Omega
public import Init.Data.UInt.Lemmas
set_option maxRecDepth 4096
set_option maxHeartbeats 2000000
set_option maxErrors 25
set_option linter.unusedVariables false
@[expose] public section
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
namespace GrantByteEquality.EqualRange
namespace Loop
private abbrev es (v : Val) : LocalSlot := .immediate (some v)
private abbrev eu : LocalSlot := .immediate none
private abbrev ed : LocalSlot := .dead
private abbrev U : MirTy := .int .isize false
private abbrev B : MirTy := .int .i8 false

private structure Data where
  ap : PtrVal
  bp : PtrVal
  al : UInt64
  bl : UInt64
  startA : Val
  startB : Val
  len : Val
  idx : Val
  next : Val
  sumA : Val
  sumB : Val
  byteA : UInt8
  byteB : UInt8
private abbrev Data.a (d : Data) : Val := .slicePtr d.ap d.al
private abbrev Data.b (d : Data) : Val := .slicePtr d.bp d.bl
private abbrev Data.sizeA (d : Data) : Val := usizeValue d.al.toNat
private abbrev Data.sizeB (d : Data) : Val := usizeValue d.bl.toNat
private abbrev Data.ba (d : Data) : Val := CallerBytes.byteVal d.byteA
private abbrev Data.bb (d : Data) : Val := CallerBytes.byteVal d.byteB

private def headLocals (a startA b startB len idx : Val) (metaA metaB : Option Val) : List LocalSlot :=
  [eu, es a, es startA, es b, es startB, es len] ++ List.replicate 21 ed ++
  [eu, es idx, es .unit, es .unit] ++ List.replicate 9 ed ++
  [.immediate metaA, eu] ++ List.replicate 4 ed ++
  [.immediate metaB, eu, eu, eu, ed, eu]

private structure Facts (d : Data) (m : MemoryState) (mismatch : Bool) : Prop where
  startATyped : checkValV2 d.startA U = true
  startBTyped : checkValV2 d.startB U = true
  lenTyped : checkValV2 d.len U = true
  idxTyped : checkValV2 d.idx U = true
  nextTyped : checkValV2 d.next U = true
  sumATyped : checkValV2 d.sumA U = true
  sumBTyped : checkValV2 d.sumB U = true
  loopCmp : evalBinOp .lt d.idx d.len = .ok (.bool true)
  addA : evalBinOp .add d.startA d.idx = .ok d.sumA
  addB : evalBinOp .add d.startB d.idx = .ok d.sumB
  boundA : evalBinOp .lt d.sumA d.sizeA = .ok (.bool true)
  boundB : evalBinOp .lt d.sumB d.sizeB = .ok (.bool true)
  cmpNe : evalBinOp .ne d.ba d.bb = .ok (.bool mismatch)
  inc : evalBinOp .add d.idx (usizeValue 1) = .ok d.next
  aRef : refValidInMem m .shared (.slice B) d.a = .ok ()
  bRef : refValidInMem m .shared (.slice B) d.b = .ok ()
  readA : ∀ ls, Trusted.MirSemantics.getElem? ls 1 = some (es d.a) →
    Trusted.MirSemantics.getElem? ls 37 = some (es d.sumA) →
    readPlaceV2 body.locals ls m false ⟨1,[.deref,.index 37]⟩ = .ok (B,some d.ba,ls,m)
  readB : ∀ ls, Trusted.MirSemantics.getElem? ls 3 = some (es d.b) →
    Trusted.MirSemantics.getElem? ls 43 = some (es d.sumB) →
    readPlaceV2 body.locals ls m false ⟨3,[.deref,.index 43]⟩ = .ok (B,some d.bb,ls,m)

private theorem rv_read {tys : List MirTy} {ls : List LocalSlot} {m : MemoryState} {pl : Place}
    {ty : MirTy} {v : Val}
    (hr : readPlaceV2 tys ls m false pl = .ok (ty,some v,ls,m)) :
    evalRvalueV2 tys ls m ty (.use (.copy pl)) = .ok (v,ls,m) := by
  dsimp only [evalRvalueV2, evalOperandToSlotV2]
  rw [hr]
  dsimp only
  rw [mirTy_beq_refl]
  rfl

private theorem byte_typed (b : UInt8) : checkValV2 (CallerBytes.byteVal b) B = true :=
  checkValV2_int_iff.mpr ⟨_,rfl,truncateBits_ofNat_of_lt .i8 b.toNat_lt⟩

private theorem size_typed (n : UInt64) : checkValV2 (usizeValue n.toNat) U = true :=
  checkValV2_int_iff.mpr ⟨_,rfl,truncateBits_ofNat_of_lt .isize (Anneal.InitLemmas.u64_toNat_lt n)⟩

private theorem metadata {ls : List LocalSlot} {m : MemoryState} {ptr : PtrVal} {len : UInt64} {lid : Nat}
    (hTy : Trusted.MirSemantics.getElem? body.locals lid = some Spec.bytesTy)
    (hSlot : Trusted.MirSemantics.getElem? ls lid = some (es (.slicePtr ptr len)))
    (hRef : refValidInMem m .shared (.slice B) (.slicePtr ptr len) = .ok ()) :
    evalRvalueV2 body.locals ls m U (.unaryOp .ptrMetadata (.copy ⟨lid,[]⟩)) =
      .ok (usizeValue len.toNat,ls,m) := by
  have hread := readPlaceV2_copy_local (mem := m) hTy hSlot (by rfl)
  dsimp only [evalRvalueV2, evalOperandToSlotV2]
  rw [hread]
  dsimp only [Spec.bytesTy, Spec.u8Ty]
  rw [hRef]
  dsimp only
  rw [truncateBits_ofNat_of_lt .isize (Anneal.InitLemmas.u64_toNat_lt len)]
  rfl


-- Ported verbatim from the checked generic AuthBinding.Memory bridge; kept
-- private here because that module currently imports the other target's Spec.
/-- Resolve a dynamic usize index without changing locals or memory. -/
private theorem resolve_byte_index {tys : List MirTy} {locals : List LocalSlot}
    {mem : MemoryState} {ix : Nat} {sv : ScalarVal}
    (ht : Trusted.MirSemantics.getElem? tys ix = some (.int .isize false))
    (hv : Trusted.MirSemantics.getElem? locals ix = some (.immediate (some (.scalar sv))))
    (hw : sv.width = .isize) (hs : sv.signed = false) :
    resolveIndexProjsV2 tys locals mem [.index ix] =
      .ok [.constantIndex sv.bits.toNat (sv.bits.toNat + 1) false] := by
  simp [resolveIndexProjsV2, readIndexLocalV2, ht, hv, hw, hs,
    IntWidth.beq, consResolvedProjV2]

/-- The slice projection bridge uses actual provenance, bounds and load results. -/
private theorem read_slice_byte {tys : List MirTy} {locals : List LocalSlot}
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

private theorem usize_nat {i : Nat} (hi : i < intWidthModulus .isize) :
    (BitVec.ofNat 128 i).toNat = i :=
  toNat_bvOfNat_128 (Nat.lt_of_lt_of_le hi (intWidthModulus_le_2_128 .isize))

private theorem usize_typed {i : Nat} (hi : i < intWidthModulus .isize) :
    checkValV2 (usizeValue i) U = true :=
  checkValV2_int_iff.mpr ⟨_,rfl,truncateBits_ofNat_of_lt .isize hi⟩

private theorem usize_add {a b : Nat} (ha : a < intWidthModulus .isize)
    (hb : b < intWidthModulus .isize) (hs : a+b < intWidthModulus .isize) :
    evalBinOp .add (usizeValue a) (usizeValue b) = .ok (usizeValue (a+b)) := by
  have hna := usize_nat ha
  have hnb := usize_nat hb
  have h := evalBinOp_add_unsigned_eq .isize
    (show (BitVec.ofNat 128 a).toNat < intWidthModulus .isize by rw [hna]; exact ha)
    (show (BitVec.ofNat 128 b).toNat < intWidthModulus .isize by rw [hnb]; exact hb)
  rw [hna,hnb] at h
  have hm : Nat.mod (a+b) (intWidthModulus .isize) = a+b := Anneal.InitLemmas.nat_mod_eq_of_lt hs
  rw [hm] at h
  exact h

private theorem usize_lt {a b : Nat} (ha : a < intWidthModulus .isize)
    (hb : b < intWidthModulus .isize) :
    evalBinOp .lt (usizeValue a) (usizeValue b) = .ok (.bool (decide (a<b))) := by
  have hna := usize_nat ha
  have hnb := usize_nat hb
  dsimp only [usizeValue]
  rw [(evalBinOp_cmp_eq .isize false _ _).2.2.1,
    decodeScalar_unsigned_of_lt (show (BitVec.ofNat 128 a).toNat < intWidthModulus .isize by rw [hna]; exact ha),
    decodeScalar_unsigned_of_lt (show (BitVec.ofNat 128 b).toNat < intWidthModulus .isize by rw [hnb]; exact hb),hna,hnb]
  simp only [Anneal.InitLemmas.int_ofNat_lt_iff]

private theorem byte_ne (a b : UInt8) :
    evalBinOp .ne (CallerBytes.byteVal a) (CallerBytes.byteVal b) =
      .ok (.bool (decide (a ≠ b))) := by
  dsimp only [CallerBytes.byteVal, GrantByteEqualityByteLoad.byteVal]
  have ha := usize_nat (Nat.lt_trans a.toNat_lt (by decide))
  have hb := usize_nat (Nat.lt_trans b.toNat_lt (by decide))
  rw [(evalBinOp_cmp_eq .i8 false _ _).2.1,
    decodeScalar_unsigned_of_lt (by rw [ha]; exact a.toNat_lt),
    decodeScalar_unsigned_of_lt (by rw [hb]; exact b.toNat_lt)]
  rw [ha,hb]
  apply congrArg Except.ok
  apply congrArg Val.bool
  apply Bool.eq_iff_iff.mpr
  simp only [bne_iff_ne, decide_eq_true_eq]
  constructor
  · intro h heq
    exact h (congrArg (fun v : UInt8 => Int.ofNat v.toNat) heq)
  · intro h heq
    exact h (UInt8.toNat_inj.mp (Int.ofNat.inj heq))


private theorem read_exact {cm : CallerMemory} {p : PtrVal} {len : UInt64}
    {bytes : Spec.Bytes} (hBytes : CallerBytes.BytesAt cm p len.toNat bytes)
    {ls : List LocalSlot} {sl ix j : Nat}
    (hTy : Trusted.MirSemantics.getElem? body.locals sl = some Spec.bytesTy)
    (hSlot : Trusted.MirSemantics.getElem? ls sl = some (es (.slicePtr p len)))
    (hITy : Trusted.MirSemantics.getElem? body.locals ix = some U)
    (hISlot : Trusted.MirSemantics.getElem? ls ix = some (es (usizeValue j)))
    (hj : j < len.toNat) :
    readPlaceV2 body.locals ls (entryMemoryWithCaller cm) false ⟨sl,[.deref,.index ix]⟩ =
      .ok (B,some (CallerBytes.byteVal ((bytes[j]?).getD 0)),ls,entryMemoryWithCaller cm) := by
  obtain ⟨aid,a,b,prov,hp,ha,hl,_,_,hb,hal,_,hraw,_,hload⟩ := hBytes.atByte j hj
  have hjb := Nat.lt_trans hj (Anneal.InitLemmas.u64_toNat_lt len)
  have hn := usize_nat hjb
  have he : (bytes[j]?).getD 0 = b := by rw [hraw]; rfl
  rw [he]
  apply read_slice_byte hTy hSlot hITy hISlot rfl rfl
  · rw [hn]; exact hj
  · exact hp
  · exact ha
  · exact hl
  · simpa only [hn] using hb
  · simpa only [hn] using hal
  · simpa only [hn] using hload

private def iterSlots (d : Data) (metaA metaB : Option Val) (mismatch : Bool) : Nat → List LocalSlot
  | 0 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 1 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 2 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 3 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, es (d.idx), ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 4 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, es (d.idx), eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 5 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, es (d.idx), es (d.len), ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 6 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, es (.bool true), eu, eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 7 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 8 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 9 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 10 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 11 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 12 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 13 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, eu, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 14 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, eu, eu, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 15 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, eu, es (d.startA), ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 16 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, eu, es (d.startA), eu, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 17 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, eu, es (d.startA), es (d.idx), .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 18 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), eu, eu, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 19 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), eu, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 20 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 21 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 22 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, es (.bool true), ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 23 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 24 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 25 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 26 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, eu, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 27 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, eu, eu, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 28 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, eu, es (d.startB), ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 29 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, eu, es (d.startB), eu, .immediate metaB, eu, eu, eu, ed, eu]
  | 30 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, eu, es (d.startB), es (d.idx), .immediate metaB, eu, eu, eu, ed, eu]
  | 31 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), eu, eu, .immediate metaB, eu, eu, eu, ed, eu]
  | 32 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), eu, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 33 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 34 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 35 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, es (.bool true), eu, eu, ed, eu]
  | 36 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 37 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, es (d.bb), es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 38 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, es (.bool mismatch), eu, es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 39 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | _ => []
private def iterPC (mismatch : Bool) : Nat → Nat × Nat
  | 0 => (14, 0)
  | 1 => (14, 1)
  | 2 => (14, 2)
  | 3 => (14, 3)
  | 4 => (14, 4)
  | 5 => (14, 5)
  | 6 => (14, 6)
  | 7 => (15, 0)
  | 8 => (15, 1)
  | 9 => (15, 2)
  | 10 => (15, 3)
  | 11 => (15, 4)
  | 12 => (15, 5)
  | 13 => (15, 6)
  | 14 => (15, 7)
  | 15 => (15, 8)
  | 16 => (15, 9)
  | 17 => (15, 10)
  | 18 => (15, 11)
  | 19 => (15, 12)
  | 20 => (15, 13)
  | 21 => (15, 14)
  | 22 => (15, 15)
  | 23 => (16, 0)
  | 24 => (16, 1)
  | 25 => (16, 2)
  | 26 => (16, 3)
  | 27 => (16, 4)
  | 28 => (16, 5)
  | 29 => (16, 6)
  | 30 => (16, 7)
  | 31 => (16, 8)
  | 32 => (16, 9)
  | 33 => (16, 10)
  | 34 => (16, 11)
  | 35 => (16, 12)
  | 36 => (17, 0)
  | 37 => (17, 1)
  | 38 => (17, 2)
  | 39 => ((if mismatch then 18 else 19), 0)
  | _ => (21,0)
private noncomputable def iterState (cm : CallerMemory) (m : MemoryState)
    (d : Data) (metaA metaB : Option Val) (mismatch : Bool) (k : Nat) : State :=
  stateAt cm m (iterPC mismatch k).1 (iterPC mismatch k).2 (iterSlots d metaA metaB mismatch k)
private theorem iter_run (cm : CallerMemory) (m : MemoryState)
    (d : Data) (metaA metaB : Option Val) (mismatch : Bool) (h : Facts d m mismatch) :
    RunsToV2 program (iterState cm m d metaA metaB mismatch 0)
      (iterState cm m d metaA metaB mismatch 39) := by
  have s0 : evalStepV2 program (iterState cm m d metaA metaB mismatch 0) = .step (iterState cm m d metaA metaB mismatch 1) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s1 : evalStepV2 program (iterState cm m d metaA metaB mismatch 1) = .step (iterState cm m d metaA metaB mismatch 2) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s2 : evalStepV2 program (iterState cm m d metaA metaB mismatch 2) = .step (iterState cm m d metaA metaB mismatch 3) := by
    apply evalStepV2_assign_local (body := body) (lid := 32) (ty := U) (rv := (.use (.copy ⟨28,[]⟩))) (v := d.idx)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok (h.idxTyped) rfl rfl
  have s3 : evalStepV2 program (iterState cm m d metaA metaB mismatch 3) = .step (iterState cm m d metaA metaB mismatch 4) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s4 : evalStepV2 program (iterState cm m d metaA metaB mismatch 4) = .step (iterState cm m d metaA metaB mismatch 5) := by
    apply evalStepV2_assign_local (body := body) (lid := 33) (ty := U) (rv := (.use (.copy ⟨5,[]⟩))) (v := d.len)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok (h.lenTyped) rfl rfl
  have s5 : evalStepV2 program (iterState cm m d metaA metaB mismatch 5) = .step (iterState cm m d metaA metaB mismatch 6) := by
    apply evalStepV2_assign_local (body := body) (lid := 31) (ty := .bool) (rv := (.binaryOp .lt (.move ⟨32,[]⟩) (.move ⟨33,[]⟩))) (v := .bool true) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (iterSlots d metaA metaB mismatch 5) m (.move ⟨32,[]⟩) = .ok ((d.idx),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, es (d.len), ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, es (d.len), ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu] m (.move ⟨33,[]⟩) = .ok ((d.len),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.loopCmp]
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s6 : evalStepV2 program (iterState cm m d metaA metaB mismatch 6) = .step (iterState cm m d metaA metaB mismatch 7) := by
    rfl
  have s7 : evalStepV2 program (iterState cm m d metaA metaB mismatch 7) = .step (iterState cm m d metaA metaB mismatch 8) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s8 : evalStepV2 program (iterState cm m d metaA metaB mismatch 8) = .step (iterState cm m d metaA metaB mismatch 9) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s9 : evalStepV2 program (iterState cm m d metaA metaB mismatch 9) = .step (iterState cm m d metaA metaB mismatch 10) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s10 : evalStepV2 program (iterState cm m d metaA metaB mismatch 10) = .step (iterState cm m d metaA metaB mismatch 11) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s11 : evalStepV2 program (iterState cm m d metaA metaB mismatch 11) = .step (iterState cm m d metaA metaB mismatch 12) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s12 : evalStepV2 program (iterState cm m d metaA metaB mismatch 12) = .step (iterState cm m d metaA metaB mismatch 13) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s13 : evalStepV2 program (iterState cm m d metaA metaB mismatch 13) = .step (iterState cm m d metaA metaB mismatch 14) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s14 : evalStepV2 program (iterState cm m d metaA metaB mismatch 14) = .step (iterState cm m d metaA metaB mismatch 15) := by
    apply evalStepV2_assign_local (body := body) (lid := 38) (ty := U) (rv := (.use (.copy ⟨2,[]⟩))) (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok (h.startATyped) rfl rfl
  have s15 : evalStepV2 program (iterState cm m d metaA metaB mismatch 15) = .step (iterState cm m d metaA metaB mismatch 16) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s16 : evalStepV2 program (iterState cm m d metaA metaB mismatch 16) = .step (iterState cm m d metaA metaB mismatch 17) := by
    apply evalStepV2_assign_local (body := body) (lid := 39) (ty := U) (rv := (.use (.copy ⟨28,[]⟩))) (v := d.idx)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok (h.idxTyped) rfl rfl
  have s17 : evalStepV2 program (iterState cm m d metaA metaB mismatch 17) = .step (iterState cm m d metaA metaB mismatch 18) := by
    apply evalStepV2_assign_local (body := body) (lid := 37) (ty := U) (rv := (.binaryOp .add (.move ⟨38,[]⟩) (.move ⟨39,[]⟩))) (v := d.sumA) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, eu, eu, eu, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (iterSlots d metaA metaB mismatch 17) m (.move ⟨38,[]⟩) = .ok ((d.startA),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, eu, eu, es (d.idx), .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, eu, eu, es (d.idx), .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu] m (.move ⟨39,[]⟩) = .ok ((d.idx),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, eu, eu, eu, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.addA]
    · exact writePlaceDestV2_immediate_ok (h.sumATyped) rfl rfl
  have s18 : evalStepV2 program (iterState cm m d metaA metaB mismatch 18) = .step (iterState cm m d metaA metaB mismatch 19) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s19 : evalStepV2 program (iterState cm m d metaA metaB mismatch 19) = .step (iterState cm m d metaA metaB mismatch 20) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s20 : evalStepV2 program (iterState cm m d metaA metaB mismatch 20) = .step (iterState cm m d metaA metaB mismatch 21) := by
    apply evalStepV2_assign_local (body := body) (lid := 40) (ty := U) (rv := (.unaryOp .ptrMetadata (.copy ⟨1,[]⟩))) (v := d.sizeA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact metadata rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok (size_typed d.al) rfl rfl
  have s21 : evalStepV2 program (iterState cm m d metaA metaB mismatch 21) = .step (iterState cm m d metaA metaB mismatch 22) := by
    apply evalStepV2_assign_local (body := body) (lid := 41) (ty := .bool) (rv := (.binaryOp .lt (.copy ⟨37,[]⟩) (.copy ⟨40,[]⟩))) (v := .bool true) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (iterSlots d metaA metaB mismatch 21) m (.copy ⟨37,[]⟩) = .ok ((d.sumA),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu] m (.copy ⟨40,[]⟩) = .ok (d.sizeA,[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.boundA]
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s22 : evalStepV2 program (iterState cm m d metaA metaB mismatch 22) = .step (iterState cm m d metaA metaB mismatch 23) := by
    rfl
  have s23 : evalStepV2 program (iterState cm m d metaA metaB mismatch 23) = .step (iterState cm m d metaA metaB mismatch 24) := by
    apply evalStepV2_assign_local (body := body) (lid := 36) (ty := B) (rv := (.use (.copy ⟨1,[.deref,.index 37]⟩))) (v := d.ba)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact rv_read (h.readA _ rfl rfl)
    · exact writePlaceDestV2_immediate_ok (byte_typed d.byteA) rfl rfl
  have s24 : evalStepV2 program (iterState cm m d metaA metaB mismatch 24) = .step (iterState cm m d metaA metaB mismatch 25) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s25 : evalStepV2 program (iterState cm m d metaA metaB mismatch 25) = .step (iterState cm m d metaA metaB mismatch 26) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s26 : evalStepV2 program (iterState cm m d metaA metaB mismatch 26) = .step (iterState cm m d metaA metaB mismatch 27) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s27 : evalStepV2 program (iterState cm m d metaA metaB mismatch 27) = .step (iterState cm m d metaA metaB mismatch 28) := by
    apply evalStepV2_assign_local (body := body) (lid := 44) (ty := U) (rv := (.use (.copy ⟨4,[]⟩))) (v := d.startB)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok (h.startBTyped) rfl rfl
  have s28 : evalStepV2 program (iterState cm m d metaA metaB mismatch 28) = .step (iterState cm m d metaA metaB mismatch 29) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s29 : evalStepV2 program (iterState cm m d metaA metaB mismatch 29) = .step (iterState cm m d metaA metaB mismatch 30) := by
    apply evalStepV2_assign_local (body := body) (lid := 45) (ty := U) (rv := (.use (.copy ⟨28,[]⟩))) (v := d.idx)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok (h.idxTyped) rfl rfl
  have s30 : evalStepV2 program (iterState cm m d metaA metaB mismatch 30) = .step (iterState cm m d metaA metaB mismatch 31) := by
    apply evalStepV2_assign_local (body := body) (lid := 43) (ty := U) (rv := (.binaryOp .add (.move ⟨44,[]⟩) (.move ⟨45,[]⟩))) (v := d.sumB) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, eu, eu, eu, .immediate metaB, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (iterSlots d metaA metaB mismatch 30) m (.move ⟨44,[]⟩) = .ok ((d.startB),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, eu, eu, es (d.idx), .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, eu, eu, es (d.idx), .immediate metaB, eu, eu, eu, ed, eu] m (.move ⟨45,[]⟩) = .ok ((d.idx),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, eu, eu, eu, .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.addB]
    · exact writePlaceDestV2_immediate_ok (h.sumBTyped) rfl rfl
  have s31 : evalStepV2 program (iterState cm m d metaA metaB mismatch 31) = .step (iterState cm m d metaA metaB mismatch 32) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s32 : evalStepV2 program (iterState cm m d metaA metaB mismatch 32) = .step (iterState cm m d metaA metaB mismatch 33) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s33 : evalStepV2 program (iterState cm m d metaA metaB mismatch 33) = .step (iterState cm m d metaA metaB mismatch 34) := by
    apply evalStepV2_assign_local (body := body) (lid := 46) (ty := U) (rv := (.unaryOp .ptrMetadata (.copy ⟨3,[]⟩))) (v := d.sizeB)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact metadata rfl rfl h.bRef
    · exact writePlaceDestV2_immediate_ok (size_typed d.bl) rfl rfl
  have s34 : evalStepV2 program (iterState cm m d metaA metaB mismatch 34) = .step (iterState cm m d metaA metaB mismatch 35) := by
    apply evalStepV2_assign_local (body := body) (lid := 47) (ty := .bool) (rv := (.binaryOp .lt (.copy ⟨43,[]⟩) (.copy ⟨46,[]⟩))) (v := .bool true) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (iterSlots d metaA metaB mismatch 34) m (.copy ⟨43,[]⟩) = .ok ((d.sumB),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu],m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu] m (.copy ⟨46,[]⟩) = .ok (d.sizeB,[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, es (d.ba), es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu],m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.boundB]
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s35 : evalStepV2 program (iterState cm m d metaA metaB mismatch 35) = .step (iterState cm m d metaA metaB mismatch 36) := by
    rfl
  have s36 : evalStepV2 program (iterState cm m d metaA metaB mismatch 36) = .step (iterState cm m d metaA metaB mismatch 37) := by
    apply evalStepV2_assign_local (body := body) (lid := 42) (ty := B) (rv := (.use (.copy ⟨3,[.deref,.index 43]⟩))) (v := d.bb)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact rv_read (h.readB _ rfl rfl)
    · exact writePlaceDestV2_immediate_ok (byte_typed d.byteB) rfl rfl
  have s37 : evalStepV2 program (iterState cm m d metaA metaB mismatch 37) = .step (iterState cm m d metaA metaB mismatch 38) := by
    apply evalStepV2_assign_local (body := body) (lid := 35) (ty := .bool) (rv := (.binaryOp .ne (.move ⟨36,[]⟩) (.move ⟨42,[]⟩))) (v := .bool mismatch) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (iterSlots d metaA metaB mismatch 37) m (.move ⟨36,[]⟩) = .ok ((d.ba),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, es (d.bb), es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu],m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, es (d.bb), es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu] m (.move ⟨42,[]⟩) = .ok ((d.bb),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu],m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.cmpNe]
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s38 : evalStepV2 program (iterState cm m d metaA metaB mismatch 38) = .step (iterState cm m d metaA metaB mismatch 39) := by
    cases mismatch <;> rfl
  exact .step s0 (.step s1 (.step s2 (.step s3 (.step s4 (.step s5 (.step s6 (.step s7 (.step s8 (.step s9 (.step s10 (.step s11 (.step s12 (.step s13 (.step s14 (.step s15 (.step s16 (.step s17 (.step s18 (.step s19 (.step s20 (.step s21 (.step s22 (.step s23 (.step s24 (.step s25 (.step s26 (.step s27 (.step s28 (.step s29 (.step s30 (.step s31 (.step s32 (.step s33 (.step s34 (.step s35 (.step s36 (.step s37 (.step s38 (.refl _)))))))))))))))))))))))))))))))))))))))

private def incSlots (d : Data) (metaA metaB : Option Val) (mismatch : Bool) : Nat → List LocalSlot
  | 0 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 1 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, eu, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 2 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 3 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 4 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 5 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es (.unit), eu, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 6 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es (.unit), ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 7 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 8 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es (d.next), es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 9 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es (d.next), es .unit, es (.unit), eu, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 10 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es (d.next), es .unit, es (.unit), ed, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 11 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es (d.next), es .unit, es (.unit), ed, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | _ => []
private def incPC (mismatch : Bool) : Nat → Nat × Nat
  | 0 => (19, 0)
  | 1 => (19, 1)
  | 2 => (19, 2)
  | 3 => (19, 3)
  | 4 => (19, 4)
  | 5 => (19, 5)
  | 6 => (19, 6)
  | 7 => (19, 7)
  | 8 => (19, 8)
  | 9 => (19, 9)
  | 10 => (19, 10)
  | 11 => (14, 0)
  | _ => (21,0)
private noncomputable def incState (cm : CallerMemory) (m : MemoryState)
    (d : Data) (metaA metaB : Option Val) (mismatch : Bool) (k : Nat) : State :=
  stateAt cm m (incPC mismatch k).1 (incPC mismatch k).2 (incSlots d metaA metaB mismatch k)
private theorem inc_run (cm : CallerMemory) (m : MemoryState)
    (d : Data) (metaA metaB : Option Val) (mismatch : Bool) (h : Facts d m mismatch) :
    RunsToV2 program (incState cm m d metaA metaB mismatch 0)
      (incState cm m d metaA metaB mismatch 11) := by
  have s0 : evalStepV2 program (incState cm m d metaA metaB mismatch 0) = .step (incState cm m d metaA metaB mismatch 1) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s1 : evalStepV2 program (incState cm m d metaA metaB mismatch 1) = .step (incState cm m d metaA metaB mismatch 2) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s2 : evalStepV2 program (incState cm m d metaA metaB mismatch 2) = .step (incState cm m d metaA metaB mismatch 3) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s3 : evalStepV2 program (incState cm m d metaA metaB mismatch 3) = .step (incState cm m d metaA metaB mismatch 4) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s4 : evalStepV2 program (incState cm m d metaA metaB mismatch 4) = .step (incState cm m d metaA metaB mismatch 5) := by
    apply evalStepV2_assign_local (body := body) (lid := 34) (ty := .unit) (rv := (.use (.constant ⟨.unit,.zeroSized⟩))) (v := .unit)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s5 : evalStepV2 program (incState cm m d metaA metaB mismatch 5) = .step (incState cm m d metaA metaB mismatch 6) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s6 : evalStepV2 program (incState cm m d metaA metaB mismatch 6) = .step (incState cm m d metaA metaB mismatch 7) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s7 : evalStepV2 program (incState cm m d metaA metaB mismatch 7) = .step (incState cm m d metaA metaB mismatch 8) := by
    apply evalStepV2_assign_local (body := body) (lid := 28) (ty := U) (rv := (.binaryOp .add (.copy ⟨28,[]⟩) (.constant ⟨U,.scalar (BitVec.ofNat 128 1)⟩))) (v := d.next) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (incSlots d metaA metaB mismatch 7) m (.copy ⟨28,[]⟩) = .ok (d.idx,[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu],m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu] m (.constant ⟨U,.scalar (BitVec.ofNat 128 1)⟩) = .ok (usizeValue 1,[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu],m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.inc]
    · exact writePlaceDestV2_immediate_ok (h.nextTyped) rfl rfl
  have s8 : evalStepV2 program (incState cm m d metaA metaB mismatch 8) = .step (incState cm m d metaA metaB mismatch 9) := by
    apply evalStepV2_assign_local (body := body) (lid := 30) (ty := .unit) (rv := (.use (.constant ⟨.unit,.zeroSized⟩))) (v := .unit)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s9 : evalStepV2 program (incState cm m d metaA metaB mismatch 9) = .step (incState cm m d metaA metaB mismatch 10) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s10 : evalStepV2 program (incState cm m d metaA metaB mismatch 10) = .step (incState cm m d metaA metaB mismatch 11) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  exact .step s0 (.step s1 (.step s2 (.step s3 (.step s4 (.step s5 (.step s6 (.step s7 (.step s8 (.step s9 (.step s10 (.refl _)))))))))))

private def misSlots (d : Data) (metaA metaB : Option Val) (mismatch : Bool) : Nat → List LocalSlot
  | 0 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, eu, es (d.sumB), ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 1 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, eu, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 2 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, es (d.sumA), ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 3 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, eu, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 4 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 5 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, eu, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 6 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 7 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 8 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 9 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 10 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | 11 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, es d.sizeA, eu, ed, ed, ed, ed, es d.sizeB, eu, eu, eu, ed, eu]
  | _ => []
private def misPC (mismatch : Bool) : Nat → Nat × Nat
  | 0 => (18, 0)
  | 1 => (18, 1)
  | 2 => (18, 2)
  | 3 => (18, 3)
  | 4 => (18, 4)
  | 5 => (18, 5)
  | 6 => (18, 6)
  | 7 => (18, 7)
  | 8 => (18, 8)
  | 9 => (18, 9)
  | 10 => (18, 10)
  | 11 => (21, 0)
  | _ => (21,0)
private noncomputable def misState (cm : CallerMemory) (m : MemoryState)
    (d : Data) (metaA metaB : Option Val) (mismatch : Bool) (k : Nat) : State :=
  stateAt cm m (misPC mismatch k).1 (misPC mismatch k).2 (misSlots d metaA metaB mismatch k)
private theorem mis_run (cm : CallerMemory) (m : MemoryState)
    (d : Data) (metaA metaB : Option Val) (mismatch : Bool) (h : Facts d m mismatch) :
    RunsToV2 program (misState cm m d metaA metaB mismatch 0)
      (misState cm m d metaA metaB mismatch 11) := by
  have s0 : evalStepV2 program (misState cm m d metaA metaB mismatch 0) = .step (misState cm m d metaA metaB mismatch 1) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s1 : evalStepV2 program (misState cm m d metaA metaB mismatch 1) = .step (misState cm m d metaA metaB mismatch 2) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s2 : evalStepV2 program (misState cm m d metaA metaB mismatch 2) = .step (misState cm m d metaA metaB mismatch 3) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s3 : evalStepV2 program (misState cm m d metaA metaB mismatch 3) = .step (misState cm m d metaA metaB mismatch 4) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s4 : evalStepV2 program (misState cm m d metaA metaB mismatch 4) = .step (misState cm m d metaA metaB mismatch 5) := by
    apply evalStepV2_assign_local (body := body) (lid := 0) (ty := .bool) (rv := (.use (.constant ⟨.bool,.scalar (BitVec.ofNat 128 0)⟩))) (v := .bool false)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s5 : evalStepV2 program (misState cm m d metaA metaB mismatch 5) = .step (misState cm m d metaA metaB mismatch 6) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s6 : evalStepV2 program (misState cm m d metaA metaB mismatch 6) = .step (misState cm m d metaA metaB mismatch 7) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s7 : evalStepV2 program (misState cm m d metaA metaB mismatch 7) = .step (misState cm m d metaA metaB mismatch 8) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s8 : evalStepV2 program (misState cm m d metaA metaB mismatch 8) = .step (misState cm m d metaA metaB mismatch 9) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s9 : evalStepV2 program (misState cm m d metaA metaB mismatch 9) = .step (misState cm m d metaA metaB mismatch 10) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s10 : evalStepV2 program (misState cm m d metaA metaB mismatch 10) = .step (misState cm m d metaA metaB mismatch 11) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  exact .step s0 (.step s1 (.step s2 (.step s3 (.step s4 (.step s5 (.step s6 (.step s7 (.step s8 (.step s9 (.step s10 (.refl _)))))))))))

private def exhaustSlots (d : Data) (metaA metaB : Option Val) (mismatch : Bool) : Nat → List LocalSlot
  | 0 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 1 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 2 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 3 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, es (d.idx), ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 4 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, es (d.idx), eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 5 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, es (d.idx), es (d.len), ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 6 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 7 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 8 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 9 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 10 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, es .unit, eu]
  | 11 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es (.unit), es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, es .unit, eu]
  | 12 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es (.unit), es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 13 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es (.unit), es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 14 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 15 => [es (.bool true), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 16 => [es (.bool true), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | 17 => [es (.bool true), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]
  | _ => []
private def exhaustPC (mismatch : Bool) : Nat → Nat × Nat
  | 0 => (14, 0)
  | 1 => (14, 1)
  | 2 => (14, 2)
  | 3 => (14, 3)
  | 4 => (14, 4)
  | 5 => (14, 5)
  | 6 => (14, 6)
  | 7 => (20, 0)
  | 8 => (20, 1)
  | 9 => (20, 2)
  | 10 => (20, 3)
  | 11 => (20, 4)
  | 12 => (20, 5)
  | 13 => (20, 6)
  | 14 => (20, 7)
  | 15 => (20, 8)
  | 16 => (20, 9)
  | 17 => (21, 0)
  | _ => (21,0)
private noncomputable def exhaustState (cm : CallerMemory) (m : MemoryState)
    (d : Data) (metaA metaB : Option Val) (mismatch : Bool) (k : Nat) : State :=
  stateAt cm m (exhaustPC mismatch k).1 (exhaustPC mismatch k).2 (exhaustSlots d metaA metaB mismatch k)
private theorem exhaust_run (cm : CallerMemory) (m : MemoryState)
    (d : Data) (metaA metaB : Option Val) (mismatch : Bool) (hIdx : checkValV2 d.idx U = true) (hLen : checkValV2 d.len U = true) (hCmp : evalBinOp .lt d.idx d.len = .ok (.bool false)) :
    RunsToV2 program (exhaustState cm m d metaA metaB mismatch 0)
      (exhaustState cm m d metaA metaB mismatch 17) := by
  have s0 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 0) = .step (exhaustState cm m d metaA metaB mismatch 1) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s1 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 1) = .step (exhaustState cm m d metaA metaB mismatch 2) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s2 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 2) = .step (exhaustState cm m d metaA metaB mismatch 3) := by
    apply evalStepV2_assign_local (body := body) (lid := 32) (ty := U) (rv := (.use (.copy ⟨28,[]⟩))) (v := d.idx)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok (hIdx) rfl rfl
  have s3 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 3) = .step (exhaustState cm m d metaA metaB mismatch 4) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s4 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 4) = .step (exhaustState cm m d metaA metaB mismatch 5) := by
    apply evalStepV2_assign_local (body := body) (lid := 33) (ty := U) (rv := (.use (.copy ⟨5,[]⟩))) (v := d.len)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok (hLen) rfl rfl
  have s5 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 5) = .step (exhaustState cm m d metaA metaB mismatch 6) := by
    apply evalStepV2_assign_local (body := body) (lid := 31) (ty := .bool) (rv := (.binaryOp .lt (.move ⟨32,[]⟩) (.move ⟨33,[]⟩))) (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (exhaustSlots d metaA metaB mismatch 5) m (.move ⟨32,[]⟩) = .ok ((d.idx),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, es (d.len), ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, es (d.len), ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu] m (.move ⟨33,[]⟩) = .ok ((d.len),[eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es d.idx, es .unit, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, .immediate metaA, eu, ed, ed, ed, ed, .immediate metaB, eu, eu, eu, ed, eu],m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [hCmp]
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s6 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 6) = .step (exhaustState cm m d metaA metaB mismatch 7) := by
    rfl
  have s7 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 7) = .step (exhaustState cm m d metaA metaB mismatch 8) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s8 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 8) = .step (exhaustState cm m d metaA metaB mismatch 9) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s9 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 9) = .step (exhaustState cm m d metaA metaB mismatch 10) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s10 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 10) = .step (exhaustState cm m d metaA metaB mismatch 11) := by
    apply evalStepV2_assign_local (body := body) (lid := 29) (ty := .unit) (rv := (.use (.constant ⟨.unit,.zeroSized⟩))) (v := .unit)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s11 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 11) = .step (exhaustState cm m d metaA metaB mismatch 12) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s12 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 12) = .step (exhaustState cm m d metaA metaB mismatch 13) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s13 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 13) = .step (exhaustState cm m d metaA metaB mismatch 14) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s14 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 14) = .step (exhaustState cm m d metaA metaB mismatch 15) := by
    apply evalStepV2_assign_local (body := body) (lid := 0) (ty := .bool) (rv := (.use (.constant ⟨.bool,.scalar (BitVec.ofNat 128 1)⟩))) (v := .bool true)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok (rfl) rfl rfl
  have s15 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 15) = .step (exhaustState cm m d metaA metaB mismatch 16) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s16 : evalStepV2 program (exhaustState cm m d metaA metaB mismatch 16) = .step (exhaustState cm m d metaA metaB mismatch 17) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  exact .step s0 (.step s1 (.step s2 (.step s3 (.step s4 (.step s5 (.step s6 (.step s7 (.step s8 (.step s9 (.step s10 (.step s11 (.step s12 (.step s13 (.step s14 (.step s15 (.step s16 (.refl _)))))))))))))))))


private def mkData (ap bp : PtrVal) (al bl : UInt64) (sa sb n i : Nat)
    (a b : Spec.Bytes) : Data :=
  ⟨ap,bp,al,bl,usizeValue sa,usizeValue sb,usizeValue n,usizeValue i,
    usizeValue (i+1),usizeValue (sa+i),usizeValue (sb+i),
    (a[sa+i]?).getD 0,(b[sb+i]?).getD 0⟩

private theorem canonical_facts (cm : CallerMemory)
    (ap bp : PtrVal) (al bl : UInt64) (sa sb n i : Nat) (a b : Spec.Bytes)
    (hRefA : refValidInMem (entryMemoryWithCaller cm) .shared (.slice B) (.slicePtr ap al) = .ok ())
    (hRefB : refValidInMem (entryMemoryWithCaller cm) .shared (.slice B) (.slicePtr bp bl) = .ok ())
    (hAtA : CallerBytes.BytesAt cm ap al.toNat a)
    (hAtB : CallerBytes.BytesAt cm bp bl.toNat b)
    (hFitsA : sa ≤ al.toNat ∧ n ≤ al.toNat-sa)
    (hFitsB : sb ≤ bl.toNat ∧ n ≤ bl.toNat-sb)
    (hi : i < n) (mismatch : Bool)
    (hNe : decide ((a[sa+i]?).getD 0 ≠ (b[sb+i]?).getD 0) = mismatch) :
    Facts (mkData ap bp al bl sa sb n i a b) (entryMemoryWithCaller cm) mismatch := by
  have ha : al.toNat < intWidthModulus .isize := Anneal.InitLemmas.u64_toNat_lt al
  have hb : bl.toNat < intWidthModulus .isize := Anneal.InitLemmas.u64_toNat_lt bl
  have hsa : sa < intWidthModulus .isize := Nat.lt_of_le_of_lt hFitsA.1 ha
  have hsb : sb < intWidthModulus .isize := Nat.lt_of_le_of_lt hFitsB.1 hb
  have hn : n < intWidthModulus .isize := Nat.lt_of_le_of_lt
    (Nat.le_trans hFitsA.2 (Nat.sub_le _ _)) ha
  have hib : i < intWidthModulus .isize := Nat.lt_trans hi hn
  have hinext : i+1 < intWidthModulus .isize := Nat.lt_of_le_of_lt hi hn
  have hia : sa+i < al.toNat := by omega
  have hib' : sb+i < bl.toNat := by omega
  have hsumA := Nat.lt_trans hia ha
  have hsumB := Nat.lt_trans hib' hb
  refine ⟨usize_typed hsa,usize_typed hsb,usize_typed hn,usize_typed hib,
    usize_typed hinext,usize_typed hsumA,usize_typed hsumB,?_,
    usize_add hsa hib hsumA,usize_add hsb hib hsumB,?_,?_,?_,
    usize_add hib (by decide) hinext,hRefA,hRefB,?_,?_⟩
  · change evalBinOp .lt (usizeValue i) (usizeValue n) = .ok (.bool true)
    rw [usize_lt hib hn,decide_eq_true hi]
  · change evalBinOp .lt (usizeValue (sa+i)) (usizeValue al.toNat) = .ok (.bool true)
    rw [usize_lt hsumA ha,decide_eq_true hia]
  · change evalBinOp .lt (usizeValue (sb+i)) (usizeValue bl.toNat) = .ok (.bool true)
    rw [usize_lt hsumB hb,decide_eq_true hib']
  · change evalBinOp .ne (CallerBytes.byteVal ((a[sa+i]?).getD 0))
      (CallerBytes.byteVal ((b[sb+i]?).getD 0)) = .ok (.bool mismatch)
    rw [byte_ne,hNe]
  · intro ls hs hx
    exact read_exact hAtA rfl hs rfl hx hia
  · intro ls hs hx
    exact read_exact hAtB rfl hs rfl hx hib'

private theorem loop_total (cm : CallerMemory) (hCM : validCallerMemory cm = true)
    (ap bp : PtrVal) (al bl : UInt64) (sa sb n : Nat) (a b : Spec.Bytes)
    (hRefA : refValidInMem (entryMemoryWithCaller cm) .shared (.slice B) (.slicePtr ap al) = .ok ())
    (hRefB : refValidInMem (entryMemoryWithCaller cm) .shared (.slice B) (.slicePtr bp bl) = .ok ())
    (hAtA : CallerBytes.BytesAt cm ap al.toNat a)
    (hAtB : CallerBytes.BytesAt cm bp bl.toNat b)
    (hFitsA : sa ≤ al.toNat ∧ n ≤ al.toNat-sa)
    (hFitsB : sb ≤ bl.toNat ∧ n ≤ bl.toNat-sb)
    (k : Nat) : ∀ i, i+k=n → ∀ metaA metaB,
    ∃ accepted : Bool,
      RunsV2 program (fun out => out = .returned ⟨.bool accepted,cm⟩)
        (stateAt cm (entryMemoryWithCaller cm) 14 0
          (headLocals (.slicePtr ap al) (usizeValue sa) (.slicePtr bp bl)
            (usizeValue sb) (usizeValue n) (usizeValue i) metaA metaB)) ∧
      (accepted = true ↔ ∀ j, i ≤ j → j < n →
        (a[sa+j]?).getD 0 = (b[sb+j]?).getD 0) := by
  have hn : n < intWidthModulus .isize := Nat.lt_of_le_of_lt
    (Nat.le_trans hFitsA.2 (Nat.sub_le _ _)) (Anneal.InitLemmas.u64_toNat_lt al)
  induction k with
  | zero =>
    intro i hsum metaA metaB
    have he : i=n := by simpa only [Nat.add_zero] using hsum
    subst i
    let d := mkData ap bp al bl sa sb n n a b
    have hCmp : evalBinOp .lt d.idx d.len = .ok (.bool false) := by
      change evalBinOp .lt (usizeValue n) (usizeValue n) = .ok (.bool false)
      rw [usize_lt hn hn,decide_eq_false (Nat.lt_irrefl n)]
    have hExit := exhaust_run cm (entryMemoryWithCaller cm) d metaA metaB false
      (usize_typed hn) (usize_typed hn) hCmp
    refine ⟨true,?_,?_⟩
    · exact runsToV2_runsV2 hExit
        (runsV2_done (step_return hCM (by rfl)) rfl)
    · exact ⟨fun _ j hj hj' => False.elim (Nat.not_lt_of_ge hj hj'),fun _ => rfl⟩
  | succ k ih =>
    intro i hsum metaA metaB
    have hi : i<n := by omega
    have hnext : (i+1)+k=n := by omega
    let d := mkData ap bp al bl sa sb n i a b
    by_cases he : (a[sa+i]?).getD 0 = (b[sb+i]?).getD 0
    · have hf : Facts d (entryMemoryWithCaller cm) false :=
        canonical_facts cm ap bp al bl sa sb n i a b hRefA hRefB hAtA hAtB hFitsA hFitsB hi false
          (decide_eq_false (not_not_intro he))
      have hSeg := iter_run cm (entryMemoryWithCaller cm) d metaA metaB false hf
      have hInc := inc_run cm (entryMemoryWithCaller cm) d metaA metaB false hf
      obtain ⟨accepted,hRun,hPost⟩ := ih (i+1) hnext
        (some (usizeValue al.toNat)) (some (usizeValue bl.toNat))
      refine ⟨accepted,runsToV2_runsV2 (runsToV2_trans hSeg hInc) hRun,?_⟩
      rw [hPost]
      constructor
      · intro h j hj hj'
        cases Nat.eq_or_lt_of_le hj with
        | inl heq => cases heq; exact he
        | inr hlt => exact h j hlt hj'
      · intro h j hj hj'
        exact h j (Nat.le_trans (Nat.le_succ i) hj) hj'
    · have hf : Facts d (entryMemoryWithCaller cm) true :=
        canonical_facts cm ap bp al bl sa sb n i a b hRefA hRefB hAtA hAtB hFitsA hFitsB hi true
          (decide_eq_true he)
      have hSeg := iter_run cm (entryMemoryWithCaller cm) d metaA metaB true hf
      have hMis := mis_run cm (entryMemoryWithCaller cm) d metaA metaB true hf
      refine ⟨false,?_,?_⟩
      · exact runsToV2_runsV2 (runsToV2_trans hSeg hMis)
          (runsV2_done (step_return hCM (by rfl)) rfl)
      · exact ⟨fun h => Bool.noConfusion h,
          fun h => False.elim (he (h i (Nat.le_refl i) hi))⟩

private theorem band_left {a b : Bool} (h : (a && b) = true) : a = true := by
  cases a <;> cases b <;> cases h <;> rfl
private theorem band_right {a b : Bool} (h : (a && b) = true) : b = true := by
  cases a <;> cases b <;> cases h <;> rfl

/-- The actual captured good-range loop terminates on every valid typed call,
    preserving arbitrary caller memory. Its Boolean exactly reports pointwise
    equality of the requested bytes. No read/evaluation/run facts are assumed. -/
theorem good_range_loop_pointwise (cm : CallerMemory) (av sav bv sbv nv : Val)
    (a b : Spec.Bytes) (sa sb n : Nat)
    (hValid : ValidEntryArgsV2 body ⟨[av,sav,bv,sbv,nv],cm⟩)
    (hABytes : Spec.sliceBytes cm av a) (hBBytes : Spec.sliceBytes cm bv b)
    (hSA : Spec.scalarNat sav sa) (hSB : Spec.scalarNat sbv sb)
    (hN : Spec.scalarNat nv n)
    (hA : rangeFits a sa n) (hB : rangeFits b sb n) :
    ∃ accepted : Bool,
      RunsV2 program (fun out => out = .returned ⟨.bool accepted,cm⟩)
        (stateAt cm (entryMemoryWithCaller cm) 14 0 (loopEntryLocals av sav bv sbv nv)) ∧
      (accepted = true ↔ ∀ j, j < n → (a[sa+j]?).getD 0 = (b[sb+j]?).getD 0) := by
  have hArgs := hValid.2.1
  change (checkValV2 av Spec.bytesTy &&
    (checkValV2 sav U && (checkValV2 bv Spec.bytesTy &&
      (checkValV2 sbv U && (checkValV2 nv U && true))))) = true at hArgs
  have hca := band_left hArgs
  have hcs := band_left (band_right hArgs)
  have hcb := band_left (band_right (band_right hArgs))
  have hct := band_left (band_right (band_right (band_right hArgs)))
  have hcn := band_left (band_right (band_right (band_right (band_right hArgs))))
  have hsa := scalar_canonical hcs hSA
  have hsb := scalar_canonical hct hSB
  have hn := scalar_canonical hcn hN
  obtain ⟨ap,al,ha,_⟩ := checkValV2_slice_u8_inv hca
  obtain ⟨bp,bl,hb,_⟩ := checkValV2_slice_u8_inv hcb
  cases ha
  cases hb
  cases hsa
  cases hsb
  cases hn
  have hRefs := hValid.2.2.1
  change refsValidInMemList (entryMemoryWithCaller cm)
    [Spec.bytesTy,U,Spec.bytesTy,U,U]
    [.slicePtr ap al,usizeValue sa,.slicePtr bp bl,usizeValue sb,usizeValue n] = true at hRefs
  simp only [refsValidInMemList] at hRefs
  have hva := CallerBytes.refValid_of_refsValid (band_left hRefs)
  have hvb := CallerBytes.refValid_of_refsValid (band_left (band_right (band_right hRefs)))
  have hAtA := GrantByteEqualityMemory.valid_slice_given_bytes hValid.1 hva hABytes
  have hAtB := GrantByteEqualityMemory.valid_slice_given_bytes hValid.1 hvb hBBytes
  have hLA : a.length = al.toNat := hABytes.1
  have hLB : b.length = bl.toNat := hBBytes.1
  have hFitsA : sa ≤ al.toNat ∧ n ≤ al.toNat-sa := by
    rw [← hLA]; exact hA
  have hFitsB : sb ≤ bl.toNat ∧ n ≤ bl.toNat-sb := by
    rw [← hLB]; exact hB
  obtain ⟨accepted,hRun,hPost⟩ := loop_total cm hValid.1 ap bp al bl sa sb n a b
    hva hvb hAtA hAtB hFitsA hFitsB n 0 (Nat.zero_add n) none none
  refine ⟨accepted,hRun,?_⟩
  exact hPost.trans ⟨fun h j hj => h j (Nat.zero_le _) hj,
    fun h j _ hj => h j hj⟩

/-- Universal good-range execution of the actual captured private equal_range
    byte loop, with exact byte-sublist equality and unchanged caller memory. -/
theorem good_range_loop (cm : CallerMemory) (av sav bv sbv nv : Val)
    (a b : Spec.Bytes) (sa sb n : Nat)
    (hValid : ValidEntryArgsV2 body ⟨[av,sav,bv,sbv,nv],cm⟩)
    (hABytes : Spec.sliceBytes cm av a) (hBBytes : Spec.sliceBytes cm bv b)
    (hSA : Spec.scalarNat sav sa) (hSB : Spec.scalarNat sbv sb)
    (hN : Spec.scalarNat nv n)
    (hA : rangeFits a sa n) (hB : rangeFits b sb n) :
    ∃ accepted : Bool,
      RunsV2 program (fun out => out = .returned ⟨.bool accepted,cm⟩)
        (stateAt cm (entryMemoryWithCaller cm) 14 0 (loopEntryLocals av sav bv sbv nv)) ∧
      (accepted = true ↔ (a.drop sa).take n = (b.drop sb).take n) := by
  obtain ⟨accepted,hRun,hPost⟩ := good_range_loop_pointwise cm av sav bv sbv nv a b sa sb n
    hValid hABytes hBBytes hSA hSB hN hA hB
  exact ⟨accepted,hRun,hPost.trans (bytes_iff_sublist a b sa sb n hA hB)⟩

end Loop
end GrantByteEquality.EqualRange
end
