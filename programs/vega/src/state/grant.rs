//! Independent grant state and immutable signer binding.
use super::{i64_at, owned, u16_at, u64_at};
use crate::{errors::*, permissions::policy::Policy};
use pinocchio::{
    account_info::{AccountInfo, Ref},
    program_error::ProgramError,
    pubkey::{self, Pubkey},
    ProgramResult,
};
pub const POLICY_SEED: &[u8] = b"vegakey-grant-v1";
pub const POLICY_LEN: usize = 1536;
pub const POLICY_MAGIC: &[u8; 8] = b"VGGRT001";
pub fn policy_key(
    id: &Pubkey,
    wallet: &Pubkey,
    signer: &Pubkey,
) -> Result<(Pubkey, u8), ProgramError> {
    pubkey::try_find_program_address(&[POLICY_SEED, wallet, signer], id)
        .ok_or(ProgramError::InvalidSeeds)
}
pub fn policy<'a>(
    account: &'a AccountInfo,
    id: &Pubkey,
    wallet: &Pubkey,
    signer: &Pubkey,
    record: &[u8],
    writable: bool,
) -> Result<Ref<'a, [u8]>, ProgramError> {
    owned(account, id, POLICY_LEN, writable)?;
    let (key, bump) = policy_key(id, wallet, signer)?;
    let d = account.try_borrow_data()?;
    if account.key() != &key
        || record[320..352] != key
        || &d[..8] != POLICY_MAGIC
        || d[8] != 1
        || !matches!(d[9], 1 | 2)
        || d[10] != bump
        || d[11] != record[12]
        || d[15] != 0
        || d[16..48] != *wallet
        || d[56..88] != *signer
        || d[240..256].iter().any(|x| *x != 0)
    {
        return Err(BAD_STATE);
    }
    let len = u16_at(&d, 12) as usize;
    if len > 1280 || d[256 + len..].iter().any(|x| *x != 0) {
        return Err(BAD_STATE);
    }
    let p = Policy::parse(&d[256..256 + len])?;
    if d[14] != p.flags()
        || i64_at(&d, 88) != p.valid_from
        || i64_at(&d, 96) != p.valid_until
        || d[200..232] != policy_hash(p.bytes)
    {
        return Err(BAD_STATE);
    }
    validate_counter(u64_at(&d, 112), p.max_transactions)?;
    validate_counter(u64_at(&d, 120), 0)?;
    validate_counter(
        u64_at(&d, 128),
        if p.mode == 0 && p.native_kind == 2 {
            p.native_limit
        } else {
            0
        },
    )?;
    for i in 0..8 {
        let limit = if i < p.rules.len() / 42 && p.rules[i * 42 + 33] == 2 {
            u64_at(p.rules, i * 42 + 34)
        } else {
            0
        };
        validate_counter(u64_at(&d, 136 + i * 8), limit)?;
    }
    Ok(d)
}
fn validate_counter(value: u64, limit: u64) -> ProgramResult {
    if !super::counter_is_valid(value, limit) {
        Err(BAD_STATE)
    } else {
        Ok(())
    }
}
pub fn policy_hash(bytes: &[u8]) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[b"vegakey-grant-policy-v1", bytes]).to_bytes()
}
pub fn put(d: &mut [u8], o: usize, v: u64) {
    d[o..o + 8].copy_from_slice(&v.to_le_bytes());
}
