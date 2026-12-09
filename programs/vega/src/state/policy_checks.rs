//! Scalar authorization boundaries shared with the formal verification target.

/// Grants include their start time and exclude their expiry time.
pub fn within_validity_window(now: i64, valid_from: i64, valid_until: i64) -> bool {
    now >= valid_from && now < valid_until
}

/// Zero limits require canonical zero state; bounded counters cannot exceed them.
pub fn counter_is_valid(value: u64, limit: u64) -> bool {
    !((limit == 0 && value != 0) || (limit != 0 && value > limit))
}
