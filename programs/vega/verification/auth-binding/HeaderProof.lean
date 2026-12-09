prelude
import Captured
import ArrayRead
import Spec
import Client
import SharedInput
import HeaderEntry
import Anneal.MirWp.V2ReturnMem
import Anneal.MirWp.V2StepShield
import Anneal.MirWp.LeBytesBridge
import Anneal.InitLemmas
import Init.Data.Nat.Lemmas
import Init.Data.BitVec.Lemmas
import Init.Data.List.Lemmas
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
namespace AuthBinding.HeaderProof
set_option maxRecDepth 4096
set_option maxHeartbeats 2000000
abbrev uninit : LocalSlot := .immediate none
noncomputable abbrev p := entryProgForBody Captured.program 0
abbrev headerTy : MirTy := .struct_ ⟨3671481146,115,0,[0,32,64,96,104,114,112]⟩
  [.array U8 32,.array U8 32,.array U8 32,.array U8 8,.array U8 8,U8,.array U8 2]

theorem chunks_bytes (bs : List AllocByte) (hi : isSliceAllInit bs = true) :
    decodeFixedChunks 1 (decodeValV2 .little U8) bs.length bs =
      .ok (some ((bs.map CallerBytes.rawByte).map Spec.byteVal)) := by
  induction bs with
  | nil => rfl
  | cons b bs ih =>
    cases b with
    | uninit => cases hi
    | init b prov =>
      have ht : isSliceAllInit bs = true := hi
      simp only [List.length_cons,decodeFixedChunks,List.take,List.drop]
      rw [GrantPolicyByteLoad.decode_initialized_byte,ih ht]
      rfl

theorem array_data {cm : CallerMemory} {ptr : PtrVal}
    (hr : refValidInMem (entryMemoryWithCaller cm) .shared (.array U8 32) (.ptr ptr) = .ok ()) :
    ∃ bytes aid, Spec.region cm ptr 32 bytes ∧ ptr.allocId = some aid ∧
      loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨aid,ptr.offsetBytes.toNat⟩ =
        .ok (some (.array (bytes.map Spec.byteVal))) := by
  obtain ⟨aid,a,hp,ha,hl,hb,hi⟩ := CallerBytes.array32_initialized hr
  let bs := (a.bytes.drop ptr.offsetBytes.toNat).take 32
  have hlen : bs.length = 32 := CallerBytes.take_length _ _ (by rw [CallerBytes.drop_length]; omega)
  have hd : decodeValV2 .little (.array U8 32) bs =
      .ok (some (.array ((bs.map CallerBytes.rawByte).map Spec.byteVal))) := by
    unfold decodeValV2
    change (if !Nat.beq bs.length 32 then .error .unsupported else
      match decodeFixedChunks 1 (decodeValV2 .little U8) 32 bs with
      | .error k => .error k | .ok none => .ok none | .ok (some vs) => .ok (some (.array vs)) : Except FaultKind (Option Val)) = _
    rw [hlen]
    change (match decodeFixedChunks 1 (decodeValV2 .little U8) 32 bs with
      | .error k => .error k | .ok none => .ok none | .ok (some vs) => .ok (some (.array vs)) : Except FaultKind (Option Val)) = _
    rw [← hlen,chunks_bytes bs hi]
  refine ⟨bs.map CallerBytes.rawByte,aid,CallerBytes.region_of_initialized hp ha hb hi,hp,?_⟩
  change (match readBytes (entryMemoryWithCaller cm) ⟨aid,ptr.offsetBytes.toNat⟩ 32 0 with
    | .error k => .error k | .ok bytes => decodeValV2 .little (.array U8 32) bytes : Except FaultKind (Option Val)) = _
  rw [CallerBytes.read_span ha hl hb]
  exact hd

