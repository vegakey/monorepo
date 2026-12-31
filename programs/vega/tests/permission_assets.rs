//! Standalone path imports keep these tests usable before permission registration.
#[allow(dead_code)]
#[path = "../src/permissions/assets.rs"]
mod assets;
#[allow(dead_code)]
#[path = "../src/errors.rs"]
mod errors;

use assets::*;
use errors::{BAD_POLICY, BAD_STATE};

const OWNER: [u8; 32] = [9; 32];
const MINT: [u8; 32] = [8; 32];

fn account() -> Vec<u8> {
    let mut data = vec![0; TOKEN_ACCOUNT_LEN];
    data[..32].copy_from_slice(&MINT);
    data[32..64].copy_from_slice(&OWNER);
    data[64..72].copy_from_slice(&1000u64.to_le_bytes());
    data[108] = 1;
    data
}

fn mint() -> Vec<u8> {
    let mut data = vec![0; MINT_LEN];
    data[36..44].copy_from_slice(&1000u64.to_le_bytes());
    data[44] = 6;
    data[45] = 1;
    data
}

fn extended(mut data: Vec<u8>, kind: u8, extensions: &[(u16, &[u8])]) -> Vec<u8> {
    data.resize(165, 0);
    data.push(kind);
    for &(tag, value) in extensions {
        data.extend_from_slice(&tag.to_le_bytes());
        data.extend_from_slice(&(value.len() as u16).to_le_bytes());
        data.extend_from_slice(value);
    }
    if data.len() == 355 {
        data.extend_from_slice(&[0; 2]);
    }
    data
}

