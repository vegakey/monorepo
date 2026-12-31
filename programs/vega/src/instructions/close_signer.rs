//! Root-authorized signer record cleanup. Reclaims rent without creating authority.
//! Scoped records are only closable after their immutable policy account is gone.
use super::exact;
use crate::{errors::*, events::Event, state::*, wire::{Authorization, Reader}};
use pinocchio::{
    account_info::AccountInfo,
    program_error::ProgramError,
    pubkey::Pubkey,
    ProgramResult,
};

#[inline(never)]
pub(crate) fn process(
    id: &Pubkey,
    accounts: &[AccountInfo],
    authorization: &Authorization<'_>,
    offset: usize,
) -> ProgramResult {
    exact(accounts, offset + 3)?;
    let parent = &accounts[0];
    let record = &accounts[offset];
    let policy = &accounts[offset + 1];
    let vault = &accounts[offset + 2];

    let mut reader = Reader::new(authorization.action);
    if reader.key()? != record.key() {
        return Err(BAD_POLICY);
    }
    reader.end()?;
    if record.key() == parent.key()
        || vault.key() == parent.key()
        || vault.key() == record.key()
        || policy.key() == parent.key()
        || policy.key() == record.key()
        || policy.key() == vault.key()
    {
        return Err(BAD_POLICY);
    }

    let wallet = wallet(parent, id)?;
    check_vault(id, parent, vault, wallet[9])?;
    if !vault.is_writable() {
        return Err(BAD_POLICY);
    }
    let signer = signer_record(record, id, parent.key(), &wallet, true)?;
    if signer[320..352].iter().any(|byte| *byte != 0) {
        let (expected, _) = policy_key(id, parent.key(), record.key())?;
        if policy.key() != &expected
            || signer[320..352] != expected
            || !policy.is_owned_by(SYSTEM)
            || !policy.data_is_empty()
            || policy.executable()
        {
            return Err(BAD_STATE);
        }
    } else if policy.key() != SYSTEM || signer[10] == SIGNER_ACTIVE {
        return Err(BAD_STATE);
    }
    let lamports = record.lamports();
    let total = vault
        .lamports()
        .checked_add(lamports)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    drop(signer);
    drop(wallet);

    *vault.try_borrow_mut_lamports()? = total;
    *record.try_borrow_mut_lamports()? = 0;
    record.close()?;
    consume(&mut parent.try_borrow_mut_data()?, authorization.nonce);
    Event::SignerClosed {
        wallet: parent.key(),
        nonce: authorization.nonce,
        signer: record.key(),
        lamports,
    }
    .emit();
    Ok(())
}
