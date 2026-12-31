//! Scoped execution validates and charges the complete invocation before CPI.
use super::{assets::*, policy::Policy};
use crate::{errors::*, state::*, wire::*};
use pinocchio::{
    account_info::AccountInfo,
    cpi::invoke_signed_with_bounds,
    instruction::{AccountMeta, Instruction, Seed, Signer},
    program_error::ProgramError,
    pubkey::Pubkey,
    sysvars::{clock::Clock, Sysvar},
    ProgramResult,
};
const MAX_KEYS: usize = 32;
struct Immediate<'a, 'b> {
    target: &'a AccountInfo,
    infos: [&'a AccountInfo; MAX_KEYS],
    flags: [u8; MAX_KEYS],
    count: usize,
    data: &'b [u8],
}
#[inline(never)]
pub(crate) fn process(
    id: &Pubkey,
    accounts: &[AccountInfo],
    action: &[u8],
    sequence: u64,
    bump: u8,
    o: usize,
    kind: u8,
) -> ProgramResult {
    if accounts.len() < o + 3 {
        return Err(BAD_WIRE);
    }
    let parent = &accounts[0];
    let record = &accounts[o - 1];
    let grant = &accounts[o];
    let ctl = &accounts[o + 1];
    let vault = &accounts[o + 2];
    let prefix = o + 2;
    check_vault(id, parent, vault, bump)?;
    let w = wallet(parent, id)?;
    let s = signer_record(record, id, parent.key(), &w, false)?;
    let d = policy(grant, id, parent.key(), record.key(), &s, true)?;
    let c = control(ctl, id, parent.key(), false)?;
    let mut policy_bytes = [0u8; 1280];
    let policy_len = u16_at(&d, 12) as usize;
    policy_bytes[..policy_len].copy_from_slice(&d[256..256 + policy_len]);
    let p = Policy::parse(&policy_bytes[..policy_len])?;
    let now = Clock::get()?.unix_timestamp;
    let epoch = u64_at(&c, 48);
    let nonce = u64_at(&w, 16);
    if !grant_state_allowed(s[10], d[9], u64_at(&d, 232), epoch)
        || !within_validity_window(now, p.valid_from, p.valid_until)
    {
        return Err(BAD_POLICY);
    }
    if !scoped_sequence_valid(sequence, u64_at(&d, 104), nonce) {
        return Err(BAD_NONCE);
    }
    // Table validation binds exact ordering before any grant counter changes.
    let batch = if kind == 17 {
        Some(Batch::parse(action)?)
    } else {
        None
    };
    let single = if kind == 16 {
        Some(Call::parse(action)?)
    } else {
        None
    };
    let count = if let Some(b) = &batch {
        if b.account_count > MAX_KEYS {
            return Err(BAD_POLICY);
        }
        validate_table(id, accounts, &accounts[o + 3..], b, prefix)?;
        b.instruction_count
    } else {
        let call = single.as_ref().ok_or(BAD_WIRE)?;
        if accounts.len() != o + 4 + call.count {
            return Err(BAD_WIRE);
        }
        1
    };
    let mut remaining = [0u64; 11];
    for (i, x) in remaining.iter_mut().enumerate() {
        *x = u64_at(&d, 112 + i * 8);
    }
    if !charge_budget(&mut remaining[0], 1, p.max_transactions != 0) {
        return Err(BAD_POLICY);
    }
    let mut reader = Reader::new(batch.as_ref().map_or(&[][..], |b| b.calls));
    for _ in 0..count {
        let call = resolve(accounts, o, &single, &batch, &mut reader)?;
        validate_privileges(id, accounts, prefix, vault, &call)?;
        if p.mode == 0 {
            direct(p, vault, &call, Some(&mut remaining))?;
        } else {
            p.target(call.target.key(), call.data)?;
        }
    }
    drop(c);
    drop(d);
    drop(s);
    drop(w);
    {
        let mut d = grant.try_borrow_mut_data()?;
        put(&mut d, 104, sequence + 1);
        for (i, x) in remaining.iter().enumerate() {
            put(&mut d, 112 + i * 8, *x);
        }
    }
    {
        let mut d = parent.try_borrow_mut_data()?;
        consume(&mut d, nonce);
        d[8] = 1;
    }
    let b = [bump];
    let seeds = [
        Seed::from(VAULT_SEED),
        Seed::from(parent.key()),
        Seed::from(&b),
    ];
    let signers = [Signer::from(&seeds[..])];
    // The policy is immutable for this invocation. Reborrow only between calls.
    let mut reader = Reader::new(batch.as_ref().map_or(&[][..], |b| b.calls));
    for _ in 0..count {
        let call = resolve(accounts, o, &single, &batch, &mut reader)?;
        let before = if p.mode == 0 {
            Some(direct(p, vault, &call, None)?)
        } else {
            None
        };
        invoke(&call, &signers)?;
        if let Some(before) = before {
            post(vault, &call, before)?;
        }
    }
    check_vault(id, parent, vault, bump)?;
    parent.try_borrow_mut_data()?[8] = 0;
    if let Some(batch) = batch {
        crate::events::Event::BatchExecuted {
            wallet: parent.key(),
            nonce,
            action_hash: &solana_sha256_hasher::hash(action).to_bytes(),
            instruction_count: batch.instruction_count as u8,
            account_count: batch.account_count as u8,
        }
        .emit();
    }
    super::emit(15, parent, record, grant, epoch, nonce)
}
fn resolve<'a, 'b>(
    accounts: &'a [AccountInfo],
    o: usize,
    single: &Option<Call<'b>>,
    batch: &Option<Batch<'b>>,
    reader: &mut Reader<'b>,
) -> Result<Immediate<'a, 'b>, ProgramError> {
    let mut call = Immediate {
        target: &accounts[o + 3],
        infos: [&accounts[0]; MAX_KEYS],
        flags: [0; MAX_KEYS],
        count: 0,
        data: &[],
    };
    if let Some(single) = single {
        call.target = &accounts[o + 3];
        if single.target != call.target.key() {
            return Err(BAD_POLICY);
        }
        call.count = single.count;
        call.data = single.data;
        for (i, m) in single.metas.as_chunks::<33>().0.iter().enumerate() {
            let info = &accounts[o + 4 + i];
            if m[..32] != *info.key() {
                return Err(BAD_POLICY);
            }
            call.infos[i] = info;
            call.flags[i] = m[32];
        }
    } else {
        let b = batch.as_ref().ok_or(BAD_WIRE)?;
        let raw = BatchCall::read(reader, b.account_count)?;
        let table = &accounts[o + 3..];
        call.target = &table[raw.target];
        call.count = raw.metas.len() / 2;
        if call.count > MAX_KEYS {
            return Err(BAD_POLICY);
        }
        call.data = raw.data;
        for (i, m) in raw.metas.as_chunks::<2>().0.iter().enumerate() {
            call.infos[i] = &table[m[0] as usize];
            call.flags[i] = m[1];
        }
    }
    Ok(call)
}
fn validate_privileges(
    id: &Pubkey,
    accounts: &[AccountInfo],
    prefix: usize,
    vault: &AccountInfo,
    c: &Immediate<'_, '_>,
) -> ProgramResult {
    if c.target.key() == id
        || c.target.is_owned_by(id)
        || !c.target.executable()
        || accounts[..prefix].iter().any(|a| a.key() == c.target.key())
    {
        return Err(BAD_POLICY);
    }
    for i in 0..c.count {
        let a = c.infos[i];
        let f = c.flags[i];
        if a.is_owned_by(id)
            || a.key() == id
            || accounts[..prefix].iter().any(|p| p.key() == a.key())
            || (f & 2 != 0 && !a.is_writable())
            || (f & 1 != 0 && a.key() != vault.key())
            || c.infos[..i].iter().any(|p| p.key() == a.key())
        {
            return Err(BAD_POLICY);
        }
    }
    Ok(())
}
#[inline(never)]
fn validate_table(
    id: &Pubkey,
    accounts: &[AccountInfo],
    table: &[AccountInfo],
    batch: &Batch<'_>,
    prefix: usize,
) -> ProgramResult {
    if table.len() != batch.account_count {
        return Err(BAD_WIRE);
    }
    let count = [table.len() as u8];
    let mut parts: [&[u8]; 34] = [&[]; 34];
    parts[0] = BATCH_ACCOUNTS_DOMAIN;
    parts[1] = &count;
    for (i, a) in table.iter().enumerate() {
        if a.key() == id
            || a.is_owned_by(id)
            || accounts[..prefix].iter().any(|p| p.key() == a.key())
            || table[..i].iter().any(|p| p.key() == a.key())
        {
            return Err(BAD_POLICY);
        }
        parts[i + 2] = a.key();
    }
    if &solana_sha256_hasher::hashv(&parts[..table.len() + 2]).to_bytes() != batch.accounts_hash {
        return Err(BAD_POLICY);
    }
    Ok(())
}
#[derive(Clone, Copy)]
struct Snapshot {
    token: bool,
    source: u64,
    destination: u64,
    amount: u64,
    source_hash: [u8; 32],
    destination_hash: [u8; 32],
    mint_hash: [u8; 32],
}
fn direct(
    p: Policy<'_>,
    vault: &AccountInfo,
    c: &Immediate<'_, '_>,
    remaining: Option<&mut [u64; 11]>,
) -> Result<Snapshot, ProgramError> {
    if c.target.key() == SYSTEM {
        if c.count != 2
            || c.data.len() != 12
            || c.data[..4] != 2u32.to_le_bytes()
            || c.flags[..2] != [3, 2]
            || c.infos[0].key() != vault.key()
        {
            return Err(BAD_POLICY);
        }
        let amount = u64_at(c.data, 4);
        if amount == 0 || p.native_kind == 0 {
            return Err(BAD_POLICY);
        }
        p.recipient(c.infos[1].key())?;
        if let Some(r) = remaining {
            if !charge_budget(&mut r[2], amount, p.native_kind == 2) {
                return Err(BAD_POLICY);
            }
        }
        return Ok(Snapshot {
            token: false,
            source: vault.lamports(),
            destination: c.infos[1].lamports(),
            amount,
            source_hash: [0; 32],
            destination_hash: [0; 32],
            mint_hash: [0; 32],
        });
    }
    let program = TokenProgram::from_owner(c.target.key())?;
    if c.count != 4
        || c.data.len() != 10
        || c.data[0] != 12
        || c.flags[..4] != [2, 0, 2, 1]
        || c.infos[3].key() != vault.key()
    {
        return Err(BAD_POLICY);
    }
    let amount = u64_at(c.data, 1);
    let kind = if program == TokenProgram::Classic {
        0
    } else {
        1
    };
    if amount == 0 {
        return Err(BAD_POLICY);
    }
    let rule_index = p.token_rule(kind, c.infos[1].key(), program.native_mint())?;
    for a in &c.infos[..3] {
        if !a.is_owned_by(program.id()) || a.executable() {
            return Err(BAD_POLICY);
        }
    }
    let src = c.infos[0].try_borrow_data()?;
    let mint = c.infos[1].try_borrow_data()?;
    let dst = c.infos[2].try_borrow_data()?;
    let source = TokenAccount::parse(program, &src)?;
    let destination = TokenAccount::parse(program, &dst)?;
    let mint = Mint::parse(program, &mint)?;
    if program == TokenProgram::Token2022 {
        let profile = TokenProfile::from_byte(p.profile)?;
        source.validate_profile(profile)?;
        destination.validate_profile(profile)?;
        mint.validate_profile(profile)?;
    }
    source.validate_direct_transfer(c.infos[1].key(), vault.key())?;
    source.validate_native_balance(c.infos[0].lamports())?;
    destination.validate_native_balance(c.infos[2].lamports())?;
    mint.validate_account(c.infos[1].key(), &source)?;
    mint.validate_account(c.infos[1].key(), &destination)?;
    if destination.state() != TokenState::Initialized || mint.decimals() != c.data[9] {
        return Err(BAD_POLICY);
    }
    p.recipient(destination.owner())?;
    if let (Some(r), Some(i)) = (remaining, rule_index) {
        if !charge_budget(&mut r[3 + i], amount, p.rules[i * 42 + 33] == 2) {
            return Err(BAD_POLICY);
        }
    }
    Ok(Snapshot {
        token: true,
        source: source.amount(),
        destination: destination.amount(),
        amount,
        source_hash: source.fingerprint(),
        destination_hash: destination.fingerprint(),
        mint_hash: mint.fingerprint(),
    })
}
fn post(vault: &AccountInfo, c: &Immediate<'_, '_>, s: Snapshot) -> ProgramResult {
    // Reject arithmetic failures before token ownership checks and borrows.
    if !transfer_can_fit(s.source, s.destination, s.amount) {
        return Err(BAD_POLICY);
    }
    if !s.token {
        if !transfer_balances_match(
            s.source,
            s.destination,
            s.amount,
            vault.lamports(),
            c.infos[1].lamports(),
        ) {
            return Err(BAD_POLICY);
        }
        return Ok(());
    }
    let program = TokenProgram::from_owner(c.target.key())?;
    for a in &c.infos[..3] {
        if !a.is_owned_by(program.id()) || a.executable() {
            return Err(BAD_POLICY);
        }
    }
    let a = c.infos[0].try_borrow_data()?;
    let b = c.infos[2].try_borrow_data()?;
    let m = c.infos[1].try_borrow_data()?;
    let a = TokenAccount::parse(program, &a)?;
    let b = TokenAccount::parse(program, &b)?;
    let m = Mint::parse(program, &m)?;
    if !transfer_balances_match(s.source, s.destination, s.amount, a.amount(), b.amount())
        || a.fingerprint() != s.source_hash
        || b.fingerprint() != s.destination_hash
        || m.fingerprint() != s.mint_hash
    {
        return Err(BAD_POLICY);
    }
    a.validate_native_balance(c.infos[0].lamports())?;
    b.validate_native_balance(c.infos[2].lamports())?;
    Ok(())
}
#[inline(never)]
fn invoke(c: &Immediate<'_, '_>, signers: &[Signer<'_, '_>]) -> ProgramResult {
    let mut metas: [AccountMeta; MAX_KEYS] =
        core::array::from_fn(|_| AccountMeta::readonly(SYSTEM));
    for (i, m) in metas[..c.count].iter_mut().enumerate() {
        *m = AccountMeta::new(c.infos[i].key(), c.flags[i] & 2 != 0, c.flags[i] & 1 != 0);
    }
    invoke_bounded(
        &Instruction {
            program_id: c.target.key(),
            data: c.data,
            accounts: &metas[..c.count],
        },
        &c.infos[..c.count],
        signers,
    )
}
#[inline(never)]
fn invoke_bounded(
    i: &Instruction<'_, '_, '_, '_>,
    infos: &[&AccountInfo],
    signers: &[Signer<'_, '_>],
) -> ProgramResult {
    invoke_signed_with_bounds::<MAX_KEYS>(i, infos, signers)
}
