use super::{owned, u16_at, u64_at, KEY_OFFSET, WALLET_MAGIC};
use crate::authority::Authority;
use crate::errors::{BAD_NONCE, BAD_STATE, BUSY, EXPIRED};
use crate::wire::MAX_ORIGIN;
use pinocchio::{
    account_info::{AccountInfo, Ref},
    program_error::ProgramError,
    pubkey::Pubkey,
    ProgramResult,
};

pub fn wallet<'a>(account: &'a AccountInfo, id: &Pubkey) -> Result<Ref<'a, [u8]>, ProgramError> {
    // Validate ownership before borrowing. The algorithm and its exact size are
    // checked together below, before any algorithm-specific key slice is read.
    owned(account, id, account.data_len(), true)?;
    let data = account.try_borrow_data()?;
    validate_wallet(&data)?;
    Ok(data)
}

pub fn validate_wallet(data: &[u8]) -> ProgramResult {
    if data.len() < KEY_OFFSET || &data[..8] != WALLET_MAGIC {
        return Err(BAD_STATE);
    }
    let authority = Authority::from_byte(data[12])?;
    // Winternitz rotates an additional signer, never the immutable root.
    if authority.algorithm() == 3 {
        return Err(BAD_STATE);
    }
    authority.validate_storage(data)?;
    if data[8] != 0 {
        return Err(BUSY);
    }
    // Retired embedded authority bytes remain reserved to preserve canonical offsets.
    if data[10] != 0
        || data[288..368].iter().any(|byte| *byte != 0)
        || data[11] != 1
        || data[13] > 1
        || u16_at(data, 88) as usize > MAX_ORIGIN
    {
        return Err(BAD_STATE);
    }
    Ok(())
}

pub fn check_nonce(d: &[u8], nonce: u64, expiry: i64, now: i64) -> ProgramResult {
    if nonce != u64_at(d, 16) || nonce == u64::MAX {
        return Err(BAD_NONCE);
    }
    if expiry < now {
        return Err(EXPIRED);
    }
    Ok(())
}

pub fn consume(d: &mut [u8], nonce: u64) {
    d[16..24].copy_from_slice(&(nonce + 1).to_le_bytes());
}

/// Root-only replay lane. Previously reserved and zero in every initialized wallet.
/// All root operations advance it; delegate operations must never change it.
pub const OWNER_SEQUENCE_OFFSET: usize = 368;

pub fn check_root_nonce(d: &[u8], nonce: u64, expiry: i64, now: i64, kind: u8) -> ProgramResult {
    match super::root_nonce::root_nonce_status(
        u64_at(d, 16),
        u64_at(d, OWNER_SEQUENCE_OFFSET),
        nonce,
        expiry,
        now,
        kind,
    ) {
        0 => Ok(()),
        1 => Err(BAD_NONCE),
        _ => Err(EXPIRED),
    }
}
