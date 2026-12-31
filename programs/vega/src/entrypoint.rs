//! Top-level transport dispatch. Account locks precede root envelope parsing.
use crate::{authority::Authority, errors::BAD_WIRE, instructions::*, state::wallet};
use pinocchio::{
    account_info::AccountInfo, program_error::ProgramError, pubkey::Pubkey, ProgramResult,
};

#[cfg(not(feature = "no-entrypoint"))]
pinocchio::program_entrypoint!(process_instruction);
#[cfg(not(feature = "no-entrypoint"))]
pinocchio::no_allocator!();
#[cfg(all(target_os = "solana", not(feature = "no-entrypoint")))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    // SAFETY: Abort terminates this failed invocation without reading memory.
    unsafe { pinocchio::syscalls::abort() }
}

/// Runtime program ID is supplied by Solana. No deployment address is compiled in.
pub fn process_instruction(id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    // Runtime-signer grants have a separate CPI-capable route. Inspect only the
    // exact raw tag: high-bit forms and all other routes retain top-level-only.
    if matches!(data.first(), Some(23 | 24)) {
        let first = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
        drop(wallet(first, id)?);
        return native::process(id, accounts, &data[1..], data[0]);
    }
    top_level()?;
    let (&wire_tag, rest) = data.split_first().ok_or(BAD_WIRE)?;
    // Cleanup is the only unsigned top-level route. All cryptographic routes
    // carry their complete proof inline; retired payload tags have no handler.
    if wire_tag == 22 {
        let first = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
        drop(wallet(first, id)?);
        if !rest.is_empty() {
            return Err(BAD_WIRE);
        }
        return crate::permissions::close_expired(id, accounts);
    }
    if wire_tag & 0x80 == 0 {
        return Err(BAD_WIRE);
    }
    let tag = wire_tag & 0x7f;
    if !matches!(tag, 2 | 7..=11 | 13..=21 | 40..=43) {
        return Err(BAD_WIRE);
    }
    if Authority::from_init_tag(tag).is_ok() {
        return initialize::process(id, accounts, rest, tag);
    }
    let first = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
    // Every wallet entry checks the lock before parsing any attacker-controlled proof.
    drop(wallet(first, id)?);
    match tag {
        15 => signers::prepare(id, accounts, rest),
        2 | 9..=10 | 13 | 18..=21 | 40..=43 => root::process(id, accounts, tag, rest),
        14 | 16..=17 => signers::process(id, accounts, tag, rest),
        _ => Err(BAD_WIRE),
    }
}

fn top_level() -> ProgramResult {
    #[cfg(target_os = "solana")]
    // SAFETY: This syscall reads the runtime invocation height and has no pointers.
    if unsafe { pinocchio::syscalls::sol_get_stack_height() } != 1 {
        return Err(crate::errors::BAD_POLICY);
    }
    Ok(())
}
