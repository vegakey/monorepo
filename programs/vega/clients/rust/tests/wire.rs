use solana_address::Address;
use solana_instruction::AccountMeta;
use vegakey_passkey_wallet_client::{instructions::*, types::*};
fn address(n: u8) -> Address {
    Address::new_from_array([n; 32])
}

#[test]
fn raw_remainder_and_runtime_program_address() {
    let inline = InlineInitializeMultiOrigin {
        program_address: address(9),
        wallet: address(2),
    }
    .instruction(InlineInitializeMultiOriginInstructionArgs {
        initialization_payload: vec![8, 9, 10].into(),
    });
    assert_eq!(inline.program_id, address(9));
    assert_eq!(inline.data, vec![135, 8, 9, 10]);
    let root = InlineActivate {
        program_address: address(1),
        wallet: address(2),
    }
    .instruction(InlineActivateInstructionArgs {
        authorization_payload: vec![7, 8].into(),
    });
    assert_eq!(root.data, vec![137, 7, 8]);
}

#[test]
fn caller_owned_account_tail_is_preserved() {
    let tail = vec![
        AccountMeta::new(address(4), false),
        AccountMeta::new_readonly(address(7), false),
        AccountMeta::new(address(4), false),
        AccountMeta::new_readonly(address(8), false),
    ];
    let ix = InlineExecute {
        program_address: address(1),
        wallet: address(2),
    }
    .instruction_with_remaining_accounts(
        InlineExecuteInstructionArgs {
            authorization_payload: vec![7, 9].into(),
        },
        &tail,
    );
    assert_eq!(ix.data, vec![130, 7, 9]);
    assert_eq!(&ix.accounts[1..], &tail);
    assert!(!ix.accounts[1].is_signer);
}

#[test]
fn little_endian_authorization_and_u16_envelope_lengths() {
    let wire = AuthorizationEs256 {
        nonce: 8,
        expiry: -1,
        action: vec![9, 10].into(),
        authenticator_length: 37,
        authenticator_data: [5; 37],
        client_data_json: vec![123].into(),
        signature: [7; 64],
    };
    let bytes = borsh::to_vec(&wire).unwrap();
    assert_eq!(&bytes[..8], &8u64.to_le_bytes());
    assert_eq!(&bytes[8..16], &(-1i64).to_le_bytes());
    assert_eq!(&bytes[16..22], &[2, 0, 9, 10, 37, 0]);
    assert_eq!(bytes.len(), 16 + 2 + 2 + 2 + 37 + 2 + 1 + 64);
}

#[test]
fn strict_event_decoding_rejects_malformed_records() {
    let mut bytes = vec![0; 114];
    bytes[..8].copy_from_slice(b"VGEVENT1");
    bytes[8] = 1;
    bytes[9] = 2;
    bytes[42..50].copy_from_slice(&0x0102030405060708u64.to_le_bytes());
    assert_eq!(
        WalletActivatedEventRecord::from_bytes(&bytes)
            .unwrap()
            .consumed_nonce,
        0x0102030405060708
    );
    for (offset, value) in [(0, 0), (8, 2), (9, 255)] {
        let mut bad = bytes.clone();
        bad[offset] = value;
        assert!(WalletActivatedEventRecord::from_bytes(&bad).is_err());
    }
    assert!(WalletActivatedEventRecord::from_bytes(&bytes[..113]).is_err());
    bytes.push(0);
    assert!(WalletActivatedEventRecord::from_bytes(&bytes).is_err());
}

#[test]
fn falcon_wallet_is_distinct_from_large_wallet_despite_shared_magic() {
    use vegakey_passkey_wallet_client::accounts::{FalconWallet, Wallet};
    let mut data = vec![0; 1440];
    data[..8].copy_from_slice(b"VGWAL001");
    data[11] = 1;
    data[12] = 2;
    data[384..1408].fill(7);
    data[1408..1440].fill(8);
    let wallet = FalconWallet::from_bytes(&data).unwrap();
    assert_eq!(wallet.prepared_verifying_key, [7; 1024]);
    assert_eq!(wallet.raw_public_key_hash, [8; 32]);
    assert!(Wallet::from_bytes(&data).is_err());
    assert!(FalconWallet::from_bytes(&data[..1439]).is_err());
    data.push(0);
    assert!(FalconWallet::from_bytes(&data).is_err());
    data.resize(20928, 0);
    assert!(Wallet::from_bytes(&data).is_err());
    assert!(FalconWallet::from_bytes(&data).is_err());
    for algorithm in [0, 1] {
        data[12] = algorithm;
        assert!(Wallet::from_bytes(&data).is_ok());
    }
}

