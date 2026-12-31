//! Scalar direct-transfer postconditions and scoped-grant execution gates.

/// Both sides of a transfer must fit their unsigned 64-bit balances.
pub fn transfer_can_fit(source: u64, destination: u64, amount: u64) -> bool {
    amount <= source && destination <= u64::MAX - amount
}

/// Recognize the exact requested debit and credit without wrapping arithmetic.
/// Zero checks the unchanged balances; transfer authorization rejects it earlier.
pub fn transfer_balances_match(
    source: u64,
    destination: u64,
    amount: u64,
    after_source: u64,
    after_destination: u64,
) -> bool {
    if amount > source || destination > u64::MAX - amount {
        return false;
    }
    after_source == source - amount && after_destination == destination + amount
}

/// Canonical active signer and policy states are both encoded as one.
pub fn grant_state_allowed(
    signer_status: u8,
    policy_status: u8,
    enrolled_epoch: u64,
    current_epoch: u64,
) -> bool {
    signer_status == 1 && policy_status == 1 && enrolled_epoch == current_epoch
}

/// Match the policy's replay lane and leave room to advance both counters.
pub fn scoped_sequence_valid(supplied: u64, stored: u64, global: u64) -> bool {
    supplied == stored && supplied != u64::MAX && global != u64::MAX
}
