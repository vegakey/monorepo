//! Exact byte encoding at the authorization boundary.
//!
//! This module does not verify signatures or authenticate runtime observations.
//! Callers hash the selected domain separator, this header and the exact action,
//! in that order; the verifier must validate that digest in the signed assertion.
//! Scoped grant/account binding additionally requires the production account
//! validators and action resolver. Digest injectivity is not claimed.

pub const CHALLENGE_DOMAIN: &[u8] = b"vegakey-passkey-wallet-v1";
pub const REVOCATION_DOMAIN: &[u8] = b"vegakey-passkey-wallet-revocation-v1";
pub const HEADER_LEN: usize = 115;

/// Logical protocol fields. Hash these named fields in declaration order.
/// Rust may reorder their physical storage; raw struct bytes are not the wire format.
pub struct HeaderParts {
    pub program: [u8; 32],
    pub wallet: [u8; 32],
    pub deployment: [u8; 32],
    pub nonce: [u8; 8],
    pub expiry: [u8; 8],
    pub kind: u8,
    pub action_len: [u8; 2],
}

pub fn challenge_header(
    program: &[u8; 32],
    wallet: &[u8; 32],
    deployment: &[u8; 32],
    nonce: u64,
    expiry: i64,
    kind: u8,
    action_len: u16,
) -> HeaderParts {
    HeaderParts {
        program: *program,
        wallet: *wallet,
        deployment: *deployment,
        nonce: nonce.to_le_bytes(),
        expiry: expiry.to_le_bytes(),
        kind,
        action_len: action_len.to_le_bytes(),
    }
}

/// Compare every enrolled native-authority byte without assuming key equality.
/// The caller must obtain `actual` from the runtime AccountInfo and separately
/// require that same account's is_signer, !executable and !is_owned_by(program).
/// Those runtime facts cannot be established by a pure byte comparator.
pub fn native_key_matches(actual: &[u8; 32], enrolled: &[u8]) -> bool {
    if enrolled.len() != 32 {
        return false;
    }
    let mut i = 0;
    while i < 32 {
        if actual[i] != enrolled[i] {
            return false;
        }
        i += 1;
    }
    true
}

/// Bind an added signer's actual record to the exact signed action prefix.
/// Activation carries only the record; execution carries that record and CPI.
pub fn signer_action_matches(record: &[u8; 32], action: &[u8], activation: bool) -> bool {
    if action.len() < 32 || (activation && action.len() != 32) {
        return false;
    }
    let mut i = 0;
    while i < 32 {
        if record[i] != action[i] {
            return false;
        }
        i += 1;
    }
    true
}
