use crate::errors::*;
use crate::{auth, authority::Authority, state::*, wire::*};
use pinocchio::{
    account_info::AccountInfo,
    program_error::ProgramError,
    pubkey::Pubkey,
    sysvars::{clock::Clock, Sysvar},
    ProgramResult,
};

#[inline(never)]
pub(crate) fn process(
    id: &Pubkey,
    accounts: &[AccountInfo],
    kind: u8,
    bytes: &[u8],
) -> ProgramResult {
    // The wallet is followed directly by the authenticated action accounts.
    let offset = 1;
    let account = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let d = wallet(account, id)?;
    let authority = Authority::from_byte(d[12])?;
    let mut authorization = if kind == 18 {
        Authorization::parse_for_scoped_enrollment(bytes, authority)?
    } else {
        Authorization::parse_for_signer(bytes, authority, kind == 42)?
    };
    let now = Clock::get()?.unix_timestamp;
    check_root_nonce(&d, authorization.nonce, authorization.expiry, now, kind)?;
    let owner_sequence = u64_at(&d, OWNER_SEQUENCE_OFFSET);
    if kind == 9
        && (d[13] != 0
            || authorization.action.len() != 96
            || authorization.action[..32] == [0; 32]
            || authorization.action[32..64] != auth::activation_policy(&d)
            || authorization.action[64..96] == [0; 32])
    {
        return Err(BAD_POLICY);
    }
    if kind != 9 && d[13] != 1 {
        return Err(BAD_POLICY);
    }
    let expected = auth::challenge(
        id,
        account.key(),
        &d[24..56],
        authorization.nonce,
        authorization.expiry,
        kind,
        authorization.action,
    );
    let origin_len = u16_at(&d, 88) as usize;
    auth::validate_assertion(
        &authorization,
        &d[90..90 + origin_len],
        &d[56..88],
        &expected,
    )?;
    let accounts = authority.verify(&d, &authorization, accounts)?;
    // Verification binds the owner sequence for revocations. Existing handlers
    // consume and report the actual global nonce, never the signed owner lane.
    if is_revocation(kind) {
        authorization.nonce = u64_at(&d, 16);
    }
    let bump = d[9];
    drop(d);
    match kind {
        42 => {
            let mut action = [0u8; MAX_ACTION + 32];
            let len = authorization.action.len();
            action[..len].copy_from_slice(authorization.action);
            let nonce = authorization.nonce;
            super::subaccounts::execute(id, accounts, &action[..len], nonce, offset)
        }
        2 | 10 => {
            let mut action = [0u8; MAX_ACTION];
            let len = authorization.action.len();
            action[..len].copy_from_slice(authorization.action);
            let nonce = authorization.nonce;
            if kind == 10 {
                super::execute_batch::process(id, accounts, &action[..len], nonce, bump, offset)
            } else {
                super::execute::process(id, accounts, &action[..len], nonce, bump, offset)
            }
        }
        9 => super::activate::process(accounts, &authorization, offset),
        13 => super::signers::revoke(id, accounts, &authorization, offset),
        18..=21 => crate::permissions::manage(id, accounts, &authorization, kind, offset, now),
        40 | 41 => super::subaccounts::manage(id, accounts, &authorization, kind, offset),
        43 => super::close_signer::process(id, accounts, &authorization, offset),
        _ => Err(BAD_WIRE),
    }?;
    account.try_borrow_mut_data()?[OWNER_SEQUENCE_OFFSET..OWNER_SEQUENCE_OFFSET + 8]
        .copy_from_slice(&(owner_sequence + 1).to_le_bytes());
    Ok(())
}
