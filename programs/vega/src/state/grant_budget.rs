//! Grant counter transitions shared by transaction and asset budget charging.

/// Charge a bounded counter exactly once, or leave it unchanged on rejection.
/// Unlimited counters are preserved. Callers validate the complete invocation
/// before committing these working counters to the grant account.
pub fn charge_budget(remaining: &mut u64, amount: u64, limited: bool) -> bool {
    if !limited {
        return true;
    }
    if amount > *remaining {
        return false;
    }
    *remaining -= amount;
    true
}
