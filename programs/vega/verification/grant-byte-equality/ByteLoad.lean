module
prelude
public import Anneal.MirWp.V2Memory

@[expose] public section

namespace GrantByteEqualityByteLoad

open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

/- A shared semantic building block. This proves a real Profile-v2 byte load;
it does not prove the captured caller's indexing or loop invariant. -/

def byteVal (byte : UInt8) : Val :=
  .scalar ⟨.i8, false, BitVec.ofNat 128 byte.toNat⟩

theorem singleton_le_value (byte : UInt8) : natOfLeBytes [byte] = byte.toNat := by
  change byte.toNat + 256 * 0 = byte.toNat
  rw [Nat.mul_zero, Nat.add_zero]

theorem decode_initialized_byte (byte : UInt8) (provenance : Option AllocId) :
    decodeValV2 .little (.int .i8 false) [.init byte provenance] =
      .ok (some (byteVal byte)) := by
  have hTruncate :
      truncateBits .i8 (BitVec.ofNat 128 byte.toNat) = BitVec.ofNat 128 byte.toNat :=
    truncateBits_ofNat_of_lt .i8 byte.toBitVec.isLt
  change (match evalConstLit (.int .i8 false)
      (.scalar (BitVec.ofNat 128 (natOfLeBytes [byte]))) with
    | .ok value => Except.ok (some value)
    | .error fault => Except.error fault) = Except.ok (some (byteVal byte))
  rw [singleton_le_value]
  unfold evalConstLit
  dsimp only
  rw [hTruncate]
  change (match
      (if (!(BitVec.ofNat 128 byte.toNat == BitVec.ofNat 128 byte.toNat)) = true then
        Except.error FaultKind.unsupported
      else Except.ok (byteVal byte)) with
    | .ok value => Except.ok (some value)
    | .error fault => Except.error fault) = Except.ok (some (byteVal byte))
  rw [beq_self_eq_true]
  rfl

theorem load_initialized_byte {memory : MemoryState} {place : MemPlace}
    {byte : UInt8} {provenance : Option AllocId}
    (hRead : readBytes memory place 1 0 = .ok [.init byte provenance]) :
    loadIndirectV2 memory (.int .i8 false) place = .ok (some (byteVal byte)) := by
  change (match readBytes memory place 1 0 with
    | .error fault => Except.error fault
    | .ok bytes => decodeValV2 .little (.int .i8 false) bytes) =
      .ok (some (byteVal byte))
  rw [hRead]
  exact decode_initialized_byte byte provenance

end GrantByteEqualityByteLoad
end
