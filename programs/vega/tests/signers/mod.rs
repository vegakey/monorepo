//! Independent synthetic authenticators against the compiled wallet program.
//! The shared harness owns transport and real cryptography, while these fixtures
//! encode signer actions and storage expectations without program/SDK encoders.

use super::*;
use pqcrypto_traits::sign::PublicKey as _;

const FALCON_LEN: usize = 1440;
const ENROLL: u8 = 18;
const REVOKE: u8 = 13;
const ACTIVATE: u8 = 14;
const PREPARE: u8 = 15;
const EXECUTE: u8 = 16;
const BATCH: u8 = 17;

enum Key {
    MlDsa(Box<[u8; 1312]>, Box<ml_dsa_44::PrivateKey>),
    Es256(es256::P256),
    Falcon(Box<falcon512::PublicKey>, Box<falcon512::SecretKey>),
}

impl Key {
    fn ml_dsa(seed: u8) -> Self {
        let (public, secret) = ml_dsa_44::KG::keygen_from_seed(&[seed; 32]);
        Self::MlDsa(Box::new(public.into_bytes()), Box::new(secret))
    }

    fn falcon() -> Self {
        let (public, secret) = falcon512::keypair();
        Self::Falcon(Box::new(public), Box::new(secret))
    }

    fn algorithm(&self) -> u8 {
        match self {
            Self::MlDsa(..) => 0,
            Self::Es256(..) => 1,
            Self::Falcon(..) => 2,
        }
    }

    fn raw(&self) -> Vec<u8> {
        match self {
            Self::MlDsa(public, _) => public.to_vec(),
            Self::Es256(key) => key.public.clone(),
            Self::Falcon(public, _) => public.as_bytes().to_vec(),
        }
    }

    fn storage_len(&self) -> usize {
        if self.algorithm() == 2 {
            FALCON_LEN
        } else {
            WALLET_LEN
        }
    }
}

#[derive(Clone)]
struct Signed {
    wire: Vec<u8>,
    precompile: Option<Instruction>,
}

impl Signed {
    fn new(h: &Harness, key: &Key, kind: u8, action: &[u8]) -> Self {
        Self::policy(
            h,
            key,
            kind,
            action,
            action_nonce(h, kind, action),
            5,
            ORIGIN,
        )
    }

    fn policy(
        h: &Harness,
        key: &Key,
        kind: u8,
        action: &[u8],
        nonce: u64,
        flags: u8,
        origin: &str,
    ) -> Self {
        let digest = challenge(&h.program, &h.wallet, nonce, EXPIRY, kind, action);
        Self::digest(key, action, nonce, &digest, flags, origin)
    }

    fn digest(
        key: &Key,
        action: &[u8],
        nonce: u64,
        digest: &[u8],
        flags: u8,
        origin: &str,
    ) -> Self {
        if let Key::Es256(key) = key {
            let proof =
                es256::Proof::with_digest(key, action, nonce, EXPIRY, digest, flags, origin);
            return Self {
                wire: proof.payload(),
                precompile: Some(proof.precompile(key)),
            };
        }
        let mut authenticator = hash(b"wallet.example").to_bytes().to_vec();
        authenticator.extend_from_slice(&[flags, 0, 0, 0, 0]);
        let client = format!(
            r#"{{"type":"webauthn.get","challenge":"{}","origin":"{}","crossOrigin":false}}"#,
            b64url(digest),
            origin,
        );
        Self::parts(key, action, nonce, &authenticator, client.as_bytes())
    }

    fn parts(key: &Key, action: &[u8], nonce: u64, authenticator: &[u8], client: &[u8]) -> Self {
        let mut message = authenticator.to_vec();
        message.extend_from_slice(hash(client).as_ref());
        let signature = match key {
            Key::MlDsa(_, secret) => secret
                .try_sign_with_seed(&[0; 32], &message, b"")
                .unwrap()
                .to_vec(),
            Key::Falcon(public, secret) => falcon::sign(public, secret, &message),
            Key::Es256(_) => unreachable!("use the shared native ES256 proof encoder"),
        };
        let mut wire = nonce.to_le_bytes().to_vec();
        wire.extend_from_slice(&EXPIRY.to_le_bytes());
        append_bytes(&mut wire, action);
        append_bytes(&mut wire, authenticator);
        append_bytes(&mut wire, client);
        wire.extend_from_slice(&signature);
        Self {
            wire,
            precompile: None,
        }
    }
}

fn transaction(proof: &Signed, ix: Instruction) -> Vec<Instruction> {
    let mut instructions: Vec<_> = proof.precompile.iter().cloned().collect();
    instructions.push(ix);
    instructions
}

fn reject(h: &Harness, instructions: &[Instruction]) {
    let result = h
        .svm
        .process_transaction_instructions(instructions, &h.accounts, Some(&h.payer));
    assert!(
        result.raw_result.is_err(),
        "Adversarial signer transaction succeeded"
    );
    assert!(
        matches!(
            result.program_result,
            mollusk_svm::result::types::TransactionProgramResult::Failure(_, _)
        ),
        "Rejection must return an ordinary program error, not a VM failure: {:?}",
        result.program_result
    );
    assert_eq!(
        result.resulting_accounts, h.accounts,
        "Rejected signer operation changed accounts"
    );
}

// Selected execution has a per-grant sequence; root administration has its
// independent revocation sequence. Keep malformed-record fixtures signable.
fn action_nonce(h: &Harness, kind: u8, action: &[u8]) -> u64 {
    if matches!(kind, EXECUTE | BATCH) && action.len() >= 32 {
        let record = Address::new_from_array(action[..32].try_into().unwrap());
        let g = permissions::grant(h, record);
        return h
            .accounts
            .iter()
            .find(|(key, _)| *key == g.policy)
            .and_then(|(_, account)| account.data.get(104..112))
            .map(|bytes| u64::from_le_bytes(bytes.try_into().unwrap()))
            .unwrap_or(0);
    }
    h.authorization_nonce(kind)
}

fn operation(
    h: &mut Harness,
    kind: u8,
    proof: &Signed,
    record: Option<(Address, bool, bool)>,
    mut trailing: Vec<AccountMeta>,
    inline: bool,
) -> Instruction {
    assert!(inline, "cryptographic instructions carry proofs inline");
    let mut accounts = vec![AccountMeta::new(h.wallet, false)];
    if let Some((record, writable, signer)) = record {
        accounts.push(if writable {
            AccountMeta::new(record, signer)
        } else {
            AccountMeta::new_readonly(record, signer)
        });
        let g = permissions::grant(h, record);
        if kind == ENROLL && trailing.is_empty() {
            permissions::vacant(h, g.policy);
            permissions::vacant(h, g.control);
            trailing = vec![
                AccountMeta::new(g.policy, false),
                AccountMeta::new(g.control, false),
                AccountMeta::new(h.payer, true),
                AccountMeta::new_readonly(SYSTEM, false),
            ];
        } else if matches!(kind, EXECUTE | BATCH)
            && trailing.first().map(|meta| meta.pubkey) == Some(h.vault)
        {
            permissions::vacant(h, g.policy);
            permissions::vacant(h, g.control);
            trailing.splice(
                0..0,
                [
                    AccountMeta::new(g.policy, false),
                    AccountMeta::new_readonly(g.control, false),
                ],
            );
        }
    }
    accounts.extend(trailing);
    if proof.precompile.is_some() {
        accounts.push(AccountMeta::new_readonly(es256::instructions_id(), false));
    }
    let mut data = vec![kind | 0x80];
    data.extend_from_slice(&proof.wire);
    Instruction::new_with_bytes(h.program, &data, accounts)
}

