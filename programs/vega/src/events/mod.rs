//! Versioned lifecycle records. One encoded record is one `sol_log_data` field.
//! Event records below define stable names, discriminators and exact byte layouts.
use pinocchio::pubkey::Pubkey;

pub const EVENT_MAGIC: &[u8; 8] = b"VGEVENT1";
pub const EVENT_VERSION: u8 = 1;
pub const MAX_EVENT_LEN: usize = 162;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum EventKind {
    WalletInitialized = 1,
    WalletActivated = 2,
    RootExecuted = 3,
    // Event tags 4..=9 are retired and must never be reused.
    BatchExecuted = 10,
    SignerChanged = 11,
    SignerUsed = 12,
    SignerClosed = 19,
    SubaccountChanged = 40,
    SubaccountExecuted = 41,
}

/// Only public state and action summaries belong here. Proofs, signatures,
/// client JSON, origin strings and uploaded content are never event fields.
pub enum Event<'a> {
    SubaccountChanged {
        wallet: &'a Pubkey,
        nonce: u64,
        subaccount: &'a Pubkey,
        vault: &'a Pubkey,
        enabled: bool,
    },
    SubaccountExecuted {
        wallet: &'a Pubkey,
        nonce: u64,
        subaccount: &'a Pubkey,
        target: &'a Pubkey,
        action_hash: &'a [u8; 32],
        account_count: u8,
        data_len: u16,
    },
    SignerChanged {
        wallet: &'a Pubkey,
        nonce: u64,
        signer: &'a Pubkey,
        status: u8,
    },
    SignerUsed {
        wallet: &'a Pubkey,
        nonce: u64,
        signer: &'a Pubkey,
        operation: u8,
    },
    SignerClosed {
        wallet: &'a Pubkey,
        nonce: u64,
        signer: &'a Pubkey,
        lamports: u64,
    },
    BatchExecuted {
        wallet: &'a Pubkey,
        nonce: u64,
        action_hash: &'a [u8; 32],
        instruction_count: u8,
        account_count: u8,
    },
    WalletInitialized {
        wallet: &'a Pubkey,
        vault: &'a Pubkey,
        algorithm: u8,
        origin_mode: u8,
        policy: &'a [u8; 32],
    },
    WalletActivated {
        wallet: &'a Pubkey,
        nonce: u64,
        genesis: &'a [u8; 32],
        policy: &'a [u8; 32],
    },
    RootExecuted {
        wallet: &'a Pubkey,
        nonce: u64,
        target: &'a Pubkey,
        action_hash: &'a [u8; 32],
        account_count: u8,
        data_len: u16,
    },
}

impl Event<'_> {
    pub fn kind(&self) -> EventKind {
        match self {
            Self::SubaccountChanged { .. } => EventKind::SubaccountChanged,
            Self::SubaccountExecuted { .. } => EventKind::SubaccountExecuted,
            Self::SignerChanged { .. } => EventKind::SignerChanged,
            Self::SignerUsed { .. } => EventKind::SignerUsed,
            Self::SignerClosed { .. } => EventKind::SignerClosed,
            Self::BatchExecuted { .. } => EventKind::BatchExecuted,
            Self::WalletInitialized { .. } => EventKind::WalletInitialized,
            Self::WalletActivated { .. } => EventKind::WalletActivated,
            Self::RootExecuted { .. } => EventKind::RootExecuted,
        }
    }

    /// Fixed stack storage and explicit byte copies work without an SBF allocator.
    pub fn encode(&self) -> EncodedEvent {
        let mut out = EncodedEvent {
            bytes: [0; MAX_EVENT_LEN],
            len: 0,
        };
        out.put(EVENT_MAGIC);
        out.put(&[EVENT_VERSION, self.kind() as u8]);
        match self {
            Self::SubaccountChanged {
                wallet,
                nonce,
                subaccount,
                vault,
                enabled,
            } => {
                out.wallet_nonce(wallet, *nonce);
                out.put(*subaccount);
                out.put(*vault);
                out.put(&[u8::from(*enabled)]);
            }
            Self::SubaccountExecuted {
                wallet,
                nonce,
                subaccount,
                target,
                action_hash,
                account_count,
                data_len,
            } => {
                out.wallet_nonce(wallet, *nonce);
                out.put(*subaccount);
                out.put(*target);
                out.put(*action_hash);
                out.put(&[*account_count]);
                out.put(&data_len.to_le_bytes());
            }
            Self::SignerChanged {
                wallet,
                nonce,
                signer,
                status,
            } => {
                out.wallet_nonce(wallet, *nonce);
                out.put(*signer);
                out.put(&[*status]);
            }
            Self::SignerUsed {
                wallet,
                nonce,
                signer,
                operation,
            } => {
                out.wallet_nonce(wallet, *nonce);
                out.put(*signer);
                out.put(&[*operation]);
            }
            Self::SignerClosed {
                wallet,
                nonce,
                signer,
                lamports,
            } => {
                out.wallet_nonce(wallet, *nonce);
                out.put(*signer);
                out.put(&lamports.to_le_bytes());
            }
            Self::BatchExecuted {
                wallet,
                nonce,
                action_hash,
                instruction_count,
                account_count,
            } => {
                out.wallet_nonce(wallet, *nonce);
                out.put(*action_hash);
                out.put(&[*instruction_count, *account_count]);
            }
            Self::WalletInitialized {
                wallet,
                vault,
                algorithm,
                origin_mode,
                policy,
            } => {
                out.put(*wallet);
                out.put(*vault);
                out.put(&[*algorithm, *origin_mode]);
                out.put(*policy);
            }
            Self::WalletActivated {
                wallet,
                nonce,
                genesis,
                policy,
            } => {
                out.wallet_nonce(wallet, *nonce);
                out.put(*genesis);
                out.put(*policy);
            }
            Self::RootExecuted {
                wallet,
                nonce,
                target,
                action_hash,
                account_count,
                data_len,
            } => {
                out.wallet_nonce(wallet, *nonce);
                out.put(*target);
                out.put(*action_hash);
                out.put(&[*account_count]);
                out.put(&data_len.to_le_bytes());
            }
        }
        out
    }

    pub(crate) fn emit(&self) {
        let encoded = self.encode();
        pinocchio::log::sol_log_data(&[encoded.as_ref()]);
    }
}

pub struct EncodedEvent {
    bytes: [u8; MAX_EVENT_LEN],
    len: usize,
}
impl EncodedEvent {
    fn put(&mut self, bytes: &[u8]) {
        self.bytes[self.len..self.len + bytes.len()].copy_from_slice(bytes);
        self.len += bytes.len();
    }
    fn wallet_nonce(&mut self, wallet: &Pubkey, nonce: u64) {
        self.put(wallet);
        self.put(&nonce.to_le_bytes());
    }
}
impl AsRef<[u8]> for EncodedEvent {
    fn as_ref(&self) -> &[u8] {
        &self.bytes[..self.len]
    }
}