theorem read_array {tys : List MirTy} {ls : List LocalSlot} {m : MemoryState}
    {lid aid : Nat} {ptr : PtrVal} {bytes : List UInt8}
    (ht : Trusted.MirSemantics.getElem? tys lid = some (.ref .shared (.array U8 32)))
    (hs : Trusted.MirSemantics.getElem? ls lid = some (val (.ptr ptr)))
    (hp : ptr.allocId = some aid)
    (hr : loadIndirectV2 m (.array U8 32) ⟨aid,ptr.offsetBytes.toNat⟩ =
      .ok (some (.array (bytes.map Spec.byteVal)))) :
    evalRvalueV2 tys ls m (.array U8 32) (.use (.copy ⟨lid,[.deref]⟩)) =
      .ok (.array (bytes.map Spec.byteVal),ls,m) := by
  have hread : readPlaceV2 tys ls m false ⟨lid,[.deref]⟩ =
      .ok (.array U8 32,some (.array (bytes.map Spec.byteVal)),ls,m) := by
    unfold readPlaceV2
    rw [ht,hs]
    dsimp only
    rw [hp]
    change (match loadIndirectV2 m (.array U8 32) ⟨aid,ptr.offsetBytes.toNat⟩ with
      | .error k => .error k | .ok optVal => .ok (.array U8 32,optVal,ls,m) :
        Except FaultKind (MirTy × Option Val × List LocalSlot × MemoryState)) = _
    rw [hr]
  unfold evalRvalueV2 evalOperandToSlotV2
  dsimp only
  rw [hread]
  dsimp only
  rw [mirTy_beq_refl]
  rfl

theorem byte_wf (b : UInt8) : checkValV2 (Spec.byteVal b) U8 = true :=
  checkValV2_int_iff.mpr ⟨_,rfl,truncateBits_ofNat_of_lt .i8 b.toNat_lt⟩
theorem byte_array_wf (xs : List UInt8) :
    checkValV2 (.array (xs.map Spec.byteVal)) (.array U8 xs.length) = true := by
  have hall : checkValUniformV2 (fun v => checkValV2 v U8) (xs.map Spec.byteVal) = true := by
    induction xs with
    | nil => rfl
    | cons x xs ih =>
      change (checkValV2 (Spec.byteVal x) U8 && checkValUniformV2 (fun v => checkValV2 v U8) (xs.map Spec.byteVal)) = true
      rw [byte_wf,ih]
      rfl
  unfold checkValV2
  rw [List.length_map,Nat.beq_eq.mpr rfl,hall]
  rfl

theorem int_le_call (m : MemoryState) (w : IntWidth) (sgn : Bool) (bits : BitVec 128)
    (ht : truncateBits w bits = bits) :
    execCoreCallOpWithMemOutcome m (.intToLeBytes w sgn)
      [(.int w sgn,.scalar ⟨w,sgn,bits⟩)] (.array U8 w.byteSize) =
      .ok (.array ((leBytesOfNat w.byteSize bits.toNat).map Spec.byteVal)) m := by
  have hw : ScalarVal.wf ⟨w,sgn,bits⟩ = true := by
    unfold ScalarVal.wf
    dsimp only
    rw [ht]
    exact beq_self_eq_true bits
  unfold execCoreCallOpWithMemOutcome
  rw [show execAllocCoreCallOutcome m (.intToLeBytes w sgn)
    [(.int w sgn,.scalar ⟨w,sgn,bits⟩)] (.array U8 w.byteSize) = none from rfl]
  unfold execCoreCallWithMemOutcome execCoreCallOp
  dsimp only
  rw [show IntWidth.beq w w = true from by cases w <;> rfl,
    show (sgn != sgn) = false from by cases sgn <;> rfl,
    mirTy_beq_refl,hw]
  rfl

