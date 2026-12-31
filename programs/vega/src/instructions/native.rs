//! Scoped runtime authorities authorize only these two entrypoints. They never
//! enter signature verification or acquire administration or forwarded signers.
use crate::{errors::*, events::Event, state::*, wire::*};
use pinocchio::{
    account_info::AccountInfo,
    pubkey::Pubkey,
    sysvars::{clock::Clock, Sysvar},
    ProgramResult,
};

pub(crate) fn process(
    id: &Pubkey,
    accounts: &[AccountInfo],
    bytes: &[u8],
    kind: u8,
) -> ProgramResult {
    if accounts.len() < 6 || !matches!(kind, 23 | 24) {
        return Err(BAD_WIRE);
    }
    let parent = &accounts[0];
    let authority = &accounts[1];
    let record = &accounts[2];
    let grant = &accounts[3];
    let control = &accounts[4];
    let vault = &accounts[5];
    // The entrypoint already checks ownership, writability and BUSY before body
    // parsing. Keep the validated borrow until immutable identity checks finish.
    let wallet = wallet(parent, id)?;
    if wallet[13] != 1 {
        return Err(BAD_POLICY);
    }
    let data = signer_record(record, id, parent.key(), &wallet, false)?;
    if data[12] != NATIVE_AUTHORITY_MARKER || data[10] != SIGNER_ACTIVE {
        return Err(BAD_STATE);
    }
    check_native_authority_address(
        authority.key(),
        id,
        &[
            parent.key(),
            record.key(),
            grant.key(),
            control.key(),
            vault.key(),
        ],
    )?;
    if !crate::auth_binding::native_key_matches(authority.key(), &data[KEY_OFFSET..])
        || !authority.is_signer()
        || authority.executable()
        || authority.is_owned_by(id)
    {
        return Err(BAD_POLICY);
    }
    let mut reader = Reader::new(bytes);
    let sequence = reader.u64()?;
    let expiry = reader.i64()?;
    let inner = reader.bounded(0, MAX_ACTION)?;
    reader.end()?;
    if Clock::get()?.unix_timestamp >= expiry {
        return Err(EXPIRED);
    }
    let bump = wallet[9];
    let nonce = u64_at(&wallet, 16);
    drop(data);
    drop(wallet);
    // Policy offset 3 protects the native authority as well as wallet state from
    // every downstream target/meta. Only the canonical vault may be CPI signer.
    crate::permissions::execute(
        id,
        accounts,
        inner,
        sequence,
        bump,
        3,
        if kind == 23 { 16 } else { 17 },
    )?;
    Event::SignerUsed {
        wallet: parent.key(),
        nonce,
        signer: record.key(),
        operation: kind,
    }
    .emit();
    Ok(())
}