#[test]
fn wallet_reserved_bytes_are_zero_and_owner_sequence_keeps_its_offset() {
    use vegakey_passkey_wallet_client::accounts::{FalconWallet, Wallet};
    for (size, algorithm) in [(20928, 0), (20928, 1), (1440, 2)] {
        let mut bytes = vec![0; size];
        bytes[..8].copy_from_slice(b"VGWAL001");
        bytes[11] = 1;
        bytes[12] = algorithm;
        bytes[368..376].copy_from_slice(&123u64.to_le_bytes());
        if algorithm == 2 {
            let wallet = FalconWallet::from_bytes(&bytes).unwrap();
            assert_eq!(wallet.reserved10, 0);
            assert_eq!(wallet.reserved288, [0; 80]);
            assert_eq!(wallet.owner_sequence, 123);
        } else {
            let wallet = Wallet::from_bytes(&bytes).unwrap();
            assert_eq!(wallet.reserved10, 0);
            assert_eq!(wallet.reserved288, [0; 80]);
            assert_eq!(wallet.owner_sequence, 123);
        }
        for offset in std::iter::once(10).chain(288..368) {
            let mut bad = bytes.clone();
            bad[offset] = 1;
            assert!(Wallet::from_bytes(&bad).is_err());
            assert!(FalconWallet::from_bytes(&bad).is_err());
        }
    }
}

#[test]
fn falcon_initialization_tags_and_fixed_signature_wire_size() {
    let inline = InlineInitializeFalcon512 {
        program_address: address(1),
        wallet: address(2),
    }
    .instruction(InlineInitializeFalcon512InstructionArgs {
        initialization_payload: vec![9, 8].into(),
    });
    assert_eq!(inline.data, vec![139, 9, 8]);
    assert_eq!(inline.accounts, vec![AccountMeta::new(address(2), true)]);
    let wire = AuthorizationFalcon512 {
        nonce: 8,
        expiry: -1,
        action: vec![].into(),
        authenticator_length: 37,
        authenticator_data: [5; 37],
        client_data_json: vec![123].into(),
        signature: [0x39; 666],
    };
    assert_eq!(
        borsh::to_vec(&wire).unwrap().len(),
        16 + 2 + 2 + 37 + 2 + 1 + 666
    );
    let mut event = vec![0; 108];
    event[..8].copy_from_slice(b"VGEVENT1");
    event[8] = 1;
    event[9] = 1;
    event[74] = 2;
    event[75] = 1;
    assert_eq!(
        WalletInitializedEventRecord::from_bytes(&event)
            .unwrap()
            .algorithm,
        2
    );
    event[74] = 3;
    assert!(WalletInitializedEventRecord::from_bytes(&event).is_err());
}

#[test]
fn signer_wire_accounts_actions_and_events() {
    use vegakey_passkey_wallet_client::accounts::{FalconSigner, Signer};
    let tail = vec![
        AccountMeta::new(address(4), false),
        AccountMeta::new_readonly(address(7), false),
    ];
    let inline = InlineExecuteSignerBatch {
        program_address: address(1),
        wallet: address(2),
        signer: address(8),
    }
    .instruction_with_remaining_accounts(
        InlineExecuteSignerBatchInstructionArgs {
            authorization_payload: vec![7, 9].into(),
        },
        &tail,
    );
    assert_eq!(inline.data, vec![145, 7, 9]);
    assert_eq!(&inline.accounts[2..], &tail);
    for (size, algorithm) in [(20928, 0), (20928, 1), (1440, 2)] {
        let mut bytes = vec![0; size];
        bytes[..8].copy_from_slice(b"VGSIG001");
        bytes[11] = 1;
        bytes[12] = algorithm;
        bytes[320..352].fill(10);
        if algorithm == 2 {
            assert!(FalconSigner::from_bytes(&bytes).is_ok());
            assert!(Signer::from_bytes(&bytes).is_err());
        } else {
            assert!(Signer::from_bytes(&bytes).is_ok());
            assert!(FalconSigner::from_bytes(&bytes).is_err());
        }
        let mut unscoped = bytes.clone();
        unscoped[320..352].fill(0);
        assert!(Signer::from_bytes(&unscoped).is_err());
        assert!(FalconSigner::from_bytes(&unscoped).is_err());
        if algorithm == 0 {
            unscoped[10] = 3;
            assert!(Signer::from_bytes(&unscoped).is_ok());
        }
        bytes[16] = 1;
        assert!(Signer::from_bytes(&bytes).is_err());
        assert!(FalconSigner::from_bytes(&bytes).is_err());
    }
    let mut event = vec![0; 83];
    event[..8].copy_from_slice(b"VGEVENT1");
    event[8] = 1;
    event[9] = 11;
    event[82] = 2;
    assert_eq!(
        SignerChangedEventRecord::from_bytes(&event).unwrap().status,
        2
    );
    event[9] = 12;
    event[82] = 17;
    assert_eq!(
        SignerUsedEventRecord::from_bytes(&event).unwrap().operation,
        17
    );
    event[82] = 14;
    assert!(SignerUsedEventRecord::from_bytes(&event).is_err());
}