theorem kind_byte (bits : BitVec 128) (ht : truncateBits .i8 bits = bits) :
    (.scalar ⟨.i8,false,bits⟩ : Val) = Spec.byteVal (UInt8.ofNat bits.toNat) := by
  have hb : bits.toNat < 256 := by
    rw [← ht,toNat_truncateBits]
    exact Nat.mod_lt _ (by decide)
  unfold Spec.byteVal
  rw [UInt8.toNat_ofNat_of_lt' hb,BitVec.ofNat_toNat,BitVec.setWidth_eq]

private theorem no_ref_ids (vs : List Val) : refAllocIdsArray U8 vs = [] := by
  induction vs with
  | nil => rfl
  | cons v vs ih => cases v <;> change [] ++ refAllocIdsArray U8 vs = [] <;> rw [ih] <;> rfl
private theorem no_ref_spans (vs : List Val) : refAccessSpansArray U8 vs = [] := by
  induction vs with
  | nil => rfl
  | cons v vs ih => cases v <;> change [] ++ refAccessSpansArray U8 vs = [] <;> rw [ih] <;> rfl
private theorem valid_byte_array (m : MemoryState) (vs : List Val) :
    refsValidInMemArray m U8 vs = true := by
  induction vs with
  | nil => rfl
  | cons v vs ih => cases v <;> change (true && refsValidInMemArray m U8 vs) = true <;> rw [ih] <;> rfl

theorem copy_array_hazard {tys : List MirTy} {ls : List LocalSlot} {m : MemoryState}
    {src dst aid : Nat} {ptr : PtrVal} {old : Option Val}
    (ht : Trusted.MirSemantics.getElem? tys src = some (.ref .shared (.array U8 32)))
    (hs : Trusted.MirSemantics.getElem? ls src = some (val (.ptr ptr)))
    (hd : Trusted.MirSemantics.getElem? ls dst = some (.immediate old))
    (hp : ptr.allocId = some aid) :
    checkAssignCopyHazardV2 tys ls m (.local dst) (.array U8 32) (.use (.copy ⟨src,[.deref]⟩)) = .ok () := by
  have hd' : destCopySpanV2 ls (.local dst) (.array U8 32) = some (.immPath dst []) := by
    unfold destCopySpanV2
    dsimp only
    rw [hd]
  have hs' : srcPlaceCopySpanV2 tys ls m ⟨src,[.deref]⟩ = some (.memRange aid ptr.offsetBytes.toNat 32) := by
    unfold srcPlaceCopySpanV2
    rw [ht,hs]
    dsimp only
    rw [hp]
    rfl
  unfold checkAssignCopyHazardV2
  change (match destCopySpanV2 ls (.local dst) (.array U8 32), srcPlaceCopySpanV2 tys ls m ⟨src,[.deref]⟩ with
    | some d, some s => if copySpansOverlapV2 d s then .error .undefined else .ok ()
    | _, _ => .error .unsupported : Except FaultKind Unit) = _
  rw [hd',hs']
  rfl

-- Captured four-block execution. All local writes are immediate values.
def scalar (w : IntWidth) (sgn : Bool) (bits : BitVec 128) : Val := .scalar ⟨w,sgn,bits⟩
noncomputable def le (n : Nat) (bits : BitVec 128) : Val :=
  .array ((leBytesOfNat n bits.toNat).map Spec.byteVal)
noncomputable def result (program wallet deployment : List UInt8) (n e k l : BitVec 128) : Val :=
  .tuple [.array (program.map Spec.byteVal),.array (wallet.map Spec.byteVal),
    .array (deployment.map Spec.byteVal),le 8 n,le 8 e,scalar .i8 false k,le 2 l]
theorem scalar_wf (w : IntWidth) (sgn : Bool) (bits : BitVec 128)
    (h : truncateBits w bits = bits) : checkValV2 (scalar w sgn bits) (.int w sgn) = true :=
  checkValV2_int_iff.mpr ⟨_,rfl,h⟩
theorem le_wf (width : Nat) (bits : BitVec 128) :
    checkValV2 (le width bits) (.array U8 width) = true := by
  simpa only [le,LeBytesBridge.leBytesOfNat_length] using byte_array_wf (leBytesOfNat width bits.toNat)
theorem array_wf32 (bytes : List UInt8) (h : bytes.length = 32) :
    checkValV2 (.array (bytes.map Spec.byteVal)) (.array U8 32) = true := by
  simpa only [h] using byte_array_wf bytes

theorem result_wf (program wallet deployment : List UInt8) (n e k l : BitVec 128)
    (hp : program.length = 32) (hw : wallet.length = 32) (hd : deployment.length = 32)
    (hk : truncateBits .i8 k = k) : checkValV2 (result program wallet deployment n e k l) headerTy = true := by
  change (_ && (_ && (_ && (_ && (_ && (_ && (_ && true))))))) = true
  rw [array_wf32 program hp,array_wf32 wallet hw,array_wf32 deployment hd,
    le_wf,le_wf,scalar_wf .i8 false k hk,le_wf]
  rfl
noncomputable def entryLocals (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8) : List LocalSlot :=
  [uninit,
   val (.ptr pp),
   val (.ptr wp),
   val (.ptr dp),
   val (scalar .i64 false n),
   val (scalar .i64 true e),
   val (scalar .i8 false k),
   val (scalar .i16 false l),
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead]
noncomputable def block1Locals (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8) : List LocalSlot :=
  [uninit,
   val (.ptr pp),
   val (.ptr wp),
   val (.ptr dp),
   val (scalar .i64 false n),
   val (scalar .i64 true e),
   val (scalar .i8 false k),
   val (scalar .i16 false l),
   val (.array (program.map Spec.byteVal)),
   val (.array (wallet.map Spec.byteVal)),
   val (.array (deployment.map Spec.byteVal)),
   val (le 8 n),
   uninit,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead]
theorem block0 (cm : CallerMemory) (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8)
    (pa wa da : AllocId)
    (hpp : pp.allocId = some pa) (hwp : wp.allocId = some wa) (hdp : dp.allocId = some da)
    (hpa : loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨pa,pp.offsetBytes.toNat⟩ = .ok (some (.array (program.map Spec.byteVal))))
    (hwa : loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨wa,wp.offsetBytes.toNat⟩ = .ok (some (.array (wallet.map Spec.byteVal))))
    (hda : loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨da,dp.offsetBytes.toNat⟩ = .ok (some (.array (deployment.map Spec.byteVal))))
    (hp : program.length = 32) (hw : wallet.length = 32) (hd : deployment.length = 32)
    (hn : truncateBits .i64 n = n) (he : truncateBits .i64 e = e)
    (hk : truncateBits .i8 k = k) (hl : truncateBits .i16 l = l) :
    RunsToV2 p (stateV2 (frameV2 0 0 0 (entryLocals pp wp dp n e k l program wallet deployment)) cm (entryMemoryWithCaller cm))
      (stateV2 (frameV2 0 1 0 (block1Locals pp wp dp n e k l program wallet deployment)) cm (entryMemoryWithCaller cm)) := by
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (read_array rfl rfl hpp hpa)
      (writePlaceDestV2_immediate_ok (array_wf32 program hp) rfl rfl)
      (copy_array_hazard rfl rfl rfl hpp)) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (read_array rfl rfl hwp hwa)
      (writePlaceDestV2_immediate_ok (array_wf32 wallet hw) rfl rfl)
      (copy_array_hazard rfl rfl rfl hwp)) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (read_array rfl rfl hdp hda)
      (writePlaceDestV2_immediate_ok (array_wf32 deployment hd) rfl rfl)
      (copy_array_hazard rfl rfl rfl hdp)) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (evalRvalueV2_use_copy_ok rfl rfl rfl)
      (writePlaceDestV2_immediate_ok (scalar_wf .i64 false n hn) rfl rfl)) ?_
  exact .step (by
    exact evalStepV2_coreCall_ok rfl rfl rfl rfl rfl rfl rfl rfl
      (int_le_call _ .i64 false n hn)
      (writePlaceV2_immediate_ok (le_wf 8 n) rfl rfl)) (.refl _)
