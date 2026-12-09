module
prelude
public import Spec
public import CallerBytes

@[expose] public section

namespace GrantPolicyMemory

open Trusted.MirAst Trusted.MirSemantics

/- An adapter for the frozen grant relation. The extractor parameter avoids
coupling this module to the authorization target's different local Spec. -/
theorem byteValues_of_initialized (extract : AllocByte → UInt8)
    (hExtract : ∀ b prov, extract (.init b prov) = b)
    (cells : List AllocByte) (hInit : isSliceAllInit cells = true) :
    Spec.byteValues cells = some (cells.map extract) := by
  induction cells with
  | nil => rfl
  | cons cell cells ih =>
    cases cell with
    | uninit => cases hInit
    | init b prov =>
      change (Spec.byteValues cells).map (b :: ·) =
        some (extract (.init b prov) :: cells.map extract)
      rw [ih hInit, hExtract]
      rfl

/-- A checked whole-span read of initialized bytes supplies the grant Spec's
exact memory relation; arbitrary initialized-byte provenance is retained. -/
theorem memoryBytes_of_initialized_span
    {cm : CallerMemory} {ptr : PtrVal} {size : Nat} {bytes : Spec.Bytes}
    (extract : AllocByte → UInt8)
    (hExtract : ∀ b prov, extract (.init b prov) = b)
    (hLen : bytes.length = size)
    (hSpan : size = 0 ∨ ∃ aid cells,
      ptr.allocId = some aid ∧
      readBytes (entryMemoryWithCaller cm) ⟨aid, ptr.offsetBytes.toNat⟩ size 0 =
        .ok cells ∧
      isSliceAllInit cells = true ∧ cells.map extract = bytes) :
    Spec.memoryBytes cm ptr size bytes := by
  refine ⟨hLen, ?_⟩
  cases hSpan with
  | inl hz => exact .inl hz
  | inr hs =>
    exact hs.elim fun aid hs => hs.elim fun cells h =>
      .inr ⟨aid, cells, h.1, h.2.1, by
        rw [byteValues_of_initialized extract hExtract cells h.2.2.1, h.2.2.2]⟩

/-- Actual legal shared slices admit the frozen grant byte relation and all
generic indexed-read facts. The zero-length case needs no allocation. -/
theorem valid_slice_bytes {cm : CallerMemory} {p : PtrVal} {len : UInt64}
    (hCM : validCallerMemory cm = true)
    (hValid : refValidInMem (entryMemoryWithCaller cm) .shared
      (.slice (.int .i8 false)) (.slicePtr p len) = .ok ()) :
    ∃ bytes, Spec.sliceBytes cm (.slicePtr p len) bytes ∧
      CallerBytes.BytesAt cm p len.toNat bytes := by
  exact (CallerBytes.slice_bytes_with_span hCM hValid).elim fun bytes h =>
    ⟨bytes, memoryBytes_of_initialized_span CallerBytes.rawByte
      (fun _ _ => rfl) h.1.region.1 h.2, h.1⟩

/-- Legal 32-byte key references supply the same exact grant relation. -/
theorem valid_array32_bytes {cm : CallerMemory} {p : PtrVal}
    (hCM : validCallerMemory cm = true)
    (hValid : refValidInMem (entryMemoryWithCaller cm) .shared
      (.array (.int .i8 false) 32) (.ptr p) = .ok ()) :
    ∃ bytes, Spec.keyBytes cm (.ptr p) bytes ∧
      CallerBytes.BytesAt cm p 32 bytes := by
  exact (CallerBytes.array32_initialized hValid).elim fun aid h =>
    h.elim fun a h => by
      have hBytes := CallerBytes.bytesAt_of_initialized hCM h.1 h.2.1
        h.2.2.1 h.2.2.2.1 h.2.2.2.2
      refine ⟨_, ?_, hBytes⟩
      exact memoryBytes_of_initialized_span CallerBytes.rawByte (fun _ _ => rfl)
        hBytes.region.1 (.inr ⟨aid, _, h.1,
          CallerBytes.read_span h.2.1 h.2.2.1 h.2.2.2.1, h.2.2.2.2, rfl⟩)

theorem memoryBytes_unique {cm : CallerMemory} {p : PtrVal} {size : Nat}
    {left right : Spec.Bytes}
    (hLeft : Spec.memoryBytes cm p size left)
    (hRight : Spec.memoryBytes cm p size right) : left = right := by
  have empty (hz : size = 0) : left = right := by
    have hl : left = [] := List.eq_nil_of_length_eq_zero (hLeft.1.trans hz)
    have hr : right = [] := List.eq_nil_of_length_eq_zero (hRight.1.trans hz)
    exact hl.trans hr.symm
  cases hLeft.2 with
  | inl hz => exact empty hz
  | inr hLeft =>
    cases hRight.2 with
    | inl hz => exact empty hz
    | inr hRight =>
      obtain ⟨aidLeft, cellsLeft, hpLeft, hrLeft, hdLeft⟩ := hLeft
      obtain ⟨aidRight, cellsRight, hpRight, hrRight, hdRight⟩ := hRight
      have ha : aidLeft = aidRight := Option.some.inj (hpLeft.symm.trans hpRight)
      subst aidRight
      have hc : cellsLeft = cellsRight := Except.ok.inj (hrLeft.symm.trans hrRight)
      rw [← hc] at hdRight
      exact Option.some.inj (hdLeft.symm.trans hdRight)

/-- The generic per-byte facts concern the exact bytes already quantified by
the frozen grant contract, rather than a potentially different witness. -/
theorem valid_slice_given_bytes {cm : CallerMemory} {p : PtrVal} {len : UInt64}
    {bytes : Spec.Bytes} (hCM : validCallerMemory cm = true)
    (hValid : refValidInMem (entryMemoryWithCaller cm) .shared
      (.slice (.int .i8 false)) (.slicePtr p len) = .ok ())
    (hBytes : Spec.sliceBytes cm (.slicePtr p len) bytes) :
    CallerBytes.BytesAt cm p len.toNat bytes := by
  obtain ⟨witness, hMemory, hAt⟩ := valid_slice_bytes hCM hValid
  have heq := memoryBytes_unique hMemory hBytes
  exact heq ▸ hAt

theorem valid_array32_given_bytes {cm : CallerMemory} {p : PtrVal}
    {bytes : Spec.Bytes} (hCM : validCallerMemory cm = true)
    (hValid : refValidInMem (entryMemoryWithCaller cm) .shared
      (.array (.int .i8 false) 32) (.ptr p) = .ok ())
    (hBytes : Spec.keyBytes cm (.ptr p) bytes) :
    CallerBytes.BytesAt cm p 32 bytes := by
  obtain ⟨witness, hMemory, hAt⟩ := valid_array32_bytes hCM hValid
  have heq := memoryBytes_unique hMemory hBytes
  exact heq ▸ hAt

end GrantPolicyMemory
end
