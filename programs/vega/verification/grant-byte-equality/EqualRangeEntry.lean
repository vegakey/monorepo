module
prelude
public import EqualRange
public import Anneal.InitLemmas
public import Init.ByCases
set_option maxRecDepth 4096
set_option maxHeartbeats 2000000
@[expose] public section
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp
namespace GrantByteEquality.EqualRange

private structure EntryData where
  a : Val
  startA : Val
  b : Val
  startB : Val
  len : Val
  sizeA : Val
  sizeB : Val
  restA : Val
  restB : Val

private structure EntryFacts (d : EntryData) (m : MemoryState) : Prop where
  aTyped : checkValV2 d.a Spec.bytesTy = true
  bTyped : checkValV2 d.b Spec.bytesTy = true
  startATyped : checkValV2 d.startA (.int .isize false) = true
  startBTyped : checkValV2 d.startB (.int .isize false) = true
  lenTyped : checkValV2 d.len (.int .isize false) = true
  sizeATyped : checkValV2 d.sizeA (.int .isize false) = true
  sizeBTyped : checkValV2 d.sizeB (.int .isize false) = true
  restATyped : checkValV2 d.restA (.int .isize false) = true
  restBTyped : checkValV2 d.restB (.int .isize false) = true
  aRef : refValidInMem m .shared (.slice (.int .i8 false)) d.a = .ok ()
  bRef : refValidInMem m .shared (.slice (.int .i8 false)) d.b = .ok ()
  aLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.a)]
    (.int .isize false) = .ok d.sizeA m
  bLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.b)]
    (.int .isize false) = .ok d.sizeB m
  startAGuard : evalBinOp .gt d.startA d.sizeA = .ok (.bool false)
  startBGuard : evalBinOp .gt d.startB d.sizeB = .ok (.bool false)
  restACalc : evalBinOp .sub d.sizeA d.startA = .ok d.restA
  restBCalc : evalBinOp .sub d.sizeB d.startB = .ok d.restB
  lenAGuard : evalBinOp .gt d.len d.restA = .ok (.bool false)
  lenBGuard : evalBinOp .gt d.len d.restB = .ok (.bool false)

private abbrev es (v : Val) : LocalSlot := .immediate (some v)
private abbrev eu : LocalSlot := .immediate none
private abbrev ed : LocalSlot := .dead

private abbrev zero : Val := .scalar ⟨.isize, false, BitVec.ofNat 128 0⟩

private def entrySlots (d : EntryData) : Nat → List LocalSlot
  | 0 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 1 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 2 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 3 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 4 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 5 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 6 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 7 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, es d.a, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 8 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 9 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 10 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 11 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 12 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 13 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 14 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 15 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 16 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 17 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 18 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 19 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 20 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, es d.a, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 21 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 22 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 23 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 24 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 25 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 26 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 27 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 28 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 29 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 30 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 31 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 32 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 33 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 34 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 35 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 36 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, eu, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 37 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, es d.b, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 38 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, es d.sizeB, eu, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 39 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, es d.sizeB, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 40 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 41 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 42 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 43 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 44 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 45 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 46 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 47 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 48 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 49 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 50 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, es d.b, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 51 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeB, eu, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 52 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeB, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 53 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeB, ed, eu, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 54 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeB, ed, es d.startB, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 55 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, es d.restB, eu, ed, eu, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 56 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, es d.restB, eu, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 57 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, es d.restB, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 58 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, es (.bool false), eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 59 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 60 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 61 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 62 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 63 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 64 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 65 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 66 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 67 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 68 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 69 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es zero, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 70 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es zero, es .unit, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 71 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, es zero, es .unit, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | _ => []

private def entryPC : Nat → Nat × Nat
  | 0 => (0, 0)
  | 1 => (0, 1)
  | 2 => (0, 2)
  | 3 => (0, 3)
  | 4 => (0, 4)
  | 5 => (0, 5)
  | 6 => (0, 6)
  | 7 => (0, 7)
  | 8 => (1, 0)
  | 9 => (1, 1)
  | 10 => (1, 2)
  | 11 => (3, 0)
  | 12 => (3, 1)
  | 13 => (3, 2)
  | 14 => (3, 3)
  | 15 => (3, 4)
  | 16 => (3, 5)
  | 17 => (3, 6)
  | 18 => (3, 7)
  | 19 => (3, 8)
  | 20 => (3, 9)
  | 21 => (4, 0)
  | 22 => (4, 1)
  | 23 => (4, 2)
  | 24 => (4, 3)
  | 25 => (4, 4)
  | 26 => (4, 5)
  | 27 => (4, 6)
  | 28 => (4, 7)
  | 29 => (6, 0)
  | 30 => (6, 1)
  | 31 => (6, 2)
  | 32 => (6, 3)
  | 33 => (6, 4)
  | 34 => (6, 5)
  | 35 => (6, 6)
  | 36 => (6, 7)
  | 37 => (6, 8)
  | 38 => (7, 0)
  | 39 => (7, 1)
  | 40 => (7, 2)
  | 41 => (9, 0)
  | 42 => (9, 1)
  | 43 => (9, 2)
  | 44 => (9, 3)
  | 45 => (9, 4)
  | 46 => (9, 5)
  | 47 => (9, 6)
  | 48 => (9, 7)
  | 49 => (9, 8)
  | 50 => (9, 9)
  | 51 => (10, 0)
  | 52 => (10, 1)
  | 53 => (10, 2)
  | 54 => (10, 3)
  | 55 => (10, 4)
  | 56 => (10, 5)
  | 57 => (10, 6)
  | 58 => (10, 7)
  | 59 => (13, 0)
  | 60 => (13, 1)
  | 61 => (13, 2)
  | 62 => (13, 3)
  | 63 => (13, 4)
  | 64 => (13, 5)
  | 65 => (13, 6)
  | 66 => (13, 7)
  | 67 => (13, 8)
  | 68 => (13, 9)
  | 69 => (13, 10)
  | 70 => (13, 11)
  | 71 => (14, 0)
  | _ => (14, 0)