#[test]
fn permission_state_layouts_and_parent_binding_are_strict() {
    use vegakey_passkey_wallet_client::accounts::{PermissionControl, PermissionPolicy};
    let mut control = vec![0; 64];
    control[..8].copy_from_slice(b"VGGC0001");
    control[8] = 1;
    control[16..48].fill(2);
    control[48..56].copy_from_slice(&9u64.to_le_bytes());
    assert_eq!(PermissionControl::from_bytes(&control).unwrap().epoch, 9);
    for offset in [0, 8, 10, 56, 63] {
        let mut bad = control.clone();
        bad[offset] = 255;
        assert!(PermissionControl::from_bytes(&bad).is_err());
    }
    let mut bytes = vec![0; 1536];
    bytes[..8].copy_from_slice(b"VGGRT001");
    bytes[8] = 1;
    bytes[9] = 1;
    bytes[11] = 1;
    bytes[12..14].copy_from_slice(&26u16.to_le_bytes());
    bytes[16..48].fill(2);
    bytes[56..88].fill(8);
    bytes[96..104].copy_from_slice(&1000i64.to_le_bytes());
    bytes[256] = 3;
    bytes[257] = 2;
    bytes[266..274].copy_from_slice(&1000i64.to_le_bytes());
    let policy = PermissionPolicy::from_bytes(&bytes).unwrap();
    assert!(policy.validate_parents(&[2; 32], &[8; 32], &[10; 32], &[10; 32], 1, &[2; 32], 0));
    assert!(!policy.validate_parents(&[3; 32], &[8; 32], &[10; 32], &[10; 32], 1, &[2; 32], 0));
    assert!(!policy.validate_parents(&[2; 32], &[8; 32], &[10; 32], &[11; 32], 1, &[2; 32], 0));
    for offset in [
        0, 8, 9, 11, 12, 14, 15, 88, 96, 112, 120, 128, 136, 192, 240, 256, 257, 290, 291, 1535,
    ] {
        let mut bad = bytes.clone();
        bad[offset] = 255;
        assert!(
            PermissionPolicy::from_bytes(&bad).is_err(),
            "offset {offset}"
        );
    }
    assert!(PermissionPolicy::from_bytes(&bytes[..1535]).is_err());
}

#[test]
fn batch_counts_extend_past_root_and_scoped_caps_with_u8_encoding() {
    for count in [9, 17, 255] {
        let action = BatchAction {
            table_count: 1,
            table_hash: [4; 32],
            instructions: vec![
                BatchActionInstruction {
                    program_index: 0,
                    accounts: vec![].into(),
                    data: vec![].into(),
                };
                count
            ]
            .into(),
        };
        let bytes = borsh::to_vec(&action).unwrap();
        assert_eq!(bytes[33], count as u8);
        assert_eq!(bytes.len(), 34 + count * 4);
        assert_eq!(borsh::from_slice::<BatchAction>(&bytes).unwrap(), action);
        let scoped = SignerBatchAction {
            signer: [8; 32],
            action,
        };
        let scoped_bytes = borsh::to_vec(&scoped).unwrap();
        assert_eq!(&scoped_bytes[32..], &bytes);
        assert_eq!(
            borsh::from_slice::<SignerBatchAction>(&scoped_bytes).unwrap(),
            scoped
        );
        if count == 255 {
            let mut too_many = scoped.action;
            too_many.instructions = vec![too_many.instructions[0].clone(); 256].into();
            assert!(borsh::to_vec(&too_many).is_err());
        }
    }
}