noncomputable def block2Locals (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8) : List LocalSlot :=
  [uninit,
   val (.ptr pp),
   val (.ptr wp),
   val (.ptr dp),
   val (scalar .i64 false n),
   val (scalar .i64 true e),
   val (scalar .i8 false k),
   val (scalar .i16 false l),
   val (.array (program.map Spec.byteVal)),
   val (.array (wallet.map Spec.byteVal)),
   val (.array (deployment.map Spec.byteVal)),
   val (le 8 n),
   .dead,
   val (le 8 e),
   uninit,
   .dead,
   .dead,
   .dead]
theorem block1 (cm : CallerMemory) (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8)
    (pa wa da : AllocId)
    (hpp : pp.allocId = some pa) (hwp : wp.allocId = some wa) (hdp : dp.allocId = some da)
    (hpa : loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨pa,pp.offsetBytes.toNat⟩ = .ok (some (.array (program.map Spec.byteVal))))
    (hwa : loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨wa,wp.offsetBytes.toNat⟩ = .ok (some (.array (wallet.map Spec.byteVal))))
    (hda : loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨da,dp.offsetBytes.toNat⟩ = .ok (some (.array (deployment.map Spec.byteVal))))
    (hp : program.length = 32) (hw : wallet.length = 32) (hd : deployment.length = 32)
    (hn : truncateBits .i64 n = n) (he : truncateBits .i64 e = e)
    (hk : truncateBits .i8 k = k) (hl : truncateBits .i16 l = l) :
    RunsToV2 p (stateV2 (frameV2 0 1 0 (block1Locals pp wp dp n e k l program wallet deployment)) cm (entryMemoryWithCaller cm))
      (stateV2 (frameV2 0 2 0 (block2Locals pp wp dp n e k l program wallet deployment)) cm (entryMemoryWithCaller cm)) := by
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (evalRvalueV2_use_copy_ok rfl rfl rfl)
      (writePlaceDestV2_immediate_ok (scalar_wf .i64 true e he) rfl rfl)) ?_
  exact .step (by
    exact evalStepV2_coreCall_ok rfl rfl rfl rfl rfl rfl rfl rfl
      (int_le_call _ .i64 true e he)
      (writePlaceV2_immediate_ok (le_wf 8 e) rfl rfl)) (.refl _)
