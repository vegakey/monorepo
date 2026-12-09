//! Check the byte wrapper and Solana error mapping outside the scalar proof.
use vegakey_passkey_wallet::{
    errors::{BAD_NONCE, EXPIRED},
    state::{check_root_nonce, is_revocation, KEY_OFFSET, OWNER_SEQUENCE_OFFSET},
};

fn wallet_data(global: u64, owner: u64) -> [u8; KEY_OFFSET] {
    let mut data = [0xa5; KEY_OFFSET];
    data[16..24].copy_from_slice(&global.to_le_bytes());
    data[OWNER_SEQUENCE_OFFSET..OWNER_SEQUENCE_OFFSET + 8].copy_from_slice(&owner.to_le_bytes());
    data
}

#[test]
fn byte_wrapper_selects_the_documented_lane_for_every_instruction_byte() {
    let data = wallet_data(11, 7);
    for kind in u8::MIN..=u8::MAX {
        let revocation = [13, 19, 21].contains(&kind);
        assert_eq!(is_revocation(kind), revocation, "kind {kind}");
        let (selected, other) = if revocation { (7, 11) } else { (11, 7) };
        assert_eq!(check_root_nonce(&data, selected, 0, 0, kind), Ok(()));
        assert_eq!(check_root_nonce(&data, other, 0, 0, kind), Err(BAD_NONCE));
    }
}

#[test]
fn both_lanes_need_room_and_bad_nonce_precedes_expiry() {
    for (global, owner) in [(u64::MAX, 7), (11, u64::MAX), (u64::MAX, u64::MAX)] {
        let data = wallet_data(global, owner);
        for kind in [2, 13, 19, 21] {
            let nonce = if kind == 2 { global } else { owner };
            assert_eq!(check_root_nonce(&data, nonce, -1, 0, kind), Err(BAD_NONCE));
        }
    }
    let data = wallet_data(11, 7);
    assert_eq!(check_root_nonce(&data, 10, -1, 0, 2), Err(BAD_NONCE));
    assert_eq!(check_root_nonce(&data, 11, -1, 0, 2), Err(EXPIRED));
    assert_eq!(check_root_nonce(&data, 7, -1, 0, 13), Err(EXPIRED));
}

#[test]
fn expiry_is_inclusive_and_uses_signed_timestamps() {
    let data = wallet_data(u64::MAX - 1, u64::MAX - 2);
    for now in [i64::MIN, -1, 0, i64::MAX] {
        assert_eq!(check_root_nonce(&data, u64::MAX - 1, now, now, 2), Ok(()));
        assert_eq!(check_root_nonce(&data, u64::MAX - 2, now, now, 13), Ok(()));
    }
    assert_eq!(
        check_root_nonce(&data, u64::MAX - 1, i64::MIN, i64::MAX, 2),
        Err(EXPIRED)
    );
    assert_eq!(
        check_root_nonce(&data, u64::MAX - 1, i64::MAX, i64::MIN, 2),
        Ok(())
    );
}