#[test]
fn canonical_ids_are_independently_base58_decoded() {
    fn decode(s: &str) -> [u8; 32] {
        let alphabet = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
        let mut result = [0u8; 32];
        for ch in s.bytes() {
            let mut carry = alphabet.iter().position(|c| *c == ch).unwrap() as u16;
            for byte in result.iter_mut().rev() {
                carry += *byte as u16 * 58;
                *byte = carry as u8;
                carry >>= 8;
            }
            assert_eq!(carry, 0);
        }
        result
    }
    assert_eq!(
        TOKEN_PROGRAM_ID,
        decode("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
    );
    assert_eq!(
        TOKEN_2022_PROGRAM_ID,
        decode("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")
    );
    assert_eq!(
        NATIVE_MINT,
        decode("So11111111111111111111111111111111111111112")
    );
    assert_eq!(
        NATIVE_2022_MINT,
        decode("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP")
    );
    assert_eq!(
        TokenProgram::from_owner(&TOKEN_PROGRAM_ID),
        Ok(TokenProgram::Classic)
    );
    assert_eq!(
        TokenProgram::from_owner(&TOKEN_2022_PROGRAM_ID),
        Ok(TokenProgram::Token2022)
    );
    assert_eq!(TokenProgram::from_owner(&OWNER), Err(BAD_POLICY));
}

#[test]
fn classic_fields_and_exact_lengths() {
    let mut data = account();
    data[72..76].copy_from_slice(&1u32.to_le_bytes());
    data[76..108].copy_from_slice(&[7; 32]);
    data[121..129].copy_from_slice(&17u64.to_le_bytes());
    data[129..133].copy_from_slice(&1u32.to_le_bytes());
    data[133..165].copy_from_slice(&OWNER);
    let parsed = TokenAccount::parse(TokenProgram::Classic, &data).unwrap();
    assert_eq!(parsed.program(), TokenProgram::Classic);
    assert_eq!(parsed.mint(), &MINT);
    assert_eq!(parsed.owner(), &OWNER);
    assert_eq!(parsed.amount(), 1000);
    assert_eq!(parsed.delegate(), Some(&[7; 32]));
    assert_eq!(parsed.delegated_amount(), 17);
    assert_eq!(parsed.close_authority(), Some(&OWNER));
    assert_eq!(parsed.state(), TokenState::Initialized);
    assert_eq!(parsed.native_reserve(), None);
    assert_eq!(parsed.validate_source(&MINT, &OWNER), Ok(()));
    assert_eq!(parsed.validate_bounded_cpi(&MINT, &OWNER), Err(BAD_POLICY));
    assert_eq!(parsed.validate_source(&[0; 32], &OWNER), Err(BAD_POLICY));
    assert_eq!(parsed.validate_source(&MINT, &[0; 32]), Err(BAD_POLICY));
    for len in [0, 81, 82, 164, 166, 355] {
        assert_eq!(
            TokenAccount::parse(TokenProgram::Classic, &vec![0; len]).unwrap_err(),
            BAD_STATE
        );
    }
    let m = mint();
    let parsed = Mint::parse(TokenProgram::Classic, &m).unwrap();
    assert_eq!(parsed.decimals(), 6);
    assert_eq!(parsed.supply(), 1000);
    assert_eq!(parsed.mint_authority(), None);
    assert_eq!(parsed.freeze_authority(), None);
    assert_eq!(parsed.transfer_fee(0, 1), None);
    assert_eq!(
        parsed.validate_account(
            &MINT,
            &TokenAccount::parse(TokenProgram::Classic, &account()).unwrap()
        ),
        Ok(())
    );
    for len in [0, 81, 83, 165, 166, 355] {
        assert_eq!(
            Mint::parse(TokenProgram::Classic, &vec![0; len]).unwrap_err(),
            BAD_STATE
        );
    }
}

#[test]
fn rejects_bad_options_uninitialized_and_wrong_state() {
    for offset in [72, 109, 129] {
        for tag in [2u32, 256, u32::MAX] {
            let mut data = account();
            data[offset..offset + 4].copy_from_slice(&tag.to_le_bytes());
            assert_eq!(
                TokenAccount::parse(TokenProgram::Classic, &data).unwrap_err(),
                BAD_STATE
            );
        }
    }
    for state in [0, 3, 255] {
        let mut data = account();
        data[108] = state;
        assert_eq!(
            TokenAccount::parse(TokenProgram::Classic, &data).unwrap_err(),
            BAD_STATE
        );
    }
    let mut data = account();
    data[108] = 2;
    let parsed = TokenAccount::parse(TokenProgram::Classic, &data).unwrap();
    assert_eq!(parsed.state(), TokenState::Frozen);
    assert_eq!(parsed.validate_source(&MINT, &OWNER), Err(BAD_POLICY));
    for offset in [0, 46] {
        let mut data = mint();
        data[offset] = 2;
        assert_eq!(
            Mint::parse(TokenProgram::Classic, &data).unwrap_err(),
            BAD_STATE
        );
    }
    for initialized in [0, 2, 255] {
        let mut data = mint();
        data[45] = initialized;
        assert_eq!(
            Mint::parse(TokenProgram::Classic, &data).unwrap_err(),
            BAD_STATE
        );
    }
}

#[test]
fn fingerprint_binds_approval_authority_state_length_and_program() {
    let data = account();
    let baseline = TokenAccount::parse(TokenProgram::Classic, &data)
        .unwrap()
        .fingerprint();
    let mut changed = data.clone();
    changed[64..72].copy_from_slice(&0u64.to_le_bytes());
    assert_eq!(
        TokenAccount::parse(TokenProgram::Classic, &changed)
            .unwrap()
            .fingerprint(),
        baseline
    );
    // Even bytes ignored by COption::None remain integrity protected.
    for offset in [0, 32, 76, 113, 121, 133] {
        let mut changed = data.clone();
        changed[offset] ^= 1;
        assert_ne!(
            TokenAccount::parse(TokenProgram::Classic, &changed)
                .unwrap()
                .fingerprint(),
            baseline
        );
    }
    let mut changed = data.clone();
    changed[108] = 2;
    assert_ne!(
        TokenAccount::parse(TokenProgram::Classic, &changed)
            .unwrap()
            .fingerprint(),
        baseline
    );
    let mut changed = data.clone();
    changed[72] = 1;
    assert_ne!(
        TokenAccount::parse(TokenProgram::Classic, &changed)
            .unwrap()
            .fingerprint(),
        baseline
    );
    let changed = extended(data.clone(), 2, &[(7, &[])]);
    assert_ne!(
        TokenAccount::parse(TokenProgram::Token2022, &changed)
            .unwrap()
            .fingerprint(),
        baseline
    );
    assert_ne!(
        TokenAccount::parse(TokenProgram::Token2022, &data)
            .unwrap()
            .fingerprint(),
        baseline
    );
    let mut changed = data.clone();
    changed[129] = 1;
    changed[133..165].fill(7);
    assert_eq!(
        TokenAccount::parse(TokenProgram::Classic, &changed)
            .unwrap()
            .validate_bounded_cpi(&MINT, &OWNER),
        Err(BAD_POLICY)
    );
    assert_eq!(
        TokenAccount::parse(TokenProgram::Classic, &data)
            .unwrap()
            .validate_bounded_cpi(&MINT, &OWNER),
        Ok(())
    );
}

#[test]
fn token2022_headers_lengths_duplicates_and_hidden_tlv_reject() {
    let data = extended(account(), 2, &[(2, &5u64.to_le_bytes()), (7, &[])]);
    let parsed = TokenAccount::parse(TokenProgram::Token2022, &data).unwrap();
    assert!(parsed.has_extension(7));
    assert!(!parsed.has_extension(32));
    assert_eq!(parsed.withheld_amount(), 5);
    let mut cases = Vec::new();
    let mut wrong_type = data.clone();
    wrong_type[165] = 1;
    cases.push(wrong_type);
    cases.push(extended(account(), 2, &[(2, &[0; 7])]));
    cases.push(extended(account(), 2, &[(7, &[0])]));
    cases.push(extended(account(), 2, &[(7, &[]), (7, &[])]));
    cases.push(extended(account(), 2, &[(1, &[0; 108])]));
    let mut truncated = data.clone();
    truncated.pop();
    cases.push(truncated);
    let mut hidden = extended(account(), 2, &[(7, &[])]);
    hidden.extend_from_slice(&[0, 0, 0, 0, 7, 0, 0, 0]);
    cases.push(hidden);
    let mut one_byte = extended(account(), 2, &[]);
    one_byte.push(7);
    cases.push(one_byte);
    let mut huge = data.clone();
    huge[168..170].copy_from_slice(&65535u16.to_le_bytes());
    cases.push(huge);
    let mut multisig = data.clone();
    multisig.resize(355, 0);
    cases.push(multisig);
    for malformed in cases {
        assert_eq!(
            TokenAccount::parse(TokenProgram::Token2022, &malformed).unwrap_err(),
            BAD_STATE
        );
    }
    for len in 166..170 {
        // zero allocated slack and upstream one-byte realloc tail
        let mut padded = extended(account(), 2, &[]);
        padded.resize(len, 0);
        assert!(TokenAccount::parse(TokenProgram::Token2022, &padded).is_ok());
    }
    let mut bad_padding = extended(mint(), 1, &[(18, &[0; 64])]);
    bad_padding[82] = 1;
    assert_eq!(
        Mint::parse(TokenProgram::Token2022, &bad_padding).unwrap_err(),
        BAD_STATE
    );
}

#[test]
fn every_unsupported_extension_is_closed_by_default() {
    for tag in [
        4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 24, 25, 26, 27, 28, 29, 65535,
    ] {
        let data = extended(account(), 2, &[(tag, &[])]);
        assert_eq!(
            TokenAccount::parse(TokenProgram::Token2022, &data).unwrap_err(),
            BAD_POLICY
        );
        let data = extended(mint(), 1, &[(tag, &[])]);
        assert_eq!(
            Mint::parse(TokenProgram::Token2022, &data).unwrap_err(),
            BAD_POLICY
        );
    }
}

#[test]
fn wrapped_sol_rejects_bounded_cpi_and_checks_reserve_without_requiring_sync() {
    for program in [TokenProgram::Classic, TokenProgram::Token2022] {
        let mut data = account();
        data[..32].copy_from_slice(program.native_mint());
        assert_eq!(TokenAccount::parse(program, &data).unwrap_err(), BAD_STATE);
        data[109] = 1;
        data[113..121].copy_from_slice(&2000u64.to_le_bytes());
        let parsed = TokenAccount::parse(program, &data).unwrap();
        assert_eq!(parsed.native_reserve(), Some(2000));
        assert_eq!(
            parsed.validate_source(program.native_mint(), &OWNER),
            Ok(())
        );
        assert_eq!(
            parsed.validate_bounded_cpi(program.native_mint(), &OWNER),
            Err(BAD_POLICY)
        );
        assert_eq!(parsed.validate_native_balance(2999), Err(BAD_STATE));
        assert_eq!(parsed.validate_native_balance(1999), Err(BAD_STATE));
        assert_eq!(parsed.validate_native_balance(3000), Ok(()));
        assert_eq!(parsed.validate_native_balance(9000), Ok(())); // unsynced deposit
        let baseline = parsed.fingerprint();
        let mut changed = data.clone();
        changed[113] ^= 1;
        assert_ne!(
            TokenAccount::parse(program, &changed)
                .unwrap()
                .fingerprint(),
            baseline
        );
        data[..32].copy_from_slice(&MINT);
        assert_eq!(TokenAccount::parse(program, &data).unwrap_err(), BAD_STATE);
    }
}

#[test]
fn fees_charge_gross_amount_and_only_withheld_accumulators_are_mutable() {
    let mut config = [0u8; 108];
    config[64..72].copy_from_slice(&12u64.to_le_bytes());
    config[80..88].copy_from_slice(&99u64.to_le_bytes()); // older maximum
    config[88..90].copy_from_slice(&25u16.to_le_bytes()); // 0.25%
    config[90..98].copy_from_slice(&100u64.to_le_bytes()); // new epoch
    config[98..106].copy_from_slice(&500u64.to_le_bytes());
    config[106..108].copy_from_slice(&100u16.to_le_bytes()); // 1%
    let data = extended(mint(), 1, &[(1, &config)]);
    let parsed = Mint::parse(TokenProgram::Token2022, &data).unwrap();
    assert_eq!(parsed.withheld_amount(), 12);
    assert_eq!(parsed.transfer_fee(99, 1), Some(1));
    assert_eq!(parsed.transfer_fee(99, 40_000), Some(99));
    assert_eq!(parsed.transfer_fee(100, 40_000), Some(400));
    assert_eq!(parsed.transfer_fee(100, u64::MAX), Some(500));
    assert_eq!(parsed.transfer_fee(100, 0), Some(0));
    let baseline = parsed.fingerprint();
    let mut changed = data.clone();
    changed[234] ^= 1; // value start 170 + withheld offset64
    assert_eq!(
        Mint::parse(TokenProgram::Token2022, &changed)
            .unwrap()
            .fingerprint(),
        baseline
    );
    for offset in [36, 170, 202, 242, 258, 260, 276] {
        let mut changed = data.clone();
        changed[offset] ^= 1;
        assert_ne!(
            Mint::parse(TokenProgram::Token2022, &changed)
                .unwrap()
                .fingerprint(),
            baseline
        );
    }
    let mut invalid = config;
    invalid[106..108].copy_from_slice(&10001u16.to_le_bytes());
    assert_eq!(
        Mint::parse(
            TokenProgram::Token2022,
            &extended(mint(), 1, &[(1, &invalid)])
        )
        .unwrap_err(),
        BAD_STATE
    );
    let source = extended(account(), 2, &[(2, &15u64.to_le_bytes()), (7, &[])]);
    let parsed_source = TokenAccount::parse(TokenProgram::Token2022, &source).unwrap();
    assert_eq!(parsed.validate_account(&MINT, &parsed_source), Ok(()));
    let before = parsed_source.fingerprint();
    let mut after = source.clone();
    after[64..72].copy_from_slice(&600u64.to_le_bytes());
    after[170..178].copy_from_slice(&200u64.to_le_bytes());
    let after = TokenAccount::parse(TokenProgram::Token2022, &after).unwrap();
    assert_eq!(after.fingerprint(), before);
    assert_eq!(parsed_source.amount() - after.amount(), 400); // no fee discount
    assert_eq!(
        parsed.validate_account(
            &MINT,
            &TokenAccount::parse(TokenProgram::Token2022, &account()).unwrap()
        ),
        Err(BAD_POLICY)
    );
    assert_eq!(
        parsed.validate_account(
            &MINT,
            &TokenAccount::parse(TokenProgram::Classic, &account()).unwrap()
        ),
        Err(BAD_POLICY)
    );
}

#[test]
fn benign_metadata_is_validated_and_integrity_bound() {
    let mut metadata = vec![0; 64];
    metadata[32..64].copy_from_slice(&MINT);
    for s in ["Token", "T", "https://example.test"] {
        metadata.extend_from_slice(&(s.len() as u32).to_le_bytes());
        metadata.extend_from_slice(s.as_bytes());
    }
    metadata.extend_from_slice(&0u32.to_le_bytes());
    let data = extended(
        mint(),
        1,
        &[
            (18, &[0; 64]),
            (19, &metadata),
            (20, &[0; 64]),
            (21, &[0; 80]),
            (22, &[0; 64]),
            (23, &[0; 72]),
            (3, &[0; 32]),
        ],
    );
    let baseline = Mint::parse(TokenProgram::Token2022, &data)
        .unwrap()
        .fingerprint();
    let mut changed = data.clone();
    changed[170] = 1;
    assert_ne!(
        Mint::parse(TokenProgram::Token2022, &changed)
            .unwrap()
            .fingerprint(),
        baseline
    );
    for value in [
        vec![],
        vec![0; 79],
        {
            let mut m = metadata.clone();
            m.push(0);
            m
        },
        {
            let mut m = metadata.clone();
            m[64..68].copy_from_slice(&u32::MAX.to_le_bytes());
            m
        },
        {
            let mut m = metadata.clone();
            m[68] = 255;
            m
        },
    ] {
        assert_eq!(
            Mint::parse(
                TokenProgram::Token2022,
                &extended(mint(), 1, &[(19, &value)])
            )
            .unwrap_err(),
            BAD_STATE
        );
    }
    assert!(Mint::parse(
        TokenProgram::Token2022,
        &extended(mint(), 1, &[(19, &[0; 185])])
    )
    .is_err());
    // A 355-byte extension layout receives the upstream two-byte adjustment.
    let mut exact_metadata = vec![0; 185];
    exact_metadata[64..68].copy_from_slice(&105u32.to_le_bytes());
    let padded = extended(mint(), 1, &[(19, &exact_metadata)]);
    assert_eq!(padded.len(), 357);
    assert!(Mint::parse(TokenProgram::Token2022, &padded).is_ok());
}

#[test]
fn plain_sol_requires_system_owner_and_empty_data() {
    assert_eq!(
        SolAccount::parse(&SYSTEM_PROGRAM_ID, &[], 42)
            .unwrap()
            .lamports(),
        42
    );
    assert_eq!(
        SolAccount::parse(&TOKEN_PROGRAM_ID, &[], 42),
        Err(BAD_POLICY)
    );
    assert_eq!(
        SolAccount::parse(&SYSTEM_PROGRAM_ID, &[0], 42),
        Err(BAD_POLICY)
    );
}

#[test]
fn permission_profiles_are_stricter_than_supported_layouts() {
    for (mut data, kind) in [(account(), 2), (mint(), 1)] {
        data.resize(MAX_TOKEN_DATA_LEN, 0);
        data[165] = kind;
        if kind == 2 {
            assert!(TokenAccount::parse(TokenProgram::Token2022, &data).is_ok());
        } else {
            assert!(Mint::parse(TokenProgram::Token2022, &data).is_ok());
        }
        data.push(0);
        assert_eq!(
            TokenAccount::parse(TokenProgram::Token2022, &data).unwrap_err(),
            BAD_POLICY
        );
        assert_eq!(
            Mint::parse(TokenProgram::Token2022, &data).unwrap_err(),
            BAD_POLICY
        );
    }
    assert_eq!(TokenProfile::from_byte(1), Ok(TokenProfile::Basic));
    assert_eq!(TokenProfile::from_byte(2), Ok(TokenProfile::Metadata));
    for value in [0, 3, 255] {
        assert_eq!(TokenProfile::from_byte(value), Err(BAD_POLICY));
    }
    for profile in [TokenProfile::Basic, TokenProfile::Metadata] {
        for program in [TokenProgram::Classic, TokenProgram::Token2022] {
            let data = account();
            assert_eq!(
                TokenAccount::parse(program, &data)
                    .unwrap()
                    .validate_profile(profile),
                Ok(())
            );
            let data = mint();
            assert_eq!(
                Mint::parse(program, &data)
                    .unwrap()
                    .validate_profile(profile),
                Ok(())
            );
        }
        let data = extended(account(), 2, &[(7, &[])]);
        assert_eq!(
            TokenAccount::parse(TokenProgram::Token2022, &data)
                .unwrap()
                .validate_profile(profile),
            Ok(())
        );
        let data = extended(account(), 2, &[(2, &[0; 8])]);
        assert_eq!(
            TokenAccount::parse(TokenProgram::Token2022, &data)
                .unwrap()
                .validate_profile(profile),
            Err(BAD_POLICY)
        );
        for (tag, value) in [(1, vec![0; 108]), (3, vec![0; 32])] {
            let data = extended(mint(), 1, &[(tag, &value)]);
            assert_eq!(
                Mint::parse(TokenProgram::Token2022, &data)
                    .unwrap()
                    .validate_profile(profile),
                Err(BAD_POLICY)
            );
        }
    }
    for (tag, value) in [
        (18, vec![0; 64]),
        (19, vec![0; 80]),
        (20, vec![0; 64]),
        (21, vec![0; 80]),
        (22, vec![0; 64]),
        (23, vec![0; 72]),
    ] {
        let data = extended(mint(), 1, &[(tag, &value)]);
        let parsed = Mint::parse(TokenProgram::Token2022, &data).unwrap();
        assert_eq!(
            parsed.validate_profile(TokenProfile::Basic),
            Err(BAD_POLICY)
        );
        assert_eq!(parsed.validate_profile(TokenProfile::Metadata), Ok(()));
    }
    let mut native = account();
    native[..32].copy_from_slice(&NATIVE_MINT);
    native[109] = 1;
    assert_eq!(
        TokenAccount::parse(TokenProgram::Classic, &native)
            .unwrap()
            .validate_direct_transfer(&NATIVE_MINT, &OWNER),
        Ok(())
    );
    let mut foreign_delegate = account();
    foreign_delegate[72] = 1;
    assert_eq!(
        TokenAccount::parse(TokenProgram::Classic, &foreign_delegate)
            .unwrap()
            .validate_direct_transfer(&MINT, &OWNER),
        Err(BAD_POLICY)
    );
}

#[test]
fn malformed_short_inputs_never_panic() {
    // Deterministic adversarial headers plus all short lengths exercise bounds
    // before any offset reads. Parsing can reject but must never panic.
    let mut random = 0x12ab34cdu32;
    for length in 0..512 {
        let mut data = vec![0; length];
        for byte in &mut data {
            random ^= random << 13;
            random ^= random >> 17;
            random ^= random << 5;
            *byte = random as u8;
        }
        for program in [TokenProgram::Classic, TokenProgram::Token2022] {
            let _ = TokenAccount::parse(program, &data);
            let _ = Mint::parse(program, &data);
        }
    }
}