noncomputable def block3Locals (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8) : List LocalSlot :=
  [uninit,
   val (.ptr pp),
   val (.ptr wp),
   val (.ptr dp),
   val (scalar .i64 false n),
   val (scalar .i64 true e),
   val (scalar .i8 false k),
   val (scalar .i16 false l),
   val (.array (program.map Spec.byteVal)),
   val (.array (wallet.map Spec.byteVal)),
   val (.array (deployment.map Spec.byteVal)),
   val (le 8 n),
   .dead,
   val (le 8 e),
   .dead,
   val (scalar .i8 false k),
   val (le 2 l),
   uninit]
theorem block2 (cm : CallerMemory) (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8)
    (pa wa da : AllocId)
    (hpp : pp.allocId = some pa) (hwp : wp.allocId = some wa) (hdp : dp.allocId = some da)
    (hpa : loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨pa,pp.offsetBytes.toNat⟩ = .ok (some (.array (program.map Spec.byteVal))))
    (hwa : loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨wa,wp.offsetBytes.toNat⟩ = .ok (some (.array (wallet.map Spec.byteVal))))
    (hda : loadIndirectV2 (entryMemoryWithCaller cm) (.array U8 32) ⟨da,dp.offsetBytes.toNat⟩ = .ok (some (.array (deployment.map Spec.byteVal))))
    (hp : program.length = 32) (hw : wallet.length = 32) (hd : deployment.length = 32)
    (hn : truncateBits .i64 n = n) (he : truncateBits .i64 e = e)
    (hk : truncateBits .i8 k = k) (hl : truncateBits .i16 l = l) :
    RunsToV2 p (stateV2 (frameV2 0 2 0 (block2Locals pp wp dp n e k l program wallet deployment)) cm (entryMemoryWithCaller cm))
      (stateV2 (frameV2 0 3 0 (block3Locals pp wp dp n e k l program wallet deployment)) cm (entryMemoryWithCaller cm)) := by
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (evalRvalueV2_use_copy_ok rfl rfl rfl)
      (writePlaceDestV2_immediate_ok (scalar_wf .i8 false k hk) rfl rfl)) ?_
  refine .step (by rfl) ?_
  refine .step (by rfl) ?_
  refine .step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (evalRvalueV2_use_copy_ok rfl rfl rfl)
      (writePlaceDestV2_immediate_ok (scalar_wf .i16 false l hl) rfl rfl)) ?_
  exact .step (by
    exact evalStepV2_coreCall_ok rfl rfl rfl rfl rfl rfl rfl rfl
      (int_le_call _ .i16 false l hl)
      (writePlaceV2_immediate_ok (le_wf 2 l) rfl rfl)) (.refl _)