#[test]
fn current_v3_policy_fixtures_preserve_bytes_and_reserved_counters() {
    use vegakey_passkey_wallet_client::accounts::PermissionPolicy;
    // TypeScript generation tests compare V3 fixtures with the canonical SDK compiler.
    let fixtures = include_str!("fixtures/permission-policies.txt");
    let header = 26;
    assert_eq!(fixtures.lines().count(), 5);
    for line in fixtures.lines() {
        let (name, hex) = line.split_once('|').unwrap();
        let canonical: Vec<u8> = hex
            .as_bytes()
            .chunks_exact(2)
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
            .collect();
        let mode = canonical[1];
        assert_eq!(canonical[0], 3);
        let wire: PermissionPolicyBytes = borsh::from_slice(&canonical).unwrap();
        assert_eq!(wire.version, 3);
        assert_eq!(wire.valid_from, 7);
        assert_eq!(wire.valid_until, 1000);
        assert_eq!(wire.max_transactions, 10);
        assert_eq!(&wire.mode_body[..], &canonical[header..]);
        assert_eq!(borsh::to_vec(&wire).unwrap(), canonical);
        let mut invalid = wire.clone();
        invalid.version = 2;
        assert!(borsh::to_vec(&invalid).is_err());
        for version in [1, 2, 4] {
            let mut wrong_version = canonical.clone();
            wrong_version[0] = version;
            assert!(borsh::from_slice::<PermissionPolicyBytes>(&wrong_version).is_err());
            invalid.version = version;
            assert!(borsh::to_vec(&invalid).is_err());
        }
        if mode == 2 {
            let mut trailing = canonical.clone();
            trailing.push(0);
            assert!(borsh::from_slice::<PermissionPolicyBytes>(&trailing).is_err());
            invalid = wire.clone();
            invalid.mode_body = vec![0].into();
            assert!(borsh::to_vec(&invalid).is_err());
        }
        match mode {
            0 => {
                let body: PermissionDirectBody = borsh::from_slice(&canonical[header..]).unwrap();
                assert_eq!(borsh::to_vec(&body).unwrap(), canonical[header..]);
                if name == "direct-capped" {
                    assert_eq!(body.native_limit, 123);
                    assert_eq!(body.rules.len(), 2);
                    assert_eq!(body.rules[0].limit, 444);
                    assert_eq!(body.rules[1].limit_kind, 1);
                    assert_eq!(body.recipients[0], [9; 32]);
                    assert_eq!(body.token2022_profile, 2);
                }
            }
            1 => {
                let body: PermissionTrustedBody = borsh::from_slice(&canonical[header..]).unwrap();
                assert_eq!(borsh::to_vec(&body).unwrap(), canonical[header..]);
                assert_eq!(body.rules[0].program, [8; 32]);
                assert_eq!(body.rules[0].prefix_length, 2);
                assert_eq!(&body.rules[0].prefix[..2], &[1, 2]);
            }
            2 => assert_eq!(canonical.len(), header),
            _ => panic!("Unknown fixture mode"),
        }
        let mut bytes = vec![0; 1536];
        bytes[..8].copy_from_slice(b"VGGRT001");
        bytes[8] = 1;
        bytes[9] = 1;
        bytes[11] = 1;
        bytes[14] = 1;
        bytes[12..14].copy_from_slice(&(canonical.len() as u16).to_le_bytes());
        bytes[88..96].copy_from_slice(&7i64.to_le_bytes());
        bytes[96..104].copy_from_slice(&1000i64.to_le_bytes());
        bytes[112..120].copy_from_slice(&9u64.to_le_bytes());
        if name == "direct-capped" {
            bytes[128..136].copy_from_slice(&123u64.to_le_bytes());
        }
        if name == "direct-capped" || name == "direct-deny" {
            bytes[136..144].copy_from_slice(&444u64.to_le_bytes());
        }
        bytes[256..256 + canonical.len()].copy_from_slice(&canonical);
        let policy = PermissionPolicy::from_bytes(&bytes).unwrap();
        assert_eq!(policy.version, 1);
        assert_eq!(policy.remaining_instructions, 0);
        assert_eq!(&policy.policy_storage[..canonical.len()], &canonical);
        // Every authority uses the same current policy format.
        for algorithm in 0..=4 {
            let mut authority_policy = bytes.clone();
            authority_policy[11] = algorithm;
            assert_eq!(
                PermissionPolicy::from_bytes(&authority_policy)
                    .unwrap()
                    .algorithm,
                algorithm
            );
            for version in [1, 2] {
                authority_policy[256] = version;
                assert!(PermissionPolicy::from_bytes(&authority_policy).is_err());
            }
        }
        let reject_byte = |offset: usize, value: u8| {
            let mut bad = bytes.clone();
            bad[offset] = value;
            assert!(
                PermissionPolicy::from_bytes(&bad).is_err(),
                "v3 {name}: byte {offset}"
            );
        };
        let reject_count = |offset: usize, value: u64| {
            let mut bad = bytes.clone();
            bad[offset..offset + 8].copy_from_slice(&value.to_le_bytes());
            assert!(
                PermissionPolicy::from_bytes(&bad).is_err(),
                "v3 {name}: counter {offset}"
            );
        };
        reject_byte(256, 1);
        reject_byte(256, 2);
        reject_byte(14, 3);
        reject_count(112, 11);
        reject_count(120, 1);
        reject_count(152, 1);
        // Unlimited transactions have no counter; the instruction slot stays zero.
        let mut unlimited = bytes.clone();
        unlimited[14] = 0;
        unlimited[274..282].fill(0);
        unlimited[112..128].fill(0);
        assert!(PermissionPolicy::from_bytes(&unlimited).is_ok());
        for offset in [112, 120] {
            let mut bad = unlimited.clone();
            bad[offset..offset + 8].copy_from_slice(&1u64.to_le_bytes());
            assert!(PermissionPolicy::from_bytes(&bad).is_err());
        }
        reject_count(256 + 18, u64::MAX);
        let body = 256 + header;
        if mode == 0 {
            reject_byte(body, 3);
            reject_byte(body + 9, 3);
            reject_byte(body + 11, 9);
            if name == "direct-capped" {
                reject_count(128, 124);
                reject_count(136, 445);
                reject_count(144, 1);
                reject_byte(body, 1);
                reject_count(body + 1, 0);
                reject_byte(body + 9, 0);
                reject_byte(body + 11, 8);
                reject_byte(body + 45, 1);
                reject_count(body + 46, 0);
            } else {
                reject_count(128, 1);
            }
        } else {
            reject_count(128, 1);
            reject_count(136, 1);
            if mode == 2 {
                let mut trailing = bytes.clone();
                trailing[12..14].copy_from_slice(&((header + 1) as u16).to_le_bytes());
                assert!(PermissionPolicy::from_bytes(&trailing).is_err());
            }
        }
    }
}

