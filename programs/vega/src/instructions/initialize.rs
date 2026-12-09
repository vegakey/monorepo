use super::{exact, signer};
use crate::auth;
use crate::authority::Authority;
use crate::errors::*;
use crate::{events::Event, state::*, wire::*};
use pinocchio::pubkey;
use pinocchio::{
    account_info::AccountInfo, program_error::ProgramError, pubkey::Pubkey, ProgramResult,
};

pub(crate) fn process(
    id: &Pubkey,
    accounts: &[AccountInfo],
    bytes: &[u8],
    tag: u8,
) -> ProgramResult {
    exact(accounts, 1)?;
    let account = &accounts[0];
    let authority = Authority::from_init_tag(tag)?;
    owned(account, id, authority.wallet_len(), true)?;
    signer(account)?;
    rent_exempt(account)?;
    initialize_data(id, account, bytes, tag)
}

fn initialize_data(id: &Pubkey, account: &AccountInfo, bytes: &[u8], tag: u8) -> ProgramResult {
    let mut r = Reader::new(bytes);
    let domain = r.key()?;
    let rp = r.key()?;
    let origin = r.bounded(1, MAX_ORIGIN)?;
    let authority = Authority::from_init_tag(tag)?;
    let pk = r.take(authority.public_key_len())?;
    r.end()?;
    if domain == &[0; 32] || rp == &[0; 32] || !auth::valid_origin_list(origin) {
        return Err(BAD_WIRE);
    }
    let mut d = account.try_borrow_mut_data()?;
    if d.iter().any(|b| *b != 0) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let (vault, bump) = pubkey::try_find_program_address(&[VAULT_SEED, account.key()], id)
        .ok_or(ProgramError::InvalidSeeds)?;
    authority.prepare(pk, &mut d)?;
    d[..8].copy_from_slice(WALLET_MAGIC);
    d[9] = bump;
    d[11] = 1;
    let algorithm = authority.algorithm();
    d[12] = algorithm;
    d[24..56].copy_from_slice(domain);
    d[56..88].copy_from_slice(rp);
    d[88..90].copy_from_slice(&(origin.len() as u16).to_le_bytes());
    d[90..90 + origin.len()].copy_from_slice(origin);
    let policy = auth::activation_policy(&d);
    drop(d);
    Event::WalletInitialized {
        wallet: account.key(),
        vault: &vault,
        algorithm,
        origin_mode: 1,
        policy: &policy,
    }
    .emit();
    Ok(())
}
