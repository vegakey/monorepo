module
prelude
public import Spec
public import Encoding
public import Init.Data.BitVec.Lemmas
public import Init.Data.BitVec.Bootstrap
public import Init.Data.UInt.Lemmas
public import Init.Data.List.Lemmas

@[expose] public section
namespace AuthBinding.Codec
open Trusted.MirSemantics
open AuthBinding.Encoding

-- Link the independent codec theorem to the exact spec's byte layout.
-- This is not the outstanding production MIR-to-spec refinement.
theorem trusted_bytes_eq (n x : Nat) : leBytesOfNat n x = encodeLE n x := by
  induction n generalizing x with
  | zero => rfl
  | succ n ih =>
    simp only [leBytesOfNat, encodeLE, ih]
    have hb : UInt8.ofNat (Nat.mod x 256) = UInt8.ofNat x := UInt8.ofNat_mod_size
    have ht : encodeLE n (Nat.div x 256) = encodeLE n (x / 256) := rfl
    rw [hb]
    exact congrArg (List.cons (UInt8.ofNat x)) ht

theorem header_spec_eq_model (h : Header) :
    Spec.headerBytes h.program.val h.wallet.val h.deployment.val
      h.nonce.toNat h.expiry.toNat h.kind.toNat h.actionLen.toNat = headerBytes h := by
  simp only [Spec.headerBytes, headerBytes, trusted_bytes_eq, UInt8.ofNat_toNat,
    List.append_assoc, List.cons_append, List.nil_append]

theorem byteVal_injective {a b : UInt8} (heq : Spec.byteVal a = Spec.byteVal b) : a = b := by
  have hnat := congrArg (fun v : Val => match v with
    | .scalar s => s.bits.toNat
    | _ => 0) heq
  have ha : a.toNat < 2 ^ 128 := Nat.lt_trans a.toNat_lt (by decide)
  have hb : b.toNat < 2 ^ 128 := Nat.lt_trans b.toNat_lt (by decide)
  simp only [Spec.byteVal, BitVec.toNat_ofNat, Nat.mod_eq_of_lt ha, Nat.mod_eq_of_lt hb] at hnat
  exact UInt8.toNat_inj.mp hnat

theorem mapped_bytes_injective {a b : List UInt8}
    (heq : a.map Spec.byteVal = b.map Spec.byteVal) : a = b := by
  exact (List.map_inj_right (fun _ _ h => byteVal_injective h)).mp heq

-- Equal logical header byte views determine every full key and scalar field.
-- No digest equality or physical struct serialization is assumed.
theorem specified_header_injective (a b : Header)
    (heq : (Spec.headerBytes a.program.val a.wallet.val a.deployment.val
      a.nonce.toNat a.expiry.toNat a.kind.toNat a.actionLen.toNat).map Spec.byteVal =
      (Spec.headerBytes b.program.val b.wallet.val b.deployment.val
      b.nonce.toNat b.expiry.toNat b.kind.toNat b.actionLen.toNat).map Spec.byteVal) :
    a = b := by
  apply headerBytes_injective
  have hbytes := mapped_bytes_injective heq
  simpa only [header_spec_eq_model] using hbytes
-- The fixed domain separators come from the protocol, before the fixed header.
-- Their first differing byte is within both labels, so differing domain classes
-- cannot become ambiguous by selecting a different key, header or action.
def domainBytes (revocation : Bool) : List UInt8 :=
  if revocation then
    [118,101,103,97,107,101,121,45,112,97,115,115,107,101,121,45,119,97,108,108,101,116,45,114,101,118,111,99,97,116,105,111,110,45,118,49]
  else
    [118,101,103,97,107,101,121,45,112,97,115,115,107,101,121,45,119,97,108,108,101,116,45,118,49]

def transcript (revocation : Bool) (h : Header) (action : List UInt8) : List UInt8 :=
  domainBytes revocation ++ (headerBytes h ++ action)

theorem transcript_domain_injective (ra rb : Bool) (a b : Header)
    (aa ab : List UInt8) (heq : transcript ra a aa = transcript rb b ab) : ra = rb := by
  cases ra <;> cases rb
  · rfl
  · have hb := congrArg (fun xs : List UInt8 => xs[23]?) heq
    change some (118 : UInt8) = some (114 : UInt8) at hb
    exact False.elim ((by decide : (some (118 : UInt8)) ≠ some 114) hb)
  · have hb := congrArg (fun xs : List UInt8 => xs[23]?) heq
    change some (114 : UInt8) = some (118 : UInt8) at hb
    exact False.elim ((by decide : (some (114 : UInt8)) ≠ some 118) hb)
  · rfl

theorem transcript_injective (ra rb : Bool) (a b : Header)
    (aa ab : List UInt8) (heq : transcript ra a aa = transcript rb b ab) :
    ra = rb ∧ a = b ∧ aa = ab := by
  have hr := transcript_domain_injective ra rb a b aa ab heq
  subst rb
  unfold transcript at heq
  obtain ⟨_,htail⟩ := List.append_inj heq rfl
  obtain ⟨hheader,haction⟩ := List.append_inj htail (by simp)
  exact ⟨rfl,headerBytes_injective a b hheader,haction⟩
end AuthBinding.Codec
end
