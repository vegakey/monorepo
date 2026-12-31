//! Permissionless local playground caller. The wallet enforces the approved grant.
#![cfg_attr(target_os = "solana", no_std)]

use pinocchio::{
    account_info::AccountInfo,
    cpi::invoke_signed_with_bounds,
    instruction::{AccountMeta, Instruction, Seed, Signer},
    program_error::ProgramError,
    pubkey::{find_program_address, Pubkey},
    ProgramResult,
};

#[cfg(not(feature = "no-entrypoint"))]
pinocchio::program_entrypoint!(process_instruction);
#[cfg(not(feature = "no-entrypoint"))]
pinocchio::no_allocator!();
#[cfg(all(target_os = "solana", not(feature = "no-entrypoint")))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    // SAFETY: Abort ends the failed invocation without reading memory.
    unsafe { pinocchio::syscalls::abort() }
}

pub const AUTHORITY_SEED: &[u8] = b"playground-authority-v1";
pub const WALLET_PROGRAM: Pubkey = [
    60, 107, 21, 162, 19, 240, 249, 156, 164, 142, 202, 220, 228, 192, 96, 137, 198, 59, 148, 122,
    242, 99, 48, 202, 224, 163, 207, 142, 182, 36, 98, 233,
];
// Six native prefix accounts plus target/table accounts. Larger wallet batches
// remain available directly; this demo deliberately bounds its CPI stack usage.
pub const MAX_WALLET_ACCOUNTS: usize = 32;

/// Accounts: executable wallet program followed by the exact native instruction
/// accounts. Data: unchanged raw native tag 23/24 instruction. No seed input.
pub fn process_instruction(id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if !matches!(data.first(), Some(23 | 24)) || data.len() < 19 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (program, native) = accounts
        .split_first()
        .ok_or(ProgramError::NotEnoughAccountKeys)?;
    if native.len() < 6 || native.len() > MAX_WALLET_ACCOUNTS {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    if program.key() != &WALLET_PROGRAM || !program.executable() {
        return Err(ProgramError::IncorrectProgramId);
    }
    let wallet = &native[0];
    let authority = &native[1];
    if !wallet.is_owned_by(&WALLET_PROGRAM) || !wallet.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    let (expected, bump) = find_program_address(&[AUTHORITY_SEED, wallet.key()], id);
    if authority.key() != &expected || authority.executable() {
        return Err(ProgramError::InvalidSeeds);
    }
    // Reject aliases of the synthesized signer rather than giving an unrelated
    // slot signer privilege through Solana's account privilege union.
    if native
        .iter()
        .enumerate()
        .any(|(i, info)| i != 1 && info.key() == authority.key())
    {
        return Err(ProgramError::InvalidAccountData);
    }
    let mut metas: [AccountMeta<'_>; MAX_WALLET_ACCOUNTS] =
        core::array::from_fn(|_| AccountMeta::readonly(&WALLET_PROGRAM));
    let mut infos = [wallet; MAX_WALLET_ACCOUNTS];
    for (i, info) in native.iter().enumerate() {
        // Preserve the runtime privilege of every account. Only the wallet-bound
        // authority PDA gains signer privilege and no account gains writable.
        metas[i] = AccountMeta::new(info.key(), info.is_writable(), info.is_signer() || i == 1);
        infos[i] = info;
    }
    invoke_wallet(
        program.key(),
        &metas[..native.len()],
        &infos[..native.len()],
        data,
        wallet.key(),
        bump,
    )
}

// Separate the CPI adapter's stack frame from the meta construction frame.
#[inline(never)]
fn invoke_wallet(
    wallet_program: &Pubkey,
    metas: &[AccountMeta<'_>],
    infos: &[&AccountInfo],
    data: &[u8],
    wallet: &Pubkey,
    bump: u8,
) -> ProgramResult {
    let bump_seed = [bump];
    let seeds = [
        Seed::from(AUTHORITY_SEED),
        Seed::from(wallet),
        Seed::from(&bump_seed),
    ];
    let signer = Signer::from(&seeds[..]);
    // Propagate failure so all wallet counters and downstream changes roll back.
    invoke_signed_with_bounds::<MAX_WALLET_ACCOUNTS>(
        &Instruction {
            program_id: wallet_program,
            accounts: metas,
            data,
        },
        infos,
        &[signer],
    )
}
