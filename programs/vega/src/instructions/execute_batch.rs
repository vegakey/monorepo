use super::exact;
use crate::{errors::*, events::Event, state::*, wire::*};
use pinocchio::{
    account_info::AccountInfo,
    cpi::invoke_signed_with_bounds,
    instruction::{AccountMeta, Instruction, Seed, Signer},
    pubkey::Pubkey,
    ProgramResult,
};

// Keep the action snapshot in root's frame and the bounded hash scratch here.
#[inline(never)]
pub(crate) fn process(
    id: &Pubkey,
    accounts: &[AccountInfo],
    action: &[u8],
    nonce: u64,
    bump: u8,
    offset: usize,
) -> ProgramResult {
    let batch = Batch::parse(action)?;
    exact(accounts, offset + 1 + batch.account_count)?;
    let wallet = &accounts[0];
    let vault = &accounts[offset];
    let table = &accounts[offset + 1..];
    check_vault(id, wallet, vault, bump)?;
    validate_table(id, accounts, table, batch.accounts_hash, offset)?;
    let mut reader = Reader::new(batch.calls);
    for _ in 0..batch.instruction_count {
        let call = BatchCall::read(&mut reader, batch.account_count)?;
        if !table[call.target].executable() {
            return Err(BAD_POLICY);
        }
        for meta in call.metas.as_chunks::<2>().0 {
            let info = &table[meta[0] as usize];
            if (meta[1] & 2 != 0 && !info.is_writable())
                || (meta[1] & 1 != 0 && info.key() != vault.key() && !info.is_signer())
            {
                return Err(BAD_POLICY);
            }
        }
    }
    {
        let mut data = wallet.try_borrow_mut_data()?;
        consume(&mut data, nonce);
        data[8] = 1;
    }
    let bump_seed = [bump];
    let seeds = [
        Seed::from(VAULT_SEED),
        Seed::from(wallet.key()),
        Seed::from(&bump_seed),
    ];
    let signers = [Signer::from(&seeds[..])];
    let mut reader = Reader::new(batch.calls);
    for _ in 0..batch.instruction_count {
        let call = BatchCall::read(&mut reader, batch.account_count)?;
        invoke_call(table, &call, &signers)?;
    }
    // A root-approved assign/allocate must not strand the vault after success.
    check_vault(id, wallet, vault, bump)?;
    wallet.try_borrow_mut_data()?[8] = 0;
    Event::BatchExecuted {
        wallet: wallet.key(),
        nonce,
        action_hash: &solana_sha256_hasher::hash(action).to_bytes(),
        instruction_count: batch.instruction_count as u8,
        account_count: batch.account_count as u8,
    }
    .emit();
    Ok(())
}

#[inline(never)]
fn validate_table(
    id: &Pubkey,
    accounts: &[AccountInfo],
    table: &[AccountInfo],
    expected: &[u8; 32],
    offset: usize,
) -> ProgramResult {
    let count = [table.len() as u8];
    let mut parts: [&[u8]; MAX_BATCH_ACCOUNTS + 2] = [&[]; MAX_BATCH_ACCOUNTS + 2];
    parts[0] = BATCH_ACCOUNTS_DOMAIN;
    parts[1] = &count;
    for (i, info) in table.iter().enumerate() {
        if accounts[..offset]
            .iter()
            .any(|protected| info.key() == protected.key())
            || info.key() == id
            || table[..i].iter().any(|prior| prior.key() == info.key())
        {
            return Err(BAD_POLICY);
        }
        parts[i + 2] = info.key();
    }
    if &solana_sha256_hasher::hashv(&parts[..table.len() + 2]).to_bytes() != expected {
        return Err(BAD_POLICY);
    }
    Ok(())
}

#[inline(never)]
fn invoke_call(
    table: &[AccountInfo],
    call: &BatchCall<'_>,
    signers: &[Signer<'_, '_>],
) -> ProgramResult {
    let mut metas: [AccountMeta<'_>; MAX_BATCH_ACCOUNTS] =
        core::array::from_fn(|_| AccountMeta::readonly(SYSTEM));
    let mut infos = [&table[0]; MAX_BATCH_ACCOUNTS];
    let count = call.metas.len() / 2;
    for (i, meta) in call.metas.as_chunks::<2>().0.iter().enumerate() {
        let info = &table[meta[0] as usize];
        metas[i] = AccountMeta::new(info.key(), meta[1] & 2 != 0, meta[1] & 1 != 0);
        infos[i] = info;
    }
    invoke_bounded(
        &Instruction {
            program_id: table[call.target].key(),
            data: call.data,
            accounts: &metas[..count],
        },
        &infos[..count],
        signers,
    )
}

// Pinocchio's inline helper owns a 64 * 56-byte syscall Account buffer. It must
// not share a frame with the metas/infos above or root's signed action snapshot.
#[inline(never)]
fn invoke_bounded(
    instruction: &Instruction<'_, '_, '_, '_>,
    infos: &[&AccountInfo],
    signers: &[Signer<'_, '_>],
) -> ProgramResult {
    invoke_signed_with_bounds::<MAX_BATCH_ACCOUNTS>(instruction, infos, signers)
}
