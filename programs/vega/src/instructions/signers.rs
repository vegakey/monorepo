//! The immutable root administers keys. Enrolled keys execute only through their
//! immutable permission grants and cannot administer wallet authority.
use super::{exact, signer};
use crate::{auth, authority::Authority, errors::*, events::Event, state::*, wire::*};
use pinocchio::{
    account_info::AccountInfo,
    program_error::ProgramError,
    pubkey::Pubkey,
    sysvars::{clock::Clock, Sysvar},
    ProgramResult,
};

pub(crate) fn revoke(
    id: &Pubkey,
    accounts: &[AccountInfo],
    authorization: &Authorization<'_>,
    offset: usize,
) -> ProgramResult {
    exact(accounts, offset + 1)?;
    let parent = &accounts[0];
    let record = &accounts[offset];
    let mut reader = Reader::new(authorization.action);
    if reader.key()? != record.key() || record.key() == parent.key() {
        return Err(BAD_POLICY);
    }
    let wallet = wallet(parent, id)?;
    reader.end()?;
    let data = signer_record(record, id, parent.key(), &wallet, true)?;
    if matches!(data[10], SIGNER_REVOKED | SIGNER_PREPARED) {
        return Err(BAD_STATE);
    }
    drop(data);
    record.try_borrow_mut_data()?[10] = SIGNER_REVOKED;
    drop(wallet);
    consume(&mut parent.try_borrow_mut_data()?, authorization.nonce);
    Event::SignerChanged {
        wallet: parent.key(),
        nonce: authorization.nonce,
        signer: record.key(),
        status: SIGNER_REVOKED,
    }
    .emit();
    Ok(())
}

/// Prepare only ML-DSA's large verifier cache. The record's transaction signer
/// commits the exact raw key. This stage grants no wallet authority and does not
/// consume a wallet nonce. Root enrollment still checks the original raw key.
pub(crate) fn prepare(id: &Pubkey, accounts: &[AccountInfo], bytes: &[u8]) -> ProgramResult {
    let offset = 1;
    exact(accounts, offset + 1)?;
    let parent = &accounts[0];
    let record = &accounts[offset];
    let wallet = wallet(parent, id)?;
    if wallet[13] != 1 || parent.key() == record.key() {
        return Err(BAD_POLICY);
    }
    let mut reader = Reader::new(bytes);
    if reader.key()? != record.key() || reader.u8()? != 0 {
        return Err(BAD_WIRE);
    }
    let authority = Authority::ML_DSA_44;
    let public_key = reader.take(authority.public_key_len())?;
    reader.end()?;
    owned(record, id, authority.wallet_len(), true)?;
    signer(record)?;
    rent_exempt(record)?;
    initialize_record(
        record,
        parent.key(),
        &wallet,
        authority,
        public_key,
        SIGNER_PREPARED,
    )
}

pub(crate) fn initialize_record(
    record: &AccountInfo,
    parent: &Pubkey,
    wallet: &[u8],
    authority: Authority,
    public_key: &[u8],
    status: u8,
) -> ProgramResult {
    let mut data = record.try_borrow_mut_data()?;
    if data.iter().any(|b| *b != 0) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    authority.prepare(public_key, &mut data)?;
    data[..8].copy_from_slice(SIGNER_MAGIC);
    data[9] = wallet[9];
    data[10] = status;
    data[11] = 1;
    data[12] = authority.algorithm();
    data[24..288].copy_from_slice(&wallet[24..288]);
    data[288..320].copy_from_slice(parent);
    Ok(())
}

#[inline(never)]
pub(crate) fn process(
    id: &Pubkey,
    accounts: &[AccountInfo],
    kind: u8,
    bytes: &[u8],
) -> ProgramResult {
    let record_offset = 1;
    if accounts.len() <= record_offset {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let parent = &accounts[0];
    let record = &accounts[record_offset];
    let wallet = wallet(parent, id)?;
    if wallet[13] != 1 || record.key() == parent.key() {
        return Err(BAD_POLICY);
    }
    let data = signer_record(record, id, parent.key(), &wallet, kind == 14)?;
    let required_status = if kind == 14 {
        SIGNER_PENDING
    } else {
        SIGNER_ACTIVE
    };
    if data[10] != required_status {
        return Err(BAD_STATE);
    }
    // Preparation alone grants no authority. Both activation and execution
    // require the immutable policy pointer established by root enrollment.
    if data[320..352].iter().all(|x| *x == 0) {
        return Err(BAD_POLICY);
    }
    let authority = Authority::from_byte(data[12])?;
    if authority.rotates_on_use() && !record.is_writable() {
        return Err(BAD_POLICY);
    }
    let authorization = Authorization::parse_for_signer(bytes, authority, kind != 14)?;
    let now = Clock::get()?.unix_timestamp;
    let execution = kind != 14;
    if execution {
        let grant = accounts.get(record_offset + 1).ok_or(BAD_POLICY)?;
        let d = crate::state::policy(grant, id, parent.key(), record.key(), &data, true)?;
        if !scoped_sequence_valid(authorization.nonce, u64_at(&d, 104), u64_at(&wallet, 16)) {
            return Err(BAD_NONCE);
        }
        if authorization.expiry < now {
            return Err(EXPIRED);
        }
    } else {
        check_nonce(&wallet, authorization.nonce, authorization.expiry, now)?;
    }
    if !crate::auth_binding::signer_action_matches(record.key(), authorization.action, kind == 14) {
        return Err(BAD_POLICY);
    }
    let expected = auth::challenge(
        id,
        parent.key(),
        &wallet[24..56],
        authorization.nonce,
        authorization.expiry,
        kind,
        authorization.action,
    );
    let origin_len = u16_at(&wallet, 88) as usize;
    auth::validate_assertion(
        &authorization,
        &wallet[90..90 + origin_len],
        &wallet[56..88],
        &expected,
    )?;
    let accounts = authority.verify(&data, &authorization, accounts)?;
    let bump = wallet[9];
    drop(data);
    drop(wallet);
    if authority.rotates_on_use() {
        // Current key changes before activation or CPI. Every later error rolls
        // this write back with the nonce, policy budgets and vault effects.
        authority.commit_verified(&mut record.try_borrow_mut_data()?, &authorization)?;
    }
    let nonce = authorization.nonce;
    let used_nonce = if execution {
        let d = parent.try_borrow_data()?;
        u64_at(&d, 16)
    } else {
        nonce
    };
    if kind == 14 {
        exact(accounts, record_offset + 1)?;
        consume(&mut parent.try_borrow_mut_data()?, nonce);
        record.try_borrow_mut_data()?[10] = SIGNER_ACTIVE;
        Event::SignerChanged {
            wallet: parent.key(),
            nonce,
            signer: record.key(),
            status: SIGNER_ACTIVE,
        }
        .emit();
    } else {
        let mut action = [0; MAX_ACTION];
        let inner = &authorization.action[32..];
        action[..inner.len()].copy_from_slice(inner);
        let len = inner.len();
        crate::permissions::execute(
            id,
            accounts,
            &action[..len],
            nonce,
            bump,
            record_offset + 1,
            kind,
        )?;
        Event::SignerUsed {
            wallet: parent.key(),
            nonce: used_nonce,
            signer: record.key(),
            operation: kind,
        }
        .emit();
    }
    Ok(())
}
