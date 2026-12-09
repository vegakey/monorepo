prelude
import Captured
import SharedInput

open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
namespace AuthBinding.HeaderEntry

private theorem and_true {a b : Bool} (h : (a && b) = true) :
    a = true ∧ b = true := by
  cases a <;> cases b <;> cases h <;> exact ⟨rfl, rfl⟩

theorem entry_args (q : Query) (hv : ValidEntryArgsV2 Captured.body_0 q) :
    ∃ (pp wp dp : PtrVal) (nonce expiry kind len : BitVec 128),
      q.args = [.ptr pp, .ptr wp, .ptr dp,
        .scalar ⟨.i64, false, nonce⟩, .scalar ⟨.i64, true, expiry⟩,
        .scalar ⟨.i8, false, kind⟩, .scalar ⟨.i16, false, len⟩] ∧
      truncateBits .i64 nonce = nonce ∧
      truncateBits .i64 expiry = expiry ∧
      truncateBits .i8 kind = kind ∧
      truncateBits .i16 len = len ∧
      refValidInMem (entryMemoryWithCaller q.callerMem) .shared
        (.array (.int .i8 false) 32) (.ptr pp) = .ok () ∧
      refValidInMem (entryMemoryWithCaller q.callerMem) .shared
        (.array (.int .i8 false) 32) (.ptr wp) = .ok () ∧
      refValidInMem (entryMemoryWithCaller q.callerMem) .shared
        (.array (.int .i8 false) 32) (.ptr dp) = .ok () := by
  have hargs : checkArgsMatchV2 q.args
      [.ref .shared (.array (.int .i8 false) 32),
       .ref .shared (.array (.int .i8 false) 32),
       .ref .shared (.array (.int .i8 false) 32),
       .int .i64 false, .int .i64 true, .int .i8 false, .int .i16 false] = true :=
    hv.2.1
  obtain ⟨v0, r0, h0, hv0, hr0⟩ := checkArgsMatchV2_cons_iff.mp hargs
  obtain ⟨v1, r1, h1, hv1, hr1⟩ := checkArgsMatchV2_cons_iff.mp hr0
  obtain ⟨v2, r2, h2, hv2, hr2⟩ := checkArgsMatchV2_cons_iff.mp hr1
  obtain ⟨v3, r3, h3, hv3, hr3⟩ := checkArgsMatchV2_cons_iff.mp hr2
  obtain ⟨v4, r4, h4, hv4, hr4⟩ := checkArgsMatchV2_cons_iff.mp hr3
  obtain ⟨v5, v6, h5, hv5, hv6⟩ := checkArgsMatchV2_pair_inv hr4
  obtain ⟨pp, hp, _⟩ := (checkValV2_ref_sized_iff
    (v := v0) (reqMut := .shared) (pt := .array (.int .i8 false) 32) (by rfl)).mp hv0
  obtain ⟨wp, hw, _⟩ := (checkValV2_ref_sized_iff
    (v := v1) (reqMut := .shared) (pt := .array (.int .i8 false) 32) (by rfl)).mp hv1
  obtain ⟨dp, hd, _⟩ := (checkValV2_ref_sized_iff
    (v := v2) (reqMut := .shared) (pt := .array (.int .i8 false) 32) (by rfl)).mp hv2
  obtain ⟨nonce, hn, tn⟩ := checkValV2_int_iff.mp hv3
  obtain ⟨expiry, he, te⟩ := checkValV2_int_iff.mp hv4
  obtain ⟨kind, hk, tk⟩ := checkValV2_int_iff.mp hv5
  obtain ⟨len, hl, tl⟩ := checkValV2_int_iff.mp hv6
  have heq : q.args = [.ptr pp, .ptr wp, .ptr dp,
      .scalar ⟨.i64, false, nonce⟩, .scalar ⟨.i64, true, expiry⟩,
      .scalar ⟨.i8, false, kind⟩, .scalar ⟨.i16, false, len⟩] := by
    rw [h0, h1, h2, h3, h4, h5, hp, hw, hd, hn, he, hk, hl]
  have hRefs := hv.2.2.1
  change refsValidInMemList (entryMemoryWithCaller q.callerMem)
    [.ref .shared (.array (.int .i8 false) 32),
     .ref .shared (.array (.int .i8 false) 32),
     .ref .shared (.array (.int .i8 false) 32),
     .int .i64 false, .int .i64 true, .int .i8 false, .int .i16 false]
    q.args = true at hRefs
  rw [heq] at hRefs
  dsimp only [refsValidInMemList] at hRefs
  exact ⟨pp, wp, dp, nonce, expiry, kind, len, heq, tn, te, tk, tl,
    AuthBinding.SharedInput.refValid_of_refsValid (and_true hRefs).1,
    AuthBinding.SharedInput.refValid_of_refsValid (and_true (and_true hRefs).2).1,
    AuthBinding.SharedInput.refValid_of_refsValid (and_true (and_true (and_true hRefs).2).2).1⟩

end AuthBinding.HeaderEntry
