module
prelude
public import Anneal.MirWp.V2Memory
public import ByteLoad
public import Init.Data.List.Lemmas
public import Init.Omega

@[expose] public section
namespace CallerBytes
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

def region (cm : CallerMemory) (ptr : PtrVal) (n : Nat) (bytes : List UInt8) : Prop :=
  bytes.length = n ∧ ∀ j, j < n →
    ∃ (aid : AllocId) (a : Allocation) (b : UInt8) (prov : Option AllocId),
      ptr.allocId = some aid ∧ findAllocation aid cm.allocations = some a ∧
      bytes[j]? = some b ∧
      a.bytes[ptr.offsetBytes.toNat + j]? = some (.init b prov)

abbrev byteVal := GrantByteEqualityByteLoad.byteVal

theorem guard_of_ok {α : Type} {k : FaultKind} {b : Bool}
    {x : Except FaultKind α} {v : α}
    (h : (if b then .error k else x) = .ok v) : b = false ∧ x = .ok v := by
  cases b with
  | false => exact ⟨rfl,h⟩
  | true => cases h

theorem drop_length {α : Type} (xs : List α) (n : Nat) :
    (xs.drop n).length = xs.length - n := by
  induction xs generalizing n with
  | nil => cases n <;> simp [List.drop, List.length]
  | cons x xs ih =>
    cases n with
    | zero => rfl
    | succ n => simpa only [List.drop, List.length, Nat.succ_sub_succ_eq_sub] using ih n

theorem take_length {α : Type} (xs : List α) (n : Nat) (h : n ≤ xs.length) :
    (xs.take n).length = n := by
  induction xs generalizing n with
  | nil =>
    change n ≤ 0 at h
    have hz : n = 0 := by omega
    subst n
    rfl
  | cons x xs ih =>
    cases n with
    | zero => rfl
    | succ n =>
      change n+1 ≤ xs.length+1 at h
      exact congrArg Nat.succ (ih n (by omega))

theorem take_index {α : Type} (xs : List α) (n j : Nat) (h : j < n) :
    (xs.take n)[j]? = xs[j]? := by
  induction xs generalizing n j with
  | nil => cases n <;> rfl
  | cons x xs ih =>
    cases n with
    | zero => omega
    | succ n =>
      cases j with
      | zero => rfl
      | succ j => exact ih n j (by omega)

theorem drop_index {α : Type} (xs : List α) (n j : Nat) :
    (xs.drop n)[j]? = xs[n+j]? := by
  induction xs generalizing n j with
  | nil => cases n <;> rfl
  | cons x xs ih =>
    cases n with
    | zero => simp only [List.drop, Nat.zero_add]
    | succ n =>
      change (xs.drop n)[j]? = (x::xs)[n+1+j]?
      rw [show n+1+j = (n+j)+1 by omega]
      exact ih n j

theorem take_one_of_index {α : Type} (xs : List α) (n : Nat) (b : α)
    (h : xs[n]? = some b) : (xs.drop n).take 1 = [b] := by
  induction xs generalizing n with
  | nil => cases n <;> cases h
  | cons x xs ih =>
    cases n with
    | zero => cases h; rfl
    | succ n => exact ih n h

def rawByte : AllocByte → UInt8
  | .init b _ => b
  | .uninit => 0

theorem initialized_index {bs : List AllocByte}
    (h : isSliceAllInit bs = true) {j : Nat} (hj : j < bs.length) :
    ∃ b prov, bs[j]? = some (.init b prov) ∧
      (bs.map rawByte)[j]? = some b := by
  induction bs generalizing j with
  | nil => simp at hj
  | cons x xs ih =>
    cases x with
    | uninit => cases h
    | init b prov =>
      cases j with
      | zero => exact ⟨b,prov,rfl,rfl⟩
      | succ j =>
        exact ih h (Nat.lt_of_succ_lt_succ hj)

theorem aligned_byte (a : Allocation) (off : Nat) : isAligned a off 0 = true := by
  unfold isAligned
  change (Nat.ble 0 a.alignLog2 && Nat.beq (Nat.mod off 1) 0) = true
  have hm : Nat.mod off 1 = 0 := Nat.mod_one off
  rw [hm, Nat.ble_eq_true_of_le (Nat.zero_le _)]
  rfl