#[test]
fn scoped_enrollment_and_authorization_keep_exact_bytes_and_bounds() {
    let action = ScopedSignerEnrollmentEs256Action {
        signer: [8; 32],
        grant_id: 0x0102030405060708,
        algorithm: 1,
        public_key: [0; 33],
        policy: vec![0; 26].into(),
    };
    let bytes = borsh::to_vec(&action).unwrap();
    assert_eq!(&bytes[32..40], &[8, 7, 6, 5, 4, 3, 2, 1]);
    assert_eq!(bytes.len(), 32 + 8 + 1 + 33 + 2 + 26);
    assert!(ScopedSignerEnrollmentEs256Action::from_bytes(&bytes).is_ok());
    let mut short = action.clone();
    short.policy = vec![0; 25].into();
    assert!(
        ScopedSignerEnrollmentEs256Action::from_bytes(&borsh::to_vec(&short).unwrap()).is_err()
    );
    let mut trailing = bytes.clone();
    trailing.push(0);
    assert!(ScopedSignerEnrollmentEs256Action::from_bytes(&trailing).is_err());
    let auth = ScopedSignerAuthorizationFalcon512 {
        nonce: 1,
        expiry: 1000,
        action: vec![0; 4096].into(),
        authenticator_length: 37,
        authenticator_data: [0; 37],
        client_data_json: vec![123].into(),
        signature: [0x39; 666],
    };
    let bytes = borsh::to_vec(&auth).unwrap();
    assert_eq!(
        ScopedSignerAuthorizationFalcon512::from_bytes(&bytes)
            .unwrap()
            .action
            .len(),
        4096
    );
    let mut bad = auth.clone();
    bad.action = vec![0; 4097].into();
    assert!(ScopedSignerAuthorizationFalcon512::from_bytes(&borsh::to_vec(&bad).unwrap()).is_err());
    let mut trailing = bytes;
    trailing.push(0);
    assert!(ScopedSignerAuthorizationFalcon512::from_bytes(&trailing).is_err());
}

