//! Native generation of the exact serialized keys consumed by runtime/crypto.ts.
//! The C caller owns output and must clear it after copying it into protected storage.

use fips204::traits::{KeyGen, SerDes};
use fn_dsa_kgen::{KeyPairGenerator, KeyPairGenerator512};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use sha3::{Digest, Keccak256};
use zeroize::{Zeroize, Zeroizing};

const OK: u32 = 0;
const INVALID_ARGUMENT: u32 = 1;
const RANDOM_FAILED: u32 = 2;
const INTERNAL_ERROR: u32 = 3;

#[repr(C)]
pub struct VegaNativeKeypair {
    pub public_key_len: u32,
    pub secret_key_len: u32,
    pub parameter_len: u32,
    pub public_key: [u8; 1312],
    pub secret_key: [u8; 2560],
    pub parameter: [u8; 18],
}

/// # Safety
/// `out` must be null or exclusively owned, aligned, and writable for the whole struct.
#[no_mangle]
pub unsafe extern "C" fn vega_native_keypair_clear(out: *mut VegaNativeKeypair) {
    if !out.is_null() {
        // Wipe padding too. zeroize uses volatile writes and a compiler fence.
        // Flat integer/array fields have no Drop or references and admit zero.
        // Raw-pointer wiping also handles C callers' uninitialized padding.
        unsafe { zeroize::zeroize_flat_type(out) };
    }
}

/// # Safety
/// `out` must be null or exclusively owned, aligned, and writable for the whole struct.
#[no_mangle]
pub unsafe extern "C" fn vega_native_generate(algorithm: u32, out: *mut VegaNativeKeypair) -> u32 {
    unsafe { generate_with_rng(algorithm, out, &mut getrandom::fill) }
}

unsafe fn generate_with_rng<E>(
    algorithm: u32,
    out: *mut VegaNativeKeypair,
    random: &mut impl FnMut(&mut [u8]) -> Result<(), E>,
) -> u32 {
    if out.is_null() {
        return INVALID_ARGUMENT;
    }
    unsafe { vega_native_keypair_clear(out) };
    // All fields have valid all-zero representations. Debug/test panics are contained;
    // release uses panic=abort. Neither profile can unwind across this boundary.
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        generate(algorithm, unsafe { &mut *out }, random)
    }));
    let status = match result {
        Ok(Ok(())) => OK,
        Ok(Err(status)) => status,
        Err(_) => INTERNAL_ERROR,
    };
    if status != OK {
        unsafe { vega_native_keypair_clear(out) };
    }
    status
}

fn generate<E>(
    algorithm: u32,
    out: &mut VegaNativeKeypair,
    random: &mut impl FnMut(&mut [u8]) -> Result<(), E>,
) -> Result<(), u32> {
    match algorithm {
        1 => {
            // Rejection sampling of a uniform OS scalar; never reduce modulo the order.
            let mut scalar = Zeroizing::new([0u8; 32]);
            let mut key = None;
            for _ in 0..128 {
                random(scalar.as_mut()).map_err(|_| RANDOM_FAILED)?;
                if let Ok(candidate) = p256::SecretKey::from_slice(scalar.as_ref()) {
                    key = Some(candidate);
                    break;
                }
            }
            let key = key.ok_or(RANDOM_FAILED)?;
            let public = key.public_key().to_encoded_point(true);
            out.public_key[..33].copy_from_slice(public.as_bytes());
            out.secret_key[..32].copy_from_slice(scalar.as_ref());
            out.public_key_len = 33;
            out.secret_key_len = 32;
        }
        2 => {
            let mut seed = Zeroizing::new([0u8; 32]);
            random(seed.as_mut()).map_err(|_| RANDOM_FAILED)?;
            let (public, secret) = fips204::ml_dsa_44::KG::keygen_from_seed(&seed);
            out.public_key.copy_from_slice(&public.into_bytes());
            // Noble consumes FIPS 204's expanded 2560-byte encoding, not its seed.
            let encoded = Zeroizing::new(secret.into_bytes());
            out.secret_key.copy_from_slice(encoded.as_ref());
            out.public_key_len = 1312;
            out.secret_key_len = 2560;
        }
        3 => {
            let mut seed = Seed::default();
            random(&mut seed.bytes).map_err(|_| RANDOM_FAILED)?;
            let mut generator = KeyPairGenerator512::default();
            let mut encoded = Zeroizing::new([0u8; 1345]);
            let mut public = [0u8; 897];
            generator.keygen(9, &mut seed, encoded.as_mut(), &mut public);
            // fn-dsa 0.4 packs coefficients least-significant-bit first and
            // stores public h in NTT form; it also appends H(public key) to sk.
            // Round-3 Falcon/noble uses coefficient-form h, MSB-first packing,
            // and only f,g,F in sk. Use upstream's inverse NTT for conversion.
            let mut h = [0u16; 512];
            fn_dsa_comm::codec::modq_decode(&public[1..], &mut h).ok_or(INTERNAL_ERROR)?;
            fn_dsa_comm::mq::mqpoly_ext_to_int(9, &mut h);
            fn_dsa_comm::mq::mqpoly_NTT_to_int(9, &mut h);
            fn_dsa_comm::mq::mqpoly_int_to_ext(9, &mut h);
            fn_dsa_comm::codec::modq_encode(&h, &mut public[1..]);
            out.public_key[0] = 9;
            falcon_msb(&public[1..], &mut out.public_key[1..897], 14);
            out.secret_key[0] = 0x59;
            falcon_msb(&encoded[1..385], &mut out.secret_key[1..385], 6);
            falcon_msb(&encoded[385..769], &mut out.secret_key[385..769], 6);
            out.secret_key[769..1281].copy_from_slice(&encoded[769..1281]);
            out.public_key_len = 897;
            out.secret_key_len = 1281;
        }
        4 => {
            random(&mut out.secret_key[..828]).map_err(|_| RANDOM_FAILED)?;
            random(&mut out.parameter).map_err(|_| RANDOM_FAILED)?;
            winternitz_public(
                &out.secret_key[..828],
                &out.parameter,
                &mut out.public_key[..41],
            );
            out.public_key_len = 41;
            out.secret_key_len = 828;
            out.parameter_len = 18;
        }
        _ => return Err(INVALID_ARGUMENT),
    }
    Ok(())
}

