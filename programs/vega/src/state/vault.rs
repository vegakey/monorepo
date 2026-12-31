use super::VAULT_SEED;
use crate::errors::BAD_POLICY;
use pinocchio::{
    account_info::AccountInfo,
    program_error::ProgramError,
    pubkey::{self, Pubkey},
    ProgramResult,
};

pub const SYSTEM: &Pubkey = &[0; 32];

pub fn vault_key(id: &Pubkey, wallet: &Pubkey, bump: u8) -> Result<Pubkey, ProgramError> {
    pubkey::create_program_address(&[VAULT_SEED, wallet, &[bump]], id)
}

pub fn check_vault(
    id: &Pubkey,
    wallet: &AccountInfo,
    vault: &AccountInfo,
    bump: u8,
) -> ProgramResult {
    if vault.key() != &vault_key(id, wallet.key(), bump)?
        || !vault.is_owned_by(SYSTEM)
        || !vault.data_is_empty()
        || vault.executable()
    {
        return Err(BAD_POLICY);
    }
    Ok(())
}