/-- Caller bytes, not a fabricated entry allocation. -/
theorem region_of_initialized {cm : CallerMemory} {p : PtrVal}
    {aid : AllocId} {a : Allocation} {n : Nat}
    (hp : p.allocId = some aid)
    (ha : findAllocation aid cm.allocations = some a)
    (hb : p.offsetBytes.toNat + n ≤ a.bytes.length)
    (hi : isSliceAllInit ((a.bytes.drop p.offsetBytes.toNat).take n) = true) :
    region cm p n
      (((a.bytes.drop p.offsetBytes.toNat).take n).map rawByte) := by
  have hlen : ((a.bytes.drop p.offsetBytes.toNat).take n).length = n := by
    exact take_length _ _ (by rw [drop_length]; omega)
  refine ⟨by simp [hlen], ?_⟩
  intro j hj
  obtain ⟨b,prov,hj',hr⟩ := initialized_index hi (by omega : j < ((a.bytes.drop p.offsetBytes.toNat).take n).length)
  refine ⟨aid,a,b,prov,hp,ha,hr,?_⟩
  simpa only [take_index _ n j hj, drop_index] using hj'

/-- The complete memory facts consumed by array and slice indexing bridges. -/
structure BytesAt (cm : CallerMemory) (p : PtrVal) (n : Nat) (bytes : List UInt8) : Prop where
  region : region cm p n bytes
  atByte : ∀ j, j < n → ∃ aid a b prov,
    p.allocId = some aid ∧ findAllocation aid cm.allocations = some a ∧
    a.live = true ∧ isInBounds a p.offsetBytes.toNat n = true ∧
    isAligned a p.offsetBytes.toNat 0 = true ∧
    isInBounds a (p.offsetBytes.toNat+j) 1 = true ∧
    isAligned a (p.offsetBytes.toNat+j) 0 = true ∧
    p.offsetBytes.toNat+j < 2^64 ∧ bytes[j]? = some b ∧
    a.bytes[p.offsetBytes.toNat+j]? = some (.init b prov) ∧
    loadIndirectV2 (entryMemoryWithCaller cm) (.int .i8 false)
      ⟨aid,p.offsetBytes.toNat+j⟩ = .ok (some (byteVal b))

theorem bytesAt_of_initialized {cm : CallerMemory} {p : PtrVal}
    {aid : AllocId} {a : Allocation} {n : Nat}
    (hcm : validCallerMemory cm = true)
    (hp : p.allocId = some aid) (ha : findAllocation aid cm.allocations = some a)
    (hl : a.live = true) (hb : p.offsetBytes.toNat+n ≤ a.bytes.length)
    (hi : isSliceAllInit ((a.bytes.drop p.offsetBytes.toNat).take n) = true) :
    BytesAt cm p n (((a.bytes.drop p.offsetBytes.toNat).take n).map rawByte) := by
  have hr := region_of_initialized hp ha hb hi
  refine ⟨hr, ?_⟩
  intro j hj
  obtain ⟨aid',a',b,prov,hp',ha',hraw,hbyte⟩ := hr.2 j hj
  have he : aid' = aid := Option.some.inj (hp'.symm.trans hp)
  subst aid'
  have he : a' = a := Option.some.inj (ha'.symm.trans ha)
  subst a'
  have hbj : isInBounds a (p.offsetBytes.toNat+j) 1 = true := by
    apply Nat.ble_eq.mpr
    omega
  have hread : readBytes (entryMemoryWithCaller cm) ⟨aid,p.offsetBytes.toNat+j⟩ 1 0 =
      .ok [.init b prov] := by
    unfold readBytes
    change (match findAllocation aid cm.allocations with | none => _ | some a => _) = _
    rw [ha]
    dsimp only
    rw [hl,hbj,aligned_byte]
    exact congrArg (Except.ok (ε := FaultKind)) (take_one_of_index _ _ _ hbyte)
  refine ⟨aid,a,b,prov,hp,ha,hl,Nat.ble_eq.mpr hb,aligned_byte _ _,
    hbj,aligned_byte _ _,?_,hraw,hbyte,?_⟩
  · have hsize := entryMemoryWithCaller_bytes_lt cm hcm ha
    change a.bytes.length < 18446744073709551616 at hsize
    change _ < 18446744073709551616
    omega
  · exact GrantByteEqualityByteLoad.load_initialized_byte hread

/-- All valid byte slices, including allocation-free empty slices. -/
theorem slice_bytes {cm : CallerMemory} {p : PtrVal} {len : UInt64}
    (hcm : validCallerMemory cm = true)
    (hv : refValidInMem (entryMemoryWithCaller cm) .shared
      (.slice (.int .i8 false)) (.slicePtr p len) = .ok ()) :
    ∃ bytes, BytesAt cm p len.toNat bytes := by
  have hc := sliceCheck_of_refValidInMem hv
  obtain ⟨_,_,hn,hs⟩ := sliceFromRawPartsCheck_u8_inv hc
  cases hp : p.allocId with
  | none =>
    have hz := (hn hp).2
    refine ⟨[], ?_⟩
    rw [hz]
    refine ⟨⟨rfl, ?_⟩, ?_⟩ <;> intro j hj <;> omega
  | some aid =>
    obtain ⟨a,ha,hl,hb,_,hi⟩ := hs aid hp
    exact ⟨_, bytesAt_of_initialized hcm hp ha hl hb hi⟩

