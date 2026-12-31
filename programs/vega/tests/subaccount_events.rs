//! Independent lifecycle bytes bind the parent and isolated subaccount vault.
use vegakey_passkey_wallet::events::Event;

#[test]
fn subaccount_events_bind_state_address_vault_nonce_and_execution() {
    let wallet = [1; 32];
    let record = [2; 32];
    let vault = [3; 32];
    let target = [4; 32];
    let action_hash = [5; 32];
    let nonce = 0x0807_0605_0403_0201;
    let mut changed = b"VGEVENT1\x01\x28".to_vec();
    changed.extend_from_slice(&wallet);
    changed.extend_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
    changed.extend_from_slice(&record);
    changed.extend_from_slice(&vault);
    changed.push(0);
    assert_eq!(
        Event::SubaccountChanged {
            wallet: &wallet,
            nonce,
            subaccount: &record,
            vault: &vault,
            enabled: false,
        }
        .encode()
        .as_ref(),
        changed
    );
    let mut executed = b"VGEVENT1\x01\x29".to_vec();
    executed.extend_from_slice(&wallet);
    executed.extend_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
    executed.extend_from_slice(&record);
    executed.extend_from_slice(&target);
    executed.extend_from_slice(&action_hash);
    executed.extend_from_slice(&[16, 0, 4]);
    assert_eq!(
        Event::SubaccountExecuted {
            wallet: &wallet,
            nonce,
            subaccount: &record,
            target: &target,
            action_hash: &action_hash,
            account_count: 16,
            data_len: 1024,
        }
        .encode()
        .as_ref(),
        executed
    );
}
