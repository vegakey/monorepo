//! Root-enrolled immutable permission grants.
pub mod assets;
mod execute;
pub mod policy;
pub mod state;
use crate::{
    authority::Authority,
    errors::*,
    state::*,
    wire::{Authorization, Reader},
};
pub(crate) use execute::process as execute;
use pinocchio::{
    account_info::AccountInfo,
    cpi::invoke_signed_with_bounds,
    instruction::{AccountMeta, Instruction, Seed, Signer},
    program_error::ProgramError,
    pubkey::Pubkey,
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    ProgramResult,
};
use policy::Policy;

pub(crate) fn manage(
    id: &Pubkey,
    accounts: &[AccountInfo],
    a: &Authorization<'_>,
    kind: u8,
    offset: usize,
    now: i64,
) -> ProgramResult {
    match kind {
        18 => enroll(id, accounts, a, offset, now),
        19 => revoke(id, accounts, a, offset),
        20 => close(id, accounts, a, offset, now),
        21 => epoch(id, accounts, a, offset),
        _ => Err(BAD_WIRE),
    }
}

/// Permissionless expiry cleanup has no proof, control account or replay counter.
/// The immutable signer pointer remains bound to the now-closed policy forever.
pub(crate) fn close_expired(id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
    exact(accounts, 4)?;
    distinct(accounts)?;
    let parent = &accounts[0];
    let record = &accounts[1];
    let grant = &accounts[2];
    let vault = &accounts[3];
    if record.is_writable() || !vault.is_writable() {
        return Err(BAD_POLICY);
    }
    let w = wallet(parent, id)?;
    check_vault(id, parent, vault, w[9])?;
    let s = signer_record(record, id, parent.key(), &w, false)?;
    let d = policy(grant, id, parent.key(), record.key(), &s, true)?;
    if Clock::get()?.unix_timestamp < i64_at(&d, 96) {
        return Err(BAD_POLICY);
    }
    let epoch = u64_at(&d, 232);
    let nonce = u64_at(&w, 16);
    let total = vault
        .lamports()
        .checked_add(grant.lamports())
        .ok_or(ProgramError::ArithmeticOverflow)?;
    drop(d);
    drop(s);
    drop(w);
    // Snapshot before discarding the policy. The nonce is observed, never consumed.
    let event = encode(18, parent, record, grant, epoch, nonce)?;
    *vault.try_borrow_mut_lamports()? = total;
    *grant.try_borrow_mut_lamports()? = 0;
    grant.close()?;
    pinocchio::log::sol_log_data(&[&event]);
    Ok(())
}

