//! Root-only child custody. Grant-backed authority must use the policy executor.
use super::{exact, signer};
use crate::{errors::*, events::Event, state::*, wire::*};
use pinocchio::{
    account_info::AccountInfo,
    cpi::invoke_signed_with_bounds,
    instruction::{AccountMeta, Instruction, Seed, Signer},
    pubkey::Pubkey,
    ProgramResult,
};

pub(crate) fn manage(
    id: &Pubkey,
    accounts: &[AccountInfo],
    authorization: &Authorization<'_>,
    kind: u8,
    offset: usize,
) -> ProgramResult {
    exact(accounts, offset + 1)?;
    if !matches!(kind, 40 | 41) {
        return Err(BAD_WIRE);
    }
    let parent = &accounts[0];
    let record = &accounts[offset];
    let wallet = wallet(parent, id)?;
    if wallet[13] != 1 || record.key() == parent.key() {
        return Err(BAD_POLICY);
    }
    let mut reader = Reader::new(authorization.action);
    if reader.key()? != record.key() {
        return Err(BAD_POLICY);
    }
    let value = reader.u8()?;
    reader.end()?;
    let (bump, enabled) = if kind == 40 {
        owned(record, id, SUBACCOUNT_LEN, true)?;
        signer(record)?;
        rent_exempt(record)?;
        let vault = subaccount_vault_key(id, record.key(), value)?;
        if vault == *record.key() || vault == *parent.key() {
            return Err(BAD_POLICY);
        }
        let mut data = record.try_borrow_mut_data()?;
        if data.iter().any(|b| *b != 0) {
            return Err(pinocchio::program_error::ProgramError::AccountAlreadyInitialized);
        }
        data[..8].copy_from_slice(SUBACCOUNT_MAGIC);
        data[8] = value;
        data[9] = 1;
        data[16..48].copy_from_slice(parent.key());
        data[48..56].copy_from_slice(&authorization.nonce.to_le_bytes());
        (value, true)
    } else {
        if value > 1 {
            return Err(BAD_WIRE);
        }
        let data = subaccount_record(record, id, parent.key(), true)?;
        let bump = data[8];
        drop(data);
        record.try_borrow_mut_data()?[9] = value;
        (bump, value == 1)
    };
    let vault = subaccount_vault_key(id, record.key(), bump)?;
    drop(wallet);
    consume(&mut parent.try_borrow_mut_data()?, authorization.nonce);
    Event::SubaccountChanged {
        wallet: parent.key(),
        nonce: authorization.nonce,
        subaccount: record.key(),
        vault: &vault,
        enabled,
    }
    .emit();
    Ok(())
}

/// The caller verifies the root proof and snapshots action before releasing its
/// proof borrow. Only this compartment's vault is synthesized as a CPI signer.
pub(crate) fn execute(
    id: &Pubkey,
    accounts: &[AccountInfo],
    action: &[u8],
    nonce: u64,
    offset: usize,
) -> ProgramResult {
    if action.len() < 32 || accounts.len() < offset + 3 {
        return Err(BAD_WIRE);
    }
    let parent = &accounts[0];
    let record = &accounts[offset];
    if action[..32] != *record.key() {
        return Err(BAD_POLICY);
    }
    let call = Call::parse(&action[32..])?;
    exact(accounts, offset + 3 + call.count)?;
    let wallet = wallet(parent, id)?;
    if wallet[13] != 1 {
        return Err(BAD_POLICY);
    }
    let main_vault = vault_key(id, parent.key(), wallet[9])?;
    let data = subaccount_record(record, id, parent.key(), false)?;
    if data[9] != 1 {
        return Err(BAD_POLICY);
    }
    let bump = data[8];
    let vault = &accounts[offset + 1];
    let target = &accounts[offset + 2];
    check_subaccount_vault(id, record.key(), vault, bump)?;
    if call.target == id
        || call.target != target.key()
        || !target.executable()
        || vault.key() == &main_vault
    {
        return Err(BAD_POLICY);
    }
    let mut metas: [AccountMeta<'_>; MAX_ACCOUNTS] =
        core::array::from_fn(|_| AccountMeta::readonly(SYSTEM));
    let mut infos: [&AccountInfo; MAX_ACCOUNTS] = [parent; MAX_ACCOUNTS];
    for (i, raw) in call.metas.as_chunks::<33>().0.iter().enumerate() {
        let info = &accounts[offset + 3 + i];
        let key: &Pubkey = raw[..32].try_into().map_err(|_| BAD_WIRE)?;
        let flags = raw[32];
        if key != info.key()
            || accounts[..offset + 1]
                .iter()
                .any(|protected| key == protected.key())
            || key == id
            || key == &main_vault
            || info.is_owned_by(id)
            || (flags & 2 != 0 && !info.is_writable())
            || (flags & 1 != 0 && key != vault.key())
        {
            return Err(BAD_POLICY);
        }
        metas[i] = AccountMeta::new(info.key(), flags & 2 != 0, flags & 1 != 0);
        infos[i] = info;
    }
    drop(data);
    drop(wallet);
    {
        let mut data = parent.try_borrow_mut_data()?;
        consume(&mut data, nonce);
        data[8] = 1;
    }
    let bump_seed = [bump];
    let seeds = [
        Seed::from(SUBACCOUNT_VAULT_SEED),
        Seed::from(record.key()),
        Seed::from(&bump_seed),
    ];
    let signers = [Signer::from(&seeds[..])];
    invoke_signed_with_bounds::<MAX_ACCOUNTS>(
        &Instruction {
            program_id: target.key(),
            data: call.data,
            accounts: &metas[..call.count],
        },
        &infos[..call.count],
        &signers,
    )?;
    check_subaccount_vault(id, record.key(), vault, bump)?;
    parent.try_borrow_mut_data()?[8] = 0;
    Event::SubaccountExecuted {
        wallet: parent.key(),
        nonce,
        subaccount: record.key(),
        target: target.key(),
        action_hash: &solana_sha256_hasher::hash(action).to_bytes(),
        account_count: call.count as u8,
        data_len: call.data.len() as u16,
    }
    .emit();
    Ok(())
}