fn activation_action(h: &Harness, root: &Key) -> Vec<u8> {
    let state = &h.account(h.wallet).data;
    let origin_len = u16::from_le_bytes(state[88..90].try_into().unwrap()) as usize;
    let raw = root.raw();
    let identity = match root {
        Key::MlDsa(..) => {
            let mut hasher =
                openssl::hash::Hasher::new(openssl::hash::MessageDigest::shake_256()).unwrap();
            hasher.update(&raw).unwrap();
            let mut identity = vec![0; 64];
            hasher.finish_xof(&mut identity).unwrap();
            identity
        }
        Key::Es256(..) => raw,
        Key::Falcon(..) => hash(&raw).to_bytes().to_vec(),
    };
    let commitment = hashv(&[
        b"vegakey-passkey-wallet-activation-v1",
        &DOMAIN,
        hash(b"wallet.example").as_ref(),
        &[state[11]],
        &(origin_len as u16).to_le_bytes(),
        &state[90..90 + origin_len],
        &[root.algorithm()],
        &identity,
    ]);
    [[71; 32].as_slice(), commitment.as_ref(), &[91; 32]].concat()
}

fn activate_wallet(h: &mut Harness, root: &Key, inline: bool) {
    let proof = Signed::new(h, root, 9, &activation_action(h, root));
    let ix = operation(h, 9, &proof, None, vec![], inline);
    h.accept(&transaction(&proof, ix));
    assert_eq!(h.account(h.wallet).data[13], 1);
}

fn es_root(inline: bool) -> (Harness, Key) {
    let (mut h, key) = Harness::new_es256();
    let root = Key::Es256(key);
    activate_wallet(&mut h, &root, inline);
    (h, root)
}

fn ml_root(inline: bool) -> (Harness, Key) {
    let mut h = Harness::uninitialized();
    let bytes = h.initialization();
    h.accept(&[h.inline_init(7, &bytes)]);
    let root = Key::ml_dsa(42);
    activate_wallet(&mut h, &root, inline);
    (h, root)
}

fn create_record(h: &mut Harness, record: Address, length: usize) {
    h.accounts.push((record, Account::default()));
    h.accept(&[create_account(
        &h.payer,
        &record,
        h.svm.sysvars.rent.minimum_balance(length),
        length as u64,
        &h.program,
    )]);
}

fn enroll_action(record: Address, key: &Key) -> Vec<u8> {
    let mut action = record.as_ref().to_vec();
    action.push(key.algorithm());
    if key.algorithm() == 0 {
        // SHAKE256(raw, 64) is the FIPS 204 public-key identity. Derive it
        // independently rather than trusting the program's prepared storage.
        let mut hasher =
            openssl::hash::Hasher::new(openssl::hash::MessageDigest::shake_256()).unwrap();
        hasher.update(&key.raw()).unwrap();
        let mut identity = [0; 64];
        hasher.finish_xof(&mut identity).unwrap();
        action.extend_from_slice(&identity);
    } else {
        action.extend_from_slice(&key.raw());
    }
    action
}

fn preparation(h: &mut Harness, record: Address, key: &Key, inline: bool) -> Instruction {
    assert!(inline);
    let mut action = record.as_ref().to_vec();
    action.push(key.algorithm());
    action.extend_from_slice(&key.raw());
    let mut data = vec![PREPARE | 0x80];
    data.extend_from_slice(&action);
    Instruction::new_with_bytes(
        h.program,
        &data,
        vec![
            AccountMeta::new(h.wallet, false),
            AccountMeta::new(record, true),
        ],
    )
}

fn prepare(h: &mut Harness, record: Address, key: &Key, inline: bool) {
    let nonce = h.nonce();
    let ix = preparation(h, record, key, inline);
    let units = h.accept(&[ix]);
    eprintln!("ML-DSA signer preparation inline={inline}: {units} CU");
    assert_eq!(h.nonce(), nonce);
    assert_record(h, record, key, 3);
}

fn full_policy() -> Vec<u8> {
    permissions::common(2, NOW, NOW + 100, 0)
}

fn full_enrollment_action(h: &Harness, record: Address, key: &Key) -> Vec<u8> {
    permissions::enrollment_action(h, permissions::grant(h, record), key, &full_policy())
}

fn enroll(h: &mut Harness, root: &Key, record: Address, key: &Key, inline: bool) {
    permissions::enroll_grant(h, root, record, key, &full_policy(), inline);
    assert_record(h, record, key, 0);
}

fn assert_record(h: &Harness, record: Address, key: &Key, status: u8) {
    let d = &h.account(record).data;
    assert_eq!(h.account(record).owner, h.program);
    assert_eq!(d.len(), key.storage_len());
    assert_eq!(&d[..8], b"VGSIG001");
    assert_eq!(
        &d[8..14],
        &[
            0,
            h.account(h.wallet).data[9],
            status,
            1,
            key.algorithm(),
            0
        ]
    );
    assert!(d[14..24].iter().all(|b| *b == 0));
    assert_eq!(&d[24..282], &h.account(h.wallet).data[24..282]);
    assert!(d[282..288].iter().all(|b| *b == 0));
    assert_eq!(&d[288..320], h.wallet.as_ref());
    if status == 3 {
        assert!(d[320..KEY_OFFSET].iter().all(|b| *b == 0));
    } else {
        assert_eq!(&d[320..352], permissions::grant(h, record).policy.as_ref());
        assert!(d[352..KEY_OFFSET].iter().all(|b| *b == 0));
    }
    match key {
        Key::MlDsa(public, _) => assert_eq!(
            &d[KEY_OFFSET..],
            solana_ml_dsa::ml_dsa_44::VerifyingKey::<false>::from_bytes(public)
                .prepare()
                .as_bytes()
        ),
        Key::Es256(key) => {
            assert_eq!(&d[KEY_OFFSET..KEY_OFFSET + 33], &key.public);
            assert!(d[KEY_OFFSET + 33..].iter().all(|b| *b == 0));
        }
        Key::Falcon(public, _) => {
            let raw = public.as_bytes();
            let prepared = solana_falcon512::Falcon512Pubkey::<false>::try_from_slice(raw)
                .unwrap()
                .try_prepare_pubkey()
                .unwrap();
            assert_eq!(&d[KEY_OFFSET..1408], prepared.as_bytes());
            assert_eq!(&d[1408..], hash(raw).as_ref());
        }
    }
}

fn activate(h: &mut Harness, record: Address, key: &Key, inline: bool) {
    let proof = Signed::new(h, key, ACTIVATE, record.as_ref());
    let ix = operation(
        h,
        ACTIVATE,
        &proof,
        Some((record, true, false)),
        vec![],
        inline,
    );
    h.accept(&transaction(&proof, ix));
    assert_record(h, record, key, 1);
}

fn revoke(h: &mut Harness, root: &Key, record: Address, inline: bool) {
    let proof = Signed::new(h, root, REVOKE, record.as_ref());
    let ix = operation(
        h,
        REVOKE,
        &proof,
        Some((record, true, false)),
        vec![],
        inline,
    );
    h.accept(&transaction(&proof, ix));
    assert_eq!(h.account(record).data[10], 2);
}

fn selected(record: Address, action: &[u8]) -> Vec<u8> {
    [record.as_ref(), action].concat()
}

