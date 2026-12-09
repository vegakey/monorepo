//! Independent wire fixtures exercise the compiled SBF verifier and real CPI.
use super::*;
use solana_winternitz::hazmat::{OneTime, SecretKey};

const RECORD_LEN: usize = 466;
const CURRENT: usize = 425;
const ROTATION_DOMAIN: &[u8] = b"vegakey-winternitz-delegate-v1";

struct WKey(SecretKey);

impl WKey {
    fn new(seed: u8) -> Self {
        // Public deterministic secrets are confined to synthetic test fixtures.
        Self(SecretKey::from_secrets(&[seed; 828], [seed; 18]).unwrap())
    }

    fn public(&self) -> [u8; 41] {
        self.0.verifying_key().to_bytes()
    }

    fn sign(&self, digest: &[u8; 32]) -> [u8; 849] {
        self.0
            .sign_at(0, digest, |bytes| {
                openssl::rand::rand_bytes(bytes).unwrap();
                Ok(())
            })
            .unwrap()
            .to_bytes()
    }
}

fn proof(h: &Harness, key: &WKey, next: &WKey, kind: u8, action: &[u8], nonce: u64) -> Signed {
    proof_digest(h, key, next, kind, action, nonce, false)
}

fn proof_digest(
    h: &Harness,
    key: &WKey,
    next: &WKey,
    kind: u8,
    action: &[u8],
    nonce: u64,
    forge_digest: bool,
) -> Signed {
    let challenge = challenge(&h.program, &h.wallet, nonce, EXPIRY, kind, action);
    let mut authenticator = hash(b"wallet.example").to_bytes().to_vec();
    authenticator.extend_from_slice(&[5, 0, 0, 0, 0]);
    let client = format!(
        r#"{{"type":"webauthn.get","challenge":"{}","origin":"{}","crossOrigin":false}}"#,
        b64url(&challenge),
        ORIGIN,
    );
    let mut message = authenticator.clone();
    message.extend_from_slice(hash(client.as_bytes()).as_ref());
    assert_eq!(message.len(), 69);
    let mut digest = hashv(&[ROTATION_DOMAIN, &message, &next.public()]).to_bytes();
    if forge_digest {
        digest[0] ^= 1;
    }
    let signature = key.sign(&digest);
    key.0
        .verifying_key()
        .verify(
            &digest,
            &solana_winternitz::Signature::from_bytes(&signature),
        )
        .unwrap();
    let mut wire = nonce.to_le_bytes().to_vec();
    wire.extend_from_slice(&EXPIRY.to_le_bytes());
    append_bytes(&mut wire, action);
    append_bytes(&mut wire, &authenticator);
    append_bytes(&mut wire, client.as_bytes());
    wire.extend_from_slice(&next.public());
    wire.extend_from_slice(&signature);
    Signed {
        wire,
        precompile: None,
    }
}

fn enroll_w(h: &mut Harness, root: &Key, record: Address, key: &WKey, inline: bool) {
    enroll_scoped_w(h, root, record, key, &full_policy(), inline);
}

fn enroll_scoped_w(
    h: &mut Harness,
    root: &Key,
    record: Address,
    key: &WKey,
    policy: &[u8],
    inline: bool,
) -> Grant {
    let g = grant(h, record);
    create_record(h, record, RECORD_LEN);
    vacant(h, g.policy);
    vacant(h, g.control);
    let mut action = record.as_ref().to_vec();
    action.extend_from_slice(&h.nonce().to_le_bytes());
    action.push(3);
    action.extend_from_slice(&key.public());
    append_bytes(&mut action, policy);
    let signed = Signed::new(h, root, ENROLL_SCOPED, &action);
    let ix = operation(
        h,
        ENROLL_SCOPED,
        &signed,
        Some((record, true, true)),
        vec![
            AccountMeta::new(g.policy, false),
            AccountMeta::new(g.control, false),
            AccountMeta::new(h.payer, true),
            AccountMeta::new_readonly(SYSTEM, false),
        ],
        inline,
    );
    h.accept(&transaction(&signed, ix));
    assert_record_w(h, record, key, key, 0);
    assert_eq!(&h.account(record).data[320..352], g.policy.as_ref());
    assert_eq!(h.account(g.policy).data[11], 3);
    assert_eq!(&h.account(g.policy).data[256..256 + policy.len()], policy);
    g
}

