use crate::errors::BAD_STATE;
use pinocchio::{
    account_info::AccountInfo,
    program_error::ProgramError,
    pubkey::Pubkey,
    sysvars::{rent::Rent, Sysvar},
    ProgramResult,
};

pub fn owned(account: &AccountInfo, id: &Pubkey, len: usize, writable: bool) -> ProgramResult {
    if !account.is_owned_by(id) {
        return Err(ProgramError::IncorrectProgramId);
    }
    if account.data_len() != len || (writable && !account.is_writable()) || account.executable() {
        return Err(BAD_STATE);
    }
    Ok(())
}

pub fn rent_exempt(account: &AccountInfo) -> ProgramResult {
    if !Rent::get()?.is_exempt(account.lamports(), account.data_len()) {
        return Err(ProgramError::AccountNotRentExempt);
    }
    Ok(())
}