noncomputable def aggregateLocals (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8) : List LocalSlot :=
  [uninit,
   val (.ptr pp),
   val (.ptr wp),
   val (.ptr dp),
   val (scalar .i64 false n),
   val (scalar .i64 true e),
   val (scalar .i8 false k),
   val (scalar .i16 false l),
   uninit,
   uninit,
   uninit,
   uninit,
   .dead,
   uninit,
   .dead,
   uninit,
   uninit,
   .dead]
theorem aggregate_value (cm : CallerMemory) (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8)
    (hp : program.length = 32) (hw : wallet.length = 32) (hd : deployment.length = 32)
    (hk : truncateBits .i8 k = k) :
    evalRvalueV2 Captured.body_0.locals
      ([uninit, val (.ptr pp), val (.ptr wp), val (.ptr dp), val (scalar .i64 false n), val (scalar .i64 true e), val (scalar .i8 false k), val (scalar .i16 false l), val (.array (program.map Spec.byteVal)), val (.array (wallet.map Spec.byteVal)), val (.array (deployment.map Spec.byteVal)), val (le 8 n), .dead, val (le 8 e), .dead, val (scalar .i8 false k), val (le 2 l), .dead]) (entryMemoryWithCaller cm) headerTy
      (.aggregateStruct headerTy [.move ⟨8,[]⟩,.move ⟨9,[]⟩,.move ⟨10,[]⟩,
        .move ⟨11,[]⟩,.move ⟨13,[]⟩,.move ⟨15,[]⟩,.move ⟨16,[]⟩]) =
      .ok (result program wallet deployment n e k l,aggregateLocals pp wp dp n e k l program wallet deployment,entryMemoryWithCaller cm) := by
  change (if !checkValV2 (result program wallet deployment n e k l) headerTy then
    .error .unsupported else .ok (result program wallet deployment n e k l,
      aggregateLocals pp wp dp n e k l program wallet deployment,entryMemoryWithCaller cm) : Except FaultKind (Val × List LocalSlot × MemoryState)) = _
  rw [result_wf program wallet deployment n e k l hp hw hd hk]
  rfl
noncomputable def returnLocals (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8) : List LocalSlot :=
  [val (result program wallet deployment n e k l),
   val (.ptr pp),
   val (.ptr wp),
   val (.ptr dp),
   val (scalar .i64 false n),
   val (scalar .i64 true e),
   val (scalar .i8 false k),
   val (scalar .i16 false l),
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead,
   .dead]