fn assert_record_w(h: &Harness, record: Address, initial: &WKey, current: &WKey, status: u8) {
    let account = h.account(record);
    let d = &account.data;
    assert_eq!(account.owner, h.program);
    assert_eq!(d.len(), RECORD_LEN);
    assert_eq!(&d[..8], b"VGSIG001");
    assert_eq!(
        &d[8..14],
        &[0, h.account(h.wallet).data[9], status, 1, 3, 0]
    );
    assert!(d[14..24].iter().all(|b| *b == 0));
    assert_eq!(&d[24..288], &h.account(h.wallet).data[24..288]);
    assert_eq!(&d[288..320], h.wallet.as_ref());
    assert!(d[352..384].iter().all(|b| *b == 0));
    assert_eq!(&d[384..CURRENT], &initial.public());
    assert_eq!(&d[CURRENT..], &current.public());
}

fn activate_w(h: &mut Harness, record: Address, key: &WKey, next: &WKey, inline: bool) {
    let signed = proof(h, key, next, ACTIVATE, record.as_ref(), h.nonce());
    let ix = operation(
        h,
        ACTIVATE,
        &signed,
        Some((record, true, false)),
        vec![],
        inline,
    );
    h.accept(&transaction(&signed, ix));
}

fn scoped_w(h: &Harness, g: Grant, key: &WKey, next: &WKey, kind: u8, inner: &[u8]) -> Signed {
    proof(
        h,
        key,
        next,
        kind,
        &selected(g.record, inner),
        u64_at(h, g.policy, 104),
    )
}

fn execution_w(h: &mut Harness, g: Grant, signed: &Signed, kind: u8, inline: bool) -> Instruction {
    let metas = sol_metas(h);
    let mut ix = execution(h, g, signed, kind, metas, inline);
    ix.accounts[1].is_writable = true;
    ix
}

#[test]
fn winternitz_native_storage_identity_and_initialization_tags_are_fixed() {
    use vegakey_passkey_wallet::authority::Authority;

    let initial = WKey::new(8);
    let next = WKey::new(9);
    let authority = Authority::from_byte(3).unwrap();
    assert_eq!(authority.wallet_len(), RECORD_LEN);
    assert_eq!(authority.public_key_len(), 41);
    let mut data = vec![0; RECORD_LEN];
    data[11] = 1;
    authority.prepare(&initial.public(), &mut data).unwrap();
    authority.validate_storage(&data).unwrap();
    assert_eq!(&data[384..425], &initial.public());
    assert_eq!(&data[425..466], &initial.public());
    data[425..466].copy_from_slice(&next.public());
    authority.validate_storage(&data).unwrap();
    assert_eq!(authority.policy_identity(&data), initial.public());
    for length in [0, 383, 465, 467, WALLET_LEN] {
        assert!(authority.validate_storage(&vec![0; length]).is_err());
    }
    for range in [384..425, 425..466] {
        let mut invalid = data.clone();
        invalid[range].fill(0);
        assert!(authority.validate_storage(&invalid).is_err());
    }
    data[11] = 0;
    assert!(authority.validate_storage(&data).is_err());
    for tag in 0..=u8::MAX {
        if let Ok(root) = Authority::from_init_tag(tag) {
            assert_ne!(root.algorithm(), 3);
        }
    }
}

#[test]
fn winternitz_is_delegate_only_even_with_an_otherwise_valid_root_record() {
    let (mut h, _) = es_root(true);
    let initial = WKey::new(11);
    let next = WKey::new(12);
    // A structurally valid algorithm-3 state must never be accepted as a root.
    let mut data = h.account(h.wallet).data[..384].to_vec();
    data[12] = 3;
    data.extend_from_slice(&initial.public());
    data.extend_from_slice(&initial.public());
    h.accounts
        .iter_mut()
        .find(|(k, _)| *k == h.wallet)
        .unwrap()
        .1
        .data = data;
    let action = sol_transfer(h.vault, h.recipient, 1);
    let signed = proof(&h, &initial, &next, 2, &action, h.nonce());
    let metas = single_accounts(&h);
    let ix = operation(&mut h, 2, &signed, None, metas, true);
    reject(&h, &[ix]);
}