private noncomputable def entryState (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (k : Nat) : State :=
  stateAt cm m (entryPC k).1 (entryPC k).2 (entrySlots d k)

private theorem entry_run_of_facts (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (h : EntryFacts d m) :
    RunsToV2 program (entryState cm m d 0) (entryState cm m d 71) := by
  have s0 : evalStepV2 program (entryState cm m d 0) = .step (entryState cm m d 1) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s1 : evalStepV2 program (entryState cm m d 1) = .step (entryState cm m d 2) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s2 : evalStepV2 program (entryState cm m d 2) = .step (entryState cm m d 3) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s3 : evalStepV2 program (entryState cm m d 3) = .step (entryState cm m d 4) := by
    apply evalStepV2_assign_local (body := body) (lid := 8) (ty := (.int .isize false)) (rv := (.use (.copy ⟨2, []⟩)))
      (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startATyped rfl rfl
  have s4 : evalStepV2 program (entryState cm m d 4) = .step (entryState cm m d 5) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s5 : evalStepV2 program (entryState cm m d 5) = .step (entryState cm m d 6) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s6 : evalStepV2 program (entryState cm m d 6) = .step (entryState cm m d 7) := by
    apply evalStepV2_assign_local (body := body) (lid := 10) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨1, [.deref]⟩))
      (v := d.a)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok h.aTyped rfl rfl
  have s7 : evalStepV2 program (entryState cm m d 7) = .step (entryState cm m d 8) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeA) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.aLen
    · exact writePlaceV2_immediate_ok h.sizeATyped rfl rfl
  have s8 : evalStepV2 program (entryState cm m d 8) = .step (entryState cm m d 9) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s9 : evalStepV2 program (entryState cm m d 9) = .step (entryState cm m d 10) := by
    apply evalStepV2_assign_local (body := body) (lid := 7) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨8, []⟩) (.move ⟨9, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 9) m (.move ⟨8, []⟩) =
          .ok (d.startA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨9, []⟩) =
          .ok (d.sizeA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.startAGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s10 : evalStepV2 program (entryState cm m d 10) = .step (entryState cm m d 11) := by
    rfl
  have s11 : evalStepV2 program (entryState cm m d 11) = .step (entryState cm m d 12) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s12 : evalStepV2 program (entryState cm m d 12) = .step (entryState cm m d 13) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s13 : evalStepV2 program (entryState cm m d 13) = .step (entryState cm m d 14) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s14 : evalStepV2 program (entryState cm m d 14) = .step (entryState cm m d 15) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s15 : evalStepV2 program (entryState cm m d 15) = .step (entryState cm m d 16) := by
    apply evalStepV2_assign_local (body := body) (lid := 12) (ty := (.int .isize false)) (rv := (.use (.copy ⟨5, []⟩)))
      (v := d.len)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.lenTyped rfl rfl
  have s16 : evalStepV2 program (entryState cm m d 16) = .step (entryState cm m d 17) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s17 : evalStepV2 program (entryState cm m d 17) = .step (entryState cm m d 18) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s18 : evalStepV2 program (entryState cm m d 18) = .step (entryState cm m d 19) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s19 : evalStepV2 program (entryState cm m d 19) = .step (entryState cm m d 20) := by
    apply evalStepV2_assign_local (body := body) (lid := 15) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨1, [.deref]⟩))
      (v := d.a)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok h.aTyped rfl rfl
  have s20 : evalStepV2 program (entryState cm m d 20) = .step (entryState cm m d 21) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeA) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.aLen
    · exact writePlaceV2_immediate_ok h.sizeATyped rfl rfl
  have s21 : evalStepV2 program (entryState cm m d 21) = .step (entryState cm m d 22) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s22 : evalStepV2 program (entryState cm m d 22) = .step (entryState cm m d 23) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s23 : evalStepV2 program (entryState cm m d 23) = .step (entryState cm m d 24) := by
    apply evalStepV2_assign_local (body := body) (lid := 16) (ty := (.int .isize false)) (rv := (.use (.copy ⟨2, []⟩)))
      (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startATyped rfl rfl
  have s24 : evalStepV2 program (entryState cm m d 24) = .step (entryState cm m d 25) := by
    apply evalStepV2_assign_local (body := body) (lid := 13) (ty := (.int .isize false)) (rv := (.binaryOp .sub (.move ⟨14, []⟩) (.move ⟨16, []⟩)))
      (v := d.restA) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 24) m (.move ⟨14, []⟩) =
          .ok (d.sizeA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨16, []⟩) =
          .ok (d.startA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.restACalc]
    · exact writePlaceDestV2_immediate_ok h.restATyped rfl rfl
  have s25 : evalStepV2 program (entryState cm m d 25) = .step (entryState cm m d 26) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s26 : evalStepV2 program (entryState cm m d 26) = .step (entryState cm m d 27) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s27 : evalStepV2 program (entryState cm m d 27) = .step (entryState cm m d 28) := by
    apply evalStepV2_assign_local (body := body) (lid := 11) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨12, []⟩) (.move ⟨13, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 27) m (.move ⟨12, []⟩) =
          .ok (d.len, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨13, []⟩) =
          .ok (d.restA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.lenAGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s28 : evalStepV2 program (entryState cm m d 28) = .step (entryState cm m d 29) := by
    rfl
  have s29 : evalStepV2 program (entryState cm m d 29) = .step (entryState cm m d 30) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s30 : evalStepV2 program (entryState cm m d 30) = .step (entryState cm m d 31) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s31 : evalStepV2 program (entryState cm m d 31) = .step (entryState cm m d 32) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s32 : evalStepV2 program (entryState cm m d 32) = .step (entryState cm m d 33) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s33 : evalStepV2 program (entryState cm m d 33) = .step (entryState cm m d 34) := by
    apply evalStepV2_assign_local (body := body) (lid := 18) (ty := (.int .isize false)) (rv := (.use (.copy ⟨4, []⟩)))
      (v := d.startB)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startBTyped rfl rfl
  have s34 : evalStepV2 program (entryState cm m d 34) = .step (entryState cm m d 35) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s35 : evalStepV2 program (entryState cm m d 35) = .step (entryState cm m d 36) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s36 : evalStepV2 program (entryState cm m d 36) = .step (entryState cm m d 37) := by
    apply evalStepV2_assign_local (body := body) (lid := 20) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨3, [.deref]⟩))
      (v := d.b)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.bRef
    · exact writePlaceDestV2_immediate_ok h.bTyped rfl rfl
  have s37 : evalStepV2 program (entryState cm m d 37) = .step (entryState cm m d 38) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeB) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, eu, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.bLen
    · exact writePlaceV2_immediate_ok h.sizeBTyped rfl rfl
  have s38 : evalStepV2 program (entryState cm m d 38) = .step (entryState cm m d 39) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s39 : evalStepV2 program (entryState cm m d 39) = .step (entryState cm m d 40) := by
    apply evalStepV2_assign_local (body := body) (lid := 17) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨18, []⟩) (.move ⟨19, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 39) m (.move ⟨18, []⟩) =
          .ok (d.startB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, es d.sizeB, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, es d.sizeB, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨19, []⟩) =
          .ok (d.sizeB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.startBGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s40 : evalStepV2 program (entryState cm m d 40) = .step (entryState cm m d 41) := by
    rfl
  have s41 : evalStepV2 program (entryState cm m d 41) = .step (entryState cm m d 42) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s42 : evalStepV2 program (entryState cm m d 42) = .step (entryState cm m d 43) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s43 : evalStepV2 program (entryState cm m d 43) = .step (entryState cm m d 44) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s44 : evalStepV2 program (entryState cm m d 44) = .step (entryState cm m d 45) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s45 : evalStepV2 program (entryState cm m d 45) = .step (entryState cm m d 46) := by
    apply evalStepV2_assign_local (body := body) (lid := 22) (ty := (.int .isize false)) (rv := (.use (.copy ⟨5, []⟩)))
      (v := d.len)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.lenTyped rfl rfl
  have s46 : evalStepV2 program (entryState cm m d 46) = .step (entryState cm m d 47) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s47 : evalStepV2 program (entryState cm m d 47) = .step (entryState cm m d 48) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s48 : evalStepV2 program (entryState cm m d 48) = .step (entryState cm m d 49) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s49 : evalStepV2 program (entryState cm m d 49) = .step (entryState cm m d 50) := by
    apply evalStepV2_assign_local (body := body) (lid := 25) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨3, [.deref]⟩))
      (v := d.b)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.bRef
    · exact writePlaceDestV2_immediate_ok h.bTyped rfl rfl
  have s50 : evalStepV2 program (entryState cm m d 50) = .step (entryState cm m d 51) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeB) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.bLen
    · exact writePlaceV2_immediate_ok h.sizeBTyped rfl rfl
  have s51 : evalStepV2 program (entryState cm m d 51) = .step (entryState cm m d 52) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s52 : evalStepV2 program (entryState cm m d 52) = .step (entryState cm m d 53) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s53 : evalStepV2 program (entryState cm m d 53) = .step (entryState cm m d 54) := by
    apply evalStepV2_assign_local (body := body) (lid := 26) (ty := (.int .isize false)) (rv := (.use (.copy ⟨4, []⟩)))
      (v := d.startB)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startBTyped rfl rfl
  have s54 : evalStepV2 program (entryState cm m d 54) = .step (entryState cm m d 55) := by
    apply evalStepV2_assign_local (body := body) (lid := 23) (ty := (.int .isize false)) (rv := (.binaryOp .sub (.move ⟨24, []⟩) (.move ⟨26, []⟩)))
      (v := d.restB) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 54) m (.move ⟨24, []⟩) =
          .ok (d.sizeB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startB, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startB, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨26, []⟩) =
          .ok (d.startB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.restBCalc]
    · exact writePlaceDestV2_immediate_ok h.restBTyped rfl rfl
  have s55 : evalStepV2 program (entryState cm m d 55) = .step (entryState cm m d 56) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s56 : evalStepV2 program (entryState cm m d 56) = .step (entryState cm m d 57) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s57 : evalStepV2 program (entryState cm m d 57) = .step (entryState cm m d 58) := by
    apply evalStepV2_assign_local (body := body) (lid := 21) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨22, []⟩) (.move ⟨23, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 57) m (.move ⟨22, []⟩) =
          .ok (d.len, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, es d.restB, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, es d.restB, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨23, []⟩) =
          .ok (d.restB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.lenBGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s58 : evalStepV2 program (entryState cm m d 58) = .step (entryState cm m d 59) := by
    rfl
  have s59 : evalStepV2 program (entryState cm m d 59) = .step (entryState cm m d 60) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s60 : evalStepV2 program (entryState cm m d 60) = .step (entryState cm m d 61) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s61 : evalStepV2 program (entryState cm m d 61) = .step (entryState cm m d 62) := by
    apply evalStepV2_assign_local (body := body) (lid := 6) (ty := .unit) (rv := (.use (.constant ⟨.unit, .zeroSized⟩)))
      (v := .unit)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s62 : evalStepV2 program (entryState cm m d 62) = .step (entryState cm m d 63) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s63 : evalStepV2 program (entryState cm m d 63) = .step (entryState cm m d 64) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s64 : evalStepV2 program (entryState cm m d 64) = .step (entryState cm m d 65) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s65 : evalStepV2 program (entryState cm m d 65) = .step (entryState cm m d 66) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s66 : evalStepV2 program (entryState cm m d 66) = .step (entryState cm m d 67) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s67 : evalStepV2 program (entryState cm m d 67) = .step (entryState cm m d 68) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s68 : evalStepV2 program (entryState cm m d 68) = .step (entryState cm m d 69) := by
    apply evalStepV2_assign_local (body := body) (lid := 28) (ty := (.int .isize false)) (rv := (.use (.constant ⟨.int .isize false, .scalar (BitVec.ofNat 128 0)⟩)))
      (v := zero)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s69 : evalStepV2 program (entryState cm m d 69) = .step (entryState cm m d 70) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s70 : evalStepV2 program (entryState cm m d 70) = .step (entryState cm m d 71) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  exact .step s0 (.step s1 (.step s2 (.step s3 (.step s4 (.step s5 (.step s6 (.step s7 (.step s8 (.step s9 (.step s10 (.step s11 (.step s12 (.step s13 (.step s14 (.step s15 (.step s16 (.step s17 (.step s18 (.step s19 (.step s20 (.step s21 (.step s22 (.step s23 (.step s24 (.step s25 (.step s26 (.step s27 (.step s28 (.step s29 (.step s30 (.step s31 (.step s32 (.step s33 (.step s34 (.step s35 (.step s36 (.step s37 (.step s38 (.step s39 (.step s40 (.step s41 (.step s42 (.step s43 (.step s44 (.step s45 (.step s46 (.step s47 (.step s48 (.step s49 (.step s50 (.step s51 (.step s52 (.step s53 (.step s54 (.step s55 (.step s56 (.step s57 (.step s58 (.step s59 (.step s60 (.step s61 (.step s62 (.step s63 (.step s64 (.step s65 (.step s66 (.step s67 (.step s68 (.step s69 (.step s70 (.refl _)))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))

private theorem and_left {a b : Bool} (h : (a && b) = true) : a = true := by
  cases a with
  | false => cases h
  | true => rfl

private theorem and_right {a b : Bool} (h : (a && b) = true) : b = true := by
  cases a with
  | false => cases h
  | true => exact h


/-- Canonical unsigned machine-size value. -/
def usizeValue (n : Nat) : Val := .scalar ⟨.isize, false, BitVec.ofNat 128 n⟩

theorem usize_toNat {n : Nat} (h : n < intWidthModulus .isize) :
    (BitVec.ofNat 128 n).toNat = n :=
  toNat_bvOfNat_128 (Nat.lt_of_lt_of_le h (intWidthModulus_le_2_128 .isize))

theorem usize_typed {n : Nat} (h : n < intWidthModulus .isize) :
    checkValV2 (usizeValue n) (.int .isize false) = true :=
  checkValV2_int_iff.mpr ⟨_, rfl, truncateBits_ofNat_of_lt .isize h⟩

private theorem usize_gt_false {a b : Nat}
    (ha : a < intWidthModulus .isize) (hb : b < intWidthModulus .isize)
    (hle : a ≤ b) : evalBinOp .gt (usizeValue a) (usizeValue b) = .ok (.bool false) := by
  have hta := usize_toNat ha
  have htb := usize_toNat hb
  have hba : (BitVec.ofNat 128 a).toNat < intWidthModulus .isize := by rw [hta]; exact ha
  have hbb : (BitVec.ofNat 128 b).toNat < intWidthModulus .isize := by rw [htb]; exact hb
  dsimp only [usizeValue]
  rw [(evalBinOp_cmp_eq .isize false (BitVec.ofNat 128 a)
    (BitVec.ofNat 128 b)).2.2.2.2.1,
    decodeScalar_unsigned_of_lt hba, decodeScalar_unsigned_of_lt hbb, hta, htb]
  have hInt : ¬ Int.ofNat b < Int.ofNat a := by
    intro h
    exact Nat.not_lt_of_ge hle ((Anneal.InitLemmas.int_ofNat_lt_iff b a).mp h)
  rw [decide_eq_false hInt]

private theorem usize_sub {a b : Nat}
    (ha : a < intWidthModulus .isize) (hb : b < intWidthModulus .isize)
    (hle : b ≤ a) : evalBinOp .sub (usizeValue a) (usizeValue b) =
      .ok (usizeValue (a - b)) := by
  have hta := usize_toNat ha
  have htb := usize_toNat hb
  have hba : (BitVec.ofNat 128 a).toNat < intWidthModulus .isize := by rw [hta]; exact ha
  have hbb : (BitVec.ofNat 128 b).toNat < intWidthModulus .isize := by rw [htb]; exact hb
  dsimp only [usizeValue]
  rw [evalBinOp_sub_eq .isize false, decodeScalar_unsigned_of_lt hba,
    decodeScalar_unsigned_of_lt hbb, hta, htb,
    Anneal.InitLemmas.int_ofNat_sub_of_le hle]
  apply congrArg Except.ok
  apply congrArg (fun bits : BitVec 128 => Val.scalar ⟨.isize, false, bits⟩)
  apply bitVec_eq_of_toNat_eq
  rw [truncateBits_bvOfInt_ofNat_toNat]
  have hrest := Nat.lt_of_le_of_lt (Nat.sub_le a b) ha
  rw [show Nat.mod (a - b) (intWidthModulus .isize) = a - b from Nat.mod_eq_of_lt hrest,
    usize_toNat hrest]

private theorem ref_valid_of_refs_valid {m : MemoryState} {v : Val}
    (h : refsValidInMem m Spec.bytesTy v = true) :
    refValidInMem m .shared (.slice (.int .i8 false)) v = .ok () := by
  unfold Spec.bytesTy Spec.u8Ty at h
  unfold refsValidInMem at h
  change (match refValidInMem m .shared (.slice (.int .i8 false)) v with
    | .ok () => true
    | .error _ => false) = true at h
  cases he : refValidInMem m .shared (.slice (.int .i8 false)) v with
  | error k => rw [he] at h; cases h
  | ok u => cases u; rfl

private theorem slice_len_contract {m : MemoryState} {ptr : PtrVal} {len : UInt64}
    (hRef : refValidInMem m .shared (.slice (.int .i8 false)) (.slicePtr ptr len) = .ok ()) :
    execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, .slicePtr ptr len)]
      (.int .isize false) = .ok (usizeValue len.toNat) m := by
  dsimp only [execCoreCallOpWithMemOutcome, execAllocCoreCallOutcome,
    execCoreCallWithMemOutcome, execCoreCallOp, Spec.bytesTy, Spec.u8Ty]
  rw [hRef]
  dsimp only
  rw [truncateBits_ofNat_of_lt .isize (show len.toNat < intWidthModulus .isize from Anneal.InitLemmas.u64_toNat_lt len)]
  rfl

/-- Complete locals at the first loop header, including the zero index. -/
def loopEntryLocals (a startA b startB len : Val) : List LocalSlot :=
  [.immediate none, .immediate (some a), .immediate (some startA),
   .immediate (some b), .immediate (some startB), .immediate (some len)] ++
  List.replicate 21 .dead ++
  [.immediate none, .immediate (some (usizeValue 0)),
   .immediate (some .unit), .immediate (some .unit)] ++
  List.replicate 9 .dead ++
  [.immediate none, .immediate none] ++ List.replicate 4 .dead ++
  [.immediate none, .immediate none, .immediate none, .immediate none,
   .dead, .immediate none]

private theorem canonical_entry_to_loop (cm : CallerMemory)
    (ap bp : PtrVal) (al bl : UInt64) (sa sb n : Nat)
    (hValid : ValidEntryArgsV2 body
      ⟨[.slicePtr ap al, usizeValue sa, .slicePtr bp bl, usizeValue sb, usizeValue n], cm⟩)
    (hA : sa ≤ al.toNat ∧ n ≤ al.toNat - sa)
    (hB : sb ≤ bl.toNat ∧ n ≤ bl.toNat - sb) :
    RunsToV2 program
      (stateAt cm (entryMemoryWithCaller cm) 0 0
        (initLocalsLoop body
          [.slicePtr ap al, usizeValue sa, .slicePtr bp bl, usizeValue sb, usizeValue n]
          0 body.locals))
      (stateAt cm (entryMemoryWithCaller cm) 14 0
        (loopEntryLocals (.slicePtr ap al) (usizeValue sa)
          (.slicePtr bp bl) (usizeValue sb) (usizeValue n))) := by
  have hal : al.toNat < intWidthModulus .isize := Anneal.InitLemmas.u64_toNat_lt al
  have hbl : bl.toNat < intWidthModulus .isize := Anneal.InitLemmas.u64_toNat_lt bl
  have hsa := Nat.lt_of_le_of_lt hA.1 hal
  have hsb := Nat.lt_of_le_of_lt hB.1 hbl
  have hra := Nat.lt_of_le_of_lt (Nat.sub_le al.toNat sa) hal
  have hrb := Nat.lt_of_le_of_lt (Nat.sub_le bl.toNat sb) hbl
  have hn := Nat.lt_of_le_of_lt hA.2 hra
  have hArgs := hValid.2.1
  change (checkValV2 (.slicePtr ap al) Spec.bytesTy &&
    (checkValV2 (usizeValue sa) (.int .isize false) &&
     (checkValV2 (.slicePtr bp bl) Spec.bytesTy &&
      (checkValV2 (usizeValue sb) (.int .isize false) &&
       (checkValV2 (usizeValue n) (.int .isize false) && true))))) = true at hArgs
  have hca := and_left hArgs
  have hcb := and_left (and_right (and_right hArgs))
  have hRefs := hValid.2.2.1
  change refsValidInMemList (entryMemoryWithCaller cm)
    [Spec.bytesTy, .int .isize false, Spec.bytesTy, .int .isize false, .int .isize false]
    [.slicePtr ap al, usizeValue sa, .slicePtr bp bl, usizeValue sb, usizeValue n] = true at hRefs
  simp only [refsValidInMemList] at hRefs
  have hva := ref_valid_of_refs_valid (and_left hRefs)
  have hvb := ref_valid_of_refs_valid
    (and_left (and_right (and_right hRefs)))
  let d : EntryData := ⟨.slicePtr ap al, usizeValue sa, .slicePtr bp bl,
    usizeValue sb, usizeValue n, usizeValue al.toNat, usizeValue bl.toNat,
    usizeValue (al.toNat - sa), usizeValue (bl.toNat - sb)⟩
  have facts : EntryFacts d (entryMemoryWithCaller cm) :=
    ⟨hca, hcb, usize_typed hsa, usize_typed hsb, usize_typed hn,
      usize_typed hal, usize_typed hbl, usize_typed hra, usize_typed hrb,
      hva, hvb, slice_len_contract hva, slice_len_contract hvb,
      usize_gt_false hsa hal hA.1, usize_gt_false hsb hbl hB.1,
      usize_sub hal hsa hA.1, usize_sub hbl hsb hB.1,
      usize_gt_false hn hra hA.2, usize_gt_false hn hrb hB.2⟩
  exact entry_run_of_facts cm (entryMemoryWithCaller cm) d facts

theorem scalar_canonical {v : Val} {n : Nat}
    (hTyped : checkValV2 v (.int .isize false) = true)
    (hNat : Spec.scalarNat v n) : v = usizeValue n := by
  rcases hNat with ⟨⟨width, signed, bits⟩, rfl, hn⟩
  have hf := checkValV2_isize_fields hTyped
  rcases hf with ⟨hw, hs, _⟩
  cases hw
  cases hs
  dsimp only [usizeValue]
  rw [← hn]
  have hb : BitVec.ofNat 128 bits.toNat = bits :=
    bitVec_eq_of_toNat_eq (toNat_bvOfNat_128 bits.toFin.isLt)
  rw [hb]

/-- Every valid typed call whose two requested ranges fit reaches the actual
loop header with zero index and unchanged entry memory. The theorem has no
assumed evaluation or behavior facts. -/
theorem entry_to_loop (cm : CallerMemory) (av sav bv sbv nv : Val)
    (a b : Spec.Bytes) (sa sb n : Nat)
    (hValid : ValidEntryArgsV2 body ⟨[av, sav, bv, sbv, nv], cm⟩)
    (hABytes : Spec.sliceBytes cm av a) (hBBytes : Spec.sliceBytes cm bv b)
    (hSA : Spec.scalarNat sav sa) (hSB : Spec.scalarNat sbv sb)
    (hN : Spec.scalarNat nv n)
    (hA : rangeFits a sa n) (hB : rangeFits b sb n) :
    RunsToV2 program
      (stateAt cm (entryMemoryWithCaller cm) 0 0
        (initLocalsLoop body [av, sav, bv, sbv, nv] 0 body.locals))
      (stateAt cm (entryMemoryWithCaller cm) 14 0
        (loopEntryLocals av sav bv sbv nv)) := by
  have hArgs := hValid.2.1
  change (checkValV2 av Spec.bytesTy &&
    (checkValV2 sav (.int .isize false) &&
     (checkValV2 bv Spec.bytesTy &&
      (checkValV2 sbv (.int .isize false) &&
       (checkValV2 nv (.int .isize false) && true))))) = true at hArgs
  have hca := and_left hArgs
  have hcs := and_left (and_right hArgs)
  have hcb := and_left (and_right (and_right hArgs))
  have hct := and_left (and_right (and_right (and_right hArgs)))
  have hcn := and_left (and_right (and_right (and_right (and_right hArgs))))
  have hsa := scalar_canonical hcs hSA
  have hsb := scalar_canonical hct hSB
  have hn := scalar_canonical hcn hN
  obtain ⟨ap, al, ha, _⟩ := checkValV2_slice_u8_inv hca
  obtain ⟨bp, bl, hb, _⟩ := checkValV2_slice_u8_inv hcb
  cases ha
  cases hb
  cases hsa
  cases hsb
  cases hn
  have hLA : a.length = al.toNat := hABytes.1
  have hLB : b.length = bl.toNat := hBBytes.1
  apply canonical_entry_to_loop cm ap bp al bl sa sb n hValid
  · change sa ≤ al.toNat ∧ n ≤ al.toNat - sa
    rw [← hLA]
    exact hA
  · change sb ≤ bl.toNat ∧ n ≤ bl.toNat - sb
    rw [← hLB]
    exact hB

namespace Reject0

private structure EntryFacts (d : EntryData) (m : MemoryState) : Prop where
  aTyped : checkValV2 d.a Spec.bytesTy = true
  bTyped : checkValV2 d.b Spec.bytesTy = true
  startATyped : checkValV2 d.startA (.int .isize false) = true
  startBTyped : checkValV2 d.startB (.int .isize false) = true
  lenTyped : checkValV2 d.len (.int .isize false) = true
  sizeATyped : checkValV2 d.sizeA (.int .isize false) = true
  sizeBTyped : checkValV2 d.sizeB (.int .isize false) = true
  restATyped : checkValV2 d.restA (.int .isize false) = true
  restBTyped : checkValV2 d.restB (.int .isize false) = true
  aRef : refValidInMem m .shared (.slice (.int .i8 false)) d.a = .ok ()
  bRef : refValidInMem m .shared (.slice (.int .i8 false)) d.b = .ok ()
  aLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.a)]
    (.int .isize false) = .ok d.sizeA m
  bLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.b)]
    (.int .isize false) = .ok d.sizeB m
  startAGuard : evalBinOp .gt d.startA d.sizeA = .ok (.bool true)

private abbrev es (v : Val) : LocalSlot := .immediate (some v)
private abbrev eu : LocalSlot := .immediate none
private abbrev ed : LocalSlot := .dead

private abbrev zero : Val := .scalar ⟨.isize, false, BitVec.ofNat 128 0⟩

private def entrySlots (d : EntryData) : Nat → List LocalSlot
  | 0 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 1 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 2 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 3 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 4 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 5 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 6 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 7 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, es d.a, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 8 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 9 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 10 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, es (.bool true), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 11 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 12 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 13 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 14 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 15 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 16 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 17 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 18 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 19 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 20 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 21 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | _ => []

private def entryPC : Nat → Nat × Nat
  | 0 => (0, 0)
  | 1 => (0, 1)
  | 2 => (0, 2)
  | 3 => (0, 3)
  | 4 => (0, 4)
  | 5 => (0, 5)
  | 6 => (0, 6)
  | 7 => (0, 7)
  | 8 => (1, 0)
  | 9 => (1, 1)
  | 10 => (1, 2)
  | 11 => (2, 0)
  | 12 => (2, 1)
  | 13 => (2, 2)
  | 14 => (12, 0)
  | 15 => (12, 1)
  | 16 => (12, 2)
  | 17 => (12, 3)
  | 18 => (12, 4)
  | 19 => (12, 5)
  | 20 => (12, 6)
  | 21 => (21, 0)
  | _ => (14, 0)

private noncomputable def entryState (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (k : Nat) : State :=
  stateAt cm m (entryPC k).1 (entryPC k).2 (entrySlots d k)

private theorem entry_run_of_facts (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (h : EntryFacts d m) :
    RunsToV2 program (entryState cm m d 0) (entryState cm m d 21) := by
  have s0 : evalStepV2 program (entryState cm m d 0) = .step (entryState cm m d 1) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s1 : evalStepV2 program (entryState cm m d 1) = .step (entryState cm m d 2) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s2 : evalStepV2 program (entryState cm m d 2) = .step (entryState cm m d 3) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s3 : evalStepV2 program (entryState cm m d 3) = .step (entryState cm m d 4) := by
    apply evalStepV2_assign_local (body := body) (lid := 8) (ty := (.int .isize false)) (rv := (.use (.copy ⟨2, []⟩)))
      (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startATyped rfl rfl
  have s4 : evalStepV2 program (entryState cm m d 4) = .step (entryState cm m d 5) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s5 : evalStepV2 program (entryState cm m d 5) = .step (entryState cm m d 6) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s6 : evalStepV2 program (entryState cm m d 6) = .step (entryState cm m d 7) := by
    apply evalStepV2_assign_local (body := body) (lid := 10) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨1, [.deref]⟩))
      (v := d.a)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok h.aTyped rfl rfl
  have s7 : evalStepV2 program (entryState cm m d 7) = .step (entryState cm m d 8) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeA) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.aLen
    · exact writePlaceV2_immediate_ok h.sizeATyped rfl rfl
  have s8 : evalStepV2 program (entryState cm m d 8) = .step (entryState cm m d 9) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s9 : evalStepV2 program (entryState cm m d 9) = .step (entryState cm m d 10) := by
    apply evalStepV2_assign_local (body := body) (lid := 7) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨8, []⟩) (.move ⟨9, []⟩)))
      (v := .bool true) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 9) m (.move ⟨8, []⟩) =
          .ok (d.startA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨9, []⟩) =
          .ok (d.sizeA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.startAGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s10 : evalStepV2 program (entryState cm m d 10) = .step (entryState cm m d 11) := by
    rfl
  have s11 : evalStepV2 program (entryState cm m d 11) = .step (entryState cm m d 12) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s12 : evalStepV2 program (entryState cm m d 12) = .step (entryState cm m d 13) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s13 : evalStepV2 program (entryState cm m d 13) = .step (entryState cm m d 14) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  have s14 : evalStepV2 program (entryState cm m d 14) = .step (entryState cm m d 15) := by
    apply evalStepV2_assign_local (body := body) (lid := 0) (ty := .bool) (rv := (.use (.constant ⟨.bool, .scalar (BitVec.ofNat 128 0)⟩)))
      (v := .bool false)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s15 : evalStepV2 program (entryState cm m d 15) = .step (entryState cm m d 16) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s16 : evalStepV2 program (entryState cm m d 16) = .step (entryState cm m d 17) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s17 : evalStepV2 program (entryState cm m d 17) = .step (entryState cm m d 18) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s18 : evalStepV2 program (entryState cm m d 18) = .step (entryState cm m d 19) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s19 : evalStepV2 program (entryState cm m d 19) = .step (entryState cm m d 20) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s20 : evalStepV2 program (entryState cm m d 20) = .step (entryState cm m d 21) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  exact .step s0 (.step s1 (.step s2 (.step s3 (.step s4 (.step s5 (.step s6 (.step s7 (.step s8 (.step s9 (.step s10 (.step s11 (.step s12 (.step s13 (.step s14 (.step s15 (.step s16 (.step s17 (.step s18 (.step s19 (.step s20 (.refl _)))))))))))))))))))))


end Reject0

namespace Reject1

private structure EntryFacts (d : EntryData) (m : MemoryState) : Prop where
  aTyped : checkValV2 d.a Spec.bytesTy = true
  bTyped : checkValV2 d.b Spec.bytesTy = true
  startATyped : checkValV2 d.startA (.int .isize false) = true
  startBTyped : checkValV2 d.startB (.int .isize false) = true
  lenTyped : checkValV2 d.len (.int .isize false) = true
  sizeATyped : checkValV2 d.sizeA (.int .isize false) = true
  sizeBTyped : checkValV2 d.sizeB (.int .isize false) = true
  restATyped : checkValV2 d.restA (.int .isize false) = true
  restBTyped : checkValV2 d.restB (.int .isize false) = true
  aRef : refValidInMem m .shared (.slice (.int .i8 false)) d.a = .ok ()
  bRef : refValidInMem m .shared (.slice (.int .i8 false)) d.b = .ok ()
  aLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.a)]
    (.int .isize false) = .ok d.sizeA m
  bLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.b)]
    (.int .isize false) = .ok d.sizeB m
  startAGuard : evalBinOp .gt d.startA d.sizeA = .ok (.bool false)
  restACalc : evalBinOp .sub d.sizeA d.startA = .ok d.restA
  lenAGuard : evalBinOp .gt d.len d.restA = .ok (.bool true)

private abbrev es (v : Val) : LocalSlot := .immediate (some v)
private abbrev eu : LocalSlot := .immediate none
private abbrev ed : LocalSlot := .dead

private abbrev zero : Val := .scalar ⟨.isize, false, BitVec.ofNat 128 0⟩

private def entrySlots (d : EntryData) : Nat → List LocalSlot
  | 0 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 1 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 2 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 3 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 4 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 5 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 6 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 7 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, es d.a, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 8 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 9 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 10 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 11 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 12 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 13 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 14 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 15 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 16 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 17 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 18 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 19 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 20 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, es d.a, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 21 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 22 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 23 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 24 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 25 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 26 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 27 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 28 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, es (.bool true), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 29 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 30 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 31 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 32 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 33 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 34 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 35 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 36 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 37 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 38 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 39 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | _ => []

private def entryPC : Nat → Nat × Nat
  | 0 => (0, 0)
  | 1 => (0, 1)
  | 2 => (0, 2)
  | 3 => (0, 3)
  | 4 => (0, 4)
  | 5 => (0, 5)
  | 6 => (0, 6)
  | 7 => (0, 7)
  | 8 => (1, 0)
  | 9 => (1, 1)
  | 10 => (1, 2)
  | 11 => (3, 0)
  | 12 => (3, 1)
  | 13 => (3, 2)
  | 14 => (3, 3)
  | 15 => (3, 4)
  | 16 => (3, 5)
  | 17 => (3, 6)
  | 18 => (3, 7)
  | 19 => (3, 8)
  | 20 => (3, 9)
  | 21 => (4, 0)
  | 22 => (4, 1)
  | 23 => (4, 2)
  | 24 => (4, 3)
  | 25 => (4, 4)
  | 26 => (4, 5)
  | 27 => (4, 6)
  | 28 => (4, 7)
  | 29 => (5, 0)
  | 30 => (5, 1)
  | 31 => (5, 2)
  | 32 => (12, 0)
  | 33 => (12, 1)
  | 34 => (12, 2)
  | 35 => (12, 3)
  | 36 => (12, 4)
  | 37 => (12, 5)
  | 38 => (12, 6)
  | 39 => (21, 0)
  | _ => (14, 0)

private noncomputable def entryState (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (k : Nat) : State :=
  stateAt cm m (entryPC k).1 (entryPC k).2 (entrySlots d k)

private theorem entry_run_of_facts (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (h : EntryFacts d m) :
    RunsToV2 program (entryState cm m d 0) (entryState cm m d 39) := by
  have s0 : evalStepV2 program (entryState cm m d 0) = .step (entryState cm m d 1) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s1 : evalStepV2 program (entryState cm m d 1) = .step (entryState cm m d 2) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s2 : evalStepV2 program (entryState cm m d 2) = .step (entryState cm m d 3) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s3 : evalStepV2 program (entryState cm m d 3) = .step (entryState cm m d 4) := by
    apply evalStepV2_assign_local (body := body) (lid := 8) (ty := (.int .isize false)) (rv := (.use (.copy ⟨2, []⟩)))
      (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startATyped rfl rfl
  have s4 : evalStepV2 program (entryState cm m d 4) = .step (entryState cm m d 5) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s5 : evalStepV2 program (entryState cm m d 5) = .step (entryState cm m d 6) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s6 : evalStepV2 program (entryState cm m d 6) = .step (entryState cm m d 7) := by
    apply evalStepV2_assign_local (body := body) (lid := 10) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨1, [.deref]⟩))
      (v := d.a)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok h.aTyped rfl rfl
  have s7 : evalStepV2 program (entryState cm m d 7) = .step (entryState cm m d 8) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeA) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.aLen
    · exact writePlaceV2_immediate_ok h.sizeATyped rfl rfl
  have s8 : evalStepV2 program (entryState cm m d 8) = .step (entryState cm m d 9) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s9 : evalStepV2 program (entryState cm m d 9) = .step (entryState cm m d 10) := by
    apply evalStepV2_assign_local (body := body) (lid := 7) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨8, []⟩) (.move ⟨9, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 9) m (.move ⟨8, []⟩) =
          .ok (d.startA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨9, []⟩) =
          .ok (d.sizeA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.startAGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s10 : evalStepV2 program (entryState cm m d 10) = .step (entryState cm m d 11) := by
    rfl
  have s11 : evalStepV2 program (entryState cm m d 11) = .step (entryState cm m d 12) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s12 : evalStepV2 program (entryState cm m d 12) = .step (entryState cm m d 13) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s13 : evalStepV2 program (entryState cm m d 13) = .step (entryState cm m d 14) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s14 : evalStepV2 program (entryState cm m d 14) = .step (entryState cm m d 15) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s15 : evalStepV2 program (entryState cm m d 15) = .step (entryState cm m d 16) := by
    apply evalStepV2_assign_local (body := body) (lid := 12) (ty := (.int .isize false)) (rv := (.use (.copy ⟨5, []⟩)))
      (v := d.len)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.lenTyped rfl rfl
  have s16 : evalStepV2 program (entryState cm m d 16) = .step (entryState cm m d 17) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s17 : evalStepV2 program (entryState cm m d 17) = .step (entryState cm m d 18) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s18 : evalStepV2 program (entryState cm m d 18) = .step (entryState cm m d 19) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s19 : evalStepV2 program (entryState cm m d 19) = .step (entryState cm m d 20) := by
    apply evalStepV2_assign_local (body := body) (lid := 15) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨1, [.deref]⟩))
      (v := d.a)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok h.aTyped rfl rfl
  have s20 : evalStepV2 program (entryState cm m d 20) = .step (entryState cm m d 21) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeA) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.aLen
    · exact writePlaceV2_immediate_ok h.sizeATyped rfl rfl
  have s21 : evalStepV2 program (entryState cm m d 21) = .step (entryState cm m d 22) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s22 : evalStepV2 program (entryState cm m d 22) = .step (entryState cm m d 23) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s23 : evalStepV2 program (entryState cm m d 23) = .step (entryState cm m d 24) := by
    apply evalStepV2_assign_local (body := body) (lid := 16) (ty := (.int .isize false)) (rv := (.use (.copy ⟨2, []⟩)))
      (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startATyped rfl rfl
  have s24 : evalStepV2 program (entryState cm m d 24) = .step (entryState cm m d 25) := by
    apply evalStepV2_assign_local (body := body) (lid := 13) (ty := (.int .isize false)) (rv := (.binaryOp .sub (.move ⟨14, []⟩) (.move ⟨16, []⟩)))
      (v := d.restA) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 24) m (.move ⟨14, []⟩) =
          .ok (d.sizeA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨16, []⟩) =
          .ok (d.startA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.restACalc]
    · exact writePlaceDestV2_immediate_ok h.restATyped rfl rfl
  have s25 : evalStepV2 program (entryState cm m d 25) = .step (entryState cm m d 26) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s26 : evalStepV2 program (entryState cm m d 26) = .step (entryState cm m d 27) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s27 : evalStepV2 program (entryState cm m d 27) = .step (entryState cm m d 28) := by
    apply evalStepV2_assign_local (body := body) (lid := 11) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨12, []⟩) (.move ⟨13, []⟩)))
      (v := .bool true) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 27) m (.move ⟨12, []⟩) =
          .ok (d.len, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨13, []⟩) =
          .ok (d.restA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.lenAGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s28 : evalStepV2 program (entryState cm m d 28) = .step (entryState cm m d 29) := by
    rfl
  have s29 : evalStepV2 program (entryState cm m d 29) = .step (entryState cm m d 30) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s30 : evalStepV2 program (entryState cm m d 30) = .step (entryState cm m d 31) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s31 : evalStepV2 program (entryState cm m d 31) = .step (entryState cm m d 32) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  have s32 : evalStepV2 program (entryState cm m d 32) = .step (entryState cm m d 33) := by
    apply evalStepV2_assign_local (body := body) (lid := 0) (ty := .bool) (rv := (.use (.constant ⟨.bool, .scalar (BitVec.ofNat 128 0)⟩)))
      (v := .bool false)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s33 : evalStepV2 program (entryState cm m d 33) = .step (entryState cm m d 34) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s34 : evalStepV2 program (entryState cm m d 34) = .step (entryState cm m d 35) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s35 : evalStepV2 program (entryState cm m d 35) = .step (entryState cm m d 36) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s36 : evalStepV2 program (entryState cm m d 36) = .step (entryState cm m d 37) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s37 : evalStepV2 program (entryState cm m d 37) = .step (entryState cm m d 38) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s38 : evalStepV2 program (entryState cm m d 38) = .step (entryState cm m d 39) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  exact .step s0 (.step s1 (.step s2 (.step s3 (.step s4 (.step s5 (.step s6 (.step s7 (.step s8 (.step s9 (.step s10 (.step s11 (.step s12 (.step s13 (.step s14 (.step s15 (.step s16 (.step s17 (.step s18 (.step s19 (.step s20 (.step s21 (.step s22 (.step s23 (.step s24 (.step s25 (.step s26 (.step s27 (.step s28 (.step s29 (.step s30 (.step s31 (.step s32 (.step s33 (.step s34 (.step s35 (.step s36 (.step s37 (.step s38 (.refl _)))))))))))))))))))))))))))))))))))))))


end Reject1

namespace Reject2

private structure EntryFacts (d : EntryData) (m : MemoryState) : Prop where
  aTyped : checkValV2 d.a Spec.bytesTy = true
  bTyped : checkValV2 d.b Spec.bytesTy = true
  startATyped : checkValV2 d.startA (.int .isize false) = true
  startBTyped : checkValV2 d.startB (.int .isize false) = true
  lenTyped : checkValV2 d.len (.int .isize false) = true
  sizeATyped : checkValV2 d.sizeA (.int .isize false) = true
  sizeBTyped : checkValV2 d.sizeB (.int .isize false) = true
  restATyped : checkValV2 d.restA (.int .isize false) = true
  restBTyped : checkValV2 d.restB (.int .isize false) = true
  aRef : refValidInMem m .shared (.slice (.int .i8 false)) d.a = .ok ()
  bRef : refValidInMem m .shared (.slice (.int .i8 false)) d.b = .ok ()
  aLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.a)]
    (.int .isize false) = .ok d.sizeA m
  bLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.b)]
    (.int .isize false) = .ok d.sizeB m
  startAGuard : evalBinOp .gt d.startA d.sizeA = .ok (.bool false)
  startBGuard : evalBinOp .gt d.startB d.sizeB = .ok (.bool true)
  restACalc : evalBinOp .sub d.sizeA d.startA = .ok d.restA
  lenAGuard : evalBinOp .gt d.len d.restA = .ok (.bool false)

private abbrev es (v : Val) : LocalSlot := .immediate (some v)
private abbrev eu : LocalSlot := .immediate none
private abbrev ed : LocalSlot := .dead

private abbrev zero : Val := .scalar ⟨.isize, false, BitVec.ofNat 128 0⟩

private def entrySlots (d : EntryData) : Nat → List LocalSlot
  | 0 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 1 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 2 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 3 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 4 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 5 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 6 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 7 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, es d.a, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 8 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 9 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 10 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 11 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 12 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 13 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 14 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 15 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 16 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 17 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 18 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 19 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 20 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, es d.a, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 21 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 22 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 23 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 24 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 25 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 26 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 27 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 28 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 29 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 30 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 31 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 32 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 33 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 34 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 35 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 36 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, eu, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 37 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, es d.b, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 38 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, es d.sizeB, eu, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 39 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, es d.sizeB, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 40 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, es (.bool true), eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 41 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 42 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 43 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 44 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 45 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 46 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 47 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 48 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 49 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 50 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 51 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | _ => []

private def entryPC : Nat → Nat × Nat
  | 0 => (0, 0)
  | 1 => (0, 1)
  | 2 => (0, 2)
  | 3 => (0, 3)
  | 4 => (0, 4)
  | 5 => (0, 5)
  | 6 => (0, 6)
  | 7 => (0, 7)
  | 8 => (1, 0)
  | 9 => (1, 1)
  | 10 => (1, 2)
  | 11 => (3, 0)
  | 12 => (3, 1)
  | 13 => (3, 2)
  | 14 => (3, 3)
  | 15 => (3, 4)
  | 16 => (3, 5)
  | 17 => (3, 6)
  | 18 => (3, 7)
  | 19 => (3, 8)
  | 20 => (3, 9)
  | 21 => (4, 0)
  | 22 => (4, 1)
  | 23 => (4, 2)
  | 24 => (4, 3)
  | 25 => (4, 4)
  | 26 => (4, 5)
  | 27 => (4, 6)
  | 28 => (4, 7)
  | 29 => (6, 0)
  | 30 => (6, 1)
  | 31 => (6, 2)
  | 32 => (6, 3)
  | 33 => (6, 4)
  | 34 => (6, 5)
  | 35 => (6, 6)
  | 36 => (6, 7)
  | 37 => (6, 8)
  | 38 => (7, 0)
  | 39 => (7, 1)
  | 40 => (7, 2)
  | 41 => (8, 0)
  | 42 => (8, 1)
  | 43 => (8, 2)
  | 44 => (12, 0)
  | 45 => (12, 1)
  | 46 => (12, 2)
  | 47 => (12, 3)
  | 48 => (12, 4)
  | 49 => (12, 5)
  | 50 => (12, 6)
  | 51 => (21, 0)
  | _ => (14, 0)

private noncomputable def entryState (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (k : Nat) : State :=
  stateAt cm m (entryPC k).1 (entryPC k).2 (entrySlots d k)

private theorem entry_run_of_facts (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (h : EntryFacts d m) :
    RunsToV2 program (entryState cm m d 0) (entryState cm m d 51) := by
  have s0 : evalStepV2 program (entryState cm m d 0) = .step (entryState cm m d 1) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s1 : evalStepV2 program (entryState cm m d 1) = .step (entryState cm m d 2) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s2 : evalStepV2 program (entryState cm m d 2) = .step (entryState cm m d 3) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s3 : evalStepV2 program (entryState cm m d 3) = .step (entryState cm m d 4) := by
    apply evalStepV2_assign_local (body := body) (lid := 8) (ty := (.int .isize false)) (rv := (.use (.copy ⟨2, []⟩)))
      (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startATyped rfl rfl
  have s4 : evalStepV2 program (entryState cm m d 4) = .step (entryState cm m d 5) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s5 : evalStepV2 program (entryState cm m d 5) = .step (entryState cm m d 6) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s6 : evalStepV2 program (entryState cm m d 6) = .step (entryState cm m d 7) := by
    apply evalStepV2_assign_local (body := body) (lid := 10) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨1, [.deref]⟩))
      (v := d.a)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok h.aTyped rfl rfl
  have s7 : evalStepV2 program (entryState cm m d 7) = .step (entryState cm m d 8) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeA) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.aLen
    · exact writePlaceV2_immediate_ok h.sizeATyped rfl rfl
  have s8 : evalStepV2 program (entryState cm m d 8) = .step (entryState cm m d 9) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s9 : evalStepV2 program (entryState cm m d 9) = .step (entryState cm m d 10) := by
    apply evalStepV2_assign_local (body := body) (lid := 7) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨8, []⟩) (.move ⟨9, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 9) m (.move ⟨8, []⟩) =
          .ok (d.startA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨9, []⟩) =
          .ok (d.sizeA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.startAGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s10 : evalStepV2 program (entryState cm m d 10) = .step (entryState cm m d 11) := by
    rfl
  have s11 : evalStepV2 program (entryState cm m d 11) = .step (entryState cm m d 12) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s12 : evalStepV2 program (entryState cm m d 12) = .step (entryState cm m d 13) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s13 : evalStepV2 program (entryState cm m d 13) = .step (entryState cm m d 14) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s14 : evalStepV2 program (entryState cm m d 14) = .step (entryState cm m d 15) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s15 : evalStepV2 program (entryState cm m d 15) = .step (entryState cm m d 16) := by
    apply evalStepV2_assign_local (body := body) (lid := 12) (ty := (.int .isize false)) (rv := (.use (.copy ⟨5, []⟩)))
      (v := d.len)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.lenTyped rfl rfl
  have s16 : evalStepV2 program (entryState cm m d 16) = .step (entryState cm m d 17) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s17 : evalStepV2 program (entryState cm m d 17) = .step (entryState cm m d 18) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s18 : evalStepV2 program (entryState cm m d 18) = .step (entryState cm m d 19) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s19 : evalStepV2 program (entryState cm m d 19) = .step (entryState cm m d 20) := by
    apply evalStepV2_assign_local (body := body) (lid := 15) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨1, [.deref]⟩))
      (v := d.a)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok h.aTyped rfl rfl
  have s20 : evalStepV2 program (entryState cm m d 20) = .step (entryState cm m d 21) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeA) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.aLen
    · exact writePlaceV2_immediate_ok h.sizeATyped rfl rfl
  have s21 : evalStepV2 program (entryState cm m d 21) = .step (entryState cm m d 22) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s22 : evalStepV2 program (entryState cm m d 22) = .step (entryState cm m d 23) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s23 : evalStepV2 program (entryState cm m d 23) = .step (entryState cm m d 24) := by
    apply evalStepV2_assign_local (body := body) (lid := 16) (ty := (.int .isize false)) (rv := (.use (.copy ⟨2, []⟩)))
      (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startATyped rfl rfl
  have s24 : evalStepV2 program (entryState cm m d 24) = .step (entryState cm m d 25) := by
    apply evalStepV2_assign_local (body := body) (lid := 13) (ty := (.int .isize false)) (rv := (.binaryOp .sub (.move ⟨14, []⟩) (.move ⟨16, []⟩)))
      (v := d.restA) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 24) m (.move ⟨14, []⟩) =
          .ok (d.sizeA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨16, []⟩) =
          .ok (d.startA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.restACalc]
    · exact writePlaceDestV2_immediate_ok h.restATyped rfl rfl
  have s25 : evalStepV2 program (entryState cm m d 25) = .step (entryState cm m d 26) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s26 : evalStepV2 program (entryState cm m d 26) = .step (entryState cm m d 27) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s27 : evalStepV2 program (entryState cm m d 27) = .step (entryState cm m d 28) := by
    apply evalStepV2_assign_local (body := body) (lid := 11) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨12, []⟩) (.move ⟨13, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 27) m (.move ⟨12, []⟩) =
          .ok (d.len, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨13, []⟩) =
          .ok (d.restA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.lenAGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s28 : evalStepV2 program (entryState cm m d 28) = .step (entryState cm m d 29) := by
    rfl
  have s29 : evalStepV2 program (entryState cm m d 29) = .step (entryState cm m d 30) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s30 : evalStepV2 program (entryState cm m d 30) = .step (entryState cm m d 31) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s31 : evalStepV2 program (entryState cm m d 31) = .step (entryState cm m d 32) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s32 : evalStepV2 program (entryState cm m d 32) = .step (entryState cm m d 33) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s33 : evalStepV2 program (entryState cm m d 33) = .step (entryState cm m d 34) := by
    apply evalStepV2_assign_local (body := body) (lid := 18) (ty := (.int .isize false)) (rv := (.use (.copy ⟨4, []⟩)))
      (v := d.startB)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startBTyped rfl rfl
  have s34 : evalStepV2 program (entryState cm m d 34) = .step (entryState cm m d 35) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s35 : evalStepV2 program (entryState cm m d 35) = .step (entryState cm m d 36) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s36 : evalStepV2 program (entryState cm m d 36) = .step (entryState cm m d 37) := by
    apply evalStepV2_assign_local (body := body) (lid := 20) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨3, [.deref]⟩))
      (v := d.b)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.bRef
    · exact writePlaceDestV2_immediate_ok h.bTyped rfl rfl
  have s37 : evalStepV2 program (entryState cm m d 37) = .step (entryState cm m d 38) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeB) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, eu, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.bLen
    · exact writePlaceV2_immediate_ok h.sizeBTyped rfl rfl
  have s38 : evalStepV2 program (entryState cm m d 38) = .step (entryState cm m d 39) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s39 : evalStepV2 program (entryState cm m d 39) = .step (entryState cm m d 40) := by
    apply evalStepV2_assign_local (body := body) (lid := 17) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨18, []⟩) (.move ⟨19, []⟩)))
      (v := .bool true) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 39) m (.move ⟨18, []⟩) =
          .ok (d.startB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, es d.sizeB, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, es d.sizeB, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨19, []⟩) =
          .ok (d.sizeB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.startBGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s40 : evalStepV2 program (entryState cm m d 40) = .step (entryState cm m d 41) := by
    rfl
  have s41 : evalStepV2 program (entryState cm m d 41) = .step (entryState cm m d 42) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s42 : evalStepV2 program (entryState cm m d 42) = .step (entryState cm m d 43) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s43 : evalStepV2 program (entryState cm m d 43) = .step (entryState cm m d 44) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  have s44 : evalStepV2 program (entryState cm m d 44) = .step (entryState cm m d 45) := by
    apply evalStepV2_assign_local (body := body) (lid := 0) (ty := .bool) (rv := (.use (.constant ⟨.bool, .scalar (BitVec.ofNat 128 0)⟩)))
      (v := .bool false)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s45 : evalStepV2 program (entryState cm m d 45) = .step (entryState cm m d 46) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s46 : evalStepV2 program (entryState cm m d 46) = .step (entryState cm m d 47) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s47 : evalStepV2 program (entryState cm m d 47) = .step (entryState cm m d 48) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s48 : evalStepV2 program (entryState cm m d 48) = .step (entryState cm m d 49) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s49 : evalStepV2 program (entryState cm m d 49) = .step (entryState cm m d 50) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s50 : evalStepV2 program (entryState cm m d 50) = .step (entryState cm m d 51) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  exact .step s0 (.step s1 (.step s2 (.step s3 (.step s4 (.step s5 (.step s6 (.step s7 (.step s8 (.step s9 (.step s10 (.step s11 (.step s12 (.step s13 (.step s14 (.step s15 (.step s16 (.step s17 (.step s18 (.step s19 (.step s20 (.step s21 (.step s22 (.step s23 (.step s24 (.step s25 (.step s26 (.step s27 (.step s28 (.step s29 (.step s30 (.step s31 (.step s32 (.step s33 (.step s34 (.step s35 (.step s36 (.step s37 (.step s38 (.step s39 (.step s40 (.step s41 (.step s42 (.step s43 (.step s44 (.step s45 (.step s46 (.step s47 (.step s48 (.step s49 (.step s50 (.refl _)))))))))))))))))))))))))))))))))))))))))))))))))))


end Reject2

namespace Reject3

private structure EntryFacts (d : EntryData) (m : MemoryState) : Prop where
  aTyped : checkValV2 d.a Spec.bytesTy = true
  bTyped : checkValV2 d.b Spec.bytesTy = true
  startATyped : checkValV2 d.startA (.int .isize false) = true
  startBTyped : checkValV2 d.startB (.int .isize false) = true
  lenTyped : checkValV2 d.len (.int .isize false) = true
  sizeATyped : checkValV2 d.sizeA (.int .isize false) = true
  sizeBTyped : checkValV2 d.sizeB (.int .isize false) = true
  restATyped : checkValV2 d.restA (.int .isize false) = true
  restBTyped : checkValV2 d.restB (.int .isize false) = true
  aRef : refValidInMem m .shared (.slice (.int .i8 false)) d.a = .ok ()
  bRef : refValidInMem m .shared (.slice (.int .i8 false)) d.b = .ok ()
  aLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.a)]
    (.int .isize false) = .ok d.sizeA m
  bLen : execCoreCallOpWithMemOutcome m .sliceLen [(Spec.bytesTy, d.b)]
    (.int .isize false) = .ok d.sizeB m
  startAGuard : evalBinOp .gt d.startA d.sizeA = .ok (.bool false)
  startBGuard : evalBinOp .gt d.startB d.sizeB = .ok (.bool false)
  restACalc : evalBinOp .sub d.sizeA d.startA = .ok d.restA
  restBCalc : evalBinOp .sub d.sizeB d.startB = .ok d.restB
  lenAGuard : evalBinOp .gt d.len d.restA = .ok (.bool false)
  lenBGuard : evalBinOp .gt d.len d.restB = .ok (.bool true)

private abbrev es (v : Val) : LocalSlot := .immediate (some v)
private abbrev eu : LocalSlot := .immediate none
private abbrev ed : LocalSlot := .dead

private abbrev zero : Val := .scalar ⟨.isize, false, BitVec.ofNat 128 0⟩

private def entrySlots (d : EntryData) : Nat → List LocalSlot
  | 0 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 1 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 2 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 3 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 4 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 5 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 6 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 7 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, es d.a, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 8 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 9 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 10 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 11 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 12 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 13 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 14 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 15 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 16 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 17 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 18 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 19 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 20 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, es d.a, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 21 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 22 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 23 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 24 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeA, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 25 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 26 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 27 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 28 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 29 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 30 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 31 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 32 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 33 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 34 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 35 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 36 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, eu, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 37 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, es d.b, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 38 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, es d.sizeB, eu, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 39 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, es d.sizeB, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 40 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, es (.bool false), eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 41 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 42 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 43 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 44 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 45 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 46 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 47 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 48 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 49 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 50 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, es d.b, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 51 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeB, eu, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 52 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeB, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 53 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeB, ed, eu, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 54 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, es d.sizeB, ed, es d.startB, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 55 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, es d.restB, eu, ed, eu, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 56 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, es d.restB, eu, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 57 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, es d.restB, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 58 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, es (.bool true), eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 59 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 60 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 61 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 62 => [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 63 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 64 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 65 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 66 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 67 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 68 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | 69 => [es (.bool false), es d.a, es d.startA, es d.b, es d.startB, es d.len, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]
  | _ => []

private def entryPC : Nat → Nat × Nat
  | 0 => (0, 0)
  | 1 => (0, 1)
  | 2 => (0, 2)
  | 3 => (0, 3)
  | 4 => (0, 4)
  | 5 => (0, 5)
  | 6 => (0, 6)
  | 7 => (0, 7)
  | 8 => (1, 0)
  | 9 => (1, 1)
  | 10 => (1, 2)
  | 11 => (3, 0)
  | 12 => (3, 1)
  | 13 => (3, 2)
  | 14 => (3, 3)
  | 15 => (3, 4)
  | 16 => (3, 5)
  | 17 => (3, 6)
  | 18 => (3, 7)
  | 19 => (3, 8)
  | 20 => (3, 9)
  | 21 => (4, 0)
  | 22 => (4, 1)
  | 23 => (4, 2)
  | 24 => (4, 3)
  | 25 => (4, 4)
  | 26 => (4, 5)
  | 27 => (4, 6)
  | 28 => (4, 7)
  | 29 => (6, 0)
  | 30 => (6, 1)
  | 31 => (6, 2)
  | 32 => (6, 3)
  | 33 => (6, 4)
  | 34 => (6, 5)
  | 35 => (6, 6)
  | 36 => (6, 7)
  | 37 => (6, 8)
  | 38 => (7, 0)
  | 39 => (7, 1)
  | 40 => (7, 2)
  | 41 => (9, 0)
  | 42 => (9, 1)
  | 43 => (9, 2)
  | 44 => (9, 3)
  | 45 => (9, 4)
  | 46 => (9, 5)
  | 47 => (9, 6)
  | 48 => (9, 7)
  | 49 => (9, 8)
  | 50 => (9, 9)
  | 51 => (10, 0)
  | 52 => (10, 1)
  | 53 => (10, 2)
  | 54 => (10, 3)
  | 55 => (10, 4)
  | 56 => (10, 5)
  | 57 => (10, 6)
  | 58 => (10, 7)
  | 59 => (11, 0)
  | 60 => (11, 1)
  | 61 => (11, 2)
  | 62 => (12, 0)
  | 63 => (12, 1)
  | 64 => (12, 2)
  | 65 => (12, 3)
  | 66 => (12, 4)
  | 67 => (12, 5)
  | 68 => (12, 6)
  | 69 => (21, 0)
  | _ => (14, 0)

private noncomputable def entryState (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (k : Nat) : State :=
  stateAt cm m (entryPC k).1 (entryPC k).2 (entrySlots d k)

private theorem entry_run_of_facts (cm : CallerMemory) (m : MemoryState)
    (d : EntryData) (h : EntryFacts d m) :
    RunsToV2 program (entryState cm m d 0) (entryState cm m d 69) := by
  have s0 : evalStepV2 program (entryState cm m d 0) = .step (entryState cm m d 1) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s1 : evalStepV2 program (entryState cm m d 1) = .step (entryState cm m d 2) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s2 : evalStepV2 program (entryState cm m d 2) = .step (entryState cm m d 3) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s3 : evalStepV2 program (entryState cm m d 3) = .step (entryState cm m d 4) := by
    apply evalStepV2_assign_local (body := body) (lid := 8) (ty := (.int .isize false)) (rv := (.use (.copy ⟨2, []⟩)))
      (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startATyped rfl rfl
  have s4 : evalStepV2 program (entryState cm m d 4) = .step (entryState cm m d 5) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s5 : evalStepV2 program (entryState cm m d 5) = .step (entryState cm m d 6) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s6 : evalStepV2 program (entryState cm m d 6) = .step (entryState cm m d 7) := by
    apply evalStepV2_assign_local (body := body) (lid := 10) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨1, [.deref]⟩))
      (v := d.a)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok h.aTyped rfl rfl
  have s7 : evalStepV2 program (entryState cm m d 7) = .step (entryState cm m d 8) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeA) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, es d.startA, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.aLen
    · exact writePlaceV2_immediate_ok h.sizeATyped rfl rfl
  have s8 : evalStepV2 program (entryState cm m d 8) = .step (entryState cm m d 9) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s9 : evalStepV2 program (entryState cm m d 9) = .step (entryState cm m d 10) := by
    apply evalStepV2_assign_local (body := body) (lid := 7) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨8, []⟩) (.move ⟨9, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 9) m (.move ⟨8, []⟩) =
          .ok (d.startA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, es d.sizeA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨9, []⟩) =
          .ok (d.sizeA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.startAGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s10 : evalStepV2 program (entryState cm m d 10) = .step (entryState cm m d 11) := by
    rfl
  have s11 : evalStepV2 program (entryState cm m d 11) = .step (entryState cm m d 12) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s12 : evalStepV2 program (entryState cm m d 12) = .step (entryState cm m d 13) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s13 : evalStepV2 program (entryState cm m d 13) = .step (entryState cm m d 14) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s14 : evalStepV2 program (entryState cm m d 14) = .step (entryState cm m d 15) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s15 : evalStepV2 program (entryState cm m d 15) = .step (entryState cm m d 16) := by
    apply evalStepV2_assign_local (body := body) (lid := 12) (ty := (.int .isize false)) (rv := (.use (.copy ⟨5, []⟩)))
      (v := d.len)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.lenTyped rfl rfl
  have s16 : evalStepV2 program (entryState cm m d 16) = .step (entryState cm m d 17) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s17 : evalStepV2 program (entryState cm m d 17) = .step (entryState cm m d 18) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s18 : evalStepV2 program (entryState cm m d 18) = .step (entryState cm m d 19) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s19 : evalStepV2 program (entryState cm m d 19) = .step (entryState cm m d 20) := by
    apply evalStepV2_assign_local (body := body) (lid := 15) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨1, [.deref]⟩))
      (v := d.a)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.aRef
    · exact writePlaceDestV2_immediate_ok h.aTyped rfl rfl
  have s20 : evalStepV2 program (entryState cm m d 20) = .step (entryState cm m d 21) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeA) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.aLen
    · exact writePlaceV2_immediate_ok h.sizeATyped rfl rfl
  have s21 : evalStepV2 program (entryState cm m d 21) = .step (entryState cm m d 22) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s22 : evalStepV2 program (entryState cm m d 22) = .step (entryState cm m d 23) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s23 : evalStepV2 program (entryState cm m d 23) = .step (entryState cm m d 24) := by
    apply evalStepV2_assign_local (body := body) (lid := 16) (ty := (.int .isize false)) (rv := (.use (.copy ⟨2, []⟩)))
      (v := d.startA)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startATyped rfl rfl
  have s24 : evalStepV2 program (entryState cm m d 24) = .step (entryState cm m d 25) := by
    apply evalStepV2_assign_local (body := body) (lid := 13) (ty := (.int .isize false)) (rv := (.binaryOp .sub (.move ⟨14, []⟩) (.move ⟨16, []⟩)))
      (v := d.restA) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 24) m (.move ⟨14, []⟩) =
          .ok (d.sizeA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨16, []⟩) =
          .ok (d.startA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.restACalc]
    · exact writePlaceDestV2_immediate_ok h.restATyped rfl rfl
  have s25 : evalStepV2 program (entryState cm m d 25) = .step (entryState cm m d 26) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s26 : evalStepV2 program (entryState cm m d 26) = .step (entryState cm m d 27) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s27 : evalStepV2 program (entryState cm m d 27) = .step (entryState cm m d 28) := by
    apply evalStepV2_assign_local (body := body) (lid := 11) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨12, []⟩) (.move ⟨13, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 27) m (.move ⟨12, []⟩) =
          .ok (d.len, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, es d.restA, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨13, []⟩) =
          .ok (d.restA, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.lenAGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s28 : evalStepV2 program (entryState cm m d 28) = .step (entryState cm m d 29) := by
    rfl
  have s29 : evalStepV2 program (entryState cm m d 29) = .step (entryState cm m d 30) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s30 : evalStepV2 program (entryState cm m d 30) = .step (entryState cm m d 31) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s31 : evalStepV2 program (entryState cm m d 31) = .step (entryState cm m d 32) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s32 : evalStepV2 program (entryState cm m d 32) = .step (entryState cm m d 33) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s33 : evalStepV2 program (entryState cm m d 33) = .step (entryState cm m d 34) := by
    apply evalStepV2_assign_local (body := body) (lid := 18) (ty := (.int .isize false)) (rv := (.use (.copy ⟨4, []⟩)))
      (v := d.startB)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startBTyped rfl rfl
  have s34 : evalStepV2 program (entryState cm m d 34) = .step (entryState cm m d 35) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s35 : evalStepV2 program (entryState cm m d 35) = .step (entryState cm m d 36) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s36 : evalStepV2 program (entryState cm m d 36) = .step (entryState cm m d 37) := by
    apply evalStepV2_assign_local (body := body) (lid := 20) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨3, [.deref]⟩))
      (v := d.b)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.bRef
    · exact writePlaceDestV2_immediate_ok h.bTyped rfl rfl
  have s37 : evalStepV2 program (entryState cm m d 37) = .step (entryState cm m d 38) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeB) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, es d.startB, eu, eu, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.bLen
    · exact writePlaceV2_immediate_ok h.sizeBTyped rfl rfl
  have s38 : evalStepV2 program (entryState cm m d 38) = .step (entryState cm m d 39) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s39 : evalStepV2 program (entryState cm m d 39) = .step (entryState cm m d 40) := by
    apply evalStepV2_assign_local (body := body) (lid := 17) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨18, []⟩) (.move ⟨19, []⟩)))
      (v := .bool false) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 39) m (.move ⟨18, []⟩) =
          .ok (d.startB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, es d.sizeB, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, es d.sizeB, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨19, []⟩) =
          .ok (d.sizeB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, eu, eu, ed, ed, ed, ed, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.startBGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s40 : evalStepV2 program (entryState cm m d 40) = .step (entryState cm m d 41) := by
    rfl
  have s41 : evalStepV2 program (entryState cm m d 41) = .step (entryState cm m d 42) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s42 : evalStepV2 program (entryState cm m d 42) = .step (entryState cm m d 43) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s43 : evalStepV2 program (entryState cm m d 43) = .step (entryState cm m d 44) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s44 : evalStepV2 program (entryState cm m d 44) = .step (entryState cm m d 45) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s45 : evalStepV2 program (entryState cm m d 45) = .step (entryState cm m d 46) := by
    apply evalStepV2_assign_local (body := body) (lid := 22) (ty := (.int .isize false)) (rv := (.use (.copy ⟨5, []⟩)))
      (v := d.len)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.lenTyped rfl rfl
  have s46 : evalStepV2 program (entryState cm m d 46) = .step (entryState cm m d 47) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s47 : evalStepV2 program (entryState cm m d 47) = .step (entryState cm m d 48) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s48 : evalStepV2 program (entryState cm m d 48) = .step (entryState cm m d 49) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s49 : evalStepV2 program (entryState cm m d 49) = .step (entryState cm m d 50) := by
    apply evalStepV2_assign_local (body := body) (lid := 25) (ty := Spec.bytesTy) (rv := (.ref .shared ⟨3, [.deref]⟩))
      (v := d.b)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_ref_deref_ok rfl rfl rfl h.bRef
    · exact writePlaceDestV2_immediate_ok h.bTyped rfl rfl
  have s50 : evalStepV2 program (entryState cm m d 50) = .step (entryState cm m d 51) := by
    apply evalStepV2_coreCall_ok (body := body) (dstTy := .int .isize false)
      (resVal := d.sizeB) (locals1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, eu, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m) (m2 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact h.bLen
    · exact writePlaceV2_immediate_ok h.sizeBTyped rfl rfl
  have s51 : evalStepV2 program (entryState cm m d 51) = .step (entryState cm m d 52) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s52 : evalStepV2 program (entryState cm m d 52) = .step (entryState cm m d 53) := by
    apply evalStepV2_storageLive (body := body) <;> rfl
  have s53 : evalStepV2 program (entryState cm m d 53) = .step (entryState cm m d 54) := by
    apply evalStepV2_assign_local (body := body) (lid := 26) (ty := (.int .isize false)) (rv := (.use (.copy ⟨4, []⟩)))
      (v := d.startB)
    · rfl
    · rfl
    · rfl
    · rfl
    · exact evalRvalueV2_use_copy_ok rfl rfl rfl
    · exact writePlaceDestV2_immediate_ok h.startBTyped rfl rfl
  have s54 : evalStepV2 program (entryState cm m d 54) = .step (entryState cm m d 55) := by
    apply evalStepV2_assign_local (body := body) (lid := 23) (ty := (.int .isize false)) (rv := (.binaryOp .sub (.move ⟨24, []⟩) (.move ⟨26, []⟩)))
      (v := d.restB) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 54) m (.move ⟨24, []⟩) =
          .ok (d.sizeB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startB, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, es d.startB, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨26, []⟩) =
          .ok (d.startB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, es d.len, eu, eu, ed, eu, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.restBCalc]
    · exact writePlaceDestV2_immediate_ok h.restBTyped rfl rfl
  have s55 : evalStepV2 program (entryState cm m d 55) = .step (entryState cm m d 56) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s56 : evalStepV2 program (entryState cm m d 56) = .step (entryState cm m d 57) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s57 : evalStepV2 program (entryState cm m d 57) = .step (entryState cm m d 58) := by
    apply evalStepV2_assign_local (body := body) (lid := 21) (ty := .bool) (rv := (.binaryOp .gt (.move ⟨22, []⟩) (.move ⟨23, []⟩)))
      (v := .bool true) (l1 := [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu]) (m1 := m)
    · rfl
    · rfl
    · rfl
    · rfl
    · have hl : evalPrimitiveOperandV2 body.locals (entrySlots d 57) m (.move ⟨22, []⟩) =
          .ok (d.len, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, es d.restB, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      have hr : evalPrimitiveOperandV2 body.locals [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, es d.restB, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu] m (.move ⟨23, []⟩) =
          .ok (d.restB, [eu, es d.a, es d.startA, es d.b, es d.startB, es d.len, es .unit, eu, ed, ed, ed, eu, ed, ed, ed, ed, ed, eu, ed, ed, ed, eu, eu, eu, ed, ed, ed, eu, ed, ed, es .unit, ed, ed, ed, ed, ed, ed, ed, ed, ed, eu, eu, ed, ed, ed, ed, eu, eu, eu, eu, ed, eu], m) := rfl
      dsimp only [evalRvalueV2]
      rw [hl]
      dsimp only
      rw [hr]
      dsimp only
      rw [h.lenBGuard]
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s58 : evalStepV2 program (entryState cm m d 58) = .step (entryState cm m d 59) := by
    rfl
  have s59 : evalStepV2 program (entryState cm m d 59) = .step (entryState cm m d 60) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s60 : evalStepV2 program (entryState cm m d 60) = .step (entryState cm m d 61) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s61 : evalStepV2 program (entryState cm m d 61) = .step (entryState cm m d 62) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  have s62 : evalStepV2 program (entryState cm m d 62) = .step (entryState cm m d 63) := by
    apply evalStepV2_assign_local (body := body) (lid := 0) (ty := .bool) (rv := (.use (.constant ⟨.bool, .scalar (BitVec.ofNat 128 0)⟩)))
      (v := .bool false)
    · rfl
    · rfl
    · rfl
    · rfl
    · rfl
    · exact writePlaceDestV2_immediate_ok rfl rfl rfl
  have s63 : evalStepV2 program (entryState cm m d 63) = .step (entryState cm m d 64) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s64 : evalStepV2 program (entryState cm m d 64) = .step (entryState cm m d 65) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s65 : evalStepV2 program (entryState cm m d 65) = .step (entryState cm m d 66) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s66 : evalStepV2 program (entryState cm m d 66) = .step (entryState cm m d 67) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s67 : evalStepV2 program (entryState cm m d 67) = .step (entryState cm m d 68) := by
    apply evalStepV2_storageDead (body := body) <;> rfl
  have s68 : evalStepV2 program (entryState cm m d 68) = .step (entryState cm m d 69) := by
    exact evalStepV2_goto captured_body rfl rfl rfl rfl
  exact .step s0 (.step s1 (.step s2 (.step s3 (.step s4 (.step s5 (.step s6 (.step s7 (.step s8 (.step s9 (.step s10 (.step s11 (.step s12 (.step s13 (.step s14 (.step s15 (.step s16 (.step s17 (.step s18 (.step s19 (.step s20 (.step s21 (.step s22 (.step s23 (.step s24 (.step s25 (.step s26 (.step s27 (.step s28 (.step s29 (.step s30 (.step s31 (.step s32 (.step s33 (.step s34 (.step s35 (.step s36 (.step s37 (.step s38 (.step s39 (.step s40 (.step s41 (.step s42 (.step s43 (.step s44 (.step s45 (.step s46 (.step s47 (.step s48 (.step s49 (.step s50 (.step s51 (.step s52 (.step s53 (.step s54 (.step s55 (.step s56 (.step s57 (.step s58 (.step s59 (.step s60 (.step s61 (.step s62 (.step s63 (.step s64 (.step s65 (.step s66 (.step s67 (.step s68 (.refl _)))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))


end Reject3


/-- A typed unsigned machine scalar's interpreted natural is representable. -/
theorem scalar_nat_bound {v : Val} {n : Nat}
    (hTyped : checkValV2 v (.int .isize false) = true)
    (hNat : Spec.scalarNat v n) : n < intWidthModulus .isize := by
  rcases hNat with ⟨scalar, hv, hn⟩
  rcases checkValV2_int_iff.mp hTyped with ⟨bits, ht, htr⟩
  have hs : scalar = ⟨.isize, false, bits⟩ := Val.scalar.inj (hv.symm.trans ht)
  cases hs
  rw [← hn]
  have hb : Nat.mod bits.toNat (intWidthModulus .isize) < intWidthModulus .isize :=
    Nat.mod_lt bits.toNat (intWidth_modulus_pos .isize)
  have heq : Nat.mod bits.toNat (intWidthModulus .isize) = bits.toNat :=
    (toNat_truncateBits .isize bits).symm.trans (congrArg BitVec.toNat htr)
  rw [heq] at hb
  exact hb

private theorem usize_gt_true {a b : Nat}
    (ha : a < intWidthModulus .isize) (hb : b < intWidthModulus .isize)
    (hlt : b < a) : evalBinOp .gt (usizeValue a) (usizeValue b) = .ok (.bool true) := by
  have hta := usize_toNat ha
  have htb := usize_toNat hb
  have hba : (BitVec.ofNat 128 a).toNat < intWidthModulus .isize := by rw [hta]; exact ha
  have hbb : (BitVec.ofNat 128 b).toNat < intWidthModulus .isize := by rw [htb]; exact hb
  dsimp only [usizeValue]
  rw [(evalBinOp_cmp_eq .isize false (BitVec.ofNat 128 a)
    (BitVec.ofNat 128 b)).2.2.2.2.1,
    decodeScalar_unsigned_of_lt hba, decodeScalar_unsigned_of_lt hbb, hta, htb]
  rw [decide_eq_true ((Anneal.InitLemmas.int_ofNat_lt_iff b a).mpr hlt)]

private theorem canonical_bad_range (cm : CallerMemory)
    (ap bp : PtrVal) (al bl : UInt64) (sa sb n : Nat)
    (hValid : ValidEntryArgsV2 body
      ⟨[.slicePtr ap al, usizeValue sa, .slicePtr bp bl, usizeValue sb, usizeValue n], cm⟩)
    (hsa : sa < intWidthModulus .isize) (hsb : sb < intWidthModulus .isize)
    (hn : n < intWidthModulus .isize)
    (hBad : ¬ ((sa ≤ al.toNat ∧ n ≤ al.toNat - sa) ∧
      (sb ≤ bl.toNat ∧ n ≤ bl.toNat - sb))) :
    RunsV2 program (fun out => out = .returned ⟨.bool false, cm⟩)
      (stateAt cm (entryMemoryWithCaller cm) 0 0
        (initLocalsLoop body
          [.slicePtr ap al, usizeValue sa, .slicePtr bp bl, usizeValue sb, usizeValue n]
          0 body.locals)) := by
  have hal : al.toNat < intWidthModulus .isize := Anneal.InitLemmas.u64_toNat_lt al
  have hbl : bl.toNat < intWidthModulus .isize := Anneal.InitLemmas.u64_toNat_lt bl
  have hra := Nat.lt_of_le_of_lt (Nat.sub_le al.toNat sa) hal
  have hrb := Nat.lt_of_le_of_lt (Nat.sub_le bl.toNat sb) hbl
  have hArgs := hValid.2.1
  change (checkValV2 (.slicePtr ap al) Spec.bytesTy &&
    (checkValV2 (usizeValue sa) (.int .isize false) &&
     (checkValV2 (.slicePtr bp bl) Spec.bytesTy &&
      (checkValV2 (usizeValue sb) (.int .isize false) &&
       (checkValV2 (usizeValue n) (.int .isize false) && true))))) = true at hArgs
  have hca := and_left hArgs
  have hcb := and_left (and_right (and_right hArgs))
  have hRefs := hValid.2.2.1
  change refsValidInMemList (entryMemoryWithCaller cm)
    [Spec.bytesTy, .int .isize false, Spec.bytesTy, .int .isize false, .int .isize false]
    [.slicePtr ap al, usizeValue sa, .slicePtr bp bl, usizeValue sb, usizeValue n] = true at hRefs
  simp only [refsValidInMemList] at hRefs
  have hva := ref_valid_of_refs_valid (and_left hRefs)
  have hvb := ref_valid_of_refs_valid (and_left (and_right (and_right hRefs)))
  let d : EntryData := ⟨.slicePtr ap al, usizeValue sa, .slicePtr bp bl,
    usizeValue sb, usizeValue n, usizeValue al.toNat, usizeValue bl.toNat,
    usizeValue (al.toNat - sa), usizeValue (bl.toNat - sb)⟩
  by_cases hStartA : sa ≤ al.toNat
  case neg =>
    have facts : Reject0.EntryFacts d (entryMemoryWithCaller cm) := {
      aTyped := hca
      bTyped := hcb
      startATyped := usize_typed hsa
      startBTyped := usize_typed hsb
      lenTyped := usize_typed hn
      sizeATyped := usize_typed hal
      sizeBTyped := usize_typed hbl
      restATyped := usize_typed hra
      restBTyped := usize_typed hrb
      aRef := hva
      bRef := hvb
      aLen := slice_len_contract hva
      bLen := slice_len_contract hvb
      startAGuard := usize_gt_true hsa hal (Nat.lt_of_not_ge hStartA)
    }
    have hRun := Reject0.entry_run_of_facts cm (entryMemoryWithCaller cm) d facts
    have hReturn : evalStepV2 program (Reject0.entryState cm (entryMemoryWithCaller cm) d 21) =
        .done (.returned ⟨.bool false, cm⟩) := step_return hValid.1 rfl
    exact runsToV2_runsV2 hRun (runsV2_done hReturn rfl)
  case pos =>
    by_cases hLenA : n ≤ al.toNat - sa
    case neg =>
      have facts : Reject1.EntryFacts d (entryMemoryWithCaller cm) := {
        aTyped := hca
        bTyped := hcb
        startATyped := usize_typed hsa
        startBTyped := usize_typed hsb
        lenTyped := usize_typed hn
        sizeATyped := usize_typed hal
        sizeBTyped := usize_typed hbl
        restATyped := usize_typed hra
        restBTyped := usize_typed hrb
        aRef := hva
        bRef := hvb
        aLen := slice_len_contract hva
        bLen := slice_len_contract hvb
        startAGuard := usize_gt_false hsa hal hStartA
        restACalc := usize_sub hal hsa hStartA
        lenAGuard := usize_gt_true hn hra (Nat.lt_of_not_ge hLenA)
      }
      have hRun := Reject1.entry_run_of_facts cm (entryMemoryWithCaller cm) d facts
      have hReturn : evalStepV2 program (Reject1.entryState cm (entryMemoryWithCaller cm) d 39) =
          .done (.returned ⟨.bool false, cm⟩) := step_return hValid.1 rfl
      exact runsToV2_runsV2 hRun (runsV2_done hReturn rfl)
    case pos =>
      by_cases hStartB : sb ≤ bl.toNat
      case neg =>
        have facts : Reject2.EntryFacts d (entryMemoryWithCaller cm) := {
          aTyped := hca
          bTyped := hcb
          startATyped := usize_typed hsa
          startBTyped := usize_typed hsb
          lenTyped := usize_typed hn
          sizeATyped := usize_typed hal
          sizeBTyped := usize_typed hbl
          restATyped := usize_typed hra
          restBTyped := usize_typed hrb
          aRef := hva
          bRef := hvb
          aLen := slice_len_contract hva
          bLen := slice_len_contract hvb
          startAGuard := usize_gt_false hsa hal hStartA
          restACalc := usize_sub hal hsa hStartA
          lenAGuard := usize_gt_false hn hra hLenA
          startBGuard := usize_gt_true hsb hbl (Nat.lt_of_not_ge hStartB)
        }
        have hRun := Reject2.entry_run_of_facts cm (entryMemoryWithCaller cm) d facts
        have hReturn : evalStepV2 program (Reject2.entryState cm (entryMemoryWithCaller cm) d 51) =
            .done (.returned ⟨.bool false, cm⟩) := step_return hValid.1 rfl
        exact runsToV2_runsV2 hRun (runsV2_done hReturn rfl)
      case pos =>
        by_cases hLenB : n ≤ bl.toNat - sb
        case neg =>
          have facts : Reject3.EntryFacts d (entryMemoryWithCaller cm) := {
            aTyped := hca
            bTyped := hcb
            startATyped := usize_typed hsa
            startBTyped := usize_typed hsb
            lenTyped := usize_typed hn
            sizeATyped := usize_typed hal
            sizeBTyped := usize_typed hbl
            restATyped := usize_typed hra
            restBTyped := usize_typed hrb
            aRef := hva
            bRef := hvb
            aLen := slice_len_contract hva
            bLen := slice_len_contract hvb
            startAGuard := usize_gt_false hsa hal hStartA
            restACalc := usize_sub hal hsa hStartA
            lenAGuard := usize_gt_false hn hra hLenA
            startBGuard := usize_gt_false hsb hbl hStartB
            restBCalc := usize_sub hbl hsb hStartB
            lenBGuard := usize_gt_true hn hrb (Nat.lt_of_not_ge hLenB)
          }
          have hRun := Reject3.entry_run_of_facts cm (entryMemoryWithCaller cm) d facts
          have hReturn : evalStepV2 program (Reject3.entryState cm (entryMemoryWithCaller cm) d 69) =
              .done (.returned ⟨.bool false, cm⟩) := step_return hValid.1 rfl
          exact runsToV2_runsV2 hRun (runsV2_done hReturn rfl)
        case pos =>
          exact False.elim (hBad ⟨⟨hStartA, hLenA⟩, ⟨hStartB, hLenB⟩⟩)

/-- Any out-of-bounds requested range follows the actual captured rejection
path to a finite false return, preserving caller memory. -/
theorem bad_ranges_false (cm : CallerMemory) (av sav bv sbv nv : Val)
    (a b : Spec.Bytes) (sa sb n : Nat)
    (hValid : ValidEntryArgsV2 body ⟨[av, sav, bv, sbv, nv], cm⟩)
    (hABytes : Spec.sliceBytes cm av a) (hBBytes : Spec.sliceBytes cm bv b)
    (hSA : Spec.scalarNat sav sa) (hSB : Spec.scalarNat sbv sb)
    (hN : Spec.scalarNat nv n)
    (hBad : ¬ (rangeFits a sa n ∧ rangeFits b sb n)) :
    RunsV2 program (fun out => out = .returned ⟨.bool false, cm⟩)
      (stateAt cm (entryMemoryWithCaller cm) 0 0
        (initLocalsLoop body [av, sav, bv, sbv, nv] 0 body.locals)) := by
  have hArgs := hValid.2.1
  change (checkValV2 av Spec.bytesTy &&
    (checkValV2 sav (.int .isize false) &&
     (checkValV2 bv Spec.bytesTy &&
      (checkValV2 sbv (.int .isize false) &&
       (checkValV2 nv (.int .isize false) && true))))) = true at hArgs
  have hca := and_left hArgs
  have hcs := and_left (and_right hArgs)
  have hcb := and_left (and_right (and_right hArgs))
  have hct := and_left (and_right (and_right (and_right hArgs)))
  have hcn := and_left (and_right (and_right (and_right (and_right hArgs))))
  have hsaBound := scalar_nat_bound hcs hSA
  have hsbBound := scalar_nat_bound hct hSB
  have hnBound := scalar_nat_bound hcn hN
  have hsa := scalar_canonical hcs hSA
  have hsb := scalar_canonical hct hSB
  have hn := scalar_canonical hcn hN
  obtain ⟨ap, al, ha, _⟩ := checkValV2_slice_u8_inv hca
  obtain ⟨bp, bl, hb, _⟩ := checkValV2_slice_u8_inv hcb
  cases ha
  cases hb
  cases hsa
  cases hsb
  cases hn
  have hLA : a.length = al.toNat := hABytes.1
  have hLB : b.length = bl.toNat := hBBytes.1
  apply canonical_bad_range cm ap bp al bl sa sb n hValid hsaBound hsbBound hnBound
  intro hFits
  apply hBad
  change (sa ≤ a.length ∧ n ≤ a.length - sa) ∧
    (sb ≤ b.length ∧ n ≤ b.length - sb)
  rw [hLA, hLB]
  exact hFits

end GrantByteEquality.EqualRange
end