fn single_accounts(h: &Harness) -> Vec<AccountMeta> {
    vec![
        AccountMeta::new(h.vault, false),
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new(h.vault, false),
        AccountMeta::new(h.recipient, false),
    ]
}

fn batch_accounts(h: &Harness) -> Vec<AccountMeta> {
    vec![
        AccountMeta::new(h.vault, false),
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new(h.vault, false),
        AccountMeta::new(h.recipient, false),
    ]
}

fn transfer_action(h: &Harness, record: Address, amount: u64) -> Vec<u8> {
    selected(record, &sol_transfer(h.vault, h.recipient, amount))
}

fn batch_action(h: &Harness, record: Address, amounts: &[u64]) -> Vec<u8> {
    let calls = amounts
        .iter()
        .map(|amount| {
            (
                0,
                vec![(1, 3), (2, 2)],
                transfer(&h.vault, &h.recipient, *amount).data,
            )
        })
        .collect::<Vec<_>>();
    selected(record, &batch(&[SYSTEM, h.vault, h.recipient], &calls))
}

#[test]
fn es256_admin_enrolls_full_execution_falcon_possession_executes_and_revokes_inline() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let root_key = h.account(h.wallet).data[KEY_OFFSET..].to_vec();
        let key = Key::falcon();
        let record = address(100);
        let start = h.nonce();
        enroll(&mut h, &root, record, &key, inline);
        assert_eq!(h.nonce(), start + 1);
        let proof = Signed::new(&h, &key, EXECUTE, &transfer_action(&h, record, 7));
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &proof,
            Some((record, false, false)),
            metas,
            inline,
        );
        reject(&h, &transaction(&proof, ix)); // Possession is required before spending.
        activate(&mut h, record, &key, inline);
        let proof = Signed::new(&h, &key, EXECUTE, &transfer_action(&h, record, 7));
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &proof,
            Some((record, false, false)),
            metas,
            inline,
        );
        let before = h.balance(h.recipient);
        h.accept(&transaction(&proof, ix.clone()));
        assert_eq!(h.balance(h.recipient), before + 7);
        reject(&h, &transaction(&proof, ix));
        let proof = Signed::new(&h, &key, BATCH, &batch_action(&h, record, &[2, 3]));
        let metas = batch_accounts(&h);
        let ix = operation(
            &mut h,
            BATCH,
            &proof,
            Some((record, false, false)),
            metas,
            inline,
        );
        h.accept(&transaction(&proof, ix));
        assert_eq!(h.balance(h.recipient), before + 12);
        let immutable = h.account(record).data.clone();
        revoke(&mut h, &root, record, inline);
        assert_record(&h, record, &key, 2);
        assert_eq!(&h.account(record).data[..10], &immutable[..10]);
        assert_eq!(&h.account(record).data[11..], &immutable[11..]);
        assert_eq!(&h.account(h.wallet).data[KEY_OFFSET..], &root_key);
        assert_eq!(h.nonce(), start + 5);
        for kind in [ACTIVATE, EXECUTE, BATCH] {
            let action = match kind {
                EXECUTE => transfer_action(&h, record, 1),
                BATCH => batch_action(&h, record, &[1]),
                _ => record.as_ref().to_vec(),
            };
            let proof = Signed::new(&h, &key, kind, &action);
            let metas = if kind == ACTIVATE {
                vec![]
            } else {
                single_accounts(&h)
            };
            let ix = operation(
                &mut h,
                kind,
                &proof,
                Some((record, kind == ACTIVATE, false)),
                metas,
                inline,
            );
            reject(&h, &transaction(&proof, ix));
        }
    }
}

#[test]
fn one_wallet_keeps_mldsa_es256_and_falcon_grant_sequences_independent() {
    for inline in [true] {
        let (mut h, root) = ml_root(inline);
        let keys = [
            Key::ml_dsa(17),
            Key::Es256(es256::P256::generate()),
            Key::falcon(),
        ];
        for (index, key) in keys.iter().enumerate() {
            let record = address(100 + index as u8);
            enroll(&mut h, &root, record, key, inline);
            activate(&mut h, record, key, inline);
        }
        let start = h.nonce();
        let before = h.balance(h.recipient);
        let mut stale = None;
        for (index, key) in keys.iter().enumerate() {
            let record = address(100 + index as u8);
            let proof = Signed::new(&h, key, EXECUTE, &transfer_action(&h, record, 1));
            let metas = single_accounts(&h);
            let ix = operation(
                &mut h,
                EXECUTE,
                &proof,
                Some((record, false, false)),
                metas,
                inline,
            );
            if index == 0 {
                stale = Some(transaction(&proof, ix.clone()));
            }
            h.accept(&transaction(&proof, ix));
            assert_record(&h, record, key, 1);
        }
        assert_eq!(h.balance(h.recipient), before + 3);
        assert_eq!(h.nonce(), start + 3);
        reject(&h, &stale.unwrap());
        revoke(&mut h, &root, address(100), inline);
        for (index, key) in keys.iter().enumerate().skip(1) {
            assert_record(&h, address(100 + index as u8), key, 1);
        }
        let action = sol_transfer(h.vault, h.recipient, 1);
        let proof = Signed::new(&h, &root, 2, &action);
        let metas = single_accounts(&h);
        let ix = operation(&mut h, 2, &proof, None, metas, inline);
        h.accept(&transaction(&proof, ix)); // The immutable root retains execution authority.
    }
}

#[test]
fn enrollment_requires_activated_root_and_new_signed_exact_rent_exempt_record() {
    for inline in [true] {
        let (mut h, root_key) = Harness::new_es256();
        let root = Key::Es256(root_key);
        let key = Key::falcon();
        let record = address(100);
        create_record(&mut h, record, key.storage_len());
        let proof = Signed::new(&h, &root, ENROLL, &full_enrollment_action(&h, record, &key));
        let ix = operation(
            &mut h,
            ENROLL,
            &proof,
            Some((record, true, true)),
            vec![],
            inline,
        );
        reject(&h, &transaction(&proof, ix));
        activate_wallet(&mut h, &root, inline);
        for case in 0..7 {
            let original = h.accounts.clone();
            let account = &mut h.accounts.iter_mut().find(|(k, _)| *k == record).unwrap().1;
            match case {
                0 => {
                    account.data.pop();
                }
                1 => account.data.push(0),
                2 => account.owner = SYSTEM,
                3 => account.lamports = 1,
                4 => account.data[200] = 1,
                _ => {}
            }
            let proof = Signed::new(&h, &root, ENROLL, &full_enrollment_action(&h, record, &key));
            let ix = operation(
                &mut h,
                ENROLL,
                &proof,
                Some((record, case != 6, case != 5)),
                vec![],
                inline,
            );
            reject(&h, &transaction(&proof, ix));
            // Restore only the deliberately altered record.
            let restored = original
                .iter()
                .find(|(k, _)| *k == record)
                .unwrap()
                .1
                .clone();
            h.accounts.iter_mut().find(|(k, _)| *k == record).unwrap().1 = restored;
        }
        let proof = Signed::new(&h, &root, ENROLL, &full_enrollment_action(&h, record, &key));
        let ix = operation(
            &mut h,
            ENROLL,
            &proof,
            Some((record, true, true)),
            vec![],
            inline,
        );
        h.accept(&transaction(&proof, ix));
        assert_record(&h, record, &key, 0);
    }
}