theorem refValid_of_refsValid {m : MemoryState} {rm : Mutability}
    {pt : MirTy} {v : Val} (h : refsValidInMem m (.ref rm pt) v = true) :
    refValidInMem m rm pt v = .ok () := by
  unfold refsValidInMem at h
  cases hr : refValidInMem m rm pt v with
  | error k => rw [hr] at h; cases h
  | ok u => cases u; rfl

/-- Successful byte-array decoding forces initialization; values are decoded
by the shared byte decoder rather than a second decoder here. -/
theorem chunks_initialized (n : Nat) (bs : List AllocByte) {vs : List Val}
    (h : decodeFixedChunks 1 (decodeValV2 .little (.int .i8 false)) n bs =
      .ok (some vs)) : isSliceAllInit bs = true := by
  induction n generalizing bs vs with
  | zero =>
    cases bs with
    | nil => rfl
    | cons x xs => cases h
  | succ n ih =>
    cases bs with
    | nil => cases h
    | cons x xs =>
      cases x with
      | uninit =>
        simp only [decodeFixedChunks, List.take, List.drop] at h
        rw [show decodeValV2 .little (.int .i8 false) [.uninit] = .ok none from rfl] at h
        cases hd : decodeFixedChunks 1 (decodeValV2 .little (.int .i8 false)) n xs <;>
          rw [hd] at h <;> cases h
      | init b prov =>
        simp only [decodeFixedChunks, List.take, List.drop] at h
        rw [GrantByteEqualityByteLoad.decode_initialized_byte] at h
        cases hd : decodeFixedChunks 1 (decodeValV2 .little (.int .i8 false)) n xs with
        | error k => rw [hd] at h; cases h
        | ok opt =>
          cases opt with
          | none => rw [hd] at h; cases h
          | some vals => exact ih xs hd

theorem array32_initialized {m : MemoryState} {p : PtrVal}
    (hv : refValidInMem m .shared (.array (.int .i8 false) 32) (.ptr p) = .ok ()) :
    ∃ aid a, p.allocId = some aid ∧ findAllocation aid m.allocations = some a ∧
      a.live = true ∧ p.offsetBytes.toNat+32 ≤ a.bytes.length ∧
      isSliceAllInit ((a.bytes.drop p.offsetBytes.toNat).take 32) = true := by
  unfold refValidInMem at hv
  dsimp only at hv
  rw [ite_bool_false
    (rfl : (!isSupportedV2PointeeTy (.array (.int .i8 false) 32) &&
      !isOwnedDataTyV2 (.array (.int .i8 false) 32)) = false),
    show layoutOfTyV2 (.array (.int .i8 false) 32) = some ⟨32,0⟩ from rfl] at hv
  dsimp only at hv
  cases hp : p.allocId with
  | none =>
    rw [hp] at hv
    have hn : (Nat.beq p.offsetBytes.toNat 0 || Nat.blt 0 32) = true := by
      cases Nat.beq p.offsetBytes.toNat 0 <;> rfl
    rw [ite_bool_true hn] at hv
    cases hv
  | some aid =>
    rw [hp] at hv
    dsimp only at hv
    cases ha : findAllocation aid m.allocations with
    | none => rw [ha] at hv; cases hv
    | some a =>
      rw [ha] at hv
      dsimp only at hv
      obtain ⟨hguard,hrest⟩ := guard_of_ok hv
      change (match decodeValV2 .little (.array (.int .i8 false) 32)
          ((a.bytes.drop p.offsetBytes.toNat).take 32) with
        | .ok (some v) => recOwnedValidFromV2 m false [aid] (.array (.int .i8 false) 32) v
        | .ok none => .error .undefined
        | .error k => .error k) = .ok () at hrest
      have hgood : a.live = true ∧ isInBounds a p.offsetBytes.toNat 32 = true := by
        cases hl : a.live <;> cases hb : isInBounds a p.offsetBytes.toNat 32 <;>
          simp [hl,hb] at hguard ⊢
      have hdecode : ∃ v, decodeValV2 .little (.array (.int .i8 false) 32)
          ((a.bytes.drop p.offsetBytes.toNat).take 32) = .ok (some v) := by
        cases hd : decodeValV2 .little (.array (.int .i8 false) 32)
            ((a.bytes.drop p.offsetBytes.toNat).take 32) with
        | error k => rw [hd] at hrest; cases hrest
        | ok opt =>
          cases opt with
          | none => rw [hd] at hrest; cases hrest
          | some v => exact ⟨v,rfl⟩
      obtain ⟨v,hd⟩ := hdecode
      unfold decodeValV2 at hd
      change ((if !Nat.beq ((a.bytes.drop p.offsetBytes.toNat).take 32).length 32 then
        .error .unsupported
        else match decodeFixedChunks 1 (decodeValV2 .little (.int .i8 false)) 32
          ((a.bytes.drop p.offsetBytes.toNat).take 32) with
          | .error k => .error k
          | .ok none => .ok none
          | .ok (some vs) => .ok (some (.array vs))) : Except FaultKind (Option Val)) = .ok (some v) at hd
      obtain ⟨_,hd⟩ := guard_of_ok hd
      cases hc : decodeFixedChunks 1 (decodeValV2 .little (.int .i8 false)) 32
          ((a.bytes.drop p.offsetBytes.toNat).take 32) with
      | error k => rw [hc] at hd; cases hd
      | ok opt =>
        cases opt with
        | none => rw [hc] at hd; cases hd
        | some vs =>
          exact ⟨aid,a,rfl,ha,hgood.1,Nat.ble_eq.mp hgood.2,chunks_initialized _ _ hc⟩

