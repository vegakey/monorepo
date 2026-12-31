//! Byte-level policy decisions shared by canonical decoding and execution.
//!
//! This module has no runtime dependencies. Its inputs are the actual policy
//! records and requested keys/data, so capture does not replace authorization
//! facts with caller-supplied Boolean conclusions.

/// An exact token rule index is 0..8; 8 denotes wildcard authorization and 9 denial.
pub const TOKEN_WILDCARD: usize = 8;
pub const TOKEN_DENIED: usize = 9;

fn equal_range(a: &[u8], start_a: usize, b: &[u8], start_b: usize, len: usize) -> bool {
    if start_a > a.len() || len > a.len() - start_a || start_b > b.len() || len > b.len() - start_b
    {
        return false;
    }
    let mut i = 0;
    while i < len {
        if a[start_a + i] != b[start_b + i] {
            return false;
        }
        i += 1;
    }
    true
}

fn less_range(a: &[u8], left: usize, right: usize, len: usize) -> bool {
    if left > a.len() || len > a.len() - left || right > a.len() || len > a.len() - right {
        return false;
    }
    let mut i = 0;
    while i < len {
        if a[left + i] != a[right + i] {
            return a[left + i] < a[right + i];
        }
        i += 1;
    }
    false
}

/// Canonical trusted bodies have 1..8 sorted, non-overlapping 41-byte records.
pub fn trusted_records_canonical(records: &[u8]) -> bool {
    if records.len() == 0 || records.len() > 8 * 41 || records.len() % 41 != 0 {
        return false;
    }
    let count = records.len() / 41;
    let mut i = 0;
    while i < count {
        let at = i * 41;
        let len = records[at + 32] as usize;
        if len > 8 {
            return false;
        }
        let mut padding = len;
        while padding < 8 {
            if records[at + 33 + padding] != 0 {
                return false;
            }
            padding += 1;
        }
        if i > 0 && !less_range(records, (i - 1) * 41, at, 41) {
            return false;
        }
        let mut j = 0;
        while j < i {
            let before = j * 41;
            if equal_range(records, before, records, at, 32) {
                let prior_len = records[before + 32] as usize;
                let common_len = if prior_len < len { prior_len } else { len };
                if equal_range(records, before + 33, records, at + 33, common_len) {
                    return false;
                }
            }
            j += 1;
        }
        i += 1;
    }
    true
}

/// Full execution accepts any target. Trusted mode requires an exact program
/// and a matching instruction prefix; other modes reject. The parser establishes
/// canonical ordering/non-overlap once, before execution traverses the calls.
pub fn trusted_target_allowed(mode: u8, records: &[u8], program: &[u8; 32], data: &[u8]) -> bool {
    if mode == 2 {
        return true;
    }
    if mode != 1 || records.len() > 8 * 41 || records.len() % 41 != 0 {
        return false;
    }
    let count = records.len() / 41;
    let mut i = 0;
    while i < count {
        let at = i * 41;
        let len = records[at + 32] as usize;
        if len > 8 {
            return false;
        }
        if len <= data.len()
            && equal_range(records, at, program, 0, 32)
            && equal_range(records, at + 33, data, 0, len)
        {
            return true;
        }
        i += 1;
    }
    false
}

/// Any owners has an empty body; explicit owners has 1..8 sorted unique keys.
pub fn recipients_canonical(kind: u8, records: &[u8]) -> bool {
    if kind == 0 {
        return records.len() == 0;
    }
    if kind != 1 || records.len() == 0 || records.len() > 8 * 32 || records.len() % 32 != 0 {
        return false;
    }
    let count = records.len() / 32;
    let mut i = 1;
    while i < count {
        if !less_range(records, (i - 1) * 32, i * 32, 32) {
            return false;
        }
        i += 1;
    }
    true
}

/// Matches the SOL destination address or token destination owner exactly.
pub fn recipient_allowed(kind: u8, records: &[u8], key: &[u8; 32]) -> bool {
    if kind == 0 {
        return true;
    }
    if kind != 1 || records.len() > 8 * 32 || records.len() % 32 != 0 {
        return false;
    }
    let count = records.len() / 32;
    let mut i = 0;
    while i < count {
        if equal_range(records, i * 32, key, 0, 32) {
            return true;
        }
        i += 1;
    }
    false
}

/// Checks token selector, exact program/mint ordering, limits and program mask.
pub fn token_rules_canonical(selector: u8, program_mask: u8, records: &[u8]) -> bool {
    if records.len() > 8 * 42 || records.len() % 42 != 0 || program_mask & !3 != 0 {
        return false;
    }
    let count = records.len() / 42;
    let mut mask = 0;
    let mut i = 0;
    while i < count {
        let at = i * 42;
        let kind = records[at];
        if kind > 1 || (i > 0 && !less_range(records, (i - 1) * 42, at, 33)) {
            return false;
        }
        let limit_kind = records[at + 33];
        let mut nonzero = false;
        let mut j = 0;
        while j < 8 {
            if records[at + 34 + j] != 0 {
                nonzero = true;
            }
            j += 1;
        }
        if !((limit_kind == 1 && !nonzero) || (limit_kind == 2 && nonzero)) {
            return false;
        }
        mask |= 1 << kind;
        i += 1;
    }
    (selector == 0 && count == 0 && program_mask == 0)
        || (selector == 1 && count > 0 && program_mask == mask)
        || (selector == 2 && count == 0 && program_mask != 0)
}

/// Returns the exact matching rule index, wildcard authorization, or denial.
/// Wrapped SOL always requires an exact program/mint rule.
pub fn token_rule_index(
    selector: u8,
    program_mask: u8,
    records: &[u8],
    kind: u8,
    mint: &[u8; 32],
    native_mint: &[u8; 32],
) -> usize {
    if kind > 1
        || records.len() > 8 * 42
        || records.len() % 42 != 0
        || selector == 0
        || selector > 2
        || program_mask & (1 << kind) == 0
    {
        return TOKEN_DENIED;
    }
    if selector == 1 {
        let count = records.len() / 42;
        let mut i = 0;
        while i < count {
            let at = i * 42;
            if records[at] == kind && equal_range(records, at + 1, mint, 0, 32) {
                return i;
            }
            i += 1;
        }
        return TOKEN_DENIED;
    }
    if equal_range(mint, 0, native_mint, 0, 32) {
        TOKEN_DENIED
    } else {
        TOKEN_WILDCARD
    }
}