#[test]
fn extra_key_cannot_enroll_revoke_or_execute_as_root() {
    for inline in [true] {
        // Same algorithm isolates key authority from signature-envelope parsing.
        let (mut h, root) = ml_root(inline);
        let key = Key::ml_dsa(17);
        let other = Key::ml_dsa(18);
        let record = address(100);
        let next = address(101);
        enroll(&mut h, &root, record, &key, inline);
        activate(&mut h, record, &key, inline);
        create_record(&mut h, next, other.storage_len());
        prepare(&mut h, next, &other, inline);
        for (kind, action, target) in [
            (
                ENROLL,
                full_enrollment_action(&h, next, &other),
                Some((next, true, true)),
            ),
            (
                REVOKE,
                record.as_ref().to_vec(),
                Some((record, true, false)),
            ),
        ] {
            let proof = Signed::new(&h, &key, kind, &action);
            let ix = operation(&mut h, kind, &proof, target, vec![], inline);
            reject(&h, &transaction(&proof, ix.clone()));
            // An extra record cannot be smuggled into root instruction accounts.
            let mut with_record = ix;
            with_record
                .accounts
                .insert(1, AccountMeta::new_readonly(record, false));
            reject(&h, &transaction(&proof, with_record));
        }
        let action = sol_transfer(h.vault, h.recipient, 1);
        let proof = Signed::new(&h, &key, 2, &action);
        let metas = single_accounts(&h);
        let ix = operation(&mut h, 2, &proof, None, metas, inline);
        reject(&h, &transaction(&proof, ix));
        let proof = Signed::new(&h, &root, REVOKE, record.as_ref());
        let ix = operation(
            &mut h,
            REVOKE,
            &proof,
            Some((record, true, false)),
            vec![],
            inline,
        );
        h.accept(&transaction(&proof, ix));
    }
}

#[test]
fn selected_signer_rejects_wrong_key_record_challenge_policy_and_account_metadata() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let key = Key::falcon();
        let wrong = Key::falcon();
        let record = address(100);
        enroll(&mut h, &root, record, &key, inline);
        let other_record = address(101);
        enroll(&mut h, &root, other_record, &key, inline);
        let possession = Signed::new(&h, &wrong, ACTIVATE, record.as_ref());
        let ix = operation(
            &mut h,
            ACTIVATE,
            &possession,
            Some((record, true, false)),
            vec![],
            inline,
        );
        reject(&h, &transaction(&possession, ix));
        let possession = Signed::new(&h, &key, ACTIVATE, record.as_ref());
        let ix = operation(
            &mut h,
            ACTIVATE,
            &possession,
            Some((other_record, true, false)),
            vec![],
            inline,
        );
        reject(&h, &transaction(&possession, ix));
        activate(&mut h, record, &key, inline);
        let action = transfer_action(&h, record, 1);
        let nonce = action_nonce(&h, EXECUTE, &action);
        let baseline = Signed::new(&h, &key, EXECUTE, &action);
        let mut proofs = vec![Signed::new(&h, &wrong, EXECUTE, &action)];
        for (flags, origin) in [
            (1, ORIGIN),
            (4, ORIGIN),
            (0x25, ORIGIN),
            (5, "https://attacker.example"),
        ] {
            proofs.push(Signed::policy(
                &h, &key, EXECUTE, &action, nonce, flags, origin,
            ));
        }
        for digest in [
            challenge(&address(99), &h.wallet, nonce, EXPIRY, EXECUTE, &action),
            challenge(&h.program, &address(99), nonce, EXPIRY, EXECUTE, &action),
            challenge(&h.program, &h.wallet, nonce + 1, EXPIRY, EXECUTE, &action),
            challenge(&h.program, &h.wallet, nonce, EXPIRY, BATCH, &action),
        ] {
            proofs.push(Signed::digest(&key, &action, nonce, &digest, 5, ORIGIN));
        }
        // A correctly signed client with a wrong RP hash must still fail policy.
        let client_offset = 18 + action.len() + 2 + 37 + 2;
        let client_len = u16::from_le_bytes(
            baseline.wire[client_offset - 2..client_offset]
                .try_into()
                .unwrap(),
        ) as usize;
        let mut auth = hash(b"other.example").to_bytes().to_vec();
        auth.extend_from_slice(&[5, 0, 0, 0, 0]);
        proofs.push(Signed::parts(
            &key,
            &action,
            nonce,
            &auth,
            &baseline.wire[client_offset..client_offset + client_len],
        ));
        let mut changed_action = baseline.clone();
        changed_action.wire[18 + action.len() - 1] ^= 1;
        proofs.push(changed_action);
        for proof in proofs {
            let metas = single_accounts(&h);
            let ix = operation(
                &mut h,
                EXECUTE,
                &proof,
                Some((record, false, false)),
                metas,
                inline,
            );
            reject(&h, &transaction(&proof, ix));
        }
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &baseline,
            Some((other_record, false, false)),
            metas,
            inline,
        );
        reject(&h, &transaction(&baseline, ix));
        for offset in [0, 8, 9, 11, 12, 13, 14, 16, 24, 56, 90, 282, 288, 320, 368] {
            let data = h.account(record).data.clone();
            h.accounts
                .iter_mut()
                .find(|(k, _)| *k == record)
                .unwrap()
                .1
                .data[offset] ^= 1;
            let metas = single_accounts(&h);
            let ix = operation(
                &mut h,
                EXECUTE,
                &baseline,
                Some((record, false, false)),
                metas,
                inline,
            );
            reject(&h, &transaction(&baseline, ix));
            h.accounts
                .iter_mut()
                .find(|(k, _)| *k == record)
                .unwrap()
                .1
                .data = data;
        }
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &baseline,
            Some((record, false, false)),
            metas,
            inline,
        );
        h.accept(&transaction(&baseline, ix));
    }
}

#[test]
fn revoked_records_are_tombstones_and_pending_records_can_be_revoked() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let record = address(100);
        let key = Key::falcon();
        enroll(&mut h, &root, record, &key, inline);
        revoke(&mut h, &root, record, inline);
        let tombstone = h.account(record).clone();
        for kind in [ENROLL, REVOKE, ACTIVATE] {
            let action = if kind == ENROLL {
                full_enrollment_action(&h, record, &key)
            } else {
                record.as_ref().to_vec()
            };
            let authorizer = if kind == ACTIVATE { &key } else { &root };
            let proof = Signed::new(&h, authorizer, kind, &action);
            let ix = operation(
                &mut h,
                kind,
                &proof,
                Some((record, true, kind == ENROLL)),
                vec![],
                inline,
            );
            reject(&h, &transaction(&proof, ix));
        }
        // Payload upload and close cannot reset a signer account.
        let mut upload = vec![0, 0, 0];
        upload.extend_from_slice(&[0; 8]);
        h.reject(Instruction::new_with_bytes(
            h.program,
            &upload,
            vec![AccountMeta::new(record, true)],
        ));
        h.reject(Instruction::new_with_bytes(
            h.program,
            &[6],
            vec![
                AccountMeta::new(record, true),
                AccountMeta::new(h.payer, false),
            ],
        ));
        assert_eq!(h.account(record), &tombstone);
        let new_record = address(101);
        enroll(&mut h, &root, new_record, &key, inline);
        activate(&mut h, new_record, &key, inline);
        assert_record(&h, record, &key, 2);
        assert_record(&h, new_record, &key, 1);
    }
}

