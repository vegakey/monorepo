prelude
import Spec
import Codec
import Init.Data.BitVec.Bootstrap
import Init.Data.List.Lemmas
import Init.Data.List.TakeDrop
open Trusted.MirAst Trusted.MirSemantics
namespace AuthBinding.Client

theorem header_fields_view (program wallet deployment : List UInt8)
    (nonce expiry kind actionLen : Nat) :
    Spec.headerView (.tuple (Spec.headerFields program wallet deployment nonce expiry kind actionLen)) =
      some ((Spec.headerBytes program wallet deployment nonce expiry kind actionLen).map Spec.byteVal) := by
  simp only [Spec.headerView, Spec.headerFields, Spec.headerBytes,
    List.map_append, List.map_cons, List.map_nil]

theorem region_byte_unique {cm : CallerMemory} {ptr : PtrVal} {n j : Nat}
    {xs ys : List UInt8} (hx : Spec.region cm ptr n xs)
    (hy : Spec.region cm ptr n ys) (hj : j < n) : xs[j]? = ys[j]? := by
  rcases hx.2 j hj with ⟨aid,a,b,prov,hp,ha,hx,hax⟩
  rcases hy.2 j hj with ⟨aid',a',b',prov',hp',ha',hy,hay⟩
  have hid : aid = aid' := Option.some.inj (hp.symm.trans hp')
  subst aid'
  have hal : a = a' := Option.some.inj (ha.symm.trans ha')
  subst a'
  have hb : b = b' := by cases hax.symm.trans hay; rfl
  rw [hx, hy, hb]

theorem region_unique {cm : CallerMemory} {ptr : PtrVal} {n : Nat}
    {xs ys : List UInt8} (hx : Spec.region cm ptr n xs)
    (hy : Spec.region cm ptr n ys) : xs = ys := by
  apply List.ext_getElem?
  intro j
  by_cases hj : j < n
  · exact region_byte_unique hx hy hj
  · have hnx : xs[j]? = none := List.getElem?_eq_none (by rw [hx.1]; exact Nat.le_of_not_gt hj)
    have hny : ys[j]? = none := List.getElem?_eq_none (by rw [hy.1]; exact Nat.le_of_not_gt hj)
    rw [hnx,hny]

-- A client only knows the spec postcondition and independently read actual
-- runtime input bytes. Equality is a consequence, never a safety assumption.
theorem native_client_equality {cm after : CallerMemory} {ap ep : PtrVal}
    {n : UInt64} {actual enrolled : List UInt8}
    (ha : Spec.region cm ap 32 actual) (he : Spec.region cm ep n.toNat enrolled)
    (post : Spec.nativePost ⟨[.ptr ap,.slicePtr ep n],cm⟩ ⟨.bool true,after⟩) :
    actual = enrolled ∧ enrolled.length = 32 := by
  rcases post with ⟨actual',enrolled',ha',he',haccept,hframe⟩
  have hactual := region_unique ha ha'
  have henrolled := region_unique he he'
  subst actual'; subst enrolled'
  exact ⟨(haccept.mp rfl).2,(haccept.mp rfl).1⟩

theorem native_wrong_last_byte_rejected {cm after : CallerMemory} {ap ep : PtrVal}
    {n : UInt64} {actual enrolled : List UInt8} {accepted : Bool}
    (ha : Spec.region cm ap 32 actual) (he : Spec.region cm ep n.toNat enrolled)
    (hdifferent : actual[31]? ≠ enrolled[31]?)
    (post : Spec.nativePost ⟨[.ptr ap,.slicePtr ep n],cm⟩ ⟨.bool accepted,after⟩) :
    accepted = false := by
  cases accepted with
  | false => rfl
  | true =>
    have heq := (native_client_equality ha he post).1
    exact False.elim (hdifferent (congrArg (fun xs : List UInt8 => xs[31]?) heq))

theorem prefix_client_equality {cm after : CallerMemory} {rp ap : PtrVal}
    {n : UInt64} {record action : List UInt8} {activation : Bool}
    (hr : Spec.region cm rp 32 record) (ha : Spec.region cm ap n.toNat action)
    (post : Spec.prefixPost ⟨[.ptr rp,.slicePtr ap n,.bool activation],cm⟩ ⟨.bool true,after⟩) :
    action.take 32 = record := by
  rcases post with ⟨record',action',hr',ha',haccept,hframe⟩
  have hrecord := region_unique hr hr'
  have haction := region_unique ha ha'
  subst record'; subst action'
  exact (haccept.mp rfl).2.1