theorem array32_bytes {cm : CallerMemory} {p : PtrVal}
    (hcm : validCallerMemory cm = true)
    (hv : refValidInMem (entryMemoryWithCaller cm) .shared
      (.array (.int .i8 false) 32) (.ptr p) = .ok ()) :
    ∃ bytes, BytesAt cm p 32 bytes := by
  obtain ⟨aid,a,hp,ha,hl,hb,hi⟩ := array32_initialized hv
  exact ⟨_, bytesAt_of_initialized hcm hp ha hl hb hi⟩

/-- Read the actual contiguous allocation span, retaining arbitrary provenance. -/
theorem read_span {cm : CallerMemory} {aid : AllocId} {a : Allocation}
    {off n : Nat} (ha : findAllocation aid cm.allocations = some a)
    (hl : a.live = true) (hb : off+n ≤ a.bytes.length) :
    readBytes (entryMemoryWithCaller cm) ⟨aid,off⟩ n 0 =
      .ok ((a.bytes.drop off).take n) := by
  unfold readBytes
  change (match findAllocation aid cm.allocations with | none => _ | some a => _) = _
  rw [ha]
  dsimp only
  cases n with
  | zero =>
    change ((if !isAligned a off 0 then .error .undefined else .ok []) :
      Except FaultKind (List AllocByte)) = .ok []
    rw [aligned_byte]
    rfl
  | succ n =>
    change ((if !a.live || !isInBounds a off (n+1) || !isAligned a off 0 then
      .error .undefined else .ok ((a.bytes.drop off).take (n+1))) :
      Except FaultKind (List AllocByte)) = _
    rw [hl,show isInBounds a off (n+1) = true from Nat.ble_eq.mpr hb,aligned_byte]
    rfl

/-- The byte witnesses together with their contiguous initialized memory read. -/
theorem slice_bytes_with_span {cm : CallerMemory} {p : PtrVal} {len : UInt64}
    (hcm : validCallerMemory cm = true)
    (hv : refValidInMem (entryMemoryWithCaller cm) .shared
      (.slice (.int .i8 false)) (.slicePtr p len) = .ok ()) :
    ∃ bytes, BytesAt cm p len.toNat bytes ∧
      (len.toNat = 0 ∨ ∃ aid cells,
        p.allocId = some aid ∧
        readBytes (entryMemoryWithCaller cm) ⟨aid,p.offsetBytes.toNat⟩ len.toNat 0 = .ok cells ∧
        isSliceAllInit cells = true ∧ cells.map rawByte = bytes) := by
  have hc := sliceCheck_of_refValidInMem hv
  obtain ⟨_,_,hn,hs⟩ := sliceFromRawPartsCheck_u8_inv hc
  cases hp : p.allocId with
  | none =>
    have hz := (hn hp).2
    obtain ⟨bytes,hbytes⟩ := slice_bytes hcm hv
    exact ⟨bytes,hbytes,Or.inl hz⟩
  | some aid =>
    obtain ⟨a,ha,hl,hb,_,hi⟩ := hs aid hp
    exact ⟨_,bytesAt_of_initialized hcm hp ha hl hb hi,
      Or.inr ⟨aid,_,rfl,read_span ha hl hb,hi,rfl⟩⟩

end CallerBytes
end