#[test]
fn signer_execution_cpi_failure_rolls_back_nonce_lock_balances_and_record() {
    for inline in [true] {
        for kind in [EXECUTE, BATCH] {
            let (mut h, root) = es_root(inline);
            let key = Key::falcon();
            let record = address(100);
            enroll(&mut h, &root, record, &key, inline);
            activate(&mut h, record, &key, inline);
            let amount = h.balance(h.vault) + 1;
            let action = if kind == EXECUTE {
                transfer_action(&h, record, amount)
            } else {
                batch_action(&h, record, &[1, amount])
            };
            let proof = Signed::new(&h, &key, kind, &action);
            let metas = single_accounts(&h);
            let ix = operation(
                &mut h,
                kind,
                &proof,
                Some((record, false, false)),
                metas,
                inline,
            );
            let nonce = h.nonce();
            let recipient = h.balance(h.recipient);
            let before = h.account(record).clone();
            reject(&h, &transaction(&proof, ix.clone()));
            assert_eq!(h.nonce(), nonce);
            assert_eq!(h.account(h.wallet).data[8], 0);
            assert_eq!(h.account(record), &before);
            h.accept(&[transfer(&h.payer, &h.vault, 10)]);
            h.accept(&transaction(&proof, ix));
            assert_eq!(h.nonce(), nonce + 1);
            assert_eq!(
                h.balance(h.recipient),
                recipient + amount + u64::from(kind == BATCH)
            );
        }
    }
}

#[test]
fn signer_wire_rejects_uninitialized_accounts_wrong_sizes_and_partial_signatures() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        for (index, key) in [
            Key::ml_dsa(17),
            Key::Es256(es256::P256::generate()),
            Key::falcon(),
        ]
        .iter()
        .enumerate()
        {
            let record = address(100 + index as u8);
            create_record(&mut h, record, key.storage_len());
            for kind in [ACTIVATE, EXECUTE] {
                let action = if kind == ACTIVATE {
                    record.as_ref().to_vec()
                } else {
                    transfer_action(&h, record, 1)
                };
                let proof = Signed::new(&h, key, kind, &action);
                let metas = if kind == EXECUTE {
                    single_accounts(&h)
                } else {
                    vec![]
                };
                let ix = operation(
                    &mut h,
                    kind,
                    &proof,
                    Some((record, kind == ACTIVATE, false)),
                    metas,
                    inline,
                );
                reject(&h, &transaction(&proof, ix));
            }
            if key.algorithm() == 0 {
                prepare(&mut h, record, key, inline);
            }
            let proof = Signed::new(&h, &root, ENROLL, &full_enrollment_action(&h, record, key));
            let ix = operation(
                &mut h,
                ENROLL,
                &proof,
                Some((record, true, true)),
                vec![],
                inline,
            );
            h.accept(&transaction(&proof, ix));
            activate(&mut h, record, key, inline);
            let baseline = Signed::new(&h, key, EXECUTE, &transfer_action(&h, record, 1));
            for length in [0, 16, baseline.wire.len() - 1, baseline.wire.len() + 1] {
                let mut proof = baseline.clone();
                proof.wire.resize(length, 0);
                let metas = single_accounts(&h);
                let ix = operation(
                    &mut h,
                    EXECUTE,
                    &proof,
                    Some((record, false, false)),
                    metas,
                    inline,
                );
                reject(&h, &transaction(&proof, ix));
            }
            for length in [0, 8, 383, key.storage_len() - 1, key.storage_len() + 1] {
                let original = h.account(record).data.clone();
                h.accounts
                    .iter_mut()
                    .find(|(k, _)| *k == record)
                    .unwrap()
                    .1
                    .data
                    .resize(length, 0);
                let metas = single_accounts(&h);
                let ix = operation(
                    &mut h,
                    EXECUTE,
                    &baseline,
                    Some((record, false, false)),
                    metas,
                    inline,
                );
                reject(&h, &transaction(&baseline, ix));
                h.accounts
                    .iter_mut()
                    .find(|(k, _)| *k == record)
                    .unwrap()
                    .1
                    .data = original;
            }
        }
    }
}

#[test]
fn es256_selected_key_requires_its_adjacent_precompile_and_last_canonical_sysvar() {
    {
        let inline = true;
        let (mut h, root) = es_root(inline);
        let key = Key::Es256(es256::P256::generate());
        let record = address(100);
        enroll(&mut h, &root, record, &key, inline);
        activate(&mut h, record, &key, inline);
        let action = transfer_action(&h, record, 1);
        let proof = Signed::new(&h, &key, EXECUTE, &action);
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &proof,
            Some((record, false, false)),
            metas,
            inline,
        );
        reject(&h, std::slice::from_ref(&ix));
        let root_proof = Signed::new(&h, &root, EXECUTE, &action);
        reject(&h, &[root_proof.precompile.clone().unwrap(), ix.clone()]);
        let spacer = transfer(&h.payer, &h.recipient, 1);
        reject(&h, &[proof.precompile.clone().unwrap(), spacer, ix.clone()]);
        let mut missing = ix.clone();
        missing.accounts.pop();
        reject(&h, &transaction(&proof, missing));
        let mut wrong = ix.clone();
        *wrong.accounts.last_mut().unwrap() = AccountMeta::new_readonly(h.payer, false);
        reject(&h, &transaction(&proof, wrong));
        let mut misplaced = ix.clone();
        let last = misplaced.accounts.pop().unwrap();
        misplaced.accounts.insert(2, last);
        reject(&h, &transaction(&proof, misplaced));
        h.accept(&transaction(&proof, ix));
    }
}

#[test]
fn signer_from_another_wallet_rejects_even_with_fresh_correct_parent_challenge() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let key = Key::falcon();
        let record = address(100);
        enroll(&mut h, &root, record, &key, inline);
        activate(&mut h, record, &key, inline);
        // A separately initialized wallet is created by real program instructions.
        let wallet = address(110);
        let old_wallet = h.wallet;
        let old_vault = h.vault;
        h.accounts.push((wallet, Account::default()));
        h.accept(&[create_account(
            &h.payer,
            &wallet,
            h.svm.sysvars.rent.minimum_balance(WALLET_LEN),
            WALLET_LEN as u64,
            &h.program,
        )]);
        h.wallet = wallet;
        h.vault = Address::find_program_address(&[VAULT_SEED, wallet.as_ref()], &h.program).0;
        h.accounts
            .push((h.vault, Account::new(1_000_000, 0, &SYSTEM)));
        let bytes = h.initialization();
        h.accept(&[h.inline_init(7, &bytes)]);
        let new_root = Key::ml_dsa(42);
        activate_wallet(&mut h, &new_root, inline);
        let proof = Signed::new(&h, &key, EXECUTE, &transfer_action(&h, record, 1));
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &proof,
            Some((record, false, false)),
            metas,
            inline,
        );
        reject(&h, &transaction(&proof, ix));
        for kind in [REVOKE, ACTIVATE] {
            let authorizer = if kind == REVOKE { &new_root } else { &key };
            let proof = Signed::new(&h, authorizer, kind, record.as_ref());
            let ix = operation(
                &mut h,
                kind,
                &proof,
                Some((record, true, false)),
                vec![],
                inline,
            );
            reject(&h, &transaction(&proof, ix));
        }
        h.wallet = old_wallet;
        h.vault = old_vault;
        assert_record(&h, record, &key, 1);
    }
}

