use fips204::{
    ml_dsa_44,
    traits::{KeyGen, SerDes, Signer},
};
use solana_ml_dsa::ml_dsa_44::{PreparedVerifyingKey, VerifyingKey};
use solana_sha256_hasher::hash;
use vegakey_passkey_wallet::{
    auth, state,
    wire::{Authorization, Batch, Call, MAX_ACTION},
};

fn client(challenge: &[u8; 32]) -> Vec<u8> {
    format!(r#"{{"type":"webauthn.get","challenge":"{}","origin":"https://wallet.example","crossOrigin":false}}"#,std::str::from_utf8(&auth::base64_challenge(challenge)).unwrap()).into_bytes()
}

#[test]
fn immutable_algorithm_selects_one_exact_wallet_size_without_short_buffer_panics() {
    for length in 0..state::KEY_OFFSET {
        assert!(state::validate_wallet(&vec![0; length]).is_err());
    }
    for algorithm in 0..=3 {
        for length in [state::FALCON_WALLET_LEN, state::WALLET_LEN] {
            let mut data = vec![0; length];
            data[..8].copy_from_slice(state::WALLET_MAGIC);
            data[11] = 1;
            data[12] = algorithm;
            data[state::KEY_OFFSET] = 2; // ES256 header only matters for alg 1.
            assert_eq!(
                state::validate_wallet(&data).is_ok(),
                state::wallet_len(algorithm) == Some(length)
            );
        }
    }
    let mut falcon = vec![0; state::FALCON_WALLET_LEN];
    falcon[..8].copy_from_slice(state::WALLET_MAGIC);
    falcon[12] = 2;
    assert!(state::validate_wallet(&falcon).is_err()); // Exact origin-list mode.
}

#[test]
fn retired_routes_reject_before_reading_accounts_or_authorization() {
    use vegakey_passkey_wallet::{errors::BAD_WIRE, process_instruction};

    let retired_inline = [0, 1, 3, 4, 5, 6, 12, 22, 23, 24].map(|tag| tag | 0x80);
    for tag in (0..=127)
        .filter(|tag| !matches!(tag, 22..=24))
        .chain(retired_inline)
    {
        for body_len in [0, 16, 80] {
            let mut data = vec![0; body_len + 1];
            data[0] = tag;
            assert_eq!(
                process_instruction(&[0; 32], &[], &data),
                Err(BAD_WIRE),
                "retired tag {tag}, body length {body_len}"
            );
        }
    }
}

#[test]
fn every_root_algorithm_rejects_each_nonzero_reserved_wallet_byte() {
    for algorithm in 0..=2 {
        let mut data = vec![0; state::wallet_len(algorithm).unwrap()];
        data[..8].copy_from_slice(state::WALLET_MAGIC);
        data[11] = 1;
        data[12] = algorithm;
        data[state::KEY_OFFSET] = 2; // Valid ES256 compressed-key header.
        assert_eq!(state::validate_wallet(&data), Ok(()));
        for mode in [0, 2, 0xff] {
            data[11] = mode;
            assert_eq!(
                state::validate_wallet(&data),
                Err(vegakey_passkey_wallet::errors::BAD_STATE),
                "algorithm {algorithm}, origin mode {mode}"
            );
        }
        data[11] = 1;

        for offset in std::iter::once(10).chain(288..368) {
            for value in [1, 0x80, 0xff] {
                data[offset] = value;
                assert_eq!(
                    state::validate_wallet(&data),
                    Err(vegakey_passkey_wallet::errors::BAD_STATE),
                    "algorithm {algorithm}, reserved offset {offset}, value {value}"
                );
            }
            data[offset] = 0;
        }
        assert_eq!(state::validate_wallet(&data), Ok(()));
    }
}

#[test]
fn falcon_envelope_rejects_other_algorithm_sizes_and_nonexact_signatures() {
    let mut header = vec![0; 16]; // nonce and expiry
    header.extend_from_slice(&0u16.to_le_bytes());
    header.extend_from_slice(&37u16.to_le_bytes());
    header.extend_from_slice(&[0; 37]);
    header.extend_from_slice(&1u16.to_le_bytes());
    header.push(b'x');
    for signature_len in [0, 64, 665, 666, 667, 2420] {
        let mut bytes = header.clone();
        bytes.resize(bytes.len() + signature_len, 0);
        assert_eq!(
            Authorization::parse_falcon(&bytes).is_ok(),
            signature_len == 666
        );
        if signature_len == 666 {
            assert!(Authorization::parse(&bytes).is_err());
            assert!(Authorization::parse_es256(&bytes).is_err());
        }
    }
}
fn call() -> Vec<u8> {
    let mut action = vec![4; 32];
    action.push(2);
    action.extend_from_slice(&[5; 32]);
    action.push(3);
    action.extend_from_slice(&[6; 32]);
    action.push(2);
    action.extend_from_slice(&3u16.to_le_bytes());
    action.extend_from_slice(&[7, 8, 9]);
    action
}
#[test]
fn sdk_challenge_fixture_and_every_authorization_dimension_are_bound() {
    let action = call();
    let nonce = 0x0102030405060708;
    let expiry = 1_700_000_000;
    let expected = auth::challenge(&[1; 32], &[2; 32], &[3; 32], nonce, expiry, 2, &action);
    let hex: String = expected.iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(
        hex,
        "ddf00e3ae9aa5b5f62665f3b5a834c7df73d8c9b93db3de90c004ce13d112ae1"
    );
    assert_ne!(
        expected,
        auth::challenge(&[9; 32], &[2; 32], &[3; 32], nonce, expiry, 2, &action)
    );
    assert_ne!(
        expected,
        auth::challenge(&[1; 32], &[9; 32], &[3; 32], nonce, expiry, 2, &action)
    );
    assert_ne!(
        expected,
        auth::challenge(&[1; 32], &[2; 32], &[9; 32], nonce, expiry, 2, &action)
    );
    assert_ne!(
        expected,
        auth::challenge(&[1; 32], &[2; 32], &[3; 32], nonce + 1, expiry, 2, &action)
    );
    assert_ne!(
        expected,
        auth::challenge(&[1; 32], &[2; 32], &[3; 32], nonce, expiry + 1, 2, &action)
    );
    assert_ne!(
        expected,
        auth::challenge(&[1; 32], &[2; 32], &[3; 32], nonce, expiry, 3, &action)
    );
    for i in 0..action.len() {
        let mut changed = action.clone();
        changed[i] ^= 1;
        assert_ne!(
            expected,
            auth::challenge(&[1; 32], &[2; 32], &[3; 32], nonce, expiry, 2, &changed)
        );
    }
}

#[test]
fn authorization_binding_checks_every_identity_byte_and_action_boundary() {
    use vegakey_passkey_wallet::auth_binding::{native_key_matches, signer_action_matches};

    let record = [0x5a; 32];
    assert!(native_key_matches(&record, &record));
    assert!(signer_action_matches(&record, &record, true));
    let mut action = record.to_vec();
    action.extend_from_slice(&[1, 2, 3]);
    assert!(signer_action_matches(&record, &action, false));
    assert!(!signer_action_matches(&record, &action, true));

    for i in 0..32 {
        let mut other = record;
        other[i] ^= 1;
        assert!(!native_key_matches(&record, &other), "native key byte {i}");
        let mut changed = action.clone();
        changed[i] ^= 1;
        assert!(
            !signer_action_matches(&record, &changed, false),
            "record byte {i}"
        );
    }
    for len in 0..32 {
        assert!(!native_key_matches(&record, &record[..len]));
        assert!(!signer_action_matches(&record, &record[..len], false));
    }
    assert!(!native_key_matches(&record, &action));
    // The signed CPI suffix is not interpreted by the record-prefix checker.
    action[32] ^= 1;
    assert!(signer_action_matches(&record, &action, false));
}

#[test]
fn challenge_header_refactor_preserves_the_existing_hash_input_stream() {
    use solana_sha256_hasher::hashv;

    let program = [1; 32];
    let wallet = [2; 32];
    for domain_len in [0, 31, 32, 33] {
        let domain = vec![3; domain_len];
        for kind in [2, 4, 13, 16, 17, 19, 21, 42] {
            for (nonce, expiry) in [(0, i64::MIN), (u64::MAX, i64::MAX)] {
                let action = call();
                // Frozen wire format: independently concatenate the protocol fields.
                let mut transcript = if matches!(kind, 13 | 19 | 21) {
                    b"vegakey-passkey-wallet-revocation-v1".to_vec()
                } else {
                    b"vegakey-passkey-wallet-v1".to_vec()
                };
                transcript.extend_from_slice(&program);
                transcript.extend_from_slice(&wallet);
                transcript.extend_from_slice(&domain);
                transcript.extend_from_slice(&nonce.to_le_bytes());
                transcript.extend_from_slice(&expiry.to_le_bytes());
                transcript.push(kind);
                transcript.extend_from_slice(&(action.len() as u16).to_le_bytes());
                transcript.extend_from_slice(&action);
                assert_eq!(
                    auth::challenge(&program, &wallet, &domain, nonce, expiry, kind, &action),
                    hashv(&[&transcript]).to_bytes(),
                );
            }
        }
    }
}
#[test]
fn origin_profile_accepts_exact_secure_and_loopback_origins() {
    for good in [
        "https://wallet.example",
        "https://a.example:8443",
        "http://localhost:3000",
        "http://127.0.0.1:8080",
        "https://localhost",
    ] {
        assert!(auth::valid_origin(good.as_bytes()), "{good}");
    }
    for bad in [
        "",
        "http://wallet.example",
        "https://wallet.example/",
        "https://wallet.example/path",
        "https://wallet.example?x",
        "https://wallet.example#x",
        "https://user@wallet.example",
        "https://wallet.example\\evil",
        "https://",
        "https://wallet.example:0",
        "https://wallet.example:65536",
        "https://wallet.example:443",
        "http://localhost:80",
        "https://wallet.example:01",
        "https://a..example",
        "https://wallet.example:bad",
        "https://wallet.example:443:1",
        "https://a.example\n",
        "https://a.example\"",
        "https://a.example:9999999999999999999",
    ] {
        assert!(!auth::valid_origin(bad.as_bytes()), "{bad:?}");
    }
    assert!(!auth::valid_origin(&[b'a'; 193]));
}
#[test]
fn serde_client_parser_rejects_ambiguous_and_untrusted_json() {
    let challenge = [7; 32];
    let good = client(&challenge);
    let origin = b"https://wallet.example";
    assert!(auth::validate_client(&good, origin, &challenge).is_ok());
    let encoded = std::str::from_utf8(&auth::base64_challenge(&challenge))
        .unwrap()
        .to_owned();
    let spaced=format!(" {{ \"origin\": \"https://wallet.example\", \"challenge\": \"{encoded}\", \"type\": \"webauthn.get\" }} \n");
    assert!(auth::validate_client(spaced.as_bytes(), origin, &challenge).is_ok());
    let text = String::from_utf8(good.clone()).unwrap();
    let bad = [
        text.replace("webauthn.get", "webauthn.create"),
        text.replace("wallet.example", "evil.example"),
        text.replace("false", "true"),
        text.replace("false", "null"),
        text.replace("false", "\"false\""),
        text.replace("false", "0"),
        text.replace("\"type\":", "\"type\":\"webauthn.get\",\"type\":"),
        text.replace(
            "\"origin\":",
            "\"origin\":\"https://evil.example\",\"origin\":",
        ),
        text.replace(
            "\"crossOrigin\":false",
            "\"crossOrigin\":false,\"crossOrigin\":true",
        ),
        text.replace("\"crossOrigin\":false", "\"topOrigin\":null"),
        text.replace("webauthn.get", "webauthn.\\u0067et"),
        format!("{text}{{}}"),
        text.replace(&encoded, &format!("{encoded}=")),
        text.replace(&encoded, &encoded[..42]),
        text.replace("\"challenge\":", "\"challenge\":[],\"unused\":"),
        format!("[{text}]"),
        text.replace("\"origin\":\"https://wallet.example\",", ""),
        text.replace(",\"origin\"", " \"origin\""),
    ];
    for value in bad {
        assert!(
            auth::validate_client(value.as_bytes(), origin, &challenge).is_err(),
            "accepted {value}"
        );
    }
    for len in 0..good.len() {
        assert!(auth::validate_client(&good[..len], origin, &challenge).is_err());
    }
    assert!(auth::validate_client(&good, origin, &[8; 32]).is_err());
}

#[test]
fn client_json_extensions_are_signed_preserved_and_syntax_bounded() {
    let challenge = [7; 32];
    let text = String::from_utf8(client(&challenge)).unwrap();
    let prefix = text.strip_suffix('}').unwrap();
    let chrome = format!("{prefix},\"other_keys_can_be_added_here\":\"do not compare clientDataJSON against a template. See https://goo.gl/yabPex\"}}");
    let origin = b"https://wallet.example";
    assert!(auth::validate_client(chrome.as_bytes(), origin, &challenge).is_ok());
    let nested = format!(
        "{prefix},\"metadata\":{{\"type\":\"ignored\",\"values\":[true,false,null,-0.125e+2]}}}}"
    );
    assert!(auth::validate_client(nested.as_bytes(), origin, &challenge).is_ok());
    for invalid in [
        "invalid",
        "tru",
        "01",
        "1.",
        "1e",
        "--1",
        "[1,]",
        "{\"x\":false,}",
    ] {
        let json = format!("{prefix},\"extension\":{invalid}}}");
        assert!(
            auth::validate_client(json.as_bytes(), origin, &challenge).is_err(),
            "{invalid}"
        );
    }
    for forbidden in ["null", "false", "\"https://wallet.example\"", "{}"] {
        let json = format!("{prefix},\"topOrigin\":{forbidden}}}");
        assert!(auth::validate_client(json.as_bytes(), origin, &challenge).is_err());
    }
    let deep = format!(
        "{prefix},\"extension\":{}0{}}}",
        "[".repeat(8),
        "]".repeat(8)
    );
    assert!(auth::validate_client(deep.as_bytes(), origin, &challenge).is_err());
}
#[test]
fn immutable_origin_list_requires_exact_unique_secure_origins() {
    let origins = b"https://wallet.example\nhttps://account.example";
    assert!(auth::valid_origin_list(origins));
    assert!(auth::valid_origin_list(b"https://wallet.example"));
    for invalid in [
        &b""[..],
        b"\nhttps://wallet.example",
        b"https://wallet.example\n",
        b"https://wallet.example\n\nhttps://account.example",
        b"https://wallet.example\nhttps://wallet.example",
        b"https://wallet.example\nhttp://account.example",
        b"https://wallet.example\nhttps://account.example/",
    ] {
        assert!(!auth::valid_origin_list(invalid));
    }
    let too_many = (0..9)
        .map(|i| format!("https://{i}"))
        .collect::<Vec<_>>()
        .join("\n");
    assert!(!auth::valid_origin_list(too_many.as_bytes()));
    assert!(!auth::valid_origin_list(&[b'a'; 193]));
    let challenge = [7; 32];
    let first = client(&challenge);
    assert!(auth::validate_client(&first, origins, &challenge).is_ok());
    let second = String::from_utf8(first.clone())
        .unwrap()
        .replace("wallet.example", "account.example");
    assert!(auth::validate_client(second.as_bytes(), origins, &challenge).is_ok());
    for hostname in [
        "evil.example",
        "wallet.example.evil",
        "account.example.evil",
    ] {
        let foreign = String::from_utf8(first.clone())
            .unwrap()
            .replace("wallet.example", hostname);
        assert!(auth::validate_client(foreign.as_bytes(), origins, &challenge).is_err());
    }
    assert!(
        auth::validate_client(second.as_bytes(), b"https://wallet.example", &challenge).is_err()
    );
}
#[test]
fn fips204_empty_context_verifies_and_cryptographic_mutations_fail() {
    let (pk, sk) = ml_dsa_44::KG::keygen_from_seed(&[42; 32]);
    let key = VerifyingKey::<false>::from_bytes(&pk.into_bytes()).prepare();
    assert_eq!(
        PreparedVerifyingKey::<false>::BYTE_LEN,
        state::WALLET_LEN - state::KEY_OFFSET
    );
    let expected = auth::challenge(&[1; 32], &[2; 32], &[3; 32], 0, 100, 13, &[]);
    let json = client(&expected);
    let mut authenticator = vec![0; 37];
    authenticator[..32].copy_from_slice(&[8; 32]);
    authenticator[32] = 5;
    let message = [authenticator.clone(), hash(&json).as_ref().to_vec()].concat();
    let signature = sk.try_sign_with_seed(&[0; 32], &message, b"").unwrap();
    let authorization = Authorization {
        nonce: 0,
        expiry: 100,
        action: &[],
        authenticator: &authenticator,
        client: &json,
        signature: &signature,
    };
    assert!(auth::verify(
        &key,
        &authorization,
        b"https://wallet.example",
        &[8; 32],
        &expected
    )
    .is_ok());
    let verify = |authenticator: &[u8], json: &[u8], signature: &[u8]| {
        auth::verify(
            &key,
            &Authorization {
                nonce: 0,
                expiry: 100,
                action: &[],
                authenticator,
                client: json,
                signature,
            },
            b"https://wallet.example",
            &[8; 32],
            &expected,
        )
    };
    for flags in [0, 1, 4, 0x07, 0x15, 0x25, 0x45, 0x85, 0xff] {
        let mut changed = authenticator.clone();
        changed[32] = flags;
        assert!(verify(&changed, &json, &signature).is_err());
    }
    for flags in [0x05, 0x0d, 0x1d] {
        let mut valid = authenticator.clone();
        valid[32] = flags;
        let message = [valid.clone(), hash(&json).as_ref().to_vec()].concat();
        let signature = sk.try_sign_with_seed(&[0; 32], &message, b"").unwrap();
        assert!(verify(&valid, &json, &signature).is_ok());
    }
    for flags in [0x07, 0x15, 0x25, 0x45, 0x85, 0xff] {
        let mut invalid = authenticator.clone();
        invalid[32] = flags;
        let message = [invalid.clone(), hash(&json).as_ref().to_vec()].concat();
        let signature = sk.try_sign_with_seed(&[0; 32], &message, b"").unwrap();
        assert!(verify(&invalid, &json, &signature).is_err());
    }
    let mut extended = authenticator.clone();
    extended.push(0);
    let message = [extended.clone(), hash(&json).as_ref().to_vec()].concat();
    let signature_extended = sk.try_sign_with_seed(&[0; 32], &message, b"").unwrap();
    assert!(verify(&extended, &json, &signature_extended).is_err());
    let mut changed = authenticator.clone();
    changed[0] ^= 1;
    assert!(verify(&changed, &json, &signature).is_err());
    changed = authenticator.clone();
    changed[36] ^= 1;
    assert!(verify(&changed, &json, &signature).is_err());
    let mut sig = signature;
    sig[0] ^= 1;
    assert!(verify(&authenticator, &json, &sig).is_err());
    assert!(verify(&authenticator, &json, &sig[..2419]).is_err());
    let with_context = sk
        .try_sign_with_seed(&[0; 32], &message, b"solana-ml-dsa")
        .unwrap();
    assert!(verify(&authenticator, &json, &with_context).is_err());
    let (other, _) = ml_dsa_44::KG::keygen_from_seed(&[43; 32]);
    let wrong = VerifyingKey::<false>::from_bytes(&other.into_bytes()).prepare();
    assert!(auth::verify(
        &wrong,
        &authorization,
        b"https://wallet.example",
        &[8; 32],
        &expected
    )
    .is_err());
    let changed_json = [json.clone(), b" ".to_vec()].concat();
    assert!(verify(&authenticator, &changed_json, &signature).is_err());
}
#[test]
fn wire_is_bounded_exact_and_rejects_unsupported_meta_bits() {
    let action = call();
    assert!(Call::parse(&action).is_ok());
    for len in 0..action.len() {
        assert!(Call::parse(&action[..len]).is_err());
    }
    let mut bad = action.clone();
    bad.push(0);
    assert!(Call::parse(&bad).is_err());
    bad = action.clone();
    bad[65] = 4;
    assert!(Call::parse(&bad).is_err());
    bad = action.clone();
    bad[66..98].copy_from_slice(&[5; 32]);
    assert!(Call::parse(&bad).is_err());
    bad = action.clone();
    bad[32] = 17;
    assert!(Call::parse(&bad).is_err());
    let mut root = vec![0; 16];
    root.extend_from_slice(&0u16.to_le_bytes());
    root.extend_from_slice(&37u16.to_le_bytes());
    root.extend_from_slice(&[0; 37]);
    root.extend_from_slice(&1u16.to_le_bytes());
    root.push(b'0');
    root.extend_from_slice(&[0; 2420]);
    assert!(Authorization::parse(&root).is_ok());
    for len in 0..root.len() {
        assert!(Authorization::parse(&root[..len]).is_err());
    }
    root.push(0);
    assert!(Authorization::parse(&root).is_err());
}
#[test]
fn state_lock_replay_expiry_and_nonce_overflow_are_rejected() {
    let mut data = vec![0; state::WALLET_LEN];
    data[..8].copy_from_slice(state::WALLET_MAGIC);
    data[11] = 1;
    assert!(state::validate_wallet(&data).is_ok());
    assert!(state::check_nonce(&data, 0, 100, 100).is_ok());
    assert!(state::check_nonce(&data, 0, 99, 100).is_err());
    state::consume(&mut data, 0);
    assert_eq!(state::u64_at(&data, 16), 1);
    assert!(state::check_nonce(&data, 0, 100, 100).is_err());
    data[8] = 1;
    assert_eq!(
        state::validate_wallet(&data),
        Err(vegakey_passkey_wallet::errors::BUSY)
    );
    data[8] = 0;
    data[16..24].copy_from_slice(&u64::MAX.to_le_bytes());
    assert!(state::check_nonce(&data, u64::MAX, 100, 100).is_err());
}

#[test]
fn activation_policy_fixture_commits_all_origins_and_root_identity() {
    let mut data = vec![0; state::WALLET_LEN];
    data[11] = 1;
    data[12] = 1;
    data[24..56].fill(3);
    data[56..88].fill(4);
    let origins = b"https://wallet.example\nhttps://account.example";
    data[88..90].copy_from_slice(&(origins.len() as u16).to_le_bytes());
    data[90..90 + origins.len()].copy_from_slice(origins);
    let key = [
        3, 107, 23, 209, 242, 225, 44, 66, 71, 248, 188, 230, 229, 99, 164, 64, 242, 119, 3, 125,
        129, 45, 235, 51, 160, 244, 161, 57, 69, 216, 152, 194, 150,
    ];
    data[state::KEY_OFFSET..state::KEY_OFFSET + 33].copy_from_slice(&key);
    let expected = auth::activation_policy(&data);
    let hex: String = expected.iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(
        hex,
        "3d6e026f27d31210bae7d286c1ec68fa6d35e2d0b8508dad38d32d82b0c92607"
    );
    for offset in [
        11,
        12,
        24,
        56,
        90,
        90 + origins.len() - 1,
        state::KEY_OFFSET + 32,
    ] {
        let mut changed = data.clone();
        changed[offset] ^= 1;
        assert_ne!(
            auth::activation_policy(&changed),
            expected,
            "offset {offset}"
        );
    }
    // Mutable activity does not change the immutable policy being activated.
    data[13] = 1;
    data[16..24].copy_from_slice(&123u64.to_le_bytes());
    data[state::OWNER_SEQUENCE_OFFSET..state::OWNER_SEQUENCE_OFFSET + 8]
        .copy_from_slice(&7u64.to_le_bytes());
    assert_eq!(auth::activation_policy(&data), expected);
}

#[test]
fn compact_batch_fixture_binds_order_flags_and_strict_bounds() {
    let mut keys = b"vegakey-passkey-wallet-accounts-v1".to_vec();
    keys.push(4);
    for key in [4, 6, 7, 8] {
        keys.extend_from_slice(&[key; 32]);
    }
    let table_hash = hash(&keys).to_bytes();
    let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    assert_eq!(
        hex(&table_hash),
        "e44a5f4330803b8a01a4bc52578c50b03e000a60de1efbe60582ed5c635020e0"
    );
    let mut action = vec![4];
    action.extend_from_slice(&table_hash);
    action.extend_from_slice(&[
        2, 0, 2, 1, 3, 2, 2, 3, 0, 1, 2, 3, 0, 2, 1, 1, 3, 2, 1, 0, 9,
    ]);
    assert!(Batch::parse(&action).is_ok());
    assert_eq!(
        hex(&auth::challenge(
            &[1; 32],
            &[2; 32],
            &[3; 32],
            7,
            1_700_000_000,
            10,
            &action
        )),
        "e547b4f12c02c52d06a5fbc568063fadb32e0a5c57ccc3fc9b9acbe38f96bf32"
    );
    for len in 0..action.len() {
        assert!(Batch::parse(&action[..len]).is_err());
    }
    let mut bad = action.clone();
    bad.push(0);
    assert!(Batch::parse(&bad).is_err());
    for (index, byte) in [
        (0, 0),
        (0, 65),
        (33, 0),
        (33, 255), // claimed count must still match the encoded calls
        (34, 4),
        (35, 65),
        (36, 4),
        (37, 4),
    ] {
        let mut bad = action.clone();
        bad[index] = byte;
        assert!(Batch::parse(&bad).is_err(), "index {index}, byte {byte}");
    }
    // A table entry that no instruction references is forbidden.
    let mut bad = action.clone();
    bad[0] = 5;
    assert!(Batch::parse(&bad).is_err());
    let mut data = vec![1];
    data.extend_from_slice(&[0; 32]);
    data.extend_from_slice(&[1, 0, 0]);
    data.extend_from_slice(&1024u16.to_le_bytes());
    data.extend_from_slice(&[0; 1024]);
    assert!(Batch::parse(&data).is_ok());
    data[36..38].copy_from_slice(&1025u16.to_le_bytes());
    data.push(0);
    assert!(Batch::parse(&data).is_err());
    let mut repeated = vec![1];
    repeated.extend_from_slice(&[0; 32]);
    repeated.extend_from_slice(&[1, 0, 64]);
    repeated.extend_from_slice(&[0; 128]);
    repeated.extend_from_slice(&0u16.to_le_bytes());
    assert!(Batch::parse(&repeated).is_ok());
    assert!(Batch::parse(&vec![0; MAX_ACTION + 1]).is_err());
}

#[test]
fn compact_batch_accepts_the_full_nonzero_u8_count_and_checks_every_call() {
    for count in [9u8, 17, 128, 255] {
        let mut action = vec![1];
        action.extend_from_slice(&[0; 32]);
        action.push(count);
        // One target, no metas and no data: each call occupies four bytes.
        for _ in 0..count {
            action.extend_from_slice(&[0, 0, 0, 0]);
        }
        let parsed = Batch::parse(&action).unwrap();
        assert_eq!(parsed.instruction_count, count as usize);
        assert_eq!(parsed.calls.len(), count as usize * 4);
        let mut invalid_last = action.clone();
        invalid_last[action.len() - 4] = 1; // outside the one-key table
        assert!(Batch::parse(&invalid_last).is_err());
        assert!(Batch::parse(&action[..action.len() - 1]).is_err());
        action.push(0);
        assert!(Batch::parse(&action).is_err());
    }
}
