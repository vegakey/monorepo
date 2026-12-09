/-
Profile v2 total correctness for the captured production charge_budget helper.
The memory lemmas quantify over arbitrary valid caller allocations and offsets;
execution follows all six captured blocks and returns normally without divergence.
-/
prelude
import Expected
import Anneal.MirWp.V2ReturnMem
import Anneal.MirWp.V2StepShield
import Anneal.InitLemmas
import Anneal.Framework
import Anneal.VecFrameV2
import Init.Data.Nat.Lemmas
import Init.Data.Int.Order
import Init.Data.BitVec.Lemmas
import Init.Data.List.Lemmas

open Trusted.MirAst Trusted.MirSemantics Anneal.VecFrameV2 Anneal.CallSummaryV2
-- A byte splice preserves every allocation field and every byte outside the slot.
namespace GrantStore

 theorem splice_outside (L E : List AllocByte) (off j : Nat)
    (hbound : off + E.length ≤ L.length)
    (hout : j < off ∨ off + E.length ≤ j) :
    (L.take off ++ E ++ L.drop (off + E.length))[j]? = L[j]? := by
  have ho : off ≤ L.length := Nat.le_trans (Nat.le_add_right _ _) hbound
  have hlen : (L.take off).length = off := by
    rw [List.length_take, Nat.min_eq_left ho]
  rw [List.append_assoc, List.getElem?_append, hlen]
  cases hout with
  | inl h => rw [ite_eq_left h, List.getElem?_take, ite_eq_left h]
  | inr h =>
    have hn : ¬j < off := Nat.not_lt_of_ge
      (Nat.le_trans (Nat.le_add_right _ _) h)
    have he : E.length ≤ j - off := (Nat.le_sub_iff_add_le (Nat.le_trans
      (Nat.le_add_right _ _) h)).mpr (by rw [Nat.add_comm]; exact h)
    rw [ite_eq_right hn, List.getElem?_append, ite_eq_right (Nat.not_lt_of_ge he),
      List.getElem?_drop, Nat.sub_sub]
    rw [Nat.add_sub_of_le h]

 theorem splice_inside (L E : List AllocByte) (off j : Nat)
    (hbound : off + E.length ≤ L.length) (hj : j < E.length) :
    (L.take off ++ E ++ L.drop (off + E.length))[off+j]? = E[j]? := by
  have ho : off ≤ L.length := Nat.le_trans (Nat.le_add_right _ _) hbound
  have hlen : (L.take off).length = off := by
    rw [List.length_take, Nat.min_eq_left ho]
  rw [List.append_assoc, List.getElem?_append, hlen,
    ite_eq_right (Nat.not_lt_of_ge (Nat.le_add_right _ _)), Nat.add_sub_cancel_left,
    List.getElem?_append, ite_eq_left hj]

 theorem extract_eq_map (cm : CallerMemory) (m : MemoryState)
    (f : Allocation → Allocation)
    (h : ∀ a, a ∈ cm.allocations → findAllocation a.allocId m.allocations = some (f a)) :
    (extractCallerMemory cm m).allocations = cm.allocations.map f := by
  change extractCallerAllocations m cm.allocations = cm.allocations.map f
  have go : ∀ xs : List Allocation,
      (∀ a, a ∈ xs → findAllocation a.allocId m.allocations = some (f a)) →
      extractCallerAllocations m xs = xs.map f := by
    intro xs
    induction xs with
    | nil => intro _; rfl
    | cons a xs ih =>
      intro hh
      change (findAllocation a.allocId m.allocations).getD a ::
        extractCallerAllocations m xs = f a :: xs.map f
      rw [hh a (List.Mem.head xs)]
      change f a :: extractCallerAllocations m xs = f a :: xs.map f
      rw [ih (fun b hb => hh b (List.Mem.tail a hb))]
  exact go cm.allocations h

 theorem extraction_replace (cm : CallerMemory) (m : MemoryState) (a a' : Allocation)
    (hv : validCallerMemory cm = true)
    (ha : findAllocation a.allocId cm.allocations = some a)
    (hid : a'.allocId = a.allocId)
    (hm : m.allocations = replaceAllocation a' cm.allocations) :
    (extractCallerMemory cm m).allocations =
      cm.allocations.map (fun b => if b.allocId = a.allocId then a' else b) := by
  apply extract_eq_map
  intro b hb
  have hf := Anneal.Framework.findAllocation_of_not_seen [] cm.allocations hv b hb
  rw [hm]
  by_cases he : b.allocId = a.allocId
  · rw [ite_eq_left he]
    have hh : findAllocation a'.allocId cm.allocations = some b := by
      rw [hid, ← he]; exact hf
    have hh' := findAllocation_replace_eq (x := a') hh
    rw [hid, ← he] at hh'
    exact hh'
  · rw [ite_eq_right he]
    rw [findAllocation_replace_ne (nat_beq_false_of_ne (fun h => he (h.symm.trans hid)))]
    exact hf

 theorem find_map_replace (xs : List Allocation) (aid : AllocId) (a a' : Allocation)
    (ha : findAllocation aid xs = some a) (hid : a'.allocId = aid) :
    findAllocation aid (xs.map (fun b => if b.allocId = aid then a' else b)) = some a' := by
  induction xs with
  | nil => cases ha
  | cons b xs ih =>
    change (if Nat.beq b.allocId aid then some b else findAllocation aid xs) = some a at ha
    by_cases he : b.allocId = aid
    · have ht : Nat.beq b.allocId aid = true := Nat.beq_eq.mpr he
      change findAllocation aid ((if b.allocId = aid then a' else b) :: _) = some a'
      rw [ite_eq_left he]
      change (if Nat.beq a'.allocId aid then some a' else _) = some a'
      rw [show Nat.beq a'.allocId aid = true from Nat.beq_eq.mpr hid]
      rfl
    · have ht : Nat.beq b.allocId aid = false := nat_beq_false_of_ne he
      rw [ht] at ha
      change findAllocation aid ((if b.allocId = aid then a' else b) :: _) = some a'
      rw [ite_eq_right he]
      change (if Nat.beq b.allocId aid then some b else _) = some a'
      rw [ht]
      exact ih ha

noncomputable def u64Bytes (n : Nat) : List AllocByte :=
  (leBytesOfNat 8 n).map (fun b => AllocByte.init b none)

theorem leBytes_length : ∀ k n : Nat, (leBytesOfNat k n).length = k
  | 0, _ => rfl
  | k+1, n => congrArg Nat.succ (leBytes_length k (n/256))

theorem u64Bytes_length (n : Nat) : (u64Bytes n).length = 8 := by
  rw [u64Bytes, List.length_map, leBytes_length]

theorem leBytes_get : ∀ j k n : Nat, j < k →
    (leBytesOfNat k n)[j]? = some (UInt8.ofNat ((n / 256^j) % 256))
  | 0, 0, _, h => nomatch h
  | 0, k+1, n, _ => by
    change some (UInt8.ofNat (n % 256)) = some (UInt8.ofNat ((n / 1) % 256))
    rw [Nat.div_one]
  | j+1, 0, _, h => nomatch h
  | j+1, k+1, n, h => by
    change (leBytesOfNat k (n/256))[j]? = _
    rw [leBytes_get j k (n/256) (Nat.lt_of_succ_lt_succ h), Nat.div_div_eq_div_mul,
      Nat.pow_succ, Nat.mul_comm (256^j) 256]

theorem u64Bytes_get (n j : Nat) (hj : j < 8) :
    (u64Bytes n)[j]? = some (.init (UInt8.ofNat ((n / 256^j) % 256)) none) := by
  rw [u64Bytes, List.getElem?_map, leBytes_get j 8 n hj]
  rfl

theorem frame_of_map (cm cm' : CallerMemory) (aid off : Nat) (a : Allocation)
    (hv : validCallerMemory cm = true)
    (ha : findAllocation aid cm.allocations = some a)
    (E : List AllocByte) (he : E.length = 8) (hb : off + 8 ≤ a.bytes.length)
    (hm : cm'.allocations = cm.allocations.map (fun b => if b.allocId = aid
      then { a with bytes := a.bytes.take off ++ E ++ a.bytes.drop (off + 8) } else b)) :
    Spec.preservesFrame cm cm' aid off := by
  have hid : a.allocId = aid := findAllocation_allocId ha
  constructor
  · rw [hm, List.length_map]
  · intro i b hi
    have hf := Anneal.Framework.findAllocation_of_not_seen [] cm.allocations hv b
      (List.mem_of_getElem? hi)
    rw [hm, List.getElem?_map, hi]
    dsimp only [Option.map]
    by_cases hd : b.allocId = aid
    · rw [ite_eq_left hd]
      have hba : b = a := by
        rw [hd, ha] at hf
        exact Option.some.inj hf.symm
      subst b
      refine ⟨_, rfl, rfl, rfl, rfl, rfl, ?_, ?_⟩
      · change (a.bytes.take off ++ E ++ a.bytes.drop (off+8)).length = _
        rw [← he]
        exact splice_len (by rw [he]; exact hb)
      · intro j hj
        change (a.bytes.take off ++ E ++ a.bytes.drop (off+8))[j]? = _
        rw [← he]
        apply splice_outside a.bytes E off j (by rw [he]; exact hb)
        cases hj with
        | inl h => exact False.elim (h hid)
        | inr h => rw [he]; exact h
    · rw [ite_eq_right hd]
      exact ⟨b, rfl, rfl, rfl, rfl, rfl, rfl, fun _ _ => rfl⟩

theorem encode_u64 (s : ScalarVal) (hw : s.wf = true)
    (hwidth : s.width = .i64) (hsign : s.signed = false) :
    encodeValV2 profileV2TargetEndian (.int .i64 false) (.scalar s) =
      .ok (u64Bytes s.bits.toNat) := by
  have hc : checkVal (.scalar s) (.int .i64 false) = true := by
    change (match (if s.wf then some (.int s.width s.signed) else none) with
      | some t => MirTy.beq t (.int .i64 false)
      | none => false) = true
    rw [hw]
    change MirTy.beq (.int s.width s.signed) (.int .i64 false) = true
    rw [hwidth, hsign]
    rfl
  have hcv : checkValV2 (.scalar s) (.int .i64 false) = true := hc
  unfold encodeValV2
  rw [hcv]
  change encodeVal .little (.int .i64 false) (.scalar s) = _
  unfold encodeVal
  rw [hc]
  rfl



end GrantStore

namespace GrantStore

theorem scalar_facts (s : ScalarVal) (hw : s.wf = true)
    (hwidth : s.width = .i64) :
    truncateBits .i64 s.bits = s.bits ∧ s.bits.toNat < 2^64 ∧
    BitVec.ofNat 128 s.bits.toNat = s.bits := by
  have ht : truncateBits .i64 s.bits = s.bits := by
    unfold ScalarVal.wf at hw
    rw [hwidth] at hw
    exact (beq_iff_eq).mp hw
  have hn : s.bits.toNat < 2^64 := by
    rw [← ht, Anneal.MirWp.toNat_truncateBits]
    exact Nat.mod_lt _ (by decide)
  have hof : BitVec.ofNat 128 s.bits.toNat = s.bits := by
    apply Anneal.MirWp.bitVec_eq_of_toNat_eq
    rw [BitVec.toNat_ofNat, Nat.mod_eq_of_lt s.bits.isLt]
  exact ⟨ht,hn,hof⟩

theorem decodeV2_int (bs : List AllocByte) :
    decodeValV2 .little (.int .i64 false) bs = decodeVal .little (.int .i64 false) bs := by
  rfl

theorem decode_int (bs : List AllocByte) :
    decodeVal .little (.int .i64 false) bs =
    (if !Nat.beq bs.length 8 then .error .unsupported else
      match initBytes? bs with
      | none => .ok none
      | some raw => match evalConstLit (.int .i64 false)
          (.scalar (BitVec.ofNat 128 (decodeUInt .little raw))) with
        | .ok v => .ok (some v)
        | .error k => .error k) := by
  rfl

theorem decode_u64 (s : ScalarVal) (hw : s.wf = true)
    (hwidth : s.width = .i64) (hsign : s.signed = false) :
    decodeValV2 profileV2TargetEndian (.int .i64 false) (u64Bytes s.bits.toNat) =
      .ok (some (.scalar s)) := by
  have hf := scalar_facts s hw hwidth
  have hround : decodeUInt .little (leBytesOfNat 8 s.bits.toNat) = s.bits.toNat :=
    natOfLe_leBytes 8 s.bits.toNat hf.2.1
  change decodeValV2 .little (.int .i64 false) (u64Bytes s.bits.toNat) = _
  rw [decodeV2_int, decode_int, u64Bytes_length]
  rw [ite_eq_right (show ¬ (!Nat.beq 8 8) = true from by decide)]
  rw [u64Bytes, initBytes_map]
  dsimp only
  rw [hround, hf.2.2]
  unfold evalConstLit
  dsimp only
  rw [hf.1, bne_self_eq_false]
  have hs : (⟨.i64, false, s.bits⟩ : ScalarVal) = s := by
    cases s with
    | mk w sg b =>
      dsimp only at hwidth hsign
      rw [hwidth, hsign]
  change (.ok (some (.scalar ⟨.i64, false, s.bits⟩)) : Except FaultKind (Option Val)) = _
  rw [hs]

end GrantStore


namespace GrantStore

theorem store_u64 (cm : CallerMemory) (m m' : MemoryState)
    (aid off : Nat) (s : ScalarVal) (a : Allocation)
    (hv : validCallerMemory cm = true) (hm : m.allocations = cm.allocations)
    (ha : findAllocation aid cm.allocations = some a)
    (hl : a.live = true) (hmut : a.mutability = .mut)
    (hb : off + 8 ≤ a.bytes.length) (hal : isAligned a off 3 = true)
    (hw : s.wf = true) (hwidth : s.width = .i64) (hsign : s.signed = false)
    (hs : storeIndirectV2 m (.int .i64 false) ⟨aid,off⟩ (.scalar s) = .ok m') :
    Spec.preservesFrame cm (extractCallerMemory cm m') aid off ∧
    Spec.slotBytes (extractCallerMemory cm m') aid off s.bits.toNat ∧
    Spec.slotValue (extractCallerMemory cm m') aid off s.bits.toNat := by
  let E := u64Bytes s.bits.toNat
  let a' := { a with bytes := a.bytes.take off ++ E ++ a.bytes.drop (off+8) }
  have hid : a.allocId = aid := findAllocation_allocId ha
  have he : E.length = 8 := u64Bytes_length _
  have hec := encode_u64 s hw hwidth hsign
  have hW : writeBytes m ⟨aid,off⟩ 3 E = .ok m' := by
    unfold storeIndirectV2 at hs
    change (match encodeValV2 profileV2TargetEndian (.int .i64 false) (.scalar s) with
      | .error k => .error k
      | .ok bs => writeBytes m ⟨aid,off⟩ 3 bs) = (Except.ok m' : Except FaultKind MemoryState) at hs
    rw [hec] at hs
    exact hs
  have hIb : isInBounds a off 8 = true := Nat.ble_eq.mpr hb
  have hExp : writeBytes m ⟨aid,off⟩ 3 E =
      .ok { m with allocations := replaceAllocation a' cm.allocations } := by
    unfold writeBytes
    rw [hm, ha]
    dsimp only
    rw [he, hl, hIb, hal]
    rw [hmut]
    dsimp only [a']
    rw [hl, hmut]
    rfl
  have hMeq : m' = { m with allocations := replaceAllocation a' cm.allocations } :=
    Except.ok.inj (hW.symm.trans hExp)
  have hMap := extraction_replace cm m' a a' hv
    (by rw [hid]; exact ha) rfl (by rw [hMeq])
  rw [hid] at hMap
  have hFrame := frame_of_map cm (extractCallerMemory cm m') aid off a hv ha E he hb hMap
  have hFindPost : findAllocation aid (extractCallerMemory cm m').allocations = some a' := by
    rw [hMap]
    exact find_map_replace cm.allocations aid a a' ha hid
  have hBytes : Spec.slotBytes (extractCallerMemory cm m') aid off s.bits.toNat := by
    refine ⟨a', hFindPost, ?_⟩
    intro j hj
    change (a.bytes.take off ++ E ++ a.bytes.drop (off+8))[off+j]? = _
    rw [← he]
    rw [splice_inside a.bytes E off j (by rw [he]; exact hb) (by rw [he]; exact hj)]
    exact u64Bytes_get s.bits.toNat j hj
  have hlen : a'.bytes.length = a.bytes.length := by
    change (a.bytes.take off ++ E ++ a.bytes.drop (off+8)).length = _
    rw [← he]
    exact splice_len (by rw [he]; exact hb)
  have hIb' : isInBounds a' off 8 = true := by
    unfold isInBounds
    rw [hlen]
    exact hIb
  have hLive' : a'.live = true := hl
  have hAl' : isAligned a' off 3 = true := hal
  have hRead : readBytes (entryMemoryWithCaller (extractCallerMemory cm m'))
      ⟨aid,off⟩ 8 3 = .ok E := by
    unfold readBytes
    change (match findAllocation aid (extractCallerMemory cm m').allocations with
      | none => .error .undefined
      | some b => if Nat.beq 8 0 then _ else
        if !b.live || !isInBounds b off 8 || !isAligned b off 3 then .error .undefined
        else .ok ((b.bytes.drop off).take 8)) = (Except.ok E : Except FaultKind (List AllocByte))
    rw [hFindPost]
    dsimp only
    rw [hLive', hIb', hAl']
    change Except.ok ((a'.bytes.drop off).take 8) = (Except.ok E : Except FaultKind (List AllocByte))
    apply congrArg Except.ok
    change ((a.bytes.take off ++ E ++ a.bytes.drop (off+8)).drop off).take 8 = E
    rw [← he]
    exact splice_read (L := a.bytes) (E := E) (D := a.bytes.drop (off + E.length))
      (Nat.le_trans (Nat.le_add_right off 8) hb)
  have hLoad : loadIndirectV2 (entryMemoryWithCaller (extractCallerMemory cm m'))
      (.int .i64 false) ⟨aid,off⟩ = .ok (some (.scalar s)) := by
    unfold loadIndirectV2
    change (match readBytes (entryMemoryWithCaller (extractCallerMemory cm m')) ⟨aid,off⟩ 8 3 with
      | .error k => .error k
      | .ok bs => decodeValV2 profileV2TargetEndian (.int .i64 false) bs) =
        (Except.ok (some (.scalar s)) : Except FaultKind (Option Val))
    rw [hRead]
    exact decode_u64 s hw hwidth hsign
  exact ⟨hFrame, hBytes, s, hLoad, hwidth, hsign, rfl⟩

end GrantStore
-- Entry-reference validity supplies the initialized scalar at any valid offset.
namespace U64Helper
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

theorem decodeVal_u64_is_scalar {bs : List AllocByte} {v : Val}
    (h : decodeValV2 profileV2TargetEndian (.int .i64 false) bs =
      .ok (some v)) :
    ∃ sv : ScalarVal, v = .scalar sv ∧ sv.width = .i64 ∧ sv.signed = false ∧
      truncateBits .i64 sv.bits = sv.bits := by
  have hLay : layoutOfTy (.int .i64 false) = some ⟨8, 3⟩ := rfl
  change decodeVal profileV2TargetEndian (.int .i64 false) bs = .ok (some v) at h
  unfold decodeVal at h
  dsimp only at h
  rw [hLay] at h
  dsimp only at h
  cases hLen : Nat.beq bs.length 8 with
  | false => rw [hLen] at h; cases h
  | true =>
    rw [hLen] at h
    dsimp only [Nat.beq] at h
    cases hInit : initBytes? bs with
    | none => rw [hInit] at h; cases h
    | some raw =>
      rw [hInit] at h
      unfold evalConstLit at h
      dsimp only at h
      cases hTr : (truncateBits IntWidth.i64
          (BitVec.ofNat 128 (decodeUInt profileV2TargetEndian raw)) !=
          BitVec.ofNat 128 (decodeUInt profileV2TargetEndian raw)) with
      | true => rw [hTr] at h; cases h
      | false =>
        rw [hTr] at h
        injection h with hSome
        injection hSome with hVal
        have hEq : truncateBits IntWidth.i64
            (BitVec.ofNat 128 (decodeUInt profileV2TargetEndian raw)) =
            BitVec.ofNat 128 (decodeUInt profileV2TargetEndian raw) := by
          cases hB : (truncateBits IntWidth.i64
              (BitVec.ofNat 128 (decodeUInt profileV2TargetEndian raw)) ==
              BitVec.ofNat 128 (decodeUInt profileV2TargetEndian raw)) with
          | true => exact beq_iff_eq.mp hB
          | false =>
            have hT : (truncateBits IntWidth.i64
                (BitVec.ofNat 128 (decodeUInt profileV2TargetEndian raw)) !=
                BitVec.ofNat 128 (decodeUInt profileV2TargetEndian raw)) = true := by
              change (!(_ == _)) = true; rw [hB]; rfl
            rw [hT] at hTr; cases hTr
        refine ⟨_, hVal.symm, rfl, rfl, ?_⟩
        dsimp only
        rw [hEq]; exact hEq

theorem checkValV2_u64_of_fields {sv : ScalarVal}
    (hW : sv.width = .i64) (hS : sv.signed = false)
    (hT : truncateBits .i64 sv.bits = sv.bits) :
    checkValV2 (.scalar sv) (.int .i64 false) = true := by
  unfold checkValV2 checkVal Val.ty? ScalarVal.wf
  dsimp only
  rw [hW, hS]
  change (match (if (truncateBits .i64 sv.bits == sv.bits) = true then
      some (MirTy.int IntWidth.i64 false) else none) with
    | some ty => MirTy.beq ty (MirTy.int IntWidth.i64 false)
    | none => false) = true
  rw [hT, beq_self_eq_true]; rfl

theorem refValid_mut_u64_inv {m : MemoryState} {p : PtrVal}
    (h : refValidInMem m .mut (.int .i64 false) (.ptr p) = .ok ()) :
    ∃ (id : AllocId) (a : Allocation) (sv : ScalarVal),
      p.allocId = some id ∧
      findAllocation id m.allocations = some a ∧
      a.live = true ∧
      a.mutability = .mut ∧
      isInBounds a p.offsetBytes.toNat 8 = true ∧
      isAligned a p.offsetBytes.toNat 3 = true ∧
      decodeValV2 profileV2TargetEndian (.int .i64 false)
        ((a.bytes.drop p.offsetBytes.toNat).take 8) = .ok (some (.scalar sv)) ∧
      loadIndirectV2 m (.int .i64 false) ⟨id, p.offsetBytes.toNat⟩ =
        .ok (some (.scalar sv)) ∧
      sv.width = .i64 ∧ sv.signed = false ∧
      truncateBits .i64 sv.bits = sv.bits := by
  have hLay : layoutOfTyV2 (.int .i64 false) = some ⟨8, 3⟩ := rfl
  unfold refValidInMem at h
  dsimp only [isSupportedV2PointeeTy, isSizedNoRefV2Ty, isSupportedV2DataTy,
    isOverflowPairTy, isSupportedScalarOrUnitTy, isHeapHandleTyV2,
    Mutability.beq] at h
  rw [hLay] at h
  dsimp only at h
  cases hId : p.allocId with
  | none =>
    rw [hId] at h
    dsimp only [Nat.blt, Nat.ble] at h
    cases hZ : Nat.beq p.offsetBytes.toNat 0 <;> rw [hZ] at h <;> cases h
  | some id =>
    rw [hId] at h
    dsimp only at h
    cases hFind : findAllocation id m.allocations with
    | none => rw [hFind] at h; cases h
    | some a =>
      rw [hFind] at h
      dsimp only at h
      cases hLive : a.live with
      | false => rw [hLive] at h; cases h
      | true =>
        rw [hLive] at h
        cases hBnd : isInBounds a p.offsetBytes.toNat 8 with
        | false => rw [hBnd] at h; cases h
        | true =>
          rw [hBnd] at h
          cases hAl : isAligned a p.offsetBytes.toNat 3 with
          | false => rw [hAl] at h; cases h
          | true =>
            rw [hAl] at h
            cases hMut : a.mutability with
            | shared => rw [hMut] at h; cases h
            | «mut» =>
              rw [hMut] at h
              dsimp only [Mutability.beq] at h
              cases hDec : decodeValV2 profileV2TargetEndian (.int .i64 false)
                  ((a.bytes.drop p.offsetBytes.toNat).take 8) with
              | error k => rw [hDec] at h; cases h
              | ok optV =>
                rw [hDec] at h
                cases optV with
                | none => cases h
                | some v =>
                  let ⟨sv, hV, hW, hS, hT⟩ := decodeVal_u64_is_scalar hDec
                  subst hV
                  have hLoad : loadIndirectV2 m (.int .i64 false)
                      ⟨id, p.offsetBytes.toNat⟩ = .ok (some (.scalar sv)) := by
                    unfold loadIndirectV2 readBytes
                    rw [hLay]; dsimp only
                    rw [hFind]; dsimp only
                    rw [hLive, hBnd, hAl]
                    change (match (if false = true then Except.error FaultKind.undefined
                        else Except.ok ((a.bytes.drop p.offsetBytes.toNat).take 8)) with
                      | Except.error k => Except.error k
                      | Except.ok bytes =>
                        decodeValV2 profileV2TargetEndian (.int .i64 false) bytes) =
                      Except.ok (some (.scalar sv))
                    exact hDec
                  exact ⟨id, a, sv, rfl, hFind, hLive, hMut, hBnd, hAl, hDec, hLoad, hW, hS, hT⟩
  

theorem u64_bits_lt {sv : ScalarVal}
    (hT : truncateBits .i64 sv.bits = sv.bits) :
    sv.bits.toNat < 2 ^ 64 := by
  have hNat := congrArg BitVec.toNat hT
  rw [toNat_truncateBits] at hNat
  rw [← hNat]
  exact Nat.mod_lt _ (by decide)

theorem caller_mut_u64 {cm : CallerMemory} {p : PtrVal}
    (h : refValidInMem (entryMemoryWithCaller cm) .mut (.int .i64 false)
      (.ptr p) = .ok ()) :
    ∃ (aid : AllocId) (a : Allocation) (sv : ScalarVal),
      p.allocId = some aid ∧
      findAllocation aid cm.allocations = some a ∧
      a.live = true ∧ a.mutability = .mut ∧
      isInBounds a p.offsetBytes.toNat 8 = true ∧
      isAligned a p.offsetBytes.toNat 3 = true ∧
      loadIndirectV2 (entryMemoryWithCaller cm) (.int .i64 false)
        ⟨aid, p.offsetBytes.toNat⟩ = .ok (some (.scalar sv)) ∧
      checkValV2 (.scalar sv) (.int .i64 false) = true ∧
      sv.width = .i64 ∧ sv.signed = false ∧
      truncateBits .i64 sv.bits = sv.bits ∧
      sv.bits.toNat < 2 ^ 64 ∧
      Spec.slotValue cm aid p.offsetBytes.toNat sv.bits.toNat := by
  let ⟨aid, a, sv, hId, hFind, hLive, hMut, hBnd, hAl, _, hLoad, hW, hS, hT⟩ :=
    refValid_mut_u64_inv h
  exact ⟨aid, a, sv, hId, hFind, hLive, hMut, hBnd, hAl, hLoad,
    checkValV2_u64_of_fields hW hS hT, hW, hS, hT, u64_bits_lt hT,
    sv, hLoad, hW, hS, rfl⟩

end U64Helper
namespace Proof
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
set_option maxRecDepth 2048
set_option maxHeartbeats 1000000
private noncomputable abbrev p := entryProgForBody Captured.program 0
private abbrev U := MirTy.int .i64 false
private abbrev uninit := LocalSlot.immediate none
private abbrev val (v : Val) := LocalSlot.immediate (some v)
private theorem admitted : BodyStaticAdmittedV2 Captured.program Captured.body_0 = true := rfl
private theorem readDeref (l : List LocalSlot) (m : MemoryState) (pv : PtrVal)
    (aid : AllocId) (v : Val)
    (hAid : pv.allocId = some aid)
    (hSlot : Trusted.MirSemantics.getElem? l 1 = some (val (.ptr pv)))
    (hLoad : loadIndirectV2 m U ⟨aid,pv.offsetBytes.toNat⟩ = .ok (some v)) :
    readPlaceV2 Captured.body_0.locals l m false ⟨1,[.deref]⟩ =
      .ok (U,some v,l,m) := by
  unfold readPlaceV2
  rw [hSlot]
  change (match pv.allocId with
    | none => _
    | some id => match loadIndirectV2 m U ⟨id,pv.offsetBytes.toNat⟩ with
      | .error k => Except.error k
      | .ok opt => .ok (U,opt,l,m)) = _
  rw [hAid]
  dsimp only
  rw [hLoad]


-- Finite traces of the unlimited, rejected, and funded captured MIR paths.
private theorem execution (cm : CallerMemory) (pv : PtrVal)
    (amount initial next : Val) (limited over : Bool) (aid : AllocId)
    (a : Allocation) (mem' : MemoryState)
    (hCM : validCallerMemory cm = true)
    (hAid : pv.allocId = some aid)
    (hFind : findAllocation aid cm.allocations = some a)
    (hLive : a.live = true) (hMut : a.mutability = .mut)
    (hWA : checkValV2 amount U = true)
    (hWR : checkValV2 initial U = true)
    (hWN : checkValV2 next U = true)
    (hLoad : loadIndirectV2 (entryMemoryWithCaller cm) U
      ⟨aid,pv.offsetBytes.toNat⟩ = .ok (some initial))
    (hCmp : evalBinOp .gt amount initial = .ok (.bool over))
    (hSub : over = false → evalBinOp .sub initial amount = .ok next)
    (hStore : storeIndirectV2 (entryMemoryWithCaller cm) U
      ⟨aid,pv.offsetBytes.toNat⟩ next = .ok mem') :
    RunsV2 p (fun o => o = .returned
      (if limited then if over then ⟨.bool false,cm⟩ else
        ⟨.bool true,extractCallerMemory cm mem'⟩ else ⟨.bool true,cm⟩))
      (stateV2 (frameV2 0 0 0
        [uninit,val (.ptr pv),val amount,val (.bool limited),.dead,.dead,
         uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
  have h0 : evalStepV2 p (stateV2 (frameV2 0 0 0 [uninit,val (.ptr pv),val (amount),val (.bool limited),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
      .step (stateV2 (frameV2 0 0 1 [uninit,val (.ptr pv),val (amount),val (.bool limited),val (.unit),.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
    rfl
  have h1 : evalStepV2 p (stateV2 (frameV2 0 0 1 [uninit,val (.ptr pv),val (amount),val (.bool limited),val (.unit),.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
      .step (stateV2 (frameV2 0 0 2 [uninit,val (.ptr pv),val (amount),val (.bool limited),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
    rfl
  have h2 : evalStepV2 p (stateV2 (frameV2 0 0 2 [uninit,val (.ptr pv),val (amount),val (.bool limited),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
      .step (stateV2 (frameV2 0 0 3 [uninit,val (.ptr pv),val (amount),val (.bool limited),val (.unit),val (.bool limited),uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
    rfl
  cases limited with
  | false =>
    have h3 : evalStepV2 p (stateV2 (frameV2 0 0 3 [uninit,val (.ptr pv),val (amount),val (.bool false),val (.unit),val (.bool false),uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 1 0 [uninit,val (.ptr pv),val (amount),val (.bool false),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h4 : evalStepV2 p (stateV2 (frameV2 0 1 0 [uninit,val (.ptr pv),val (amount),val (.bool false),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 1 1 [val (.bool true),val (.ptr pv),val (amount),val (.bool false),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h5 : evalStepV2 p (stateV2 (frameV2 0 1 1 [val (.bool true),val (.ptr pv),val (amount),val (.bool false),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 1 2 [val (.bool true),val (.ptr pv),val (amount),val (.bool false),val (.unit),.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h6 : evalStepV2 p (stateV2 (frameV2 0 1 2 [val (.bool true),val (.ptr pv),val (amount),val (.bool false),val (.unit),.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 1 3 [val (.bool true),val (.ptr pv),val (amount),val (.bool false),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h7 : evalStepV2 p (stateV2 (frameV2 0 1 3 [val (.bool true),val (.ptr pv),val (amount),val (.bool false),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 5 0 [val (.bool true),val (.ptr pv),val (amount),val (.bool false),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have hRet : evalStepV2 p (stateV2 (frameV2 0 5 0 [val (.bool true),val (.ptr pv),val (amount),val (.bool false),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .done (.returned ⟨.bool true,cm⟩) := by
      exact evalStepV2_return_entry_ok hCM rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl
    exact (runsV2_step h0 (runsV2_step h1 (runsV2_step h2 (runsV2_step h3 (runsV2_step h4 (runsV2_step h5 (runsV2_step h6 (runsV2_step h7 (runsV2_done hRet rfl)))))))))
  | true =>
    have h8 : evalStepV2 p (stateV2 (frameV2 0 0 3 [uninit,val (.ptr pv),val (amount),val (.bool true),val (.unit),val (.bool true),uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 0 [uninit,val (.ptr pv),val (amount),val (.bool true),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h9 : evalStepV2 p (stateV2 (frameV2 0 2 0 [uninit,val (.ptr pv),val (amount),val (.bool true),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 1 [uninit,val (.ptr pv),val (amount),val (.bool true),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h10 : evalStepV2 p (stateV2 (frameV2 0 2 1 [uninit,val (.ptr pv),val (amount),val (.bool true),val (.unit),uninit,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 2 [uninit,val (.ptr pv),val (amount),val (.bool true),val (.unit),.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h11 : evalStepV2 p (stateV2 (frameV2 0 2 2 [uninit,val (.ptr pv),val (amount),val (.bool true),val (.unit),.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 3 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h12 : evalStepV2 p (stateV2 (frameV2 0 2 3 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 4 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h13 : evalStepV2 p (stateV2 (frameV2 0 2 4 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 5 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h14 : evalStepV2 p (stateV2 (frameV2 0 2 5 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 6 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h15 : evalStepV2 p (stateV2 (frameV2 0 2 6 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 7 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,val (amount),.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      exact evalStepV2_assign_local rfl rfl rfl rfl
        (evalRvalueV2_use_copy_ok rfl rfl rfl)
        (writePlaceDestV2_immediate_ok hWA rfl rfl)
    have h16 : evalStepV2 p (stateV2 (frameV2 0 2 7 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,val (amount),.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 8 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,val (amount),uninit,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      rfl
    have h17 : evalStepV2 p (stateV2 (frameV2 0 2 8 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,val (amount),uninit,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 9 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,val (amount),val (initial),uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      apply evalStepV2_assign_local rfl rfl rfl rfl
      · unfold evalRvalueV2 evalOperandToSlotV2
        dsimp only
        rw [readDeref _ _ pv aid initial hAid rfl hLoad]
        rfl
      · exact writePlaceDestV2_immediate_ok hWR rfl rfl
    have h18 : evalStepV2 p (stateV2 (frameV2 0 2 9 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,val (amount),val (initial),uninit,.dead]) cm (entryMemoryWithCaller cm)) =
        .step (stateV2 (frameV2 0 2 10 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),val (.bool over),uninit,uninit,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
      apply evalStepV2_assign_local rfl rfl rfl rfl
      · unfold evalRvalueV2 evalPrimitiveOperandV2 evalOperandToSlotV2
        change (match evalBinOp .gt amount initial with
          | .error k => Except.error k
          | .ok v => Except.ok (v,_,_)) = _
        rw [hCmp]
      · exact writePlaceDestV2_immediate_ok (by rfl) rfl rfl
    cases over with
    | true =>
      have h19 : evalStepV2 p (stateV2 (frameV2 0 2 10 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),val (.bool true),uninit,uninit,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 3 0 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,uninit,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h20 : evalStepV2 p (stateV2 (frameV2 0 3 0 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,uninit,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 3 1 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h21 : evalStepV2 p (stateV2 (frameV2 0 3 1 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 3 2 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h22 : evalStepV2 p (stateV2 (frameV2 0 3 2 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 3 3 [val (.bool false),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h23 : evalStepV2 p (stateV2 (frameV2 0 3 3 [val (.bool false),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 3 4 [val (.bool false),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h24 : evalStepV2 p (stateV2 (frameV2 0 3 4 [val (.bool false),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 3 5 [val (.bool false),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h25 : evalStepV2 p (stateV2 (frameV2 0 3 5 [val (.bool false),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 5 0 [val (.bool false),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have hRet : evalStepV2 p (stateV2 (frameV2 0 5 0 [val (.bool false),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .done (.returned ⟨.bool false,cm⟩) := by
        exact evalStepV2_return_entry_ok hCM rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl rfl
      exact (runsV2_step h0 (runsV2_step h1 (runsV2_step h2 (runsV2_step h8 (runsV2_step h9 (runsV2_step h10 (runsV2_step h11 (runsV2_step h12 (runsV2_step h13 (runsV2_step h14 (runsV2_step h15 (runsV2_step h16 (runsV2_step h17 (runsV2_step h18 (runsV2_step h19 (runsV2_step h20 (runsV2_step h21 (runsV2_step h22 (runsV2_step h23 (runsV2_step h24 (runsV2_step h25 (runsV2_done hRet rfl))))))))))))))))))))))
    | false =>
      have h26 : evalStepV2 p (stateV2 (frameV2 0 2 10 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),val (.bool false),uninit,uninit,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 4 0 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,uninit,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h27 : evalStepV2 p (stateV2 (frameV2 0 4 0 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,uninit,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 4 1 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h28 : evalStepV2 p (stateV2 (frameV2 0 4 1 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,uninit,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 4 2 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h29 : evalStepV2 p (stateV2 (frameV2 0 4 2 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 4 3 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h30 : evalStepV2 p (stateV2 (frameV2 0 4 3 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),uninit,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 4 4 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h31 : evalStepV2 p (stateV2 (frameV2 0 4 4 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,val (.unit),.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 4 5 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h32 : evalStepV2 p (stateV2 (frameV2 0 4 5 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 4 6 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,uninit]) cm (entryMemoryWithCaller cm)) := by
        rfl
      have h33 : evalStepV2 p (stateV2 (frameV2 0 4 6 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,uninit]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 4 7 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,val (amount)]) cm (entryMemoryWithCaller cm)) := by
        exact evalStepV2_assign_local rfl rfl rfl rfl
          (evalRvalueV2_use_copy_ok rfl rfl rfl)
          (writePlaceDestV2_immediate_ok hWA rfl rfl)
      have hRv : evalRvalueV2 Captured.body_0.locals [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,val (amount)]
          (entryMemoryWithCaller cm) U
          (.binaryOp .sub (.copy ⟨1,[.deref]⟩) (.move ⟨12,[]⟩)) =
          .ok (next,[uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,uninit],entryMemoryWithCaller cm) := by
        unfold evalRvalueV2 evalPrimitiveOperandV2 evalOperandToSlotV2
        dsimp only
        rw [readDeref _ _ pv aid initial hAid rfl hLoad]
        change (match evalBinOp .sub initial amount with
          | .error k => Except.error k
          | .ok v => Except.ok (v,_,_)) = _
        rw [hSub rfl]
        rfl
      have hWrite : writePlaceDestV2 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,uninit] (entryMemoryWithCaller cm)
          (.deref U ⟨8,3⟩ pv) U next = .ok ([uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,uninit],mem') :=
        writePlaceDestV2_deref_ok hWN hAid hFind hLive hMut hStore
      have h34 : evalStepV2 p (stateV2 (frameV2 0 4 7 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,val (amount)]) cm (entryMemoryWithCaller cm)) =
          .step (stateV2 (frameV2 0 4 8 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,uninit]) cm (mem')) := by
        rw [evalStepV2_stmt (body := Captured.body_0) rfl rfl rfl]
        unfold evalStatementV2
        change (match evalRvalueV2 Captured.body_0.locals _ (entryMemoryWithCaller cm) U
            (.binaryOp .sub (.copy ⟨1,[.deref]⟩) (.move ⟨12,[]⟩)) with
          | .error k => StepResult.fault k
          | .ok (v,ls,m) => match writePlaceDestV2 ls m (.deref U ⟨8,3⟩ pv) U v with
            | .error k => StepResult.fault k
            | .ok (ls1,m1) => StepResult.step (stateV2 (frameV2 0 4 8 ls1) cm m1)) = _
        rw [hRv]
        dsimp only
        rw [hWrite]
      have h35 : evalStepV2 p (stateV2 (frameV2 0 4 8 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,uninit]) cm (mem')) =
          .step (stateV2 (frameV2 0 4 9 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (mem')) := by
        rfl
      have h36 : evalStepV2 p (stateV2 (frameV2 0 4 9 [uninit,val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (mem')) =
          .step (stateV2 (frameV2 0 4 10 [val (.bool true),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (mem')) := by
        rfl
      have h37 : evalStepV2 p (stateV2 (frameV2 0 4 10 [val (.bool true),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (mem')) =
          .step (stateV2 (frameV2 0 5 0 [val (.bool true),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (mem')) := by
        rfl
      have hIds : ∀ b, b ∈ mem'.allocations → b.allocId ∈ allocIdsOf cm.allocations :=
        storeIndirectV2_allocIds hStore (fun _ hb => mem_allocIdsOf hb)
      have hRet : evalStepV2 p (stateV2 (frameV2 0 5 0 [val (.bool true),val (.ptr pv),val (amount),val (.bool true),.dead,.dead,uninit,.dead,.dead,.dead,.dead,uninit,.dead]) cm (mem')) =
          .done (.returned ⟨.bool true,extractCallerMemory cm mem'⟩) := by
        rw [evalStepV2_term (body := Captured.body_0) rfl rfl rfl rfl rfl]
        exact evalTerminatorV2_return_ok_of_sub rfl rfl rfl rfl rfl rfl rfl rfl hIds
      exact (runsV2_step h0 (runsV2_step h1 (runsV2_step h2 (runsV2_step h8 (runsV2_step h9 (runsV2_step h10 (runsV2_step h11 (runsV2_step h12 (runsV2_step h13 (runsV2_step h14 (runsV2_step h15 (runsV2_step h16 (runsV2_step h17 (runsV2_step h18 (runsV2_step h26 (runsV2_step h27 (runsV2_step h28 (runsV2_step h29 (runsV2_step h30 (runsV2_step h31 (runsV2_step h32 (runsV2_step h33 (runsV2_step h34 (runsV2_step h35 (runsV2_step h36 (runsV2_step h37 (runsV2_done hRet rfl)))))))))))))))))))))))))))

end Proof
namespace Proof
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
private theorem typed_lt {bits : BitVec 128} (h : truncateBits .i64 bits = bits) :
    bits.toNat < 2^64 := by
  have hmod := toNat_truncateBits .i64 bits
  rw [h] at hmod
  rw [hmod]
  exact Nat.mod_lt _ (intWidth_modulus_pos .i64)
private theorem subtract {r a : BitVec 128}
    (hr : r.toNat < 2^64) (ha : a.toNat < 2^64) (hle : a.toNat ≤ r.toNat) :
    evalBinOp .sub (.scalar ⟨.i64,false,r⟩) (.scalar ⟨.i64,false,a⟩) =
      .ok (.scalar ⟨.i64,false,BitVec.ofNat 128 (r.toNat-a.toNat)⟩) := by
  rw [evalBinOp_sub_unsigned_eq .i64 hr ha]
  have hAM : a.toNat ≤ intWidthModulus .i64 := Nat.le_of_lt ha
  have he : r.toNat + (intWidthModulus .i64 - a.toNat) =
      (r.toNat - a.toNat) + intWidthModulus .i64 := by
    calc
      _ = (r.toNat - a.toNat) + a.toNat + (intWidthModulus .i64 - a.toNat) := by
        rw [Nat.sub_add_cancel hle]
      _ = (r.toNat - a.toNat) + (a.toNat + (intWidthModulus .i64 - a.toNat)) :=
        Nat.add_assoc _ _ _
      _ = (r.toNat - a.toNat) + intWidthModulus .i64 := by
        rw [Nat.add_comm a.toNat, Nat.sub_add_cancel hAM]
  have hm : Nat.mod ((r.toNat-a.toNat)+intWidthModulus .i64) (intWidthModulus .i64) =
      r.toNat-a.toNat := (Nat.add_mod_right _ _).trans
        (Nat.mod_eq_of_lt (Nat.lt_of_le_of_lt (Nat.sub_le _ _) hr))
  rw [he,hm]

private theorem compare {r a : BitVec 128}
    (hr : r.toNat < 2^64) (ha : a.toNat < 2^64) :
    evalBinOp .gt (.scalar ⟨.i64,false,a⟩) (.scalar ⟨.i64,false,r⟩) =
      .ok (.bool (decide (r.toNat < a.toNat))) := by
  rw [(evalBinOp_cmp_eq .i64 false a r).2.2.2.2.1,
    decodeScalar_unsigned_of_lt ha, decodeScalar_unsigned_of_lt hr]
  simp only [Anneal.InitLemmas.int_ofNat_lt_iff]

private theorem args (q : Query) (h : ValidEntryArgsV2 Captured.body_0 q) :
    ∃ (pv : PtrVal) (a : BitVec 128) (limited : Bool),
      q.args = [.ptr pv,.scalar ⟨.i64,false,a⟩,.bool limited] ∧
      truncateBits .i64 a = a ∧
      refValidInMem (entryMemoryWithCaller q.callerMem) .mut U (.ptr pv) = .ok () := by
  have hArgs : checkArgsMatchV2 q.args [.ref .mut U,U,.bool] = true := h.2.1
  let ⟨v0,rest0,h0,hv0,hr0⟩ := checkArgsMatchV2_cons_iff.mp hArgs
  let ⟨v1,rest1,h1,hv1,hr1⟩ := checkArgsMatchV2_cons_iff.mp hr0
  let ⟨v2,h2,hv2⟩ := checkArgsMatchV2_singleton_inv hr1
  let ⟨pv,hpv,_⟩ := (checkValV2_ref_sized_iff (by rfl)).mp hv0
  let ⟨bits,hbits,htrunc⟩ := checkValV2_int_iff.mp hv1
  let ⟨limited,hlimited⟩ := checkValV2_bool_iff.mp hv2
  have heq : q.args = [.ptr pv,.scalar ⟨.i64,false,bits⟩,.bool limited] := by
    rw [h0,h1,h2,hpv,hbits,hlimited]
  refine ⟨pv,bits,limited,heq,htrunc,?_⟩
  have hRefs := h.2.2.1
  change refsValidInMemList (entryMemoryWithCaller q.callerMem)
    [.ref .mut U,U,.bool] q.args = true at hRefs
  rw [heq] at hRefs
  change ((match refValidInMem (entryMemoryWithCaller q.callerMem) .mut U (.ptr pv) with
    | .ok () => true | .error _ => false) && true) = true at hRefs
  cases hRef : refValidInMem (entryMemoryWithCaller q.callerMem) .mut U (.ptr pv) with
  | error k => rw [hRef] at hRefs; cases hRefs
  | ok u => cases u; rfl

private theorem frame_refl (cm : CallerMemory) (aid offset : Nat) :
    Spec.preservesFrame cm cm aid offset := by
  refine ⟨rfl,?_⟩
  intro i a h
  exact ⟨a,h,rfl,rfl,rfl,rfl,rfl,fun _ _ => rfl⟩

private theorem store_exists (cm : CallerMemory) (pv : PtrVal) (aid : AllocId)
    (a : Allocation) (next : ScalarVal)
    (hWF : checkValV2 (.scalar next) U = true)
    (hFind : findAllocation aid cm.allocations = some a)
    (hLive : a.live = true) (hMut : a.mutability = .mut)
    (hBounds : isInBounds a pv.offsetBytes.toNat 8 = true)
    (hAlign : isAligned a pv.offsetBytes.toNat 3 = true) :
    ∃ m', storeIndirectV2 (entryMemoryWithCaller cm) U
      ⟨aid,pv.offsetBytes.toNat⟩ (.scalar next) = .ok m' := by
  unfold storeIndirectV2
  rw [show layoutOfTyV2 U = some ⟨8,3⟩ from rfl]
  dsimp only
  have hEnc : encodeValV2 profileV2TargetEndian U (.scalar next) =
      .ok ((encodeUInt profileV2TargetEndian 8 next.bits.toNat).map
        (fun b => AllocByte.init b none)) := by
    change (if !checkValV2 (.scalar next) U then Except.error FaultKind.unsupported
      else encodeVal profileV2TargetEndian U (.scalar next)) = _
    rw [ite_bool_false (by rw [hWF]; rfl)]
    unfold encodeVal
    rw [ite_bool_false (by
      have hV1 : checkVal (.scalar next) U = true := hWF
      rw [hV1]; rfl)]
    rfl
  rw [hEnc]
  dsimp only
  have hLen : ((encodeUInt profileV2TargetEndian 8 next.bits.toNat).map
    (fun b => AllocByte.init b none)).length = 8 := rfl
  rw [writeBytes_nonempty_ok_of_alloc (by rw [hLen]; rfl) hFind hLive hMut
    (by rw [hLen]; exact hBounds) hAlign]
  exact ⟨_,rfl⟩
end Proof
namespace Proof
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
private def StoreFrameClaim : Prop :=
  ∀ (cm : CallerMemory) (pv : PtrVal) (aid : AllocId) (a : Allocation)
    (next : ScalarVal) (m' : MemoryState),
    validCallerMemory cm = true →
    findAllocation aid cm.allocations = some a →
    a.live = true → a.mutability = .mut →
    isInBounds a pv.offsetBytes.toNat 8 = true →
    isAligned a pv.offsetBytes.toNat 3 = true →
    checkValV2 (.scalar next) U = true →
    next.width = .i64 → next.signed = false →
    storeIndirectV2 (entryMemoryWithCaller cm) U
      ⟨aid,pv.offsetBytes.toNat⟩ (.scalar next) = .ok m' →
    Spec.preservesFrame cm (extractCallerMemory cm m') aid pv.offsetBytes.toNat ∧
    Spec.slotBytes (extractCallerMemory cm m') aid pv.offsetBytes.toNat next.bits.toNat ∧
    Spec.slotValue (extractCallerMemory cm m') aid pv.offsetBytes.toNat next.bits.toNat

private theorem storeFrame : StoreFrameClaim := by
  intro cm pv aid alloc next m' hCM hFind hLive hMut hBounds hAlign hWF hWidth hSign hStore
  have hw : next.wf = true := by
    let ⟨bits,hVal,hTr⟩ := checkValV2_int_iff.mp hWF
    have hNext : next = ⟨.i64,false,bits⟩ := Val.scalar.inj hVal
    rw [hNext]
    change (truncateBits .i64 bits == bits) = true
    exact beq_iff_eq.mpr hTr
  have hb : pv.offsetBytes.toNat+8 ≤ alloc.bytes.length := Nat.le_of_ble_eq_true hBounds
  exact GrantStore.store_u64 cm (entryMemoryWithCaller cm) m' aid pv.offsetBytes.toNat
    next alloc hCM rfl hFind hLive hMut hb hAlign hw hWidth hSign hStore

-- Combine byte-level framing with the natural-number charging relation.
private theorem total (q : Query)
    (hValid : ValidEntryArgsV2 Captured.body_0 q) :
    ∃ out : Out, (∃ fuel, execProgV2 p fuel q (fun o => o = .returned out)) ∧
      Spec.chargePost q out := by
  let ⟨pv,amount,limited,hArgs,hAT,hRef⟩ := args q hValid
  let ⟨aid,alloc,sv,hAid,hFind,hLive,hMut,hBounds,hAlign,hLoad,hWF,hW,hS,hRT,hr,hSlot⟩ :=
    U64Helper.caller_mut_u64 hRef
  have ha := typed_lt hAT
  have hSv : sv = ⟨.i64,false,sv.bits⟩ := by
    cases sv with
    | mk w s b => dsimp only at hW hS; cases hW; cases hS; rfl
  have hWFA : checkValV2 (.scalar ⟨.i64,false,amount⟩) U = true :=
    checkValV2_int_iff.mpr ⟨amount,rfl,hAT⟩
  let next : ScalarVal := ⟨.i64,false,BitVec.ofNat 128 (sv.bits.toNat-amount.toNat)⟩
  have hn : sv.bits.toNat-amount.toNat < 2^64 :=
    Nat.lt_of_le_of_lt (Nat.sub_le _ _) hr
  have hNT : truncateBits .i64 next.bits = next.bits := truncateBits_i64_ofNat_lt hn
  have hWFN : checkValV2 (.scalar next) U = true :=
    checkValV2_int_iff.mpr ⟨next.bits,rfl,hNT⟩
  have hToNat : next.bits.toNat = sv.bits.toNat-amount.toNat :=
    toNat_bvOfNat_128 (Nat.lt_trans hn (by decide))
  let ⟨mem',hStore⟩ := store_exists q.callerMem pv aid alloc next hWFN
    hFind hLive hMut hBounds hAlign
  have hFrame := storeFrame q.callerMem pv aid alloc next mem' hValid.1 hFind
    hLive hMut hBounds hAlign hWFN rfl rfl hStore
  rw [hToNat] at hFrame
  let over : Bool := decide (sv.bits.toNat < amount.toNat)
  have hCmp : evalBinOp .gt (.scalar ⟨.i64,false,amount⟩) (.scalar sv) = .ok (.bool over) := by
    rw [hSv]
    exact compare hr ha
  have hSub : over = false →
      evalBinOp .sub (.scalar sv) (.scalar ⟨.i64,false,amount⟩) = .ok (.scalar next) := by
    intro hOver
    have hle : amount.toNat ≤ sv.bits.toNat :=
      Nat.le_of_not_gt (of_decide_eq_false hOver)
    rw [hSv]
    exact subtract hr ha hle
  have hInit := BodyCtx.initStateV2_ok_frameV2
    (⟨Captured.program,0,Captured.body_0⟩ : BodyCtx) rfl admitted hValid
  change initStateV2 p q = .ok (stateV2 (frameV2 0 0 0
    (initLocalsLoop Captured.body_0 q.args 0 Captured.body_0.locals))
    q.callerMem (entryMemoryWithCaller q.callerMem)) at hInit
  rw [hArgs] at hInit
  let out : Out := if limited then if over then ⟨.bool false,q.callerMem⟩ else
    ⟨.bool true,extractCallerMemory q.callerMem mem'⟩ else ⟨.bool true,q.callerMem⟩
  have hRuns := execution q.callerMem pv (.scalar ⟨.i64,false,amount⟩) (.scalar sv)
    (.scalar next) limited over aid alloc mem' hValid.1 hAid hFind hLive hMut hWFA
    hWF hWFN hLoad hCmp hSub hStore
  have hExec : ∃ fuel, execProgV2 p fuel q (fun o => o = .returned out) :=
    execProgV2_of_runsV2 hInit hRuns
  refine ⟨out,hExec,?_⟩
  unfold Spec.chargePost
  rw [hArgs]
  cases hLimited : limited with
  | false =>
    dsimp only [out]
    rw [hLimited]
    change ∃ (id initial final : Nat), pv.allocId = some id ∧
      IntWidth.i64 = .i64 ∧ false = false ∧ initial < 2^64 ∧
      amount.toNat < 2^64 ∧ final < 2^64 ∧
      Spec.slotValue q.callerMem id pv.offsetBytes.toNat initial ∧
      Spec.slotValue q.callerMem id pv.offsetBytes.toNat final ∧
      Spec.chargeRelation false initial amount.toNat true final ∧
      Spec.preservesFrame q.callerMem q.callerMem id pv.offsetBytes.toNat ∧
      (true = false ∨ false = false → q.callerMem = q.callerMem) ∧
      (false = true → true = true → Spec.slotBytes q.callerMem id pv.offsetBytes.toNat final)
    refine ⟨aid,sv.bits.toNat,sv.bits.toNat,hAid,rfl,rfl,hr,ha,hr,hSlot,hSlot,?_,
      frame_refl _ _ _,fun _ => rfl,fun h => Bool.noConfusion h⟩
    simp only [Spec.chargeRelation, Spec.chargeAccepted, Spec.chargeNext,
      Bool.not_false, Bool.true_or, Bool.false_and, Bool.false_eq_true,
      Bool.true_eq_false, ↓reduceIte, false_implies, or_true, implies_true, and_self]
  | true =>
    cases hOver : over with
    | true =>
      have hgt : sv.bits.toNat < amount.toNat := of_decide_eq_true hOver
      have hnle : ¬amount.toNat ≤ sv.bits.toNat := Nat.not_le_of_gt hgt
      dsimp only [out]
      rw [hLimited]
      rw [hOver]
      change ∃ (id initial final : Nat), pv.allocId = some id ∧
        IntWidth.i64 = .i64 ∧ false = false ∧ initial < 2^64 ∧
        amount.toNat < 2^64 ∧ final < 2^64 ∧
        Spec.slotValue q.callerMem id pv.offsetBytes.toNat initial ∧
        Spec.slotValue q.callerMem id pv.offsetBytes.toNat final ∧
        Spec.chargeRelation true initial amount.toNat false final ∧
        Spec.preservesFrame q.callerMem q.callerMem id pv.offsetBytes.toNat ∧
        (false = false ∨ true = false → q.callerMem = q.callerMem) ∧
        (true = true → false = true → Spec.slotBytes q.callerMem id pv.offsetBytes.toNat final)
      refine ⟨aid,sv.bits.toNat,sv.bits.toNat,hAid,rfl,rfl,hr,ha,hr,hSlot,hSlot,?_,
        frame_refl _ _ _,fun _ => rfl,fun _ h => Bool.noConfusion h⟩
      simp [Spec.chargeRelation,Spec.chargeAccepted,Spec.chargeNext,hnle]
    | false =>
      have hle : amount.toNat ≤ sv.bits.toNat := Nat.le_of_not_gt (of_decide_eq_false hOver)
      dsimp only [out]
      rw [hLimited]
      rw [hOver]
      change ∃ (id initial final : Nat), pv.allocId = some id ∧
        IntWidth.i64 = .i64 ∧ false = false ∧ initial < 2^64 ∧
        amount.toNat < 2^64 ∧ final < 2^64 ∧
        Spec.slotValue q.callerMem id pv.offsetBytes.toNat initial ∧
        Spec.slotValue (extractCallerMemory q.callerMem mem') id pv.offsetBytes.toNat final ∧
        Spec.chargeRelation true initial amount.toNat true final ∧
        Spec.preservesFrame q.callerMem (extractCallerMemory q.callerMem mem') id pv.offsetBytes.toNat ∧
        (true = false ∨ true = false → extractCallerMemory q.callerMem mem' = q.callerMem) ∧
        (true = true → true = true →
          Spec.slotBytes (extractCallerMemory q.callerMem mem') id pv.offsetBytes.toNat final)
      refine ⟨aid,sv.bits.toNat,sv.bits.toNat-amount.toNat,hAid,rfl,rfl,hr,ha,hn,hSlot,
        hFrame.2.2,?_,hFrame.1,fun h => h.elim (fun hf => Bool.noConfusion hf) (fun hf => Bool.noConfusion hf),fun _ _ => hFrame.2.1⟩
      simp [Spec.chargeRelation,Spec.chargeAccepted,Spec.chargeNext,hle,Nat.sub_add_cancel hle]
end Proof
namespace Proof
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
private theorem full : Expected.claim := by
  refine ⟨rfl,rfl,rfl,rfl,rfl,rfl,?_,?_⟩
  · intro defId body hBody
    cases defId with
    | zero =>
      change some Captured.body_0 = some body at hBody
      cases hBody
      refine ⟨rfl,admitted,?_⟩
      intro q hValid _
      let ⟨out,⟨fuel,hExec⟩,_⟩ := total q hValid
      exact (spec_and_behaviorV2_of_exec_eq hExec).1
    | succ _ => cases hBody
  · refine ⟨0,Captured.body_0,rfl,rfl,?_,?_⟩
    · refine ⟨rfl,admitted,?_⟩
      intro q hValid _
      let ⟨out,⟨fuel,hExec⟩,hPost⟩ := total q hValid
      exact (spec_and_behaviorV2_of_exec_eq hExec).2.2.2
        (Spec.chargeContract.post q) hPost
    · intro q hValid
      let ⟨out,⟨fuel,hExec⟩,hPost⟩ := total q hValid
      have h := spec_and_behaviorV2_of_exec_eq hExec
      exact ⟨h.2.2.1,out,h.2.1,hPost⟩

theorem verify : Expected.claim := full

end Proof
