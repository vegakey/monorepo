module
prelude
public import CallerBytes
public import Spec

@[expose] public section
namespace AuthBinding.SharedInput
open Trusted.MirAst Trusted.MirSemantics

export CallerBytes (guard_of_ok drop_length take_length take_index drop_index take_one_of_index rawByte initialized_index aligned_byte region_of_initialized BytesAt bytesAt_of_initialized slice_bytes refValid_of_refsValid chunks_initialized array32_initialized array32_bytes read_span slice_bytes_with_span)

namespace BytesAt
export CallerBytes.BytesAt (mk region atByte)
end BytesAt

theorem region_eq (cm : CallerMemory) (p : PtrVal) (n : Nat) (bytes : List UInt8) :
    CallerBytes.region cm p n bytes = Spec.region cm p n bytes := rfl

theorem byteVal_eq (b : UInt8) : CallerBytes.byteVal b = Spec.byteVal b := rfl

end AuthBinding.SharedInput
end