theorem header_return (cm : CallerMemory) (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8)
    (hcm : validCallerMemory cm = true) :
    evalStepV2 p (stateV2 (frameV2 0 3 9 (returnLocals pp wp dp n e k l program wallet deployment)) cm (entryMemoryWithCaller cm)) =
      .done (.returned ⟨result program wallet deployment n e k l,cm⟩) := by
  apply evalStepV2_return_entry_ok hcm
    (body := Captured.body_0) (retTy := headerTy)
    rfl rfl rfl rfl rfl rfl rfl rfl
  · change ((refAllocIdsArray U8 (program.map Spec.byteVal) ++
      (refAllocIdsArray U8 (wallet.map Spec.byteVal) ++
      (refAllocIdsArray U8 (deployment.map Spec.byteVal) ++
      (refAllocIdsArray U8 ((leBytesOfNat 8 n.toNat).map Spec.byteVal) ++
      (refAllocIdsArray U8 ((leBytesOfNat 8 e.toNat).map Spec.byteVal) ++
      ([] ++ (refAllocIdsArray U8 ((leBytesOfNat 2 l.toNat).map Spec.byteVal) ++ []))))))).all _) = true
    simp only [no_ref_ids,List.nil_append,List.all_nil]
  · change (refsValidInMemArray (entryMemoryWithCaller cm) U8 (program.map Spec.byteVal) &&
      (refsValidInMemArray (entryMemoryWithCaller cm) U8 (wallet.map Spec.byteVal) &&
      (refsValidInMemArray (entryMemoryWithCaller cm) U8 (deployment.map Spec.byteVal) &&
      (refsValidInMemArray (entryMemoryWithCaller cm) U8 ((leBytesOfNat 8 n.toNat).map Spec.byteVal) &&
      (refsValidInMemArray (entryMemoryWithCaller cm) U8 ((leBytesOfNat 8 e.toNat).map Spec.byteVal) &&
      (true && (refsValidInMemArray (entryMemoryWithCaller cm) U8 ((leBytesOfNat 2 l.toNat).map Spec.byteVal) && true))))))) = true
    simp only [valid_byte_array,Bool.true_and]
  · change spansPairwiseDisjoint (refAccessSpansArray U8 (program.map Spec.byteVal) ++
      (refAccessSpansArray U8 (wallet.map Spec.byteVal) ++
      (refAccessSpansArray U8 (deployment.map Spec.byteVal) ++
      (refAccessSpansArray U8 ((leBytesOfNat 8 n.toNat).map Spec.byteVal) ++
      (refAccessSpansArray U8 ((leBytesOfNat 8 e.toNat).map Spec.byteVal) ++
      ([] ++ (refAccessSpansArray U8 ((leBytesOfNat 2 l.toNat).map Spec.byteVal) ++ []))))))) = true
    simp only [no_ref_spans,List.nil_append]
    rfl

theorem block3 (cm : CallerMemory) (pp wp dp : PtrVal) (n e k l : BitVec 128) (program wallet deployment : List UInt8)
    (hcm : validCallerMemory cm = true)
    (hp : program.length = 32) (hw : wallet.length = 32) (hd : deployment.length = 32)
    (hk : truncateBits .i8 k = k) :
    RunsV2 p (fun o => o = .returned ⟨result program wallet deployment n e k l,cm⟩)
      (stateV2 (frameV2 0 3 0 (block3Locals pp wp dp n e k l program wallet deployment)) cm (entryMemoryWithCaller cm)) := by
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by
    exact evalStepV2_assign_local rfl rfl rfl rfl
      (aggregate_value cm pp wp dp n e k l program wallet deployment hp hw hd hk)
      (writePlaceDestV2_immediate_ok (result_wf program wallet deployment n e k l hp hw hd hk) rfl rfl)) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  refine runsV2_step (by rfl) ?_
  exact runsV2_done (header_return cm pp wp dp n e k l program wallet deployment hcm) rfl

/-- All seven input arguments are obtained from the public valid-entry predicate.
    The three regions may share storage at any permitted offsets. -/