#[test]
fn winternitz_enrollment_activation_and_sequential_execution_keep_static_identity() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let keys = [WKey::new(20), WKey::new(21), WKey::new(22), WKey::new(23)];
        let record = address(100);
        let root_key = h.account(h.wallet).data[384..].to_vec();
        let start = h.nonce();
        enroll_w(&mut h, &root, record, &keys[0], inline);
        let pending = proof(
            &h,
            &keys[0],
            &keys[1],
            EXECUTE,
            &transfer_action(&h, record, 1),
            u64_at(&h, grant(&h, record).policy, 104),
        );
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &pending,
            Some((record, true, false)),
            metas,
            inline,
        );
        reject(&h, &[ix]);
        let header = h.account(record).data[..384].to_vec();
        activate_w(&mut h, record, &keys[0], &keys[1], inline);
        assert_record_w(&h, record, &keys[0], &keys[1], 1);
        let mut activated_header = header;
        activated_header[10] = 1;
        assert_eq!(&h.account(record).data[..384], &activated_header);
        let before = h.balance(h.recipient);
        for (index, kind) in [EXECUTE, BATCH].into_iter().enumerate() {
            let action = if kind == EXECUTE {
                transfer_action(&h, record, 2)
            } else {
                batch_action(&h, record, &[1, 2])
            };
            let signed = proof(
                &h,
                &keys[index + 1],
                &keys[index + 2],
                kind,
                &action,
                u64_at(&h, grant(&h, record).policy, 104),
            );
            let metas = single_accounts(&h);
            let mut ix = operation(
                &mut h,
                kind,
                &signed,
                Some((record, true, false)),
                metas,
                inline,
            );
            let record_index = 1;
            ix.accounts[record_index].is_writable = false;
            reject(&h, std::slice::from_ref(&ix));
            ix.accounts[record_index].is_writable = true;
            h.accept(std::slice::from_ref(&ix));
            reject(&h, &[ix]);
            assert_record_w(&h, record, &keys[0], &keys[index + 2], 1);
            assert_eq!(&h.account(record).data[..384], &activated_header);
        }
        // Fresh nonce isolates current-key enforcement from ordinary replay rejection.
        let stale = proof(
            &h,
            &keys[1],
            &keys[2],
            EXECUTE,
            &transfer_action(&h, record, 1),
            u64_at(&h, grant(&h, record).policy, 104),
        );
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &stale,
            Some((record, true, false)),
            metas,
            inline,
        );
        reject(&h, &[ix]);
        assert_eq!(h.nonce(), start + 4);
        assert_eq!(u64_at(&h, grant(&h, record).policy, 104), 2);
        assert_eq!(h.balance(h.recipient), before + 5);
        assert_eq!(&h.account(h.wallet).data[384..], &root_key);
    }
}

#[test]
fn winternitz_forged_next_digest_signature_and_proof_lengths_cannot_rotate() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let initial = WKey::new(30);
        let current = WKey::new(31);
        let next = WKey::new(32);
        let record = address(100);
        enroll_w(&mut h, &root, record, &initial, inline);
        activate_w(&mut h, record, &initial, &current, inline);
        let action = transfer_action(&h, record, 1);
        let good = proof(
            &h,
            &current,
            &next,
            EXECUTE,
            &action,
            u64_at(&h, grant(&h, record).policy, 104),
        );
        let mut variants = vec![];
        let mut forged_next = good.clone();
        let offset = forged_next.wire.len() - 890;
        forged_next.wire[offset..offset + 41].copy_from_slice(&WKey::new(33).public());
        variants.push(forged_next);
        let mut zero_next = good.clone();
        zero_next.wire[offset..offset + 41].fill(0);
        variants.push(zero_next);
        variants.push(proof_digest(
            &h,
            &current,
            &next,
            EXECUTE,
            &action,
            u64_at(&h, grant(&h, record).policy, 104),
            true,
        ));
        // Even correctly signed rotations cannot retain the current key or
        // return to the enrolled identity that activation has already spent.
        variants.push(proof(
            &h,
            &current,
            &current,
            EXECUTE,
            &action,
            u64_at(&h, grant(&h, record).policy, 104),
        ));
        variants.push(proof(
            &h,
            &current,
            &initial,
            EXECUTE,
            &action,
            u64_at(&h, grant(&h, record).policy, 104),
        ));
        let mut forged_signature = good.clone();
        *forged_signature.wire.last_mut().unwrap() ^= 1;
        variants.push(forged_signature);
        let mut short = good.clone();
        short.wire.pop();
        variants.push(short);
        let mut long = good.clone();
        long.wire.push(0);
        variants.push(long);
        for signed in variants {
            let metas = single_accounts(&h);
            let ix = operation(
                &mut h,
                EXECUTE,
                &signed,
                Some((record, true, false)),
                metas,
                inline,
            );
            reject(&h, &[ix]);
            assert_record_w(&h, record, &initial, &current, 1);
        }
        // The unmodified proof succeeds after every rejection, proving no rotation occurred.
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &good,
            Some((record, true, false)),
            metas,
            inline,
        );
        h.accept(&[ix]);
        assert_record_w(&h, record, &initial, &next, 1);
    }
}

