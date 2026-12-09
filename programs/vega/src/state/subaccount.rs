//! Root-managed custody compartments. Their records never carry signing keys.
use super::{owned, SYSTEM};
use crate::errors::{BAD_POLICY, BAD_STATE};
use pinocchio::{
    account_info::{AccountInfo, Ref},
    program_error::ProgramError,
    pubkey::{self, Pubkey},
    ProgramResult,
};

pub const SUBACCOUNT_LEN: usize = 128;
pub const SUBACCOUNT_MAGIC: &[u8; 8] = b"VGSUB001";
pub const SUBACCOUNT_VAULT_SEED: &[u8] = b"vegakey-subvault-v1";

pub fn subaccount_vault_key(
    id: &Pubkey,
    record: &Pubkey,
    bump: u8,
) -> Result<Pubkey, ProgramError> {
    pubkey::create_program_address(&[SUBACCOUNT_VAULT_SEED, record, &[bump]], id)
}

pub fn subaccount_record<'a>(
    account: &'a AccountInfo,
    id: &Pubkey,
    parent: &Pubkey,
    writable: bool,
) -> Result<Ref<'a, [u8]>, ProgramError> {
    owned(account, id, SUBACCOUNT_LEN, writable)?;
    let data = account.try_borrow_data()?;
    if &data[..8] != SUBACCOUNT_MAGIC
        || data[9] > 1
        || data[10..16].iter().any(|b| *b != 0)
        || data[16..48] != *parent
        || data[56..].iter().any(|b| *b != 0)
        || account.key() == parent
    {
        return Err(BAD_STATE);
    }
    // A valid bump is part of the immutable storage contract.
    subaccount_vault_key(id, account.key(), data[8])?;
    Ok(data)
}

pub fn check_subaccount_vault(
    id: &Pubkey,
    record: &Pubkey,
    vault: &AccountInfo,
    bump: u8,
) -> ProgramResult {
    if vault.key() != &subaccount_vault_key(id, record, bump)?
        || !vault.is_owned_by(SYSTEM)
        || !vault.data_is_empty()
        || vault.executable()
    {
        return Err(BAD_POLICY);
    }
    Ok(())
}