#[test]
fn scoped_instruction_prefixes_and_prepared_ml_dsa_identity() {
    let ix = InlineEnrollScopedSigner {
        program_address: address(1),
        wallet: address(2),
        signer: address(8),
        policy: address(10),
        control: address(11),
        payer: address(9),
        system_program: address(0),
    }
    .instruction(InlineEnrollScopedSignerInstructionArgs {
        authorization_payload: vec![7, 9].into(),
    });
    assert_eq!(ix.data, vec![146, 7, 9]);
    assert_eq!(ix.accounts[1], AccountMeta::new(address(8), true));
    assert_eq!(ix.accounts[2], AccountMeta::new(address(10), false));
    assert_eq!(ix.accounts[3], AccountMeta::new(address(11), false));
    assert_eq!(ix.accounts[4], AccountMeta::new(address(9), true));
    let action = ScopedSignerEnrollmentMlDsaAction {
        signer: [8; 32],
        grant_id: 1,
        algorithm: 0,
        public_key: [0; 64],
        policy: vec![0; 26].into(),
    };
    assert_eq!(
        borsh::to_vec(&action).unwrap().len(),
        32 + 8 + 1 + 64 + 2 + 26
    );
    assert_eq!(
        InlineRevokeScopedSigners {
            program_address: address(1),
            wallet: address(2),
        }
        .instruction(InlineRevokeScopedSignersInstructionArgs {
            authorization_payload: vec![].into()
        })
        .data,
        vec![147]
    );
    assert_eq!(
        InlineCloseInactivePolicies {
            program_address: address(1),
            wallet: address(2),
            control: address(11)
        }
        .instruction(InlineCloseInactivePoliciesInstructionArgs {
            authorization_payload: vec![].into()
        })
        .accounts[1],
        AccountMeta::new_readonly(address(11), false)
    );
    assert_eq!(
        InlineRevokeAllScoped {
            program_address: address(1),
            wallet: address(2),
            control: address(11)
        }
        .instruction(InlineRevokeAllScopedInstructionArgs {
            authorization_payload: vec![].into()
        })
        .data,
        vec![149]
    );
}

#[test]
fn permission_event_records_match_runtime_layout() {
    let mut bytes = vec![0; 258];
    bytes[..8].copy_from_slice(b"VGEVENT1");
    bytes[8] = 1;
    bytes[9] = 13;
    bytes[42..50].copy_from_slice(&123u64.to_le_bytes());
    bytes[122..130].copy_from_slice(&7u64.to_le_bytes());
    bytes[130..138].copy_from_slice(&3u64.to_le_bytes());
    bytes[170..178].copy_from_slice(&2u64.to_le_bytes());
    let value = GrantCreatedEventRecord::from_bytes(&bytes).unwrap();
    assert_eq!(value.grant_id, 123);
    assert_eq!(value.shared_nonce, 7);
    assert_eq!(value.sequence, 3);
    assert_eq!(value.remaining_transactions, 2);
    bytes[9] = 14;
    assert!(GrantRevokedEventRecord::from_bytes(&bytes).is_ok());
    bytes[9] = 15;
    assert!(GrantExecutedEventRecord::from_bytes(&bytes).is_ok());
    bytes[9] = 16;
    assert!(GrantClosedEventRecord::from_bytes(&bytes).is_ok());
    bytes[9] = 18;
    let cleanup = ExpiredGrantClosedEventRecord::from_bytes(&bytes).unwrap();
    assert_eq!(cleanup.grant_id, 123);
    assert_eq!(cleanup.shared_nonce, 7);
    assert_eq!(cleanup.sequence, 3);
    assert!(GrantClosedEventRecord::from_bytes(&bytes).is_err());
    assert!(ExpiredGrantClosedEventRecord::from_bytes(&bytes[..257]).is_err());
    bytes.push(0);
    assert!(ExpiredGrantClosedEventRecord::from_bytes(&bytes).is_err());
    bytes.pop();
    bytes[9] = 16;
    bytes.push(0);
    assert!(GrantClosedEventRecord::from_bytes(&bytes).is_err());
    let mut epoch = vec![0; 90];
    epoch[..8].copy_from_slice(b"VGEVENT1");
    epoch[8] = 1;
    epoch[9] = 17;
    epoch[74..82].copy_from_slice(&9u64.to_le_bytes());
    epoch[82..90].copy_from_slice(&7u64.to_le_bytes());
    let value = EpochChangedEventRecord::from_bytes(&epoch).unwrap();
    assert_eq!(value.new_epoch, 9);
    assert_eq!(value.consumed_shared_nonce, 7);
    epoch[8] = 2;
    assert!(EpochChangedEventRecord::from_bytes(&epoch).is_err());
}