#[test]
fn winternitz_failed_cpi_rolls_back_rotation_and_exact_proof_retries_after_funding() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let initial = WKey::new(40);
        let current = WKey::new(41);
        let next = WKey::new(42);
        let final_key = WKey::new(43);
        let g = enroll_scoped_w(
            &mut h,
            &root,
            address(100),
            &initial,
            &native_policy(21, 2),
            inline,
        );
        activate_w(&mut h, g.record, &initial, &current, inline);
        h.accounts
            .iter_mut()
            .find(|(k, _)| *k == h.vault)
            .unwrap()
            .1
            .lamports = 5;
        let signed = scoped_w(&h, g, &current, &next, BATCH, &sol_batch(&h, &[4, 4]));
        let ix = execution_w(&mut h, g, &signed, BATCH, inline);
        let nonce = h.nonce();
        let recipient = h.balance(h.recipient);
        // Each component is possible alone. The second real transfer must fail.
        for _ in 0..2 {
            let single = scoped_w(
                &h,
                g,
                &current,
                &next,
                EXECUTE,
                &sol_transfer(h.vault, h.recipient, 4),
            );
            let single_ix = execution_w(&mut h, g, &single, EXECUTE, inline);
            let saved = h.accounts.clone();
            h.accept(&[single_ix]);
            h.accounts = saved;
        }
        reject_downstream_insufficient_funds(&h, std::slice::from_ref(&ix));
        assert_record_w(&h, g.record, &initial, &current, 1);
        let vault = h.vault;
        h.accept(&[transfer(&h.payer, &vault, 10)]);
        // Retry the exact instruction and its original 890-byte proof, without signing again.
        h.accept(std::slice::from_ref(&ix));
        assert_record_w(&h, g.record, &initial, &next, 1);
        assert_eq!(h.balance(h.recipient), recipient + 8);
        assert_eq!(h.nonce(), nonce + 1);
        assert_eq!(u64_at(&h, g.policy, 104), 1);
        assert_eq!(u64_at(&h, g.policy, 112), 1);
        assert_eq!(u64_at(&h, g.policy, 128), 13);
        reject(&h, &[ix]);
        let signed = scoped_w(
            &h,
            g,
            &next,
            &final_key,
            EXECUTE,
            &sol_transfer(h.vault, h.recipient, 1),
        );
        let ix = execution_w(&mut h, g, &signed, EXECUTE, inline);
        h.accept(&[ix]);
        assert_record_w(&h, g.record, &initial, &final_key, 1);
        assert_eq!(u64_at(&h, g.policy, 104), 2);
        assert_eq!(u64_at(&h, g.policy, 112), 0);
        assert_eq!(u64_at(&h, g.policy, 128), 12);
        assert_eq!(h.nonce(), nonce + 2);
    }
}

