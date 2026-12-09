//! Byte-oriented state avoids Rust struct layout and unaligned access.
mod account;
mod grant;
mod grant_budget;
mod grant_control;
mod policy_checks;
mod root_nonce;
mod signer;
mod subaccount;
mod transfer_grant_checks;
mod vault;
mod wallet;

pub use account::*;
pub use grant::*;
pub use grant_budget::*;
pub use grant_control::*;
pub use policy_checks::*;
pub use root_nonce::is_revocation;
pub use signer::*;
pub use subaccount::*;
pub use transfer_grant_checks::*;
pub use vault::*;
pub use wallet::*;

pub const WALLET_LEN: usize = 20928;
pub const FALCON_WALLET_LEN: usize = 1440;
pub const FALCON_HASH_OFFSET: usize = 1408;
pub const KEY_OFFSET: usize = 384;
pub const ES256_KEY_LEN: usize = 33;
pub const WINTERNITZ_SIGNER_LEN: usize = 466;
pub const WINTERNITZ_CURRENT_OFFSET: usize = 425;
/// Runtime signing addresses are scoped delegates, never signature algorithms.
pub const NATIVE_AUTHORITY_MARKER: u8 = 4;
pub const NATIVE_SIGNER_LEN: usize = KEY_OFFSET + 32;
pub const WALLET_MAGIC: &[u8; 8] = b"VGWAL001";
pub const VAULT_SEED: &[u8] = b"vegakey-vault-v1";

/// Each immutable algorithm has one canonical storage size.
pub fn wallet_len(algorithm: u8) -> Option<usize> {
    crate::authority::Authority::from_byte(algorithm)
        .ok()
        .map(crate::authority::Authority::wallet_len)
}

pub fn u16_at(d: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([d[o], d[o + 1]])
}

pub fn u64_at(d: &[u8], o: usize) -> u64 {
    let mut b = [0; 8];
    b.copy_from_slice(&d[o..o + 8]);
    u64::from_le_bytes(b)
}

pub fn i64_at(d: &[u8], o: usize) -> i64 {
    u64_at(d, o) as i64
}