// Transcode fixed-width coefficients without changing their values. This is
// serialization only; lattice sampling/NTRU solving belongs to fn-dsa-kgen.
fn falcon_msb(source: &[u8], destination: &mut [u8], bits: u32) {
    let (mut read, mut read_bits, mut input) = (0u32, 0u32, 0usize);
    let (mut write, mut write_bits, mut output) = (0u32, 0u32, 0usize);
    for _ in 0..source.len() * 8 / bits as usize {
        while read_bits < bits {
            read |= u32::from(source[input]) << read_bits;
            input += 1;
            read_bits += 8;
        }
        let value = read & ((1 << bits) - 1);
        read >>= bits;
        read_bits -= bits;
        write = (write << bits) | value;
        write_bits += bits;
        while write_bits >= 8 {
            write_bits -= 8;
            destination[output] = (write >> write_bits) as u8;
            output += 1;
        }
    }
    read.zeroize();
    write.zeroize();
}

// The upstream Falcon generator asks RngCore for one 32-byte seed, once.
// Prefetching that entropy lets OS errors return a status before calling its
// infallible RngCore API. This adapter never expands or reuses entropy.
#[derive(Default)]
struct Seed {
    bytes: [u8; 32],
    consumed: bool,
}
impl Drop for Seed {
    fn drop(&mut self) {
        self.bytes.zeroize();
    }
}
impl fn_dsa_kgen::CryptoRng for Seed {}
impl fn_dsa_kgen::RngCore for Seed {
    fn next_u32(&mut self) -> u32 {
        panic!("unexpected entropy request")
    }
    fn next_u64(&mut self) -> u64 {
        panic!("unexpected entropy request")
    }
    fn fill_bytes(&mut self, dest: &mut [u8]) {
        assert!(
            !self.consumed && dest.len() == 32,
            "unexpected entropy request"
        );
        dest.copy_from_slice(&self.bytes);
        self.bytes.zeroize();
        self.consumed = true;
    }
    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), fn_dsa_kgen::RngError> {
        self.fill_bytes(dest);
        Ok(())
    }
}

