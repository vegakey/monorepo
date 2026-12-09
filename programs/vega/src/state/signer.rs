//! Additional spending records retain an immutable identity and irreversible tombstone.
//! Winternitz keeps its rotating current key separate from that identity.
//! Their status is serialized by the parent wallet's writable account and nonce.
use super::*;
use crate::{authority::Authority, errors::BAD_STATE};
use pinocchio::{
    account_info::{AccountInfo, Ref},
    program_error::ProgramError,
    pubkey::Pubkey,
    ProgramResult,
};

pub const SIGNER_MAGIC: &[u8; 8] = b"VGSIG001";
pub const SIGNER_PENDING: u8 = 0;
pub const SIGNER_ACTIVE: u8 = 1;
pub const SIGNER_REVOKED: u8 = 2;
/// A program-prepared ML-DSA key has no authority before root enrollment.
pub const SIGNER_PREPARED: u8 = 3;

pub fn signer_record<'a>(
    account: &'a AccountInfo,
    program: &Pubkey,
    parent: &Pubkey,
    wallet: &[u8],
    writable: bool,
) -> Result<Ref<'a, [u8]>, ProgramError> {
    owned(account, program, account.data_len(), writable)?;
    let data = account.try_borrow_data()?;
    validate_signer_record(&data, parent, wallet)?;
    Ok(data)
}

pub fn validate_signer_record(data: &[u8], parent: &Pubkey, wallet: &[u8]) -> ProgramResult {
    if data.len() < KEY_OFFSET || wallet.len() < KEY_OFFSET || &data[..8] != SIGNER_MAGIC {
        return Err(BAD_STATE);
    }
    if data[12] == NATIVE_AUTHORITY_MARKER {
        if data.len() != NATIVE_SIGNER_LEN
            || !matches!(data[10], SIGNER_ACTIVE | SIGNER_REVOKED)
            || data[320..352].iter().all(|b| *b == 0)
            || data[KEY_OFFSET..].iter().all(|b| *b == 0)
        {
            return Err(BAD_STATE);
        }
    } else {
        Authority::from_byte(data[12])?.validate_storage(data)?;
    }
    if data[8] != 0
        || data[9] != wallet[9]
        || data[10] > SIGNER_PREPARED
        || (data[10] == SIGNER_PREPARED && data[12] != 0)
        || ((data[10] == SIGNER_PREPARED) != data[320..352].iter().all(|b| *b == 0))
        || data[11] != 1
        || data[13..24].iter().any(|b| *b != 0)
        || data[24..288] != wallet[24..288]
        || data[288..320] != *parent
        || data[352..KEY_OFFSET].iter().any(|b| *b != 0)
    {
        return Err(BAD_STATE);
    }
    Ok(())
}

/// Native authorities may be unfunded PDAs. Enrollment validates address identity,
/// while execution additionally validates the runtime account and signer privilege.
pub(crate) fn check_native_authority_address(
    key: &[u8],
    program: &Pubkey,
    protected: &[&Pubkey],
) -> ProgramResult {
    if key.len() != 32
        || key.iter().all(|b| *b == 0)
        || key == program
        || protected.iter().any(|address| key == address.as_slice())
    {
        return Err(crate::errors::BAD_POLICY);
    }
    Ok(())
}