theorem total (q : Query) (hv : ValidEntryArgsV2 Captured.body_0 q) :
    ∃ out : Out, (∃ fuel, execProgV2 p fuel q (fun o => o = .returned out)) ∧ Spec.headerPost q out := by
  obtain ⟨pp,wp,dp,n,e,k,l,hargs,hn,he,hk,hl,hpr,hwr,hdr⟩ := AuthBinding.HeaderEntry.entry_args q hv
  obtain ⟨program,pa,hp,hpp,hpa⟩ := array_data hpr
  obtain ⟨wallet,wa,hw,hwp,hwa⟩ := array_data hwr
  obtain ⟨deployment,da,hd,hdp,hda⟩ := array_data hdr
  have hInit := BodyCtx.initStateV2_ok_frameV2
    (⟨Captured.program,0,Captured.body_0⟩ : BodyCtx) rfl (by rfl) hv
  change initStateV2 p q = .ok (stateV2 (frameV2 0 0 0
    (initLocalsLoop Captured.body_0 q.args 0 Captured.body_0.locals)) q.callerMem
    (entryMemoryWithCaller q.callerMem)) at hInit
  rw [hargs] at hInit
  change initStateV2 p q = .ok (stateV2 (frameV2 0 0 0
    (entryLocals pp wp dp n e k l program wallet deployment)) q.callerMem
    (entryMemoryWithCaller q.callerMem)) at hInit
  have hTrace := runsToV2_trans (block0 q.callerMem pp wp dp n e k l program wallet deployment pa wa da hpp hwp hdp hpa hwa hda hp.1 hw.1 hd.1 hn he hk hl)
    (runsToV2_trans (block1 q.callerMem pp wp dp n e k l program wallet deployment pa wa da hpp hwp hdp hpa hwa hda hp.1 hw.1 hd.1 hn he hk hl) (block2 q.callerMem pp wp dp n e k l program wallet deployment pa wa da hpp hwp hdp hpa hwa hda hp.1 hw.1 hd.1 hn he hk hl))
  have hRun := runsToV2_runsV2 hTrace
    (block3 q.callerMem pp wp dp n e k l program wallet deployment hv.1 hp.1 hw.1 hd.1 hk)
  refine ⟨⟨result program wallet deployment n e k l,q.callerMem⟩,execProgV2_of_runsV2 hInit hRun,?_⟩
  have hfields : result program wallet deployment n e k l =
      .tuple (Spec.headerFields program wallet deployment n.toNat e.toNat k.toNat l.toNat) := by
    unfold result scalar le Spec.headerFields
    rw [kind_byte k hk]
  unfold Spec.headerPost
  rw [hargs]
  refine ⟨program,wallet,deployment,hp,hw,hd,hfields,?_,rfl⟩
  rw [hfields]
  exact AuthBinding.Client.header_fields_view program wallet deployment n.toNat e.toNat k.toNat l.toNat

/-- Total normal execution, no divergence/abort/fault, exact output fields and
    exact caller memory, for every valid typed production invocation. -/
theorem target : Spec.targetProperty Captured.program
    "rust-path-v1::challenge_header" Spec.headerPost := by
  refine ⟨0,Captured.body_0,rfl,rfl,?_,?_⟩
  · refine ⟨rfl,(by rfl),?_⟩
    intro q hv _
    obtain ⟨out,⟨fuel,hExec⟩,hPost⟩ := total q hv
    exact (spec_and_behaviorV2_of_exec_eq hExec).2.2.2
      ((Spec.contract Spec.headerPost).post q) hPost
  · intro q hv
    obtain ⟨out,⟨fuel,hExec⟩,hPost⟩ := total q hv
    have h := spec_and_behaviorV2_of_exec_eq hExec
    exact ⟨h.2.2.1,out,h.2.1,hPost⟩

end AuthBinding.HeaderProof