#[test]
fn prepared_mldsa_rejects_revocation_unchanged_and_closes_with_rent_refund() {
    let (mut h, root) = es_root(true);
    let key = Key::ml_dsa(17);
    let record = address(100);
    create_record(&mut h, record, key.storage_len());
    prepare(&mut h, record, &key, true);
    let before = h.accounts.clone();
    let nonce = h.nonce();
    let owner = h.owner_sequence();
    let rent = h.balance(record);
    let vault = h.balance(h.vault);
    let proof = Signed::new(&h, &root, REVOKE, record.as_ref());
    let ix = operation(
        &mut h,
        REVOKE,
        &proof,
        Some((record, true, false)),
        vec![],
        true,
    );
    let result = h.svm.process_transaction_instructions(
        &transaction(&proof, ix.clone()),
        &h.accounts,
        Some(&h.payer),
    );
    assert_eq!(
        result.program_result,
        mollusk_svm::result::types::TransactionProgramResult::Failure(
            usize::from(proof.precompile.is_some()),
            solana_program_error::ProgramError::InvalidAccountData,
        ),
        "prepared record must not become a revoked record with no policy"
    );
    reject(&h, &transaction(&proof, ix));
    assert_eq!(h.accounts, before);
    assert_eq!(h.nonce(), nonce);
    assert_eq!(h.owner_sequence(), owner);
    assert_record(&h, record, &key, 3);

    let proof = Signed::new(&h, &root, 43, record.as_ref());
    let trailing = vec![
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new(h.vault, false),
    ];
    let ix = operation(
        &mut h,
        43,
        &proof,
        Some((record, true, false)),
        trailing,
        true,
    );
    let tx = transaction(&proof, ix);
    h.accept(&tx);
    assert_eq!(h.balance(record), 0);
    assert_eq!(h.account(record).owner, SYSTEM);
    assert!(h.account(record).data.is_empty());
    assert_eq!(h.balance(h.vault), vault + rent);
    assert_eq!(h.nonce(), nonce + 1);
    assert_eq!(h.owner_sequence(), owner + 1);
    reject(&h, &tx);
}

#[test]
fn prepared_mldsa_has_no_authority_and_root_approval_commits_exact_prepared_key() {
    for inline in [true] {
        let (mut h, root) = ml_root(inline);
        let key = Key::ml_dsa(17);
        let other = Key::ml_dsa(18);
        let record = address(100);
        create_record(&mut h, record, key.storage_len());
        let unprepared = Signed::new(&h, &root, ENROLL, &full_enrollment_action(&h, record, &key));
        let ix = operation(
            &mut h,
            ENROLL,
            &unprepared,
            Some((record, true, true)),
            vec![],
            inline,
        );
        reject(&h, &transaction(&unprepared, ix));
        let nonce = h.nonce();
        let valid = preparation(&mut h, record, &key, inline);
        let mut missing_signature = valid.clone();
        missing_signature.accounts.last_mut().unwrap().is_signer = false;
        h.reject(missing_signature);
        h.accept(std::slice::from_ref(&valid));
        assert_eq!(h.nonce(), nonce);
        assert_record(&h, record, &key, 3);
        h.reject(valid); // Preparation cannot replace its own immutable cache.
        for kind in [ACTIVATE, EXECUTE, BATCH] {
            let action = match kind {
                ACTIVATE => record.as_ref().to_vec(),
                EXECUTE => transfer_action(&h, record, 1),
                _ => batch_action(&h, record, &[1]),
            };
            let proof = Signed::new(&h, &key, kind, &action);
            let metas = if kind == ACTIVATE {
                vec![]
            } else {
                single_accounts(&h)
            };
            let ix = operation(
                &mut h,
                kind,
                &proof,
                Some((record, kind == ACTIVATE, false)),
                metas,
                inline,
            );
            reject(&h, &transaction(&proof, ix));
        }
        let changed = Signed::new(
            &h,
            &root,
            ENROLL,
            &full_enrollment_action(&h, record, &other),
        );
        let ix = operation(
            &mut h,
            ENROLL,
            &changed,
            Some((record, true, true)),
            vec![],
            inline,
        );
        reject(&h, &transaction(&changed, ix));
        let approved = Signed::new(&h, &root, ENROLL, &full_enrollment_action(&h, record, &key));
        let ix = operation(
            &mut h,
            ENROLL,
            &approved,
            Some((record, true, true)),
            vec![],
            inline,
        );
        let units = h.accept(&transaction(&approved, ix));
        eprintln!("ML-DSA root approves prepared ML-DSA signer inline={inline}: {units} CU");
        assert_eq!(h.nonce(), nonce + 1);
        assert_record(&h, record, &key, 0);
        activate(&mut h, record, &key, inline);
        let proof = Signed::new(&h, &key, EXECUTE, &transfer_action(&h, record, 1));
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &proof,
            Some((record, false, false)),
            metas,
            inline,
        );
        h.accept(&transaction(&proof, ix));
        let active_prepare = preparation(&mut h, record, &other, inline);
        h.reject(active_prepare);
        for key in [Key::Es256(es256::P256::generate()), Key::falcon()] {
            let next = address(101 + key.algorithm());
            create_record(&mut h, next, key.storage_len());
            let ix = preparation(&mut h, next, &key, inline);
            h.reject(ix);
        }
    }
}

#[test]
fn root_enrollment_rejects_valid_other_root_and_malformed_raw_key_actions() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let other_root = Key::Es256(es256::P256::generate());
        let key = Key::falcon();
        let record = address(100);
        create_record(&mut h, record, key.storage_len());
        let action = full_enrollment_action(&h, record, &key);
        let proof = Signed::new(&h, &other_root, ENROLL, &action);
        let ix = operation(
            &mut h,
            ENROLL,
            &proof,
            Some((record, true, true)),
            vec![],
            inline,
        );
        reject(&h, &transaction(&proof, ix));
        let mut malformed = vec![
            vec![],
            action[..31].to_vec(),
            action[..32].to_vec(),
            action[..33].to_vec(),
            action[..action.len() - 1].to_vec(),
        ];
        let mut extra = action.clone();
        extra.push(0);
        malformed.push(extra);
        let mut unknown = action.clone();
        unknown[40] = 255;
        malformed.push(unknown);
        let mut wrong_address = action.clone();
        wrong_address[..32].copy_from_slice(address(101).as_ref());
        malformed.push(wrong_address);
        let mut malformed_falcon = action.clone();
        malformed_falcon[41] = 0x0a;
        malformed.push(malformed_falcon);
        for action in malformed {
            let proof = Signed::new(&h, &root, ENROLL, &action);
            let ix = operation(
                &mut h,
                ENROLL,
                &proof,
                Some((record, true, true)),
                vec![],
                inline,
            );
            reject(&h, &transaction(&proof, ix));
        }
        let proof = Signed::new(&h, &root, ENROLL, &action);
        let ix = operation(
            &mut h,
            ENROLL,
            &proof,
            Some((record, true, true)),
            vec![],
            inline,
        );
        h.accept(&transaction(&proof, ix));
        let fresh_action = full_enrollment_action(&h, record, &key);
        let repeated = Signed::new(&h, &root, ENROLL, &fresh_action);
        let ix = operation(
            &mut h,
            ENROLL,
            &repeated,
            Some((record, true, true)),
            vec![],
            inline,
        );
        reject(&h, &transaction(&repeated, ix));
    }
}