pub(crate) fn initialize_native_record(
    record: &AccountInfo,
    parent: &Pubkey,
    wallet: &[u8],
    policy: &Pubkey,
    authority: &[u8],
) -> ProgramResult {
    let mut data = record.try_borrow_mut_data()?;
    if data.len() != NATIVE_SIGNER_LEN || authority.len() != 32 {
        return Err(BAD_STATE);
    }
    if data.iter().any(|b| *b != 0) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    data[..8].copy_from_slice(SIGNER_MAGIC);
    data[9] = wallet[9];
    data[10] = SIGNER_ACTIVE;
    data[11] = 1;
    data[12] = NATIVE_AUTHORITY_MARKER;
    data[24..288].copy_from_slice(&wallet[24..288]);
    data[288..320].copy_from_slice(parent);
    data[320..352].copy_from_slice(policy);
    data[KEY_OFFSET..].copy_from_slice(authority);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn native_record() -> ([u8; NATIVE_SIGNER_LEN], [u8; KEY_OFFSET], Pubkey) {
        let parent = [7; 32];
        let mut wallet = [0; KEY_OFFSET];
        wallet[9] = 250;
        wallet[24..288].fill(9);
        let mut data = [0; NATIVE_SIGNER_LEN];
        data[..8].copy_from_slice(SIGNER_MAGIC);
        data[9] = wallet[9];
        data[10] = SIGNER_ACTIVE;
        data[11] = 1;
        data[12] = NATIVE_AUTHORITY_MARKER;
        data[24..288].copy_from_slice(&wallet[24..288]);
        data[288..320].copy_from_slice(&parent);
        data[320..352].fill(8);
        data[KEY_OFFSET..].fill(6);
        (data, wallet, parent)
    }

    #[test]
    fn native_record_requires_active_or_revoked_immutable_binding() {
        let (mut data, wallet, parent) = native_record();
        assert!(validate_signer_record(&data, &parent, &wallet).is_ok());
        data[10] = SIGNER_REVOKED;
        assert!(validate_signer_record(&data, &parent, &wallet).is_ok());
        for status in [SIGNER_PENDING, SIGNER_PREPARED, 4] {
            data[10] = status;
            assert!(validate_signer_record(&data, &parent, &wallet).is_err());
        }
        for range in [320..352, KEY_OFFSET..NATIVE_SIGNER_LEN] {
            let (mut changed, _, _) = native_record();
            changed[range].fill(0);
            assert!(validate_signer_record(&changed, &parent, &wallet).is_err());
        }
        let (data, _, _) = native_record();
        assert!(validate_signer_record(&data[..NATIVE_SIGNER_LEN - 1], &parent, &wallet).is_err());
        assert!(validate_signer_record(&data, &[5; 32], &wallet).is_err());
        for offset in [8, 11, 13, 24, 352] {
            let mut changed = data;
            changed[offset] ^= 1;
            assert!(validate_signer_record(&changed, &parent, &wallet).is_err());
        }
    }

    #[test]
    fn cryptographic_records_require_a_policy_except_during_mldsa_preparation() {
        let (template, wallet, parent) = native_record();
        let mut data = vec![0; WALLET_LEN];
        data[..KEY_OFFSET].copy_from_slice(&template[..KEY_OFFSET]);
        data[12] = 1;
        data[KEY_OFFSET] = 2;
        for status in [SIGNER_PENDING, SIGNER_ACTIVE, SIGNER_REVOKED] {
            data[10] = status;
            assert!(validate_signer_record(&data, &parent, &wallet).is_ok());
            data[320..352].fill(0);
            assert!(validate_signer_record(&data, &parent, &wallet).is_err());
            data[320..352].fill(8);
        }
        data[12] = 0;
        data[10] = SIGNER_PREPARED;
        assert!(validate_signer_record(&data, &parent, &wallet).is_err());
        data[320..352].fill(0);
        assert!(validate_signer_record(&data, &parent, &wallet).is_ok());
        data[10] = SIGNER_REVOKED;
        assert!(validate_signer_record(&data, &parent, &wallet).is_err());
    }

    #[test]
    fn native_address_cannot_select_protected_custody_or_crypto_roots() {
        let program = [1; 32];
        let protected = [2; 32];
        assert!(check_native_authority_address(&[3; 32], &program, &[&protected]).is_ok());
        for address in [[0; 32], program, protected] {
            assert!(check_native_authority_address(&address, &program, &[&protected]).is_err());
        }
        assert!(Authority::from_byte(NATIVE_AUTHORITY_MARKER).is_err());
        assert_eq!(wallet_len(NATIVE_AUTHORITY_MARKER), None);
        let (mut data, _, _) = native_record();
        data[..8].copy_from_slice(WALLET_MAGIC);
        assert!(validate_wallet(&data).is_err());
    }
}
