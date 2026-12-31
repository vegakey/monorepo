//! Bind native P-256 verification to exactly the stored root and WebAuthn message.
use crate::{errors::BAD_AUTH, wire::Authorization};
use pinocchio::{
    account_info::AccountInfo, program_error::ProgramError, pubkey::Pubkey,
    sysvars::instructions::Instructions, ProgramResult,
};

/// Secp256r1SigVerify1111111111111111111111111.
pub const PRECOMPILE_ID: Pubkey = [
    6, 146, 13, 236, 47, 234, 113, 181, 183, 35, 129, 77, 116, 45, 169, 3, 28, 131, 231, 95, 219,
    121, 93, 86, 142, 117, 71, 128, 32, 0, 0, 0,
];
/// One signature, no padding, self-contained offsets: key16, signature49, message113.
pub const HEADER: [u8; 16] = [
    1, 0, 49, 0, 255, 255, 16, 0, 255, 255, 113, 0, 69, 0, 255, 255,
];

/// Reject alternate offsets, cross-instruction references, extra signatures and
/// trailing bytes. The runtime precompile performs SHA-256 ECDSA and low-S checks.
pub fn validate_instruction(data: &[u8], key: &[u8], auth: &Authorization<'_>) -> ProgramResult {
    if data.len() != 182
        || key.len() != 33
        || auth.signature.len() != 64
        || auth.authenticator.len() != 37
        || data[..16] != HEADER
        || data[16..49] != *key
        || data[49..113] != *auth.signature
        || data[113..182] != crate::auth::signed_message(auth)?
    {
        return Err(BAD_AUTH);
    }
    Ok(())
}

/// Only a successful immediately preceding native precompile can authorize this
/// top-level wallet instruction. Canonical sysvar identity prevents fabricated data.
pub fn verify_precompile(
    instructions_account: &AccountInfo,
    key: &[u8],
    auth: &Authorization<'_>,
) -> ProgramResult {
    let instructions = Instructions::try_from(instructions_account)?;
    let previous = instructions.get_instruction_relative(-1)?;
    if previous.get_program_id() != &PRECOMPILE_ID || previous.get_account_meta_at(0).is_ok() {
        return Err(ProgramError::InvalidInstructionData);
    }
    validate_instruction(previous.get_instruction_data(), key, auth)
}