#[test]
fn selected_execution_accepts_maximum_inner_action_and_rejects_extra_bytes() {
    const MAX_ACTION: usize = 32 + 1 + 33 * 16 + 2 + 1024;
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let key = Key::falcon();
        let record = address(100);
        enroll(&mut h, &root, record, &key, inline);
        activate(&mut h, record, &key, inline);
        let mut signed_metas = vec![(h.vault, 3), (h.recipient, 2)];
        let mut accounts = single_accounts(&h);
        for byte in 120..134 {
            let extra = address(byte);
            h.accounts
                .push((extra, Account::new(1_000_000, 0, &SYSTEM)));
            signed_metas.push((extra, 0));
            accounts.push(AccountMeta::new_readonly(extra, false));
        }
        let mut data = transfer(&h.vault, &h.recipient, 1).data;
        data.resize(1024, 0);
        let inner = call(SYSTEM, &signed_metas, &data);
        assert_eq!(inner.len(), MAX_ACTION);
        let action = selected(record, &inner);
        assert_eq!(action.len(), MAX_ACTION + 32);
        let mut over = action.clone();
        over.push(0);
        let proof = Signed::new(&h, &key, EXECUTE, &over);
        let ix = operation(
            &mut h,
            EXECUTE,
            &proof,
            Some((record, false, false)),
            accounts.clone(),
            inline,
        );
        reject(&h, &transaction(&proof, ix));
        let proof = Signed::new(&h, &key, EXECUTE, &action);
        let ix = operation(
            &mut h,
            EXECUTE,
            &proof,
            Some((record, false, false)),
            accounts,
            inline,
        );
        let before = h.balance(h.recipient);
        h.accept(&transaction(&proof, ix));
        assert_eq!(h.balance(h.recipient), before + 1);
        // A compact bundle can also consume the complete action bound.
        let mut calls = vec![
            (
                0,
                vec![(1, 3), (2, 2)],
                transfer(&h.vault, &h.recipient, 1).data
            );
            16
        ];
        let baseline_len = batch(&[SYSTEM, h.vault, h.recipient], &calls).len();
        let padding = MAX_ACTION - baseline_len;
        let first_padding = padding.min(1024 - calls[0].2.len());
        let first_len = calls[0].2.len() + first_padding;
        calls[0].2.resize(first_len, 0);
        let second_len = calls[1].2.len() + padding - first_padding;
        calls[1].2.resize(second_len, 0);
        let inner = batch(&[SYSTEM, h.vault, h.recipient], &calls);
        assert_eq!(inner.len(), MAX_ACTION);
        let action = selected(record, &inner);
        let mut over = action.clone();
        over.push(0);
        let proof = Signed::new(&h, &key, BATCH, &over);
        let metas = batch_accounts(&h);
        let ix = operation(
            &mut h,
            BATCH,
            &proof,
            Some((record, false, false)),
            metas,
            inline,
        );
        reject(&h, &transaction(&proof, ix));
        let proof = Signed::new(&h, &key, BATCH, &action);
        let metas = batch_accounts(&h);
        let ix = operation(
            &mut h,
            BATCH,
            &proof,
            Some((record, false, false)),
            metas,
            inline,
        );
        h.accept(&transaction(&proof, ix));
        assert_eq!(h.balance(h.recipient), before + 17);
        for kind in [ACTIVATE, REVOKE] {
            if kind == ACTIVATE {
                h.accounts
                    .iter_mut()
                    .find(|(k, _)| *k == record)
                    .unwrap()
                    .1
                    .data[10] = 0;
            }
            let authorizer = if kind == ACTIVATE { &key } else { &root };
            let proof = Signed::new(&h, authorizer, kind, &action);
            let ix = operation(
                &mut h,
                kind,
                &proof,
                Some((record, true, kind == ENROLL)),
                vec![],
                inline,
            );
            let result = h.svm.process_transaction_instructions(
                &transaction(&proof, ix),
                &h.accounts,
                Some(&h.payer),
            );
            assert_eq!(
                result.program_result,
                mollusk_svm::result::types::TransactionProgramResult::Failure(
                    usize::from(proof.precompile.is_some()),
                    solana_program_error::ProgramError::InvalidInstructionData
                )
            );
            assert_eq!(result.resulting_accounts, h.accounts);
            if kind == ACTIVATE {
                h.accounts
                    .iter_mut()
                    .find(|(k, _)| *k == record)
                    .unwrap()
                    .1
                    .data[10] = 1;
            }
        }
    }
}

#[test]
fn selected_single_and_batch_cannot_forward_wallet_or_signer_accounts() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let key = Key::falcon();
        let record = address(100);
        enroll(&mut h, &root, record, &key, inline);
        activate(&mut h, record, &key, inline);
        for kind in [EXECUTE, BATCH] {
            for case in 0..2 {
                let protected = match case {
                    0 => h.wallet,
                    1 => record,
                    _ => unreachable!(),
                };
                let transfer_data = transfer(&h.vault, &h.recipient, 1).data;
                let inner = if kind == EXECUTE {
                    call(
                        SYSTEM,
                        &[(h.vault, 3), (h.recipient, 2), (protected, 0)],
                        &transfer_data,
                    )
                } else {
                    batch(
                        &[SYSTEM, h.vault, h.recipient, protected],
                        &[(0, vec![(1, 3), (2, 2), (3, 0)], transfer_data)],
                    )
                };
                let proof = Signed::new(&h, &key, kind, &selected(record, &inner));
                let mut metas = single_accounts(&h);
                metas.push(AccountMeta::new_readonly(protected, false));
                let ix = operation(
                    &mut h,
                    kind,
                    &proof,
                    Some((record, false, false)),
                    metas,
                    inline,
                );
                let result = h.svm.process_transaction_instructions(
                    &transaction(&proof, ix),
                    &h.accounts,
                    Some(&h.payer),
                );
                assert_eq!(
                    result.program_result,
                    mollusk_svm::result::types::TransactionProgramResult::Failure(
                        0,
                        solana_program_error::ProgramError::Custom(5)
                    )
                );
                assert_eq!(
                    result.resulting_accounts, h.accounts,
                    "Protected account case {case}, kind {kind} changed state"
                );
            }
        }
    }
}

#[test]
fn selected_single_and_batch_final_vault_checks_roll_back_assign_and_allocate() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let key = Key::falcon();
        let record = address(100);
        enroll(&mut h, &root, record, &key, inline);
        activate(&mut h, record, &key, inline);
        for kind in [EXECUTE, BATCH] {
            for (index, native) in [
                solana_system_interface::instruction::assign(&h.vault, &h.payer),
                solana_system_interface::instruction::allocate(&h.vault, 8),
            ]
            .into_iter()
            .enumerate()
            {
                // A native control proves this System instruction succeeds when
                // given the vault signature. The wallet wrapper must reject its
                // resulting state and atomically undo the successful CPI.
                let control = h.svm.process_transaction_instructions(
                    std::slice::from_ref(&native),
                    &h.accounts,
                    Some(&h.payer),
                );
                assert!(
                    control.raw_result.is_ok(),
                    "Native vault mutation failed: {control:?}"
                );
                let mutated = &control
                    .resulting_accounts
                    .iter()
                    .find(|(key, _)| *key == h.vault)
                    .unwrap()
                    .1;
                if index == 0 {
                    assert_eq!(mutated.owner, h.payer);
                } else {
                    assert_eq!(mutated.data.len(), 8);
                }
                let (inner, metas) = if kind == EXECUTE {
                    (
                        call(SYSTEM, &[(h.vault, 3)], &native.data),
                        vec![
                            AccountMeta::new(h.vault, false),
                            AccountMeta::new_readonly(SYSTEM, false),
                            AccountMeta::new(h.vault, false),
                        ],
                    )
                } else {
                    (
                        batch(
                            &[SYSTEM, h.vault, h.recipient],
                            &[
                                (
                                    0,
                                    vec![(1, 3), (2, 2)],
                                    transfer(&h.vault, &h.recipient, 1).data,
                                ),
                                (0, vec![(1, 3)], native.data),
                            ],
                        ),
                        batch_accounts(&h),
                    )
                };
                let proof = Signed::new(&h, &key, kind, &selected(record, &inner));
                let ix = operation(
                    &mut h,
                    kind,
                    &proof,
                    Some((record, false, false)),
                    metas,
                    inline,
                );
                let nonce = h.nonce();
                let before = h.balance(h.recipient);
                let result = h.svm.process_transaction_instructions(
                    &transaction(&proof, ix),
                    &h.accounts,
                    Some(&h.payer),
                );
                assert_eq!(
                    result.program_result,
                    mollusk_svm::result::types::TransactionProgramResult::Failure(
                        0,
                        solana_program_error::ProgramError::Custom(5)
                    )
                );
                assert_eq!(result.resulting_accounts, h.accounts);
                assert_eq!(h.nonce(), nonce);
                assert_eq!(h.account(h.wallet).data[8], 0);
                assert_eq!(h.account(h.vault).owner, SYSTEM);
                assert!(h.account(h.vault).data.is_empty());
                assert_eq!(h.balance(h.recipient), before);
            }
        }
    }
}