#[test]
fn expired_cleanup_has_fixed_accounts_and_no_authorization() {
    let ix = CloseExpiredPolicy {
        program_address: address(1),
        wallet: address(2),
        signer: address(8),
        policy: address(10),
        vault: address(4),
    }
    .instruction();
    assert_eq!(ix.program_id, address(1));
    assert_eq!(ix.data, vec![22]);
    assert_eq!(
        ix.accounts,
        vec![
            AccountMeta::new(address(2), false),
            AccountMeta::new_readonly(address(8), false),
            AccountMeta::new(address(10), false),
            AccountMeta::new(address(4), false),
        ]
    );
}

#[test]
fn winternitz_delegate_wire_and_account_offsets() {
    use vegakey_passkey_wallet_client::accounts::WinternitzSigner;
    let proof = AuthorizationWinternitz {
        nonce: 8,
        expiry: 9,
        action: vec![8; 32].into(),
        authenticator_length: 37,
        authenticator_data: [0; 37],
        client_data_json: vec![123, 125].into(),
        signature: [7; 890],
    };
    let bytes = borsh::to_vec(&proof).unwrap();
    assert_eq!(bytes.len(), 983);
    assert_eq!(&bytes[bytes.len() - 890..], &[7; 890]);
    assert_eq!(AuthorizationWinternitz::from_bytes(&bytes).unwrap(), proof);
    let mut trailing = bytes.clone();
    trailing.push(0);
    assert!(AuthorizationWinternitz::from_bytes(&trailing).is_err());
    let mut account = vec![0; 466];
    account[..8].copy_from_slice(b"VGSIG001");
    account[11] = 1;
    account[12] = 3;
    account[320..352].fill(10);
    account[384..425].fill(4);
    account[425..466].fill(5);
    let value = WinternitzSigner::from_bytes(&account).unwrap();
    assert_eq!(value.initial_public_key, [4; 41]);
    assert_eq!(value.current_public_key, [5; 41]);
    account[10] = 3;
    assert!(WinternitzSigner::from_bytes(&account).is_err());
    account[10] = 0;
    account[352] = 1;
    assert!(WinternitzSigner::from_bytes(&account).is_err());
}

#[test]
fn winternitz_execution_can_request_writable_signer_without_changing_defaults() {
    let inline = InlineExecuteSignerBatch {
        program_address: address(1),
        wallet: address(2),
        signer: address(8),
    };
    assert!(
        !inline
            .instruction(InlineExecuteSignerBatchInstructionArgs {
                authorization_payload: vec![7].into()
            })
            .accounts[1]
            .is_writable
    );
    assert!(
        inline
            .instruction_with_writable_signer(
                InlineExecuteSignerBatchInstructionArgs {
                    authorization_payload: vec![7].into()
                },
                &[]
            )
            .accounts[1]
            .is_writable
    );
}