fn exact(a: &[AccountInfo], n: usize) -> ProgramResult {
    if a.len() == n {
        Ok(())
    } else {
        Err(ProgramError::NotEnoughAccountKeys)
    }
}
fn distinct(a: &[AccountInfo]) -> ProgramResult {
    for (i, x) in a.iter().enumerate() {
        if a[..i].iter().any(|y| y.key() == x.key()) {
            return Err(BAD_POLICY);
        }
    }
    Ok(())
}
#[inline(never)]
fn enroll(
    id: &Pubkey,
    accounts: &[AccountInfo],
    a: &Authorization<'_>,
    o: usize,
    now: i64,
) -> ProgramResult {
    exact(accounts, o + 5)?;
    distinct(accounts)?;
    let parent = &accounts[0];
    let record = &accounts[o];
    let grant = &accounts[o + 1];
    let ctl = &accounts[o + 2];
    let payer = &accounts[o + 3];
    let system = &accounts[o + 4];
    let mut r = Reader::new(a.action);
    if r.key() != Ok(record.key()) || r.u64()? != a.nonce {
        return Err(BAD_POLICY);
    }
    let marker = r.u8()?;
    let authority = if marker == NATIVE_AUTHORITY_MARKER {
        None
    } else {
        Some(Authority::from_byte(marker)?)
    };
    let key = r.take(match authority {
        None => 32,
        Some(authority) if authority.algorithm() == 0 => 64,
        Some(authority) => authority.public_key_len(),
    })?;
    let bytes = r.bounded(1, 1280)?;
    r.end()?;
    let p = Policy::parse_for_enrollment(bytes)?;
    if p.valid_until <= now {
        return Err(EXPIRED);
    }
    let w = wallet(parent, id)?;
    if payer.key() == &vault_key(id, parent.key(), w[9])?
        || payer.key() == id
        || payer.is_owned_by(id)
        || !payer.is_signer()
        || !payer.is_writable()
        || system.key() != SYSTEM
        || !system.executable()
        || !record.is_signer()
    {
        return Err(BAD_POLICY);
    }
    owned(
        record,
        id,
        authority.map_or(NATIVE_SIGNER_LEN, Authority::wallet_len),
        true,
    )?;
    rent_exempt(record)?;
    let (gkey, gbump) = policy_key(id, parent.key(), record.key())?;
    let (ckey, cbump) = control_key(id, parent.key())?;
    if grant.key() != &gkey || ctl.key() != &ckey || !grant.is_writable() || !ctl.is_writable() {
        return Err(BAD_POLICY);
    }
    if marker == NATIVE_AUTHORITY_MARKER {
        check_native_authority_address(
            key,
            id,
            &[
                parent.key(),
                record.key(),
                grant.key(),
                ctl.key(),
                &vault_key(id, parent.key(), w[9])?,
            ],
        )?;
        initialize_native_record(record, parent.key(), &w, grant.key(), key)?;
    } else if marker == 0 {
        let authority = authority.ok_or(BAD_STATE)?;
        let d = signer_record(record, id, parent.key(), &w, true)?;

        if d[10] != SIGNER_PREPARED
            || d[320..352].iter().any(|x| *x != 0)
            || authority.policy_identity(&d) != key
        {
            return Err(BAD_STATE);
        }
    } else {
        crate::instructions::signers::initialize_record(
            record,
            parent.key(),
            &w,
            authority.ok_or(BAD_STATE)?,
            key,
            SIGNER_PENDING,
        )?;
    }
    drop(w);
    // System CPI receives only payer and the fresh PDA. It cannot access proof storage.
    if ctl.is_owned_by(SYSTEM) {
        create(
            id,
            payer,
            ctl,
            system,
            CONTROL_LEN,
            &[CONTROL_SEED, parent.key(), &[cbump]],
        )?;
        let mut d = ctl.try_borrow_mut_data()?;
        d[..8].copy_from_slice(CONTROL_MAGIC);
        d[8] = 1;
        d[9] = cbump;
        d[16..48].copy_from_slice(parent.key());
    }
    let epoch = {
        let d = control(ctl, id, parent.key(), true)?;
        u64_at(&d, 48)
    };
    create(
        id,
        payer,
        grant,
        system,
        POLICY_LEN,
        &[POLICY_SEED, parent.key(), record.key(), &[gbump]],
    )?;
    {
        let mut d = grant.try_borrow_mut_data()?;
        d[..8].copy_from_slice(POLICY_MAGIC);
        d[8] = 1;
        d[9] = 1;
        d[10] = gbump;
        d[11] = marker;
        d[12..14].copy_from_slice(&(bytes.len() as u16).to_le_bytes());
        d[14] = p.flags();
        d[16..48].copy_from_slice(parent.key());
        put(&mut d, 48, a.nonce);
        d[56..88].copy_from_slice(record.key());
        d[88..96].copy_from_slice(&p.valid_from.to_le_bytes());
        d[96..104].copy_from_slice(&p.valid_until.to_le_bytes());
        put(&mut d, 112, p.max_transactions);
        // Retain the account offset, reserved zero for V3 policies.
        put(&mut d, 120, 0);
        if p.native_kind == 2 {
            put(&mut d, 128, p.native_limit);
        }
        for (i, rule) in p.rules.as_chunks::<42>().0.iter().enumerate() {
            if rule[33] == 2 {
                put(&mut d, 136 + i * 8, u64_at(rule, 34));
            }
        }
        d[200..232].copy_from_slice(&policy_hash(bytes));
        put(&mut d, 232, epoch);
        d[256..256 + bytes.len()].copy_from_slice(bytes);
    }
    {
        let mut d = record.try_borrow_mut_data()?;
        d[10] = if marker == NATIVE_AUTHORITY_MARKER {
            SIGNER_ACTIVE
        } else {
            SIGNER_PENDING
        };
        d[320..352].copy_from_slice(grant.key());
    }
    consume(&mut parent.try_borrow_mut_data()?, a.nonce);
    emit(13, parent, record, grant, epoch, a.nonce)?;
    Ok(())
}
#[inline(never)]
fn create(
    id: &Pubkey,
    payer: &AccountInfo,
    pda: &AccountInfo,
    system: &AccountInfo,
    len: usize,
    seeds: &[&[u8]],
) -> ProgramResult {
    if !pda.is_owned_by(SYSTEM) || !pda.data_is_empty() || pda.executable() || !pda.is_writable() {
        return Err(BAD_STATE);
    }
    let rent = Rent::get()?.minimum_balance(len);
    let amount = rent.saturating_sub(pda.lamports());
    if amount > 0 {
        let mut data = [0u8; 12];
        data[..4].copy_from_slice(&2u32.to_le_bytes());
        data[4..].copy_from_slice(&amount.to_le_bytes());
        invoke_signed_with_bounds::<2>(
            &Instruction {
                program_id: system.key(),
                data: &data,
                accounts: &[
                    AccountMeta::writable_signer(payer.key()),
                    AccountMeta::writable(pda.key()),
                ],
            },
            &[payer, pda],
            &[],
        )?;
    }
    let mut seed_array: [Seed; 4] = core::array::from_fn(|_| Seed::from(&[][..]));
    for (i, s) in seeds.iter().enumerate() {
        seed_array[i] = Seed::from(*s);
    }
    let signers = [Signer::from(&seed_array[..seeds.len()])];
    let mut allocate = [0u8; 12];
    allocate[..4].copy_from_slice(&8u32.to_le_bytes());
    allocate[4..].copy_from_slice(&(len as u64).to_le_bytes());
    invoke_signed_with_bounds::<1>(
        &Instruction {
            program_id: system.key(),
            data: &allocate,
            accounts: &[AccountMeta::writable_signer(pda.key())],
        },
        &[pda],
        &signers,
    )?;
    let mut assign = [0u8; 36];
    assign[..4].copy_from_slice(&1u32.to_le_bytes());
    assign[4..].copy_from_slice(id);
    invoke_signed_with_bounds::<1>(
        &Instruction {
            program_id: system.key(),
            data: &assign,
            accounts: &[AccountMeta::writable_signer(pda.key())],
        },
        &[pda],
        &signers,
    )
}
fn list<'a>(r: &mut Reader<'a>) -> Result<&'a [u8], ProgramError> {
    let n = r.u8()? as usize;
    if !(1..=8).contains(&n) {
        return Err(BAD_WIRE);
    }
    let keys = r.take(n * 32)?;
    for i in 1..n {
        if keys[(i - 1) * 32..i * 32] >= keys[i * 32..(i + 1) * 32] {
            return Err(BAD_POLICY);
        }
    }
    Ok(keys)
}
fn revoke(id: &Pubkey, accounts: &[AccountInfo], a: &Authorization<'_>, o: usize) -> ProgramResult {
    let mut r = Reader::new(a.action);
    let keys = list(&mut r)?;
    r.end()?;
    exact(accounts, o + keys.len() / 16)?;
    distinct(accounts)?;
    let parent = &accounts[0];
    let w = wallet(parent, id)?;
    for (i, key) in keys.as_chunks::<32>().0.iter().enumerate() {
        let record = &accounts[o + i * 2];
        let grant = &accounts[o + i * 2 + 1];
        if record.key() != key {
            return Err(BAD_POLICY);
        }
        let s = signer_record(record, id, parent.key(), &w, true)?;
        drop(policy(grant, id, parent.key(), record.key(), &s, true)?);
    }
    drop(w);
    for i in 0..keys.len() / 32 {
        let record = &accounts[o + i * 2];
        let grant = &accounts[o + i * 2 + 1];
        record.try_borrow_mut_data()?[10] = SIGNER_REVOKED;
        grant.try_borrow_mut_data()?[9] = 2;
    }
    consume(&mut parent.try_borrow_mut_data()?, a.nonce);
    for i in 0..keys.len() / 32 {
        let record = &accounts[o + i * 2];
        let grant = &accounts[o + i * 2 + 1];
        let e = {
            let d = grant.try_borrow_data()?;
            u64_at(&d, 232)
        };
        emit(14, parent, record, grant, e, a.nonce)?;
    }
    Ok(())
}
fn close(
    id: &Pubkey,
    accounts: &[AccountInfo],
    a: &Authorization<'_>,
    o: usize,
    now: i64,
) -> ProgramResult {
    let mut r = Reader::new(a.action);
    let keys = list(&mut r)?;
    let refund_key = r.key()?;
    r.end()?;
    exact(accounts, o + 2 + keys.len() / 16)?;
    distinct(accounts)?;
    let parent = &accounts[0];
    let ctl = &accounts[o];
    let refund = accounts.last().ok_or(BAD_WIRE)?;
    let w = wallet(parent, id)?;
    if refund.key() != refund_key
        || refund.key() == id
        || !refund.is_writable()
        || refund.is_owned_by(id)
        || refund.key() == &vault_key(id, parent.key(), w[9])?
    {
        return Err(BAD_POLICY);
    }
    let epoch = {
        let d = control(ctl, id, parent.key(), false)?;
        u64_at(&d, 48)
    };
    let mut total = refund.lamports();
    for (i, key) in keys.as_chunks::<32>().0.iter().enumerate() {
        let record = &accounts[o + 1 + i * 2];
        let grant = &accounts[o + 2 + i * 2];
        if record.key() != key {
            return Err(BAD_POLICY);
        }
        let s = signer_record(record, id, parent.key(), &w, false)?;
        let d = policy(grant, id, parent.key(), record.key(), &s, true)?;
        if s[10] != SIGNER_REVOKED && d[9] != 2 && now < i64_at(&d, 96) && u64_at(&d, 232) == epoch
        {
            return Err(BAD_POLICY);
        }
        total = total
            .checked_add(grant.lamports())
            .ok_or(ProgramError::ArithmeticOverflow)?;
    }
    drop(w);
    *refund.try_borrow_mut_lamports()? = total;
    consume(&mut parent.try_borrow_mut_data()?, a.nonce);
    for i in 0..keys.len() / 32 {
        let record = &accounts[o + 1 + i * 2];
        let grant = &accounts[o + 2 + i * 2];
        let event = encode(16, parent, record, grant, epoch, a.nonce)?;
        *grant.try_borrow_mut_lamports()? = 0;
        grant.close()?;
        pinocchio::log::sol_log_data(&[&event]);
    }
    Ok(())
}
fn epoch(id: &Pubkey, accounts: &[AccountInfo], a: &Authorization<'_>, o: usize) -> ProgramResult {
    exact(accounts, o + 1)?;
    distinct(accounts)?;
    let mut r = Reader::new(a.action);
    let next = r.u64()?;
    r.end()?;
    let parent = &accounts[0];
    let ctl = &accounts[o];
    let d = control(ctl, id, parent.key(), true)?;
    if u64_at(&d, 48).checked_add(1) != Some(next) {
        return Err(BAD_POLICY);
    }
    drop(d);
    put(&mut ctl.try_borrow_mut_data()?, 48, next);
    consume(&mut parent.try_borrow_mut_data()?, a.nonce);
    emit_epoch(parent, ctl, next, a.nonce);
    Ok(())
}
// Permission events use a fixed 248-byte body shared by all grant lifecycle kinds.
pub(crate) fn emit(
    kind: u8,
    parent: &AccountInfo,
    record: &AccountInfo,
    grant: &AccountInfo,
    epoch: u64,
    nonce: u64,
) -> ProgramResult {
    let out = encode(kind, parent, record, grant, epoch, nonce)?;
    pinocchio::log::sol_log_data(&[&out]);
    Ok(())
}
fn encode(
    kind: u8,
    parent: &AccountInfo,
    record: &AccountInfo,
    grant: &AccountInfo,
    epoch: u64,
    nonce: u64,
) -> Result<[u8; 258], ProgramError> {
    let d = grant.try_borrow_data()?;
    let mut out = [0u8; 258];
    out[..8].copy_from_slice(b"VGEVENT1");
    out[8] = 1;
    out[9] = kind;
    out[10..42].copy_from_slice(parent.key());
    out[42..50].copy_from_slice(&d[48..56]);
    out[50..82].copy_from_slice(record.key());
    out[82..114].copy_from_slice(grant.key());
    out[114..122].copy_from_slice(&epoch.to_le_bytes());
    out[122..130].copy_from_slice(&nonce.to_le_bytes());
    out[130..138].copy_from_slice(&d[104..112]);
    out[138..170].copy_from_slice(&d[200..232]);
    out[170..258].copy_from_slice(&d[112..200]);
    drop(d);
    Ok(out)
}
fn emit_epoch(parent: &AccountInfo, ctl: &AccountInfo, epoch: u64, nonce: u64) {
    let mut out = [0u8; 90];
    out[..8].copy_from_slice(b"VGEVENT1");
    out[8] = 1;
    out[9] = 17;
    out[10..42].copy_from_slice(parent.key());
    out[42..74].copy_from_slice(ctl.key());
    out[74..82].copy_from_slice(&epoch.to_le_bytes());
    out[82..90].copy_from_slice(&nonce.to_le_bytes());
    pinocchio::log::sol_log_data(&[&out]);
}