#[test]
fn duplicate_public_key_records_activate_and_revoke_independently() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let key = Key::falcon();
        let first = address(100);
        let second = address(101);
        enroll(&mut h, &root, first, &key, inline);
        activate(&mut h, first, &key, inline);
        enroll(&mut h, &root, second, &key, inline);
        activate(&mut h, second, &key, inline);
        assert_eq!(
            &h.account(first).data[KEY_OFFSET..],
            &h.account(second).data[KEY_OFFSET..]
        );
        let nonce = h.nonce();
        let before = h.balance(h.recipient);
        for (record, amount) in [(first, 2), (second, 3)] {
            let proof = Signed::new(&h, &key, EXECUTE, &transfer_action(&h, record, amount));
            let metas = single_accounts(&h);
            let ix = operation(
                &mut h,
                EXECUTE,
                &proof,
                Some((record, false, false)),
                metas,
                inline,
            );
            h.accept(&transaction(&proof, ix));
        }
        let retained = h.account(second).clone();
        revoke(&mut h, &root, first, inline);
        assert_record(&h, first, &key, 2);
        assert_record(&h, second, &key, 1);
        assert_eq!(h.account(second), &retained);
        let revoked = Signed::new(&h, &key, EXECUTE, &transfer_action(&h, first, 1));
        for presented in [first, second] {
            // Identical prepared keys do not permit substituting a fresh record
            // into an action that commits to the revoked record address.
            let metas = single_accounts(&h);
            let ix = operation(
                &mut h,
                EXECUTE,
                &revoked,
                Some((presented, false, false)),
                metas,
                inline,
            );
            reject(&h, &transaction(&revoked, ix));
        }
        let proof = Signed::new(&h, &key, EXECUTE, &transfer_action(&h, second, 5));
        let metas = single_accounts(&h);
        let ix = operation(
            &mut h,
            EXECUTE,
            &proof,
            Some((second, false, false)),
            metas,
            inline,
        );
        h.accept(&transaction(&proof, ix));
        assert_eq!(h.nonce(), nonce + 4);
        assert_eq!(h.balance(h.recipient), before + 10);
        assert_eq!(h.account(second), &retained);
        assert_record(&h, first, &key, 2);
        assert_record(&h, second, &key, 1);
    }
}

#[test]
fn signed_root_revocation_survives_current_and_sibling_grant_execution() {
    for winner in 0..3 {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let record = address(100);
        let sibling = address(101);
        for record in [record, sibling] {
            enroll(&mut h, &root, record, &key, true);
            activate(&mut h, record, &key, true);
        }
        let nonce = h.nonce();
        let before = h.balance(h.recipient);
        let child = Signed::new(&h, &key, EXECUTE, &transfer_action(&h, record, 1));
        let metas = single_accounts(&h);
        let child_ix = operation(
            &mut h,
            EXECUTE,
            &child,
            Some((record, false, false)),
            metas,
            true,
        );
        let root_proof = Signed::new(&h, &root, REVOKE, record.as_ref());
        let root_ix = operation(
            &mut h,
            REVOKE,
            &root_proof,
            Some((record, true, false)),
            vec![],
            true,
        );
        let other = Signed::new(&h, &key, EXECUTE, &transfer_action(&h, sibling, 1));
        let metas = single_accounts(&h);
        let other_ix = operation(
            &mut h,
            EXECUTE,
            &other,
            Some((sibling, false, false)),
            metas,
            true,
        );
        let candidates = [
            transaction(&child, child_ix),
            transaction(&root_proof, root_ix),
            transaction(&other, other_ix),
        ];
        h.accept(&candidates[winner]);
        if winner != 1 {
            // Spending either grant cannot invalidate an already signed root revocation.
            h.accept(&candidates[1]);
        }
        reject(&h, &candidates[1]);
        reject(&h, &candidates[0]);
        if winner != 2 {
            // The sibling's exact proof remains usable after another record is revoked.
            h.accept(&candidates[2]);
        }
        reject(&h, &candidates[2]);
        assert_record(&h, record, &key, 2);
        assert_record(&h, sibling, &key, 1);
        assert_eq!(h.nonce(), nonce + if winner == 0 { 3 } else { 2 });
        assert_eq!(
            h.balance(h.recipient),
            before + if winner == 0 { 2 } else { 1 }
        );
        assert_eq!(
            permissions::u64_at(&h, permissions::grant(&h, sibling).policy, 104),
            1
        );
    }
}

#[test]
fn activation_rejects_unscoped_records_and_execution_requires_current_policy() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let record = address(100);
    enroll(&mut h, &root, record, &key, true);
    for kind in [ACTIVATE, EXECUTE, BATCH] {
        let action = match kind {
            ACTIVATE => record.as_ref().to_vec(),
            EXECUTE => transfer_action(&h, record, 1),
            _ => batch_action(&h, record, &[1]),
        };
        let proof = Signed::new(&h, &key, kind, &action);
        let metas = if kind == ACTIVATE {
            vec![]
        } else {
            single_accounts(&h)
        };
        let ix = operation(
            &mut h,
            kind,
            &proof,
            Some((record, kind == ACTIVATE, false)),
            metas,
            true,
        );
        let saved = h.accounts.clone();
        h.accept(&transaction(&proof, ix.clone()));
        h.accounts = saved;
        let pointer = h.account(record).data[320..352].to_vec();
        let replacements = if kind == ACTIVATE {
            vec![[0; 32]]
        } else {
            vec![[0; 32], address(111).to_bytes()]
        };
        for replacement in replacements {
            h.accounts
                .iter_mut()
                .find(|(key, _)| *key == record)
                .unwrap()
                .1
                .data[320..352]
                .copy_from_slice(&replacement);
            reject(&h, &transaction(&proof, ix.clone()));
        }
        h.accounts
            .iter_mut()
            .find(|(key, _)| *key == record)
            .unwrap()
            .1
            .data[320..352]
            .copy_from_slice(&pointer);
        h.accept(&transaction(&proof, ix));
    }
}

#[path = "../permissions/mod.rs"]
mod permissions;