#[test]
fn native_authority_scoped_enrollment_and_signer_state() {
    use vegakey_passkey_wallet_client::accounts::NativeSigner;
    let enrollment = ScopedSignerEnrollmentNativeAction {
        signer: [8; 32],
        grant_id: 0x0102030405060708,
        algorithm: 4,
        public_key: [6; 32],
        policy: vec![0; 26].into(),
    };
    let bytes = borsh::to_vec(&enrollment).unwrap();
    assert_eq!(bytes.len(), 32 + 8 + 1 + 32 + 2 + 26);
    assert_eq!(&bytes[32..41], &[8, 7, 6, 5, 4, 3, 2, 1, 4]);
    assert_eq!(&bytes[41..73], &[6; 32]);
    assert_eq!(&bytes[73..75], &[26, 0]);
    assert_eq!(
        ScopedSignerEnrollmentNativeAction::from_bytes(&bytes).unwrap(),
        enrollment
    );
    let mut invalid = enrollment.clone();
    invalid.algorithm = 0;
    assert!(
        ScopedSignerEnrollmentNativeAction::from_bytes(&borsh::to_vec(&invalid).unwrap()).is_err()
    );
    invalid = enrollment;
    invalid.policy = vec![0; 25].into();
    assert!(
        ScopedSignerEnrollmentNativeAction::from_bytes(&borsh::to_vec(&invalid).unwrap()).is_err()
    );
    let mut account = vec![0; 416];
    account[..8].copy_from_slice(b"VGSIG001");
    account[10] = 1;
    account[11] = 1;
    account[12] = 4;
    account[320..352].fill(9);
    account[384..416].fill(6);
    assert_eq!(
        NativeSigner::from_bytes(&account).unwrap().authority,
        [6; 32]
    );
    for (offset, value) in [
        (8, 1),
        (10, 0),
        (10, 3),
        (11, 0),
        (12, 0),
        (12, 3),
        (13, 1),
        (282, 1),
        (352, 1),
    ] {
        let mut bad = account.clone();
        bad[offset] = value;
        assert!(NativeSigner::from_bytes(&bad).is_err());
    }
    for offset in [320, 384] {
        let mut bad = account.clone();
        bad[offset..offset + 32].fill(0);
        assert!(NativeSigner::from_bytes(&bad).is_err());
    }
    account[10] = 2;
    assert_eq!(NativeSigner::from_bytes(&account).unwrap().status, 2);
    assert!(NativeSigner::from_bytes(&account[..415]).is_err());
}

#[test]
fn native_authority_execution_has_no_proof_or_payload_and_requires_runtime_signer() {
    let authority = NativeSignerExecution {
        sequence: 0x0102030405060708,
        expiry: 1000,
        action: vec![7, 8, 9].into(),
    };
    let body = borsh::to_vec(&authority).unwrap();
    assert_eq!(
        body,
        vec![8, 7, 6, 5, 4, 3, 2, 1, 232, 3, 0, 0, 0, 0, 0, 0, 3, 0, 7, 8, 9]
    );
    assert_eq!(NativeSignerExecution::from_bytes(&body).unwrap(), authority);
    let tail = [
        AccountMeta::new_readonly(address(7), false),
        AccountMeta::new(address(11), false),
    ];
    let single = ExecuteNativeSigner {
        program_address: address(1),
        wallet: address(2),
        authority: address(6),
        signer: address(8),
        policy: address(9),
        control: address(10),
        vault: address(4),
    }
    .instruction_with_remaining_accounts(
        ExecuteNativeSignerInstructionArgs {
            sequence: authority.sequence,
            expiry: authority.expiry,
            action: authority.action.clone(),
        },
        &tail,
    );
    assert_eq!(single.program_id, address(1));
    assert_eq!(single.data[0], 23);
    assert_eq!(&single.data[1..], &body);
    assert_eq!(
        &single.accounts[..6],
        &[
            AccountMeta::new(address(2), false),
            AccountMeta::new_readonly(address(6), true),
            AccountMeta::new_readonly(address(8), false),
            AccountMeta::new(address(9), false),
            AccountMeta::new_readonly(address(10), false),
            AccountMeta::new(address(4), false),
        ]
    );
    assert_eq!(&single.accounts[6..], &tail);
    let batch = ExecuteNativeSignerBatch {
        program_address: address(1),
        wallet: address(2),
        authority: address(6),
        signer: address(8),
        policy: address(9),
        control: address(10),
        vault: address(4),
    }
    .instruction_with_remaining_accounts(
        ExecuteNativeSignerBatchInstructionArgs {
            sequence: authority.sequence,
            expiry: authority.expiry,
            action: authority.action,
        },
        &tail,
    );
    assert_eq!(batch.data[0], 24);
    assert_eq!(&batch.data[1..], &body);
    assert_eq!(batch.accounts, single.accounts);
    for length in [0, 1588] {
        let invalid = NativeSignerExecution {
            sequence: 1,
            expiry: 1000,
            action: vec![0; length].into(),
        };
        assert!(NativeSignerExecution::from_bytes(&borsh::to_vec(&invalid).unwrap()).is_err());
    }
    let mut trailing = body;
    trailing.push(0);
    assert!(NativeSignerExecution::from_bytes(&trailing).is_err());
    for operation in [16, 17, 23, 24] {
        let mut event = vec![0; 83];
        event[..8].copy_from_slice(b"VGEVENT1");
        event[8] = 1;
        event[9] = 12;
        event[82] = operation;
        assert!(SignerUsedEventRecord::from_bytes(&event).is_ok());
    }
}
