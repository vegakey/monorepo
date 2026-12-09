//! Scalar root-authorization freshness rules, shared by validation and signing.

/// Revocations use the root-only owner sequence and signing domain.
pub fn is_revocation(kind: u8) -> bool {
    (kind == 13) | (kind == 19) | (kind == 21)
}

/// Classify freshness: 0 accepts, 1 is BAD_NONCE, and 2 is EXPIRED.
/// Both counters need room, including the counter not selected for matching.
/// BAD_NONCE takes precedence over EXPIRED; expiry equal to now is valid.
pub fn root_nonce_status(
    global: u64,
    owner: u64,
    nonce: u64,
    expiry: i64,
    now: i64,
    kind: u8,
) -> u8 {
    if global == u64::MAX || owner == u64::MAX {
        return 1;
    }
    let expected = if is_revocation(kind) { owner } else { global };
    if nonce != expected {
        return 1;
    }
    if expiry < now {
        return 2;
    }
    0
}
