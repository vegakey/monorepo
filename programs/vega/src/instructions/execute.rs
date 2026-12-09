use super::exact;
use crate::errors::*;
use crate::{events::Event, state::*, wire::*};
use pinocchio::{account_info::AccountInfo, pubkey::Pubkey, ProgramResult};
use pinocchio::{
    cpi::invoke_signed_with_bounds,
    instruction::{AccountMeta, Instruction, Seed, Signer},
};

pub(crate) fn process(
    id: &Pubkey,
    accounts: &[AccountInfo],
    action: &[u8],
    nonce: u64,
    bump: u8,
    offset: usize,
) -> ProgramResult {
    let call = Call::parse(action)?;
    exact(accounts, offset + 2 + call.count)?;
    let account = &accounts[0];
    let vault = &accounts[offset];
    let target = &accounts[offset + 1];
    check_vault(id, account, vault, bump)?;
    if call.target == id || call.target != target.key() || !target.executable() {
        return Err(BAD_POLICY);
    }
    let mut metas: [AccountMeta<'_>; MAX_ACCOUNTS] =
        core::array::from_fn(|_| AccountMeta::readonly(SYSTEM));
    let mut infos: [&AccountInfo; MAX_ACCOUNTS] = [account; MAX_ACCOUNTS];
    for (i, raw) in call.metas.as_chunks::<33>().0.iter().enumerate() {
        let info = &accounts[offset + 2 + i];
        let key: &Pubkey = raw[..32].try_into().map_err(|_| BAD_WIRE)?;
        let flags = raw[32];
        if key != info.key()
            || accounts[..offset]
                .iter()
                .any(|protected| key == protected.key())
            || (flags & 2 != 0 && !info.is_writable())
            || (flags & 1 != 0 && key != vault.key())
        {
            return Err(BAD_POLICY);
        }
        metas[i] = AccountMeta::new(info.key(), flags & 2 != 0, flags & 1 != 0);
        infos[i] = info;
    }
    {
        let mut d = account.try_borrow_mut_data()?;
        consume(&mut d, nonce);
        d[8] = 1;
    }
    let bump_seed = [bump];
    let seeds = [
        Seed::from(VAULT_SEED),
        Seed::from(account.key()),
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
    // A successful CPI must leave the vault usable by subsequent operations.
    check_vault(id, account, vault, bump)?;
    account.try_borrow_mut_data()?[8] = 0;
    Event::RootExecuted {
        wallet: account.key(),
        nonce,
        target: target.key(),
        action_hash: &solana_sha256_hasher::hash(action).to_bytes(),
        account_count: call.count as u8,
        data_len: call.data.len() as u16,
    }
    .emit();
    Ok(())
}
