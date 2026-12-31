use super::exact;
use crate::{events::Event, state::*, wire::*};
use pinocchio::{account_info::AccountInfo, ProgramResult};

pub(crate) fn process(
    accounts: &[AccountInfo],
    authorization: &Authorization<'_>,
    offset: usize,
) -> ProgramResult {
    let account = &accounts[0];
    exact(accounts, offset)?;
    let mut d = account.try_borrow_mut_data()?;
    consume(&mut d, authorization.nonce);
    d[13] = 1;
    drop(d);
    // Root validation already required this exact 96-byte action.
    let mut genesis = [0; 32];
    let mut policy = [0; 32];
    genesis.copy_from_slice(&authorization.action[..32]);
    policy.copy_from_slice(&authorization.action[32..64]);
    Event::WalletActivated {
        wallet: account.key(),
        nonce: authorization.nonce,
        genesis: &genesis,
        policy: &policy,
    }
    .emit();
    Ok(())
}