// Exact Construction 1 key derivation in solana-winternitz/dist/src/core.js:
// 36 chains, 23-byte elements, 15 Keccak256 steps; P is an independent
// 18-byte public parameter. Salt is sampled at signing time, never in keygen.
fn winternitz_public(secret: &[u8], parameter: &[u8; 18], public: &mut [u8]) {
    let mut leaf = Keccak256::new();
    leaf.update(parameter);
    leaf.update([1, 0, 0, 0, 0, 0]); // ROLE_TREE, level 0, u32be(leaf 0)
    for chain in 0..36u8 {
        let mut element = Zeroizing::new([0u8; 23]);
        let offset = usize::from(chain) * 23;
        element.copy_from_slice(&secret[offset..offset + 23]);
        for step in 1..=15u8 {
            let mut hash = Keccak256::new();
            hash.update(parameter);
            hash.update([0, 0, 0, 0, 0, chain, step]); // ROLE_CHAIN, u32be(0), i, k+1
            hash.update(element.as_ref());
            let mut digest = hash.finalize();
            element.copy_from_slice(&digest[..23]);
            digest[..].zeroize();
        }
        leaf.update(element.as_ref());
    }
    public[..23].copy_from_slice(&leaf.finalize()[..23]);
    public[23..41].copy_from_slice(parameter);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty() -> VegaNativeKeypair {
        unsafe { std::mem::zeroed() }
    }

    #[test]
    fn falcon_coefficient_bit_order() {
        let mut output = [0u8; 3];
        falcon_msb(&[0x81, 0x30, 0x10], &mut output, 6);
        assert_eq!(output, [0x04, 0x20, 0xc4]); // coefficients 1,2,3,4
    }

    #[test]
    fn ffi_rejects_and_clears() {
        assert_eq!(
            unsafe { vega_native_generate(1, std::ptr::null_mut()) },
            INVALID_ARGUMENT
        );
        let mut output = empty();
        output.secret_key.fill(0xa5);
        assert_eq!(
            unsafe { vega_native_generate(99, &mut output) },
            INVALID_ARGUMENT
        );
        assert!(output.secret_key.iter().all(|&b| b == 0));
        assert_eq!(output.secret_key_len, 0);
        unsafe { vega_native_keypair_clear(std::ptr::null_mut()) };
    }

    #[test]
    fn entropy_failure_is_propagated_for_every_algorithm() {
        for algorithm in 1..=4 {
            let mut output = empty();
            output.secret_key.fill(0xa5);
            assert_eq!(
                unsafe {
                    generate_with_rng(algorithm, &mut output, &mut |bytes| {
                        bytes.fill(0x55); // partial OS fill must never escape on error
                        Err(())
                    })
                },
                RANDOM_FAILED
            );
            assert_eq!(output.secret_key_len, 0);
            assert!(output.secret_key.iter().all(|&b| b == 0));
        }
        // Failure fetching P must also wipe already-filled Winternitz secrets.
        let mut output = empty();
        let mut calls = 0;
        assert_eq!(
            unsafe {
                generate_with_rng(4, &mut output, &mut |bytes| {
                    calls += 1;
                    bytes.fill(0x55);
                    if calls == 1 {
                        Ok(())
                    } else {
                        Err(())
                    }
                })
            },
            RANDOM_FAILED
        );
        assert_eq!(output.secret_key_len, 0);
        assert!(output.secret_key.iter().all(|&b| b == 0));
        assert!(output.parameter.iter().all(|&b| b == 0));
    }

    #[test]
    fn debug_panics_are_contained_and_cleared() {
        let mut output = empty();
        let status = unsafe {
            generate_with_rng(1, &mut output, &mut |bytes| -> Result<(), ()> {
                bytes.fill(0xa5);
                panic!("test injected panic")
            })
        };
        assert_eq!(status, INTERNAL_ERROR);
        assert_eq!(output.secret_key_len, 0);
        assert!(output.secret_key.iter().all(|&b| b == 0));
    }

    #[test]
    fn generation_sizes_randomness_and_clear() {
        for (algorithm, public, secret, parameter) in [
            (1, 33, 32, 0),
            (2, 1312, 2560, 0),
            (3, 897, 1281, 0),
            (4, 41, 828, 18),
        ] {
            let mut one = empty();
            let mut two = empty();
            assert_eq!(unsafe { vega_native_generate(algorithm, &mut one) }, OK);
            assert_eq!(unsafe { vega_native_generate(algorithm, &mut two) }, OK);
            assert_eq!(
                (one.public_key_len, one.secret_key_len, one.parameter_len),
                (public, secret, parameter)
            );
            assert_ne!(one.public_key, two.public_key);
            unsafe {
                vega_native_keypair_clear(&mut one);
                vega_native_keypair_clear(&mut two);
            }
            let bytes = unsafe {
                std::slice::from_raw_parts(
                    (&one as *const VegaNativeKeypair).cast::<u8>(),
                    std::mem::size_of::<VegaNativeKeypair>(),
                )
            };
            assert!(bytes.iter().all(|&b| b == 0));
        }
    }
}
