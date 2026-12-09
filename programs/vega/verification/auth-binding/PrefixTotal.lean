prelude
import PrefixEntry
import SharedInput
import Memory
import ArrayRead
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
namespace AuthBinding.PrefixProof
abbrev B : MirTy := .int .i8 false
set_option maxRecDepth 2048
set_option maxHeartbeats 1000000
theorem reads_of_bytes (cm : CallerMemory) (a e : PtrVal) (n : UInt64)
    (actual enrolled : List UInt8)
    (ha : AuthBinding.SharedInput.BytesAt cm a 32 actual)
    (he : AuthBinding.SharedInput.BytesAt cm e n.toNat enrolled)
    (hr : refValidInMem (entryMemoryWithCaller cm) .shared (.slice B) (.slicePtr e n) = .ok ()) :
    Reads cm a e n (fun j => actual[j]?.getD 0) (fun j => enrolled[j]?.getD 0) := by
  refine ⟨hr,?_,?_⟩
  · intro ls idx i hit hptr hidx hi
    obtain ⟨aid,alloc,b,prov,hp,hfind,hl,hbound,hal,_,_,haddr,hbyte,_,hload⟩ := ha.atByte i hi
    have hn := usize_nat i (Nat.lt_trans hi (by decide))
    have hh := AuthBinding.HeaderProof.read_array_index Captured.body_2.locals ls
      (entryMemoryWithCaller cm) 1 idx 32 (BitVec.ofNat 128 i) a aid alloc (Spec.byteVal b)
      rfl hptr hit hidx (by rw [hn]; exact hi) hp hfind hl hbound hal
      (by rw [hn]; exact haddr) (by rw [hn]; exact hload)
    simpa only [hn,hbyte,Option.getD_some,AuthBinding.SharedInput.byteVal_eq] using hh
  · intro ls idx i hit hptr hidx hi hin
    obtain ⟨aid,alloc,b,prov,hp,hfind,hl,_,_,hbound,hal,_,hbyte,_,hload⟩ := he.atByte i hin
    have hn := usize_nat i (Nat.lt_trans hi (by decide))
    have hh := AuthBinding.Memory.read_slice_byte
      (tys := Captured.body_2.locals) (locals := ls) (sl := 2) (ix := idx)
      (mem := entryMemoryWithCaller cm) (len := n) (sv := ⟨.isize,false,BitVec.ofNat 128 i⟩)
      rfl hptr hit hidx rfl rfl (by rw [hn]; exact hin) hp hfind hl
      (by rw [hn]; exact hbound) (by rw [hn]; exact hal) (by rw [hn]; exact hload)
    simpa only [hn,hbyte,Option.getD_some,AuthBinding.SharedInput.byteVal_eq] using hh


theorem list_eq_of_getD (xs ys : List UInt8) (hl : xs.length = ys.length)
    (hp : ∀ j, j < xs.length → xs[j]?.getD 0 = ys[j]?.getD 0) : xs = ys := by
  induction xs generalizing ys with
  | nil =>
    cases ys with
    | nil => rfl
    | cons y ys => cases hl
  | cons x xs ih =>
    cases ys with
    | nil => cases hl
    | cons y ys =>
      have hxy : x = y := hp 0 (Nat.zero_lt_succ _)
      have ht : xs = ys := ih ys (Nat.succ.inj hl) (fun j hj => hp (j+1) (Nat.succ_lt_succ hj))
      cases hxy
      cases ht
      rfl

theorem and_true {a b : Bool} (h : (a && b) = true) : a = true ∧ b = true := by
  cases a <;> cases b <;> simp_all