theorem prefix_wrong_last_byte_rejected {cm after : CallerMemory} {rp ap : PtrVal}
    {n : UInt64} {record action : List UInt8} {activation accepted : Bool}
    (hr : Spec.region cm rp 32 record) (ha : Spec.region cm ap n.toNat action)
    (hdifferent : record[31]? ≠ action[31]?)
    (post : Spec.prefixPost ⟨[.ptr rp,.slicePtr ap n,.bool activation],cm⟩ ⟨.bool accepted,after⟩) :
    accepted = false := by
  cases accepted with
  | false => rfl
  | true =>
    have heq := prefix_client_equality hr ha post
    have hb := congrArg (fun xs : List UInt8 => xs[31]?) heq
    have hh : (action.take 32)[31]? = action[31]? := List.getElem?_take_of_lt (by decide)
    rw [hh] at hb
    exact False.elim (hdifferent hb.symm)
def headerQuery (pp wp dp : PtrVal) (cm : CallerMemory) (h : AuthBinding.Encoding.Header) : Query :=
  ⟨[.ptr pp,.ptr wp,.ptr dp,
    .scalar ⟨.i64,false,BitVec.ofNat 128 h.nonce.toNat⟩,
    .scalar ⟨.i64,true,BitVec.ofNat 128 h.expiry.toNat⟩,
    .scalar ⟨.i8,false,BitVec.ofNat 128 h.kind.toNat⟩,
    .scalar ⟨.i16,false,BitVec.ofNat 128 h.actionLen.toNat⟩],cm⟩

theorem header_client_output {pp wp dp : PtrVal} {cm : CallerMemory} {out : Out}
    (h : AuthBinding.Encoding.Header)
    (hp : Spec.region cm pp 32 h.program.val)
    (hw : Spec.region cm wp 32 h.wallet.val)
    (hd : Spec.region cm dp 32 h.deployment.val)
    (post : Spec.headerPost (headerQuery pp wp dp cm h) out) :
    Spec.headerView out.ret = some ((Spec.headerBytes h.program.val h.wallet.val h.deployment.val
      h.nonce.toNat h.expiry.toNat h.kind.toNat h.actionLen.toNat).map Spec.byteVal) := by
  rcases post with ⟨program,wallet,deployment,hp',hw',hd',hfields,hret,hframe⟩
  have hpe := region_unique hp hp'
  have hwe := region_unique hw hw'
  have hde := region_unique hd hd'
  subst program; subst wallet; subst deployment
  have hn : h.nonce.toNat < 2 ^ 128 := Nat.lt_trans h.nonce.isLt (by decide)
  have he : h.expiry.toNat < 2 ^ 128 := Nat.lt_trans h.expiry.isLt (by decide)
  have hk : h.kind.toNat < 2 ^ 128 := Nat.lt_trans h.kind.toNat_lt (by decide)
  have hl : h.actionLen.toNat < 2 ^ 128 := Nat.lt_trans h.actionLen.isLt (by decide)
  simpa only [headerQuery, BitVec.toNat_ofNat, Nat.mod_eq_of_lt hn,
    Nat.mod_eq_of_lt he, Nat.mod_eq_of_lt hk, Nat.mod_eq_of_lt hl] using hret
theorem header_client_injectivity {pp wp dp pp' wp' dp' : PtrVal}
    {cm cm' : CallerMemory} {out out' : Out}
    (a b : AuthBinding.Encoding.Header)
    (hp : Spec.region cm pp 32 a.program.val)
    (hw : Spec.region cm wp 32 a.wallet.val)
    (hd : Spec.region cm dp 32 a.deployment.val)
    (hp' : Spec.region cm' pp' 32 b.program.val)
    (hw' : Spec.region cm' wp' 32 b.wallet.val)
    (hd' : Spec.region cm' dp' 32 b.deployment.val)
    (post : Spec.headerPost (headerQuery pp wp dp cm a) out)
    (post' : Spec.headerPost (headerQuery pp' wp' dp' cm' b) out')
    (same : out.ret = out'.ret) : a = b := by
  have ha := header_client_output a hp hw hd post
  have hb := header_client_output b hp' hw' hd' post'
  have harr := ha.symm.trans ((congrArg Spec.headerView same).trans hb)
  exact AuthBinding.Codec.specified_header_injective a b (Option.some.inj harr)
end AuthBinding.Client
