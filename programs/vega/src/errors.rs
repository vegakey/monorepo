//! Canonical runtime errors. Numeric error codes are stable.
use pinocchio::program_error::ProgramError;

pub const BAD_WIRE: ProgramError = ProgramError::InvalidInstructionData;
pub const BAD_STATE: ProgramError = ProgramError::InvalidAccountData;
pub const BAD_AUTH: ProgramError = ProgramError::Custom(1);
pub const BUSY: ProgramError = ProgramError::Custom(2);
pub const BAD_NONCE: ProgramError = ProgramError::Custom(3);
pub const EXPIRED: ProgramError = ProgramError::Custom(4);
pub const BAD_POLICY: ProgramError = ProgramError::Custom(5);
