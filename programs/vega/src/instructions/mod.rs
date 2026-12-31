//! Operation handlers share authentication without changing account or borrow order.
pub(crate) mod activate;
pub(crate) mod close_signer;
pub(crate) mod execute;
pub(crate) mod execute_batch;
pub(crate) mod initialize;
pub(crate) mod native;
pub(crate) mod root;
pub(crate) mod signers;
pub(crate) mod subaccounts;

use pinocchio::{account_info::AccountInfo, program_error::ProgramError, ProgramResult};

pub(super) fn exact(accounts: &[AccountInfo], count: usize) -> ProgramResult {
    if accounts.len() != count {
        Err(ProgramError::NotEnoughAccountKeys)
    } else {
        Ok(())
    }
}

pub(super) fn signer(account: &AccountInfo) -> ProgramResult {
    if account.is_signer() {
        Ok(())
    } else {
        Err(ProgramError::MissingRequiredSignature)
    }
}
