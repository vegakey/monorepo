//! Independent fixtures for the public v1 log format and little-endian fields.
use vegakey_passkey_wallet::events::{Event, EventKind, MAX_EVENT_LEN};

const WALLET: [u8; 32] = [0x11; 32];
const VAULT: [u8; 32] = [0x22; 32];
const KEY: [u8; 32] = [0x33; 32];
const HASH: [u8; 32] = [0x55; 32];
const NONCE: u64 = 0x0807_0605_0403_0201;
const NONCE_BYTES: &[u8] = &[1, 2, 3, 4, 5, 6, 7, 8];
const BUDGET: u64 = 0x1817_1615_1413_1211;
const BUDGET_BYTES: &[u8] = &[17, 18, 19, 20, 21, 22, 23, 24];

fn fixture(event: Event<'_>, kind: u8, len: usize, fields: &[&[u8]]) {
    let mut expected = b"VGEVENT1\x01".to_vec();
    expected.push(kind);
    for field in fields {
        expected.extend_from_slice(field);
    }
    assert_eq!(expected.len(), len, "invalid independent fixture");
    let encoded = event.encode();
    assert_eq!(encoded.as_ref(), expected, "kind {kind}");
    assert_eq!(event.kind() as u8, kind);
    assert!(len <= MAX_EVENT_LEN);
}

#[test]
fn signer_lifecycle_records_bind_the_account_and_consumed_wallet_nonce() {
    for status in 0..=2 {
        fixture(
            Event::SignerChanged {
                wallet: &WALLET,
                nonce: NONCE,
                signer: &KEY,
                status,
            },
            11,
            83,
            &[&WALLET, NONCE_BYTES, &KEY, &[status]],
        );
    }
    for operation in [16, 17] {
        fixture(
            Event::SignerUsed {
                wallet: &WALLET,
                nonce: NONCE,
                signer: &KEY,
                operation,
            },
            12,
            83,
            &[&WALLET, NONCE_BYTES, &KEY, &[operation]],
        );
    }
    fixture(
        Event::SignerClosed {
            wallet: &WALLET,
            nonce: NONCE,
            signer: &KEY,
            lamports: BUDGET,
        },
        19,
        90,
        &[&WALLET, NONCE_BYTES, &KEY, BUDGET_BYTES],
    );
}

#[test]
fn wallet_lifecycle_layouts_are_fixed_and_include_the_consumed_nonce() {
    fixture(
        Event::BatchExecuted {
            wallet: &WALLET,
            nonce: NONCE,
            action_hash: &HASH,
            instruction_count: 16,
            account_count: 64,
        },
        10,
        84,
        &[&WALLET, NONCE_BYTES, &HASH, &[16, 64]],
    );
    fixture(
        Event::WalletInitialized {
            wallet: &WALLET,
            vault: &VAULT,
            algorithm: 1,
            origin_mode: 1,
            policy: &HASH,
        },
        1,
        108,
        &[&WALLET, &VAULT, &[1, 1], &HASH],
    );
    fixture(
        Event::WalletActivated {
            wallet: &WALLET,
            nonce: NONCE,
            genesis: &VAULT,
            policy: &HASH,
        },
        2,
        114,
        &[&WALLET, NONCE_BYTES, &VAULT, &HASH],
    );
    fixture(
        Event::RootExecuted {
            wallet: &WALLET,
            nonce: NONCE,
            target: &VAULT,
            action_hash: &HASH,
            account_count: 16,
            data_len: 1024,
        },
        3,
        117,
        &[&WALLET, NONCE_BYTES, &VAULT, &HASH, &[16], &[0, 4]],
    );
}

#[test]
fn event_discriminators_are_unique_and_do_not_follow_instruction_tags() {
    assert_eq!(
        [
            EventKind::WalletInitialized as u8,
            EventKind::WalletActivated as u8,
            EventKind::RootExecuted as u8,
            EventKind::BatchExecuted as u8,
            EventKind::SignerChanged as u8,
            EventKind::SignerUsed as u8,
            EventKind::SignerClosed as u8,
            EventKind::SubaccountChanged as u8,
            EventKind::SubaccountExecuted as u8,
        ],
        [1, 2, 3, 10, 11, 12, 19, 40, 41]
    );
}