#[test]
fn winternitz_scoped_limits_revocation_and_expired_cleanup_preserve_tombstone() {
    {
        let inline = true;
        let (mut h, root) = es_root(inline);
        let initial = WKey::new(50);
        let current = WKey::new(51);
        let next = WKey::new(52);
        let final_key = WKey::new(53);
        let g = enroll_scoped_w(
            &mut h,
            &root,
            address(100),
            &initial,
            &native_policy(6, 1),
            inline,
        );
        activate_w(&mut h, g.record, &initial, &current, inline);
        let header = h.account(g.record).data[..CURRENT].to_vec();
        let signed = scoped_w(
            &h,
            g,
            &current,
            &next,
            EXECUTE,
            &sol_transfer(h.vault, h.recipient, 7),
        );
        let ix = execution_w(&mut h, g, &signed, EXECUTE, inline);
        reject(&h, &[ix]);
        let signed = scoped_w(
            &h,
            g,
            &current,
            &next,
            EXECUTE,
            &sol_transfer(h.vault, h.recipient, 4),
        );
        let ix = execution_w(&mut h, g, &signed, EXECUTE, inline);
        h.accept(&[ix]);
        assert_eq!(&h.account(g.record).data[..CURRENT], &header);
        assert_eq!(u64_at(&h, g.policy, 104), 1);
        assert_eq!(u64_at(&h, g.policy, 112), 0);
        assert_eq!(u64_at(&h, g.policy, 128), 2);
        let signed = scoped_w(
            &h,
            g,
            &next,
            &final_key,
            EXECUTE,
            &sol_transfer(h.vault, h.recipient, 1),
        );
        let ix = execution_w(&mut h, g, &signed, EXECUTE, inline);
        reject(&h, &[ix]);
        admin(
            &mut h,
            &root,
            REVOKE_SCOPED,
            &[&[1][..], g.record.as_ref()].concat(),
            vec![
                AccountMeta::new(g.record, false),
                AccountMeta::new(g.policy, false),
            ],
            inline,
        );
        assert_record_w(&h, g.record, &initial, &next, 2);
        let tombstone = h.account(g.record).clone();
        let nonce = h.nonce();
        let cleanup = Instruction::new_with_bytes(
            h.program,
            &[22],
            vec![
                AccountMeta::new(h.wallet, false),
                AccountMeta::new_readonly(g.record, false),
                AccountMeta::new(g.policy, false),
                AccountMeta::new(h.vault, false),
            ],
        );
        reject(&h, std::slice::from_ref(&cleanup)); // Revocation alone does not permit permissionless cleanup.
        h.svm.sysvars.clock.unix_timestamp = NOW + 100;
        let rent = h.balance(g.policy);
        let vault = h.balance(h.vault);
        h.accept(&[cleanup]);
        assert_eq!(h.nonce(), nonce);
        assert_eq!(h.account(g.record), &tombstone);
        assert_eq!(h.balance(h.vault), vault + rent);
        assert_eq!(h.balance(g.policy), 0);
        let signed = proof(
            &h,
            &next,
            &final_key,
            EXECUTE,
            &transfer_action(&h, g.record, 1),
            1,
        );
        let ix = execution_w(&mut h, g, &signed, EXECUTE, inline);
        reject(&h, &[ix]);
    }
}

#[test]
fn winternitz_valid_proof_stops_at_revocation_or_expiry_without_spending_current_key() {
    for revoked in [false, true] {
        let (mut h, root) = es_root(true);
        let initial = WKey::new(60);
        let current = WKey::new(61);
        let next = WKey::new(62);
        let g = enroll_scoped_w(
            &mut h,
            &root,
            address(100),
            &initial,
            &native_policy(10, 0),
            true,
        );
        activate_w(&mut h, g.record, &initial, &current, true);
        let signed = scoped_w(
            &h,
            g,
            &current,
            &next,
            EXECUTE,
            &sol_transfer(h.vault, h.recipient, 1),
        );
        let ix = execution_w(&mut h, g, &signed, EXECUTE, true);
        // Establish that this exact assertion and call work while the grant is available.
        let saved = h.accounts.clone();
        h.accept(std::slice::from_ref(&ix));
        h.accounts = saved;
        if revoked {
            admin(
                &mut h,
                &root,
                REVOKE_SCOPED,
                &[&[1][..], g.record.as_ref()].concat(),
                vec![
                    AccountMeta::new(g.record, false),
                    AccountMeta::new(g.policy, false),
                ],
                true,
            );
        } else {
            h.svm.sysvars.clock.unix_timestamp = NOW + 100;
        }
        reject(&h, std::slice::from_ref(&ix));
        assert_record_w(
            &h,
            g.record,
            &initial,
            &current,
            if revoked { 2 } else { 1 },
        );
        assert_eq!(u64_at(&h, g.policy, 104), 0);
        assert_eq!(u64_at(&h, g.policy, 128), 10);
        h.svm.sysvars.clock.unix_timestamp = NOW + 100;
        let tombstone = h.account(g.record).clone();
        let nonce = h.nonce();
        let rent = h.balance(g.policy);
        let vault = h.balance(h.vault);
        let cleanup = Instruction::new_with_bytes(
            h.program,
            &[22],
            vec![
                AccountMeta::new(h.wallet, false),
                AccountMeta::new_readonly(g.record, false),
                AccountMeta::new(g.policy, false),
                AccountMeta::new(h.vault, false),
            ],
        );
        h.accept(&[cleanup]);
        assert_eq!(h.account(g.record), &tombstone);
        assert_eq!(h.nonce(), nonce);
        assert_eq!(h.balance(h.vault), vault + rent);
        reject(&h, &[ix]);
    }
}
