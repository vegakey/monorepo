module
prelude
public import Init.Data.Nat.Div.Lemmas
public import Init.Data.UInt.Lemmas
public import Init.Data.BitVec.Lemmas
public import Init.Data.List.Lemmas

@[expose] public section

/-!
Independent mathematical model of the authorization header codec.
This file proves properties of this model only; it does not import captured
programs, identify this model with Rust execution, or claim hash injectivity.
-/

namespace AuthBinding.Encoding

/-- Fixed-width little-endian bytes; high bits beyond the width are discarded. -/
def encodeLE : Nat → Nat → List UInt8
  | 0, _ => []
  | n + 1, x => UInt8.ofNat x :: encodeLE n (x / 256)

/-- Reconstruct the unsigned natural represented by little-endian bytes. -/
def decodeLE : List UInt8 → Nat
  | [] => 0
  | b :: bs => b.toNat + 256 * decodeLE bs

@[simp] theorem encodeLE_length (n x : Nat) : (encodeLE n x).length = n := by
  induction n generalizing x with
  | zero => rfl
  | succ n ih => simp [encodeLE, ih]

theorem capacity_eq (n : Nat) : 256 ^ n = 2 ^ (8 * n) := by
  exact (Nat.pow_mul 2 8 n).symm

/-- Every bounded input is reconstructed exactly, for arbitrary byte width. -/
theorem decodeLE_encodeLE (n x : Nat) (bound : x < 2 ^ (8 * n)) :
    decodeLE (encodeLE n x) = x := by
  have bound' : x < 256 ^ n := by rwa [capacity_eq]
  clear bound
  induction n generalizing x with
  | zero =>
    have h : x = 0 := Nat.le_zero.mp (Nat.le_of_lt_succ bound')
    exact h.symm
  | succ n ih =>
    have quotient : x / 256 < 256 ^ n := by
      apply (Nat.div_lt_iff_lt_mul (by decide : 0 < 256)).mpr
      simpa [Nat.pow_succ] using bound'
    simp only [encodeLE, decodeLE, UInt8.toNat_ofNat']
    rw [ih (x / 256) quotient]
    exact Nat.mod_add_div x 256

/-- Equal fixed-width encodings imply equal bounded natural inputs. -/
theorem encodeLE_injective (n a b : Nat)
    (ha : a < 2 ^ (8 * n)) (hb : b < 2 ^ (8 * n))
    (h : encodeLE n a = encodeLE n b) : a = b := by
  have := congrArg decodeLE h
  simpa only [decodeLE_encodeLE n a ha, decodeLE_encodeLE n b hb] using this

/-- A full public key, represented by all 32 bytes. -/
abbrev Key := { bytes : List UInt8 // bytes.length = 32 }

/-- Expiry is its 64-bit wire pattern; signed interpretation is outside this codec. -/
structure Header where
  program : Key
  wallet : Key
  deployment : Key
  nonce : BitVec 64
  expiry : BitVec 64
  kind : UInt8
  actionLen : BitVec 16

/-- The 115-byte fixed header, excluding the domain and trailing action bytes. -/
def headerBytes (h : Header) : List UInt8 :=
  h.program.val ++ (h.wallet.val ++ (h.deployment.val ++
    (encodeLE 8 h.nonce.toNat ++ (encodeLE 8 h.expiry.toNat ++
      (h.kind :: encodeLE 2 h.actionLen.toNat)))))

@[simp] theorem headerBytes_length (h : Header) : (headerBytes h).length = 115 := by
  simp [headerBytes, h.program.property, h.wallet.property, h.deployment.property]

theorem encodeLE_bitVec_injective (n : Nat) (a b : BitVec (8 * n))
    (h : encodeLE n a.toNat = encodeLE n b.toNat) : a = b := by
  apply BitVec.toNat_inj.mp
  exact encodeLE_injective n a.toNat b.toNat a.isLt b.isLt h

/-- Every field of the independent model is determined by its header bytes. -/
theorem headerBytes_injective (a b : Header) (h : headerBytes a = headerBytes b) :
    a = b := by
  unfold headerBytes at h
  obtain ⟨hp, h⟩ := List.append_inj h (a.program.property.trans b.program.property.symm)
  obtain ⟨hw, h⟩ := List.append_inj h (a.wallet.property.trans b.wallet.property.symm)
  obtain ⟨hd, h⟩ := List.append_inj h
    (a.deployment.property.trans b.deployment.property.symm)
  obtain ⟨hn, h⟩ := List.append_inj h (by simp)
  obtain ⟨he, h⟩ := List.append_inj h (by simp)
  obtain ⟨hk, hl⟩ := List.cons.inj h
  have hp : a.program = b.program := Subtype.ext hp
  have hw : a.wallet = b.wallet := Subtype.ext hw
  have hd : a.deployment = b.deployment := Subtype.ext hd
  have hn : a.nonce = b.nonce := encodeLE_bitVec_injective 8 _ _ hn
  have he : a.expiry = b.expiry := encodeLE_bitVec_injective 8 _ _ he
  have hl : a.actionLen = b.actionLen := encodeLE_bitVec_injective 2 _ _ hl
  cases a
  cases b
  simp_all

end AuthBinding.Encoding
