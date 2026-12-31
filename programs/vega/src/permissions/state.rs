//! Compatibility exports for permission callers. Account definitions live in `crate::state`.
pub use crate::state::{
    control, control_key, policy, policy_hash, policy_key, put, CONTROL_LEN, CONTROL_MAGIC,
    CONTROL_SEED, POLICY_LEN, POLICY_MAGIC, POLICY_SEED,
};
