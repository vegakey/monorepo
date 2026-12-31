//! Wallet-wide revocation epoch shared by scoped grants.
use super::owned;
use crate::errors::BAD_STATE;
use pinocchio::{
    account_info::{AccountInfo, Ref},
    program_error::ProgramError,
    pubkey::{self, Pubkey},
};

pub const CONTROL_SEED: &[u8] = b"vegakey-grants-v1";
pub const CONTROL_LEN: usize = 64;
pub const CONTROL_MAGIC: &[u8; 8] = b"VGGC0001";

pub fn control_key(id: &Pubkey, wallet: &Pubkey) -> Result<(Pubkey, u8), ProgramError> {
    pubkey::try_find_program_address(&[CONTROL_SEED, wallet], id).ok_or(ProgramError::InvalidSeeds)
}

pub fn control<'a>(
    account: &'a AccountInfo,
    id: &Pubkey,
    wallet: &Pubkey,
    writable: bool,
) -> Result<Ref<'a, [u8]>, ProgramError> {
    owned(account, id, CONTROL_LEN, writable)?;
    let (key, bump) = control_key(id, wallet)?;
    let d = account.try_borrow_data()?;
    if account.key() != &key
        || &d[..8] != CONTROL_MAGIC
        || d[8] != 1
        || d[9] != bump
        || d[10..16].iter().any(|x| *x != 0)
        || d[16..48] != *wallet
        || d[56..].iter().any(|x| *x != 0)
    {
        return Err(BAD_STATE);
    }
    Ok(d)
}
