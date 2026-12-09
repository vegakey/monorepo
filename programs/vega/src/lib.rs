//! Immutable passkey wallet. Rust byte parsers define state, wire and event layouts.
#![cfg_attr(target_os = "solana", no_std)]

pub mod auth;
pub mod auth_binding;
pub mod authority;
pub mod entrypoint;
pub mod errors;
pub mod es256;
pub mod events;
pub mod instructions;
pub mod permissions;
pub mod state;
pub mod wire;

pub use entrypoint::process_instruction;