theorem entry_args (q : Query) (hv : ValidEntryArgsV2 Captured.body_2 q) :
    ∃ (a e : PtrVal) (n : UInt64) (activation : Bool),
      q.args = [.ptr a,.slicePtr e n,.bool activation] ∧ e.width = .isize ∧
      refValidInMem (entryMemoryWithCaller q.callerMem) .shared (.array B 32) (.ptr a) = .ok () ∧
      refValidInMem (entryMemoryWithCaller q.callerMem) .shared (.slice B) (.slicePtr e n) = .ok () := by
  have hargs : checkArgsMatchV2 q.args [.ref .shared (.array B 32),.ref .shared (.slice B),.bool] = true := hv.2.1
  obtain ⟨v0,r0,h0,hv0,hr0⟩ := checkArgsMatchV2_cons_iff.mp hargs
  obtain ⟨v1,v2,h1,hv1,hv2⟩ := checkArgsMatchV2_pair_inv hr0
  obtain ⟨a,ha,_⟩ := (checkValV2_ref_sized_iff (by rfl)).mp hv0
  obtain ⟨e,n,he,hw⟩ := checkValV2_slicePtr_iff.mp hv1
  obtain ⟨activation,hb⟩ := checkValV2_bool_iff.mp hv2
  have heq : q.args = [.ptr a,.slicePtr e n,.bool activation] := by rw [h0,h1,ha,he,hb]
  have hRefs := hv.2.2.1
  change refsValidInMemList (entryMemoryWithCaller q.callerMem)
    [.ref .shared (.array B 32),.ref .shared (.slice B),.bool] q.args = true at hRefs
  rw [heq] at hRefs
  dsimp only [refsValidInMemList] at hRefs
  exact ⟨a,e,n,activation,heq,hw,
    AuthBinding.SharedInput.refValid_of_refsValid (and_true hRefs).1,
    AuthBinding.SharedInput.refValid_of_refsValid (and_true (and_true hRefs).2).1⟩

 theorem total (q : Query) (hv : ValidEntryArgsV2 Captured.body_2 q) :
    ∃ out : Out, (∃ fuel, execProgV2 p fuel q (fun o => o = .returned out)) ∧ Spec.prefixPost q out := by
  obtain ⟨a,e,n,activation,hargs,hw,har,her⟩ := entry_args q hv
  obtain ⟨record,ha⟩ := AuthBinding.SharedInput.array32_bytes hv.1 har
  obtain ⟨action,he⟩ := AuthBinding.SharedInput.slice_bytes hv.1 her
  have r := reads_of_bytes q.callerMem a e n record action ha he her
  have hInit := BodyCtx.initStateV2_ok_frameV2
    (⟨Captured.program,2,Captured.body_2⟩ : BodyCtx) rfl (by rfl) hv
  change initStateV2 p q = .ok (stateV2 (frameV2 2 0 0
    (initLocalsLoop Captured.body_2 q.args 0 Captured.body_2.locals)) q.callerMem
    (entryMemoryWithCaller q.callerMem)) at hInit
  rw [hargs] at hInit
  change initStateV2 p q = .ok (stateV2 (frameV2 2 0 0 (entryLocals a e n activation))
    q.callerMem (entryMemoryWithCaller q.callerMem)) at hInit
  obtain ⟨accepted,hRun,hPost⟩ := entry_total q.callerMem hv.1 a e n activation hw _ _ r
  refine ⟨⟨.bool accepted,q.callerMem⟩,execProgV2_of_runsV2 hInit hRun,?_⟩
  unfold Spec.prefixPost
  rw [hargs]
  refine ⟨record,action,ha.region,he.region,?_,rfl⟩
  constructor
  · intro hyes
    obtain ⟨hlen,hbytes,hactivation⟩ := hPost.mp hyes
    have hlen' : 32 ≤ action.length := by rw [he.region.1]; exact hlen
    refine ⟨hlen',list_eq_of_getD (action.take 32) record
      ((AuthBinding.SharedInput.take_length action 32 hlen').trans ha.region.1.symm) ?_,?_⟩
    · intro j hj
      have hj32 : j < 32 := by rw [AuthBinding.SharedInput.take_length action 32 hlen'] at hj; exact hj
      rw [AuthBinding.SharedInput.take_index action 32 j hj32]
      exact (hbytes j hj32).symm
    · intro h
      rw [he.region.1]
      exact hactivation h
  · intro hh
    apply hPost.mpr
    refine ⟨by rw [← he.region.1]; exact hh.1,?_,?_⟩
    · intro j hj
      have ht := congrArg (fun xs : List UInt8 => xs[j]?.getD 0) hh.2.1
      rw [AuthBinding.SharedInput.take_index action 32 j hj] at ht
      exact ht.symm
    · intro h
      rw [← he.region.1]
      exact hh.2.2 h

theorem target : Spec.targetProperty Captured.program
    "rust-path-v1::signer_action_matches" Spec.prefixPost := by
  refine ⟨2,Captured.body_2,rfl,rfl,?_,?_⟩
  · refine ⟨rfl,(by rfl),?_⟩
    intro q hv _
    obtain ⟨out,⟨fuel,hExec⟩,hPost⟩ := total q hv
    exact (spec_and_behaviorV2_of_exec_eq hExec).2.2.2
      ((Spec.contract Spec.prefixPost).post q) hPost
  · intro q hv
    obtain ⟨out,⟨fuel,hExec⟩,hPost⟩ := total q hv
    have h := spec_and_behaviorV2_of_exec_eq hExec
    exact ⟨h.2.2.1,out,h.2.1,hPost⟩
end AuthBinding.PrefixProof
