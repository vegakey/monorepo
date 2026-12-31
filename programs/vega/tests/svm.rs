//! Real compiled sBPF v3 tests, including both token CPI programs.
//! Run `just program-test --test svm -- --nocapture --test-threads=1`.
//!
//! Assertions use independent FIPS 204, PQClean Falcon and OpenSSL P-256 signers over the exact
//! WebAuthn message. These are synthetic authenticator fixtures, not evidence
//! that a browser or hardware authenticator supports ML-DSA. Mollusk supplies
//! transaction signer privileges; it does not verify Ed25519 wire signatures.

use fips204::{
    ml_dsa_44,
    traits::{KeyGen, SerDes, Signer, Verifier},
};
use mollusk_svm::Mollusk;
use pqcrypto_falcon::falcon512;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_sha256_hasher::{hash, hashv};
use solana_system_interface::{
    instruction::{create_account, transfer},
    program::ID as SYSTEM,
};
use vegakey_passkey_wallet::state::{KEY_OFFSET, VAULT_SEED, WALLET_LEN};

#[path = "support/sbpf.rs"]
mod sbpf;

const ORIGIN: &str = "https://wallet.example";
const NOW: i64 = 1_000;
const EXPIRY: i64 = NOW + 600;
const DOMAIN: [u8; 32] = [47; 32];
const CU_LIMIT: u64 = 1_400_000;

fn address(byte: u8) -> Address {
    Address::new_from_array([byte; 32])
}

fn append_bytes(out: &mut Vec<u8>, value: &[u8]) {
    out.extend_from_slice(&(value.len() as u16).to_le_bytes());
    out.extend_from_slice(value);
}

fn b64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut output = String::new();
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        output.push(ALPHABET[((n >> 18) & 63) as usize] as char);
        output.push(ALPHABET[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            output.push(ALPHABET[((n >> 6) & 63) as usize] as char);
        }
        if chunk.len() > 2 {
            output.push(ALPHABET[(n & 63) as usize] as char);
        }
    }
    output
}

/// Independent contract encoder, deliberately not the program's challenge helper.
fn challenge(
    program: &Address,
    wallet: &Address,
    nonce: u64,
    expiry: i64,
    kind: u8,
    action: &[u8],
) -> [u8; 32] {
    hashv(&[
        if matches!(kind, 13 | 19 | 21) {
            b"vegakey-passkey-wallet-revocation-v1".as_slice()
        } else {
            b"vegakey-passkey-wallet-v1".as_slice()
        },
        program.as_ref(),
        wallet.as_ref(),
        &DOMAIN,
        &nonce.to_le_bytes(),
        &expiry.to_le_bytes(),
        &[kind],
        &(action.len() as u16).to_le_bytes(),
        action,
    ])
    .to_bytes()
}

fn call(target: Address, metas: &[(Address, u8)], data: &[u8]) -> Vec<u8> {
    let mut out = target.as_ref().to_vec();
    out.push(metas.len() as u8);
    for (key, flags) in metas {
        out.extend_from_slice(key.as_ref());
        out.push(*flags);
    }
    append_bytes(&mut out, data);
    out
}

fn sol_transfer(from: Address, to: Address, amount: u64) -> Vec<u8> {
    call(
        SYSTEM,
        &[(from, 3), (to, 2)],
        &transfer(&from, &to, amount).data,
    )
}

// Independent compact encoder. The table is committed by keys, while each call
// retains its exact positions and requested privileges.
type BatchFixtureCall = (u8, Vec<(u8, u8)>, Vec<u8>);

fn batch(table: &[Address], calls: &[BatchFixtureCall]) -> Vec<u8> {
    let mut commitment = b"vegakey-passkey-wallet-accounts-v1".to_vec();
    commitment.push(table.len() as u8);
    for key in table {
        commitment.extend_from_slice(key.as_ref());
    }
    let mut action = vec![table.len() as u8];
    action.extend_from_slice(hash(&commitment).as_ref());
    action.push(calls.len() as u8);
    for (target, metas, data) in calls {
        action.extend_from_slice(&[*target, metas.len() as u8]);
        for (index, flags) in metas {
            action.extend_from_slice(&[*index, *flags]);
        }
        append_bytes(&mut action, data);
    }
    action
}

impl Harness {
    fn batch_root(&self, proof: &[u8], table: Vec<AccountMeta>) -> Instruction {
        let mut accounts = vec![
            AccountMeta::new(self.wallet, false),
            AccountMeta::new(self.vault, false),
        ];
        accounts.extend(table);
        let mut data = vec![0x8a];
        data.extend_from_slice(proof);
        Instruction::new_with_bytes(self.program, &data, accounts)
    }
}

struct Harness {
    svm: Mollusk,
    accounts: Vec<(Address, Account)>,
    program: Address,
    payer: Address,
    wallet: Address,
    vault: Address,
    recipient: Address,
    delegate: Address,
    secret: ml_dsa_44::PrivateKey,
    public: [u8; 1312],
    falcon: Option<(falcon512::PublicKey, falcon512::SecretKey)>,
}

impl Harness {
    fn uninitialized() -> Self {
        Self::uninitialized_at(address(1), address(3), address(4))
    }

    fn uninitialized_at(program: Address, wallet: Address, recipient: Address) -> Self {
        Self::uninitialized_with_len(program, wallet, recipient, WALLET_LEN)
    }

    fn uninitialized_with_len(
        program: Address,
        wallet: Address,
        recipient: Address,
        wallet_len: usize,
    ) -> Self {
        let mut svm = Mollusk::default();
        sbpf::add_wallet(&mut svm, &program);
        svm.compute_budget.compute_unit_limit = CU_LIMIT;
        svm.sysvars.clock.unix_timestamp = NOW;
        let payer = address(2);
        let (vault, _) = Address::find_program_address(&[VAULT_SEED, wallet.as_ref()], &program);
        let delegate = address(5);
        let (public, secret) = ml_dsa_44::KG::keygen_from_seed(&[42; 32]);
        let mut this = Self {
            svm,
            accounts: vec![
                mollusk_svm::program::keyed_account_for_system_program(),
                (payer, Account::new(10_000_000_000, 0, &SYSTEM)),
                (wallet, Account::default()),
                (vault, Account::new(20_000_000, 0, &SYSTEM)),
                (recipient, Account::new(1_000_000, 0, &SYSTEM)),
                (delegate, Account::new(1_000_000, 0, &SYSTEM)),
            ],
            program,
            payer,
            wallet,
            vault,
            recipient,
            delegate,
            secret,
            public: public.into_bytes(),
            falcon: None,
        };
        this.accept(&[create_account(
            &payer,
            &wallet,
            this.svm.sysvars.rent.minimum_balance(wallet_len),
            wallet_len as u64,
            &program,
        )]);
        this
    }

    fn initialized() -> Self {
        let mut this = Self::uninitialized();
        let bytes = this.initialization();

        this.accept(&[this.inline_init(7, &bytes)]);
        assert_eq!(&this.account(this.wallet).data[..8], b"VGWAL001");
        assert_eq!(this.nonce(), 0);
        // The prepared account must be program-produced for exactly this key.
        let compact = solana_ml_dsa::ml_dsa_44::VerifyingKey::<false>::from_bytes(&this.public);
        assert_eq!(
            &this.account(this.wallet).data[KEY_OFFSET..],
            compact.prepare().as_bytes()
        );
        this
    }

    fn activate_root(&mut self) {
        let policy =
            vegakey_passkey_wallet::auth::activation_policy(&self.account(self.wallet).data);
        let action = [[71; 32].as_slice(), policy.as_slice(), &[91; 32]].concat();
        let proof = self.authorization(9, &action, self.nonce(), EXPIRY);
        self.accept(&[self.inline_root(9, &proof, vec![])]);
    }

    fn new() -> Self {
        let mut this = Self::initialized();
        this.activate_root();
        this
    }

    fn account(&self, address: Address) -> &Account {
        &self
            .accounts
            .iter()
            .find(|(key, _)| *key == address)
            .unwrap()
            .1
    }

    fn nonce(&self) -> u64 {
        u64::from_le_bytes(self.account(self.wallet).data[16..24].try_into().unwrap())
    }

    fn owner_sequence(&self) -> u64 {
        u64::from_le_bytes(self.account(self.wallet).data[368..376].try_into().unwrap())
    }

    fn authorization_nonce(&self, kind: u8) -> u64 {
        if matches!(kind, 13 | 19 | 21) {
            self.owner_sequence()
        } else {
            self.nonce()
        }
    }

    fn balance(&self, address: Address) -> u64 {
        self.account(address).lamports
    }

    fn accept(&mut self, instructions: &[Instruction]) -> u64 {
        let result = self.svm.process_transaction_instructions(
            instructions,
            &self.accounts,
            Some(&self.payer),
        );
        assert!(
            result.raw_result.is_ok(),
            "Unexpected SVM failure: {:?}",
            result
        );
        assert!(result.compute_units_consumed <= CU_LIMIT);
        self.accounts = result.resulting_accounts;
        result.compute_units_consumed
    }

    fn reject(&mut self, instruction: Instruction) {
        let result = self.svm.process_transaction_instructions(
            &[instruction],
            &self.accounts,
            Some(&self.payer),
        );
        assert!(
            result.raw_result.is_err(),
            "Adversarial instruction succeeded"
        );
        assert_eq!(
            result.resulting_accounts, self.accounts,
            "Failure did not roll back all accounts"
        );
    }

    fn initialization(&self) -> Vec<u8> {
        let mut bytes = DOMAIN.to_vec();
        bytes.extend_from_slice(hash(b"wallet.example").as_ref());
        append_bytes(&mut bytes, ORIGIN.as_bytes());
        bytes.extend_from_slice(&self.public);
        bytes
    }

    fn inline_init(&self, kind: u8, bytes: &[u8]) -> Instruction {
        let mut data = vec![0x80 | kind];
        data.extend_from_slice(bytes);
        Instruction::new_with_bytes(
            self.program,
            &data,
            vec![AccountMeta::new(self.wallet, true)],
        )
    }

    fn inline_root(
        &self,
        kind: u8,
        proof: &[u8],
        action_accounts: Vec<AccountMeta>,
    ) -> Instruction {
        let mut accounts = vec![AccountMeta::new(self.wallet, false)];
        if kind == 2 {
            accounts.push(AccountMeta::new(self.vault, false));
            accounts.push(AccountMeta::new_readonly(SYSTEM, false));
        }
        accounts.extend(action_accounts);
        let mut data = vec![kind | 0x80];
        data.extend_from_slice(proof);
        Instruction::new_with_bytes(self.program, &data, accounts)
    }

    fn authorization(&self, kind: u8, action: &[u8], nonce: u64, expiry: i64) -> Vec<u8> {
        self.authorization_with_client(kind, action, nonce, expiry, 5, ORIGIN)
    }

    fn authorization_with_client(
        &self,
        kind: u8,
        action: &[u8],
        nonce: u64,
        expiry: i64,
        flags: u8,
        origin: &str,
    ) -> Vec<u8> {
        let digest = challenge(&self.program, &self.wallet, nonce, expiry, kind, action);
        let client = format!(
            r#"{{"type":"webauthn.get","challenge":"{}","origin":"{}","crossOrigin":false}}"#,
            b64url(&digest),
            origin
        );
        let mut authenticator = hash(b"wallet.example").to_bytes().to_vec();
        authenticator.extend_from_slice(&[flags, 0, 0, 0, 0]); // Synced counter zero.
        self.pack_assertion(action, nonce, expiry, &authenticator, client.as_bytes())
    }

    fn pack_assertion(
        &self,
        action: &[u8],
        nonce: u64,
        expiry: i64,
        authenticator: &[u8],
        client: &[u8],
    ) -> Vec<u8> {
        let mut message = authenticator.to_vec();
        message.extend_from_slice(hash(client).as_ref());
        let signature = if let Some((public, secret)) = &self.falcon {
            falcon::sign(public, secret, &message)
        } else {
            self.secret
                .try_sign_with_seed(&[0; 32], &message, b"")
                .unwrap()
                .to_vec()
        };
        let mut bytes = nonce.to_le_bytes().to_vec();
        bytes.extend_from_slice(&expiry.to_le_bytes());
        append_bytes(&mut bytes, action);
        append_bytes(&mut bytes, authenticator);
        append_bytes(&mut bytes, client);
        bytes.extend_from_slice(&signature);
        bytes
    }

    fn transfer_ix(&mut self, amount: u64, nonce: u64, expiry: i64) -> Instruction {
        let action = sol_transfer(self.vault, self.recipient, amount);
        let payload = self.authorization(2, &action, nonce, expiry).to_vec();
        self.inline_root(
            2,
            &payload,
            vec![
                AccountMeta::new(self.vault, false),
                AccountMeta::new(self.recipient, false),
            ],
        )
    }
}

mod falcon {
    //! PQClean signs the original 69-byte WebAuthn message with standard Falcon
    //! SHAKE hashing. The SBF program alone prepares and verifies the raw key.
    //! These software fixtures make no browser or authenticator support claim.

    use super::*;
    use pqcrypto_traits::sign::{DetachedSignature as _, PublicKey as _};

    const WALLET_SIZE: usize = 1440;
    const RAW_KEY_SIZE: usize = 897;
    const SIGNATURE_SIZE: usize = 666;
    const PREPARED_END: usize = 1408;
    const ORIGINS: &[u8] = b"https://wallet.example\nhttps://account.example";

    /// Detached PQClean signatures vary in length. Padding must preserve every
    /// byte; an oversized signature requires a new signing attempt.
    fn pad_signature(detached: &[u8]) -> Option<Vec<u8>> {
        if detached.first() != Some(&0x39) || detached.len() > SIGNATURE_SIZE {
            return None;
        }
        let mut padded = detached.to_vec();
        padded.resize(SIGNATURE_SIZE, 0);
        Some(padded)
    }

    pub(super) fn sign(
        public: &falcon512::PublicKey,
        secret: &falcon512::SecretKey,
        message: &[u8],
    ) -> Vec<u8> {
        for _ in 0..128 {
            let detached = falcon512::detached_sign(message, secret);
            falcon512::verify_detached_signature(&detached, message, public)
                .expect("independent Falcon signature did not verify");
            if let Some(padded) = pad_signature(detached.as_bytes()) {
                assert_eq!(&padded[..detached.as_bytes().len()], detached.as_bytes());
                assert!(padded[detached.as_bytes().len()..].iter().all(|b| *b == 0));
                return padded;
            }
        }
        panic!("PQClean did not produce a Falcon signature fitting the 666-byte wire format");
    }

    fn uninitialized() -> Harness {
        let mut h =
            Harness::uninitialized_with_len(address(1), address(3), address(4), WALLET_SIZE);
        let pair = falcon512::keypair();
        assert_eq!(pair.0.as_bytes().len(), RAW_KEY_SIZE);
        assert_eq!(pair.0.as_bytes()[0], 0x09);
        h.falcon = Some(pair);
        h
    }

    fn initialization(h: &Harness) -> Vec<u8> {
        let mut bytes = DOMAIN.to_vec();
        bytes.extend_from_slice(hash(b"wallet.example").as_ref());
        append_bytes(&mut bytes, ORIGINS);
        bytes.extend_from_slice(h.falcon.as_ref().unwrap().0.as_bytes());
        bytes
    }

    fn init(h: &mut Harness, bytes: &[u8], inline: bool) -> Instruction {
        assert!(inline);
        h.inline_init(11, bytes)
    }

    fn new(inline: bool) -> Harness {
        let mut h = uninitialized();
        let bytes = initialization(&h);
        let ix = init(&mut h, &bytes, inline);
        h.accept(&[ix]);
        h.activate_root();
        h
    }

    fn root(
        h: &mut Harness,
        kind: u8,
        proof: &[u8],
        metas: Vec<AccountMeta>,
        inline: bool,
    ) -> Instruction {
        assert!(inline);
        h.inline_root(kind, proof, metas)
    }

    fn transfer_metas(h: &Harness) -> Vec<AccountMeta> {
        vec![
            AccountMeta::new(h.vault, false),
            AccountMeta::new(h.recipient, false),
        ]
    }

    fn batch_metas(h: &Harness) -> Vec<AccountMeta> {
        vec![
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new(h.vault, false),
            AccountMeta::new(h.recipient, false),
        ]
    }

    /// Build from raw enrollment bytes, not the program's policy helper or its
    /// prepared-key representation. The root identity is exactly SHA256(rawpk).
    fn activation_action(initialization: &[u8], identity: &[u8]) -> Vec<u8> {
        let policy = &initialization[..initialization.len() - RAW_KEY_SIZE];
        let digest = hashv(&[
            b"vegakey-passkey-wallet-activation-v1",
            &policy[..64],
            &[1],
            &policy[64..],
            &[2],
            identity,
        ]);
        [[71; 32].as_slice(), digest.as_ref(), &[91; 32]].concat()
    }

    /// Demand an ordinary instruction-data error, so VM panics and compute
    /// exhaustion cannot satisfy malformed-key coverage.
    fn reject_wire(h: &Harness, ix: &Instruction) {
        let result = h.svm.process_instruction(ix, &h.accounts);
        assert_eq!(
            result.raw_result,
            Err(solana_instruction::error::InstructionError::InvalidInstructionData),
        );
        assert_eq!(
            result.resulting_accounts, h.accounts,
            "malformed wire changed accounts"
        );
    }

    #[test]
    fn falcon_initializes_inline_and_activates_only_the_raw_key_policy() {
        for inline in [true] {
            let mut h = uninitialized();
            let bytes = initialization(&h);
            let raw = h.falcon.as_ref().unwrap().0.as_bytes().to_vec();
            let identity = hash(&raw).to_bytes();
            let ix = init(&mut h, &bytes, inline);
            assert_eq!(ix.data[0], if inline { 139 } else { 11 });
            let mut unsigned = ix.clone();
            unsigned.accounts[0].is_signer = false;
            h.reject(unsigned);
            let mut readonly = ix.clone();
            readonly.accounts[0].is_writable = false;
            h.reject(readonly);
            let cu = h.accept(std::slice::from_ref(&ix));
            eprintln!("Falcon initialization inline={inline}: {cu} CU");
            let state = &h.account(h.wallet).data;
            assert_eq!(state.len(), WALLET_SIZE);
            assert_eq!(&state[..8], b"VGWAL001");
            assert_eq!(&state[11..14], &[1, 2, 0]);
            assert_eq!(&state[24..56], &DOMAIN);
            assert_eq!(&state[56..88], hash(b"wallet.example").as_ref());
            assert_eq!(
                u16::from_le_bytes(state[88..90].try_into().unwrap()) as usize,
                ORIGINS.len()
            );
            assert_eq!(&state[90..90 + ORIGINS.len()], ORIGINS);
            assert_eq!(state[384..PREPARED_END].len(), 1024);
            assert!(state[384..PREPARED_END].iter().any(|b| *b != 0));
            assert_eq!(&state[PREPARED_END..], &identity);
            assert_eq!(h.nonce(), 0);
            h.reject(ix);

            // Each wrong policy has an independent, valid Falcon signature.
            // In particular, hashing prepared bytes must never be a root ID.
            let prepared_hash = hash(&h.account(h.wallet).data[384..PREPARED_END]).to_bytes();
            assert_ne!(identity, prepared_hash);
            for wrong_identity in [[0; 32], prepared_hash, hash(&raw[1..]).to_bytes()] {
                let action = activation_action(&bytes, &wrong_identity);
                let proof = h.authorization(9, &action, 0, EXPIRY);
                let ix = root(&mut h, 9, &proof, vec![], inline);
                h.reject(ix);
                assert_eq!(h.nonce(), 0);
                assert_eq!(h.account(h.wallet).data[13], 0);
            }
            let action = activation_action(&bytes, &identity);
            let proof = h.authorization(9, &action, 0, EXPIRY);
            let ix = root(&mut h, 9, &proof, vec![], inline);
            let cu = h.accept(std::slice::from_ref(&ix));
            eprintln!("Falcon activation inline={inline}: {cu} CU");
            assert_eq!(h.nonce(), 1);
            assert_eq!(h.account(h.wallet).data[13], 1);
            assert_eq!(&h.account(h.wallet).data[PREPARED_END..], &identity);
            h.reject(ix);
            let proof = h.authorization(9, &action, 1, EXPIRY);
            let ix = root(&mut h, 9, &proof, vec![], inline);
            h.reject(ix); // Activation is one-time even with a fresh assertion.
        }
    }

    #[test]
    fn falcon_independent_signatures_execute_single_cpi_and_reject_bound_mutations() {
        for inline in [true] {
            let mut h = new(inline);
            let action = sol_transfer(h.vault, h.recipient, 500_000);
            let proof = h.authorization(2, &action, 1, EXPIRY);
            assert_eq!(proof[proof.len() - SIGNATURE_SIZE], 0x39);
            let metas = transfer_metas(&h);
            let mut changed = proof.clone();
            changed[18 + action.len() - 1] ^= 1;
            let mut forged = proof.clone();
            // Flip the Falcon nonce, not merely trailing zero padding.
            forged[proof.len() - SIGNATURE_SIZE + 1] ^= 1;
            let mut wrong_header = proof.clone();
            wrong_header[proof.len() - SIGNATURE_SIZE] = 0x3a;
            let mut short = proof.clone();
            short.pop();
            let mut long = proof.clone();
            long.push(0);
            for invalid in [changed, forged, wrong_header, short, long] {
                let ix = root(&mut h, 2, &invalid, metas.clone(), inline);
                h.reject(ix);
                assert_eq!(h.nonce(), 1);
            }
            // A different PQClean key produces a structurally correct proof.
            let original = h.falcon.replace(falcon512::keypair()).unwrap();
            let other_key = h.authorization(2, &action, 1, EXPIRY);
            h.falcon = Some(original);
            let ix = root(&mut h, 2, &other_key, metas.clone(), inline);
            h.reject(ix);
            let before = h.balance(h.recipient);
            let vault_before = h.balance(h.vault);
            let ix = root(&mut h, 2, &proof, metas, inline);
            let cu = h.accept(std::slice::from_ref(&ix));
            eprintln!("Falcon single CPI inline={inline}: {cu} CU");
            assert_eq!(h.balance(h.recipient), before + 500_000);
            assert_eq!(h.balance(h.vault), vault_before - 500_000);
            assert_eq!(h.nonce(), 2);
            assert_eq!(h.account(h.wallet).data[8], 0);
            h.reject(ix);
        }
    }

    #[test]
    fn falcon_batch_executes_shared_accounts_and_rolls_back_an_earlier_successful_cpi() {
        {
            let inline = true;
            let mut h = new(inline);
            let table = [SYSTEM, h.vault, h.recipient];
            let first = (
                0,
                vec![(1, 3), (2, 2)],
                transfer(&h.vault, &h.recipient, 100).data,
            );
            let second = (
                0,
                vec![(1, 3), (2, 2)],
                transfer(&h.vault, &h.recipient, 200).data,
            );
            let action = batch(&table, &[first.clone(), second]);
            let proof = h.authorization(10, &action, 1, EXPIRY);
            let ix = h.batch_root(&proof, batch_metas(&h));
            let mut wrong_order = ix.clone();
            let n = wrong_order.accounts.len();
            wrong_order.accounts.swap(n - 1, n - 2);
            h.reject(wrong_order);
            let mut changed = proof.clone();
            changed[18 + action.len() - 1] ^= 1;
            h.reject(h.batch_root(&changed, batch_metas(&h)));
            let before = h.balance(h.recipient);
            let cu = h.accept(std::slice::from_ref(&ix));
            eprintln!("Falcon batch CPI inline={inline}: {cu} CU");
            assert_eq!(h.balance(h.recipient), before + 300);
            assert_eq!(h.nonce(), 2);
            h.reject(ix);

            let failing = batch(
                &table,
                &[
                    first,
                    (
                        0,
                        vec![(1, 3), (2, 2)],
                        transfer(&h.vault, &h.recipient, h.balance(h.vault) + 1).data,
                    ),
                ],
            );
            let proof = h.authorization(10, &failing, 2, EXPIRY);
            let ix = h.batch_root(&proof, batch_metas(&h));
            let before = h.balance(h.recipient);
            h.reject(ix.clone());
            assert_eq!(h.balance(h.recipient), before);
            assert_eq!(h.nonce(), 2);
            assert_eq!(h.account(h.wallet).data[8], 0);
            // The identical signed batch succeeds after funding, proving the
            // first failure preserved its nonce and did not reject the proof.
            h.accept(&[transfer(&h.payer, &h.vault, 1000)]);
            h.accept(&[ix]);
            assert_eq!(h.nonce(), 3);
        }
    }

    #[test]
    fn falcon_common_webauthn_policy_checks_require_valid_origin_flags_rp_and_expiry() {
        for inline in [true] {
            let mut h = new(inline);
            let metas = transfer_metas(&h);
            for flags in [0, 1, 0x07, 0x15, 0x25, 0x45, 0x85] {
                let proof = h.authorization_with_client(
                    2,
                    &sol_transfer(h.vault, h.recipient, 1),
                    1,
                    EXPIRY,
                    flags,
                    ORIGIN,
                );
                let ix = root(&mut h, 2, &proof, metas.clone(), inline);
                h.reject(ix);
            }
            for origin in [
                "https://wallet.example.evil",
                "https://sibling.wallet.example",
            ] {
                let proof = h.authorization_with_client(
                    2,
                    &sol_transfer(h.vault, h.recipient, 1),
                    1,
                    EXPIRY,
                    5,
                    origin,
                );
                let ix = root(&mut h, 2, &proof, metas.clone(), inline);
                h.reject(ix);
            }
            let proof = h.authorization(2, &sol_transfer(h.vault, h.recipient, 1), 1, NOW - 1);
            let ix = root(&mut h, 2, &proof, metas.clone(), inline);
            h.reject(ix);
            let client = format!(
                r#"{{"type":"webauthn.get","challenge":"{}","origin":"{}","crossOrigin":false}}"#,
                b64url(&challenge(
                    &h.program,
                    &h.wallet,
                    1,
                    EXPIRY,
                    2,
                    &sol_transfer(h.vault, h.recipient, 1)
                )),
                ORIGIN,
            );
            let mut authenticator = hash(b"another.example").to_bytes().to_vec();
            authenticator.extend_from_slice(&[5, 0, 0, 0, 0]);
            let proof = h.pack_assertion(
                &sol_transfer(h.vault, h.recipient, 1),
                1,
                EXPIRY,
                &authenticator,
                client.as_bytes(),
            );
            let ix = root(&mut h, 2, &proof, metas.clone(), inline);
            h.reject(ix);
            assert_eq!(h.nonce(), 1);
            // Prove exact membership in the second stored origin also works.
            let proof = h.authorization_with_client(
                2,
                &sol_transfer(h.vault, h.recipient, 1),
                1,
                EXPIRY,
                5,
                "https://account.example",
            );
            let ix = root(&mut h, 2, &proof, metas.clone(), inline);
            h.accept(&[ix]);
            assert_eq!(h.nonce(), 2);
        }
    }

    #[test]
    fn falcon_rejects_other_algorithms_and_wrong_account_sizes_without_consuming_nonce() {
        for inline in [true] {
            let mut h = new(inline);
            let metas = transfer_metas(&h);
            let pair = h.falcon.take().unwrap();
            let mldsa_proof = h.authorization(2, &sol_transfer(h.vault, h.recipient, 1), 1, EXPIRY);
            h.falcon = Some(pair);
            let ix = root(&mut h, 2, &mldsa_proof, metas.clone(), inline);
            h.reject(ix);
            let falcon_proof =
                h.authorization(2, &sol_transfer(h.vault, h.recipient, 1), 1, EXPIRY);
            let mut mldsa = Harness::new();
            let ix = root(&mut mldsa, 2, &falcon_proof, metas.clone(), inline);
            mldsa.reject(ix);
            assert_eq!(mldsa.nonce(), 1);

            let original = h.account(h.wallet).data.clone();
            let index = h
                .accounts
                .iter()
                .position(|(key, _)| *key == h.wallet)
                .unwrap();
            for length in [383, WALLET_SIZE - 1, WALLET_SIZE + 1, WALLET_LEN] {
                h.accounts[index].1.data = original.clone();
                h.accounts[index].1.data.resize(length, 0);
                let ix = root(&mut h, 2, &falcon_proof, metas.clone(), inline);
                h.reject(ix);
                assert_eq!(h.nonce(), 1);
            }
            h.accounts[index].1.data = original;
            let ix = root(&mut h, 2, &falcon_proof, metas.clone(), inline);
            h.accept(&[ix]);
            assert_eq!(h.nonce(), 2);
        }
    }

    #[test]
    fn falcon_invalid_raw_keys_and_wire_lengths_return_errors_without_vm_panics() {
        for inline in [true] {
            let mut h = uninitialized();
            let valid = initialization(&h);
            let key_offset = valid.len() - RAW_KEY_SIZE;
            let mut wrong_header = valid.clone();
            wrong_header[key_offset] = 0x0a;
            let mut invalid_coefficient = valid.clone();
            invalid_coefficient[key_offset + 1] = 0xff;
            invalid_coefficient[key_offset + 2] = 0xff; // First 14-bit coefficient exceeds q=12289.
            let mut short = valid.clone();
            short.pop();
            let mut long = valid.clone();
            long.push(0);
            for bytes in [wrong_header, invalid_coefficient, short, long] {
                let ix = init(&mut h, &bytes, inline);
                reject_wire(&h, &ix);
                assert!(h.account(h.wallet).data.iter().all(|b| *b == 0));
            }
            let ix = init(&mut h, &valid, inline);
            h.accept(&[ix]);
            assert_eq!(h.nonce(), 0);
        }
    }

    #[test]
    fn falcon_padding_preserves_detached_bytes_and_refuses_oversized_signatures() {
        let (public, secret) = falcon512::keypair();
        let message = b"independent Falcon padding contract";
        // Force an actual shorter signature so zero-padding is exercised even
        // if one signing attempt happens to produce exactly 666 bytes.
        let detached = (0..128)
            .find_map(|_| {
                let signature = falcon512::detached_sign(message, &secret);
                (signature.as_bytes().len() < SIGNATURE_SIZE).then_some(signature)
            })
            .expect("PQClean did not produce a shorter detached signature");
        falcon512::verify_detached_signature(&detached, message, &public).unwrap();
        let padded = pad_signature(detached.as_bytes()).unwrap();
        assert_eq!(padded.len(), SIGNATURE_SIZE);
        assert_eq!(&padded[..detached.as_bytes().len()], detached.as_bytes());
        assert!(padded[detached.as_bytes().len()..].iter().all(|b| *b == 0));
        let mut oversized = padded.clone();
        oversized.push(0);
        assert!(pad_signature(&oversized).is_none());
        assert_eq!(&oversized[..SIGNATURE_SIZE], &padded);
    }

    #[test]
    fn falcon_retired_revocation_fixture_verifies_but_rejects() {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fixture<'a> {
            program_hex: &'a str,
            wallet_hex: &'a str,
            raw_public_key_hex: &'a str,
            prepared_public_key_hex: &'a str,
            root_identity_hash_hex: &'a str,
            signature_hex: &'a str,
            detached_signature_length: usize,
            signed_message_hex: &'a str,
            envelope_hex: &'a str,
            initialization_hex: &'a str,
            activation_action_hex: &'a str,
            activation_policy_hex: &'a str,
        }
        fn unhex(value: &str) -> Vec<u8> {
            assert!(value.len().is_multiple_of(2));
            value
                .as_bytes()
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| {
                    let digits = std::str::from_utf8(pair).unwrap();
                    u8::from_str_radix(digits, 16).unwrap()
                })
                .collect()
        }
        let (fixture, _) =
            serde_json_core::from_str::<Fixture<'_>>(include_str!("fixtures/falcon-wallet.json"))
                .unwrap();
        let raw = unhex(fixture.raw_public_key_hex);
        let prepared = unhex(fixture.prepared_public_key_hex);
        let identity = unhex(fixture.root_identity_hash_hex);
        let signature = unhex(fixture.signature_hex);
        let message = unhex(fixture.signed_message_hex);
        let proof = unhex(fixture.envelope_hex);
        let initialization = unhex(fixture.initialization_hex);
        assert_eq!(raw.len(), RAW_KEY_SIZE);
        assert_eq!(prepared.len(), 1024);
        assert_eq!(identity.as_slice(), hash(&raw).as_ref());
        assert_eq!(signature.len(), SIGNATURE_SIZE);
        assert!(fixture.detached_signature_length < SIGNATURE_SIZE);
        assert!(signature[fixture.detached_signature_length..]
            .iter()
            .all(|b| *b == 0));
        assert_eq!(&proof[proof.len() - SIGNATURE_SIZE..], &signature);
        let public = falcon512::PublicKey::from_bytes(&raw).unwrap();
        let detached = falcon512::DetachedSignature::from_bytes(
            &signature[..fixture.detached_signature_length],
        )
        .unwrap();
        falcon512::verify_detached_signature(&detached, &message, &public).unwrap();
        let activation = activation_action(&initialization, &identity);
        assert_eq!(activation, unhex(fixture.activation_action_hex));
        assert_eq!(&activation[32..64], &unhex(fixture.activation_policy_hex));
        {
            let inline = true;
            let mut h = uninitialized();
            assert_eq!(h.program.as_ref(), unhex(fixture.program_hex).as_slice());
            assert_eq!(h.wallet.as_ref(), unhex(fixture.wallet_hex).as_slice());
            let ix = init(&mut h, &initialization, inline);
            h.accept(&[ix]);
            assert_eq!(&h.account(h.wallet).data[384..PREPARED_END], &prepared);
            assert_eq!(&h.account(h.wallet).data[PREPARED_END..], &identity);
            // This valid pre-upgrade nonce-zero signature must not be
            // reinterpreted as ownerSequence zero after the layout upgrade.
            let ix = root(&mut h, 4, &proof, vec![], inline);
            h.reject(ix);
            assert_eq!(h.nonce(), 0);
            assert_eq!(h.owner_sequence(), 0);
        }
    }
}

#[test]
fn inline_mldsa_initialization_preserves_key_policy_signer_and_exact_wire_bounds() {
    {
        let kind = 7;
        let mut h = Harness::uninitialized();
        let bytes = h.initialization();
        let init = h.inline_init(kind, &bytes);
        let mut unsigned = init.clone();
        unsigned.accounts[0].is_signer = false;
        h.reject(unsigned);
        let mut readonly = init.clone();
        readonly.accounts[0].is_writable = false;
        h.reject(readonly);
        let mut trailing = init.clone();
        trailing.data.push(0);
        h.reject(trailing);
        let mut truncated = init.clone();
        truncated.data.pop();
        h.reject(truncated);
        let mut extra = init.clone();
        extra
            .accounts
            .push(AccountMeta::new_readonly(h.payer, false));
        h.reject(extra);
        h.accept(std::slice::from_ref(&init));
        assert_eq!(h.account(h.wallet).data[11], u8::from(kind == 7));
        let compact = solana_ml_dsa::ml_dsa_44::VerifyingKey::<false>::from_bytes(&h.public);
        assert_eq!(
            &h.account(h.wallet).data[KEY_OFFSET..],
            compact.prepare().as_bytes()
        );
        h.reject(init);
        h.activate_root();
        let proof = h.authorization(2, &sol_transfer(h.vault, h.recipient, 1), 1, EXPIRY);
        h.accept(&[h.inline_root(
            2,
            &proof,
            vec![
                AccountMeta::new(h.vault, false),
                AccountMeta::new(h.recipient, false),
            ],
        )]);
        assert_eq!(h.nonce(), 2);
    }
}

#[test]
fn inline_mldsa_execute_rejects_partial_forged_proofs_and_privilege_escalation() {
    let mut h = Harness::uninitialized();
    h.accept(&[h.inline_init(7, &h.initialization())]);
    h.activate_root();
    let action = sol_transfer(h.vault, h.recipient, 500_000);
    let proof = h.authorization(2, &action, 1, EXPIRY);
    let metas = vec![
        AccountMeta::new(h.vault, false),
        AccountMeta::new(h.recipient, false),
    ];
    let ix = h.inline_root(2, &proof, metas.clone());
    for length in [1, 9, 19, ix.data.len() - 1] {
        let mut partial = ix.clone();
        partial.data.truncate(length);
        h.reject(partial);
    }
    let mut trailing = ix.clone();
    trailing.data.push(0);
    h.reject(trailing);
    let mut forged = ix.clone();
    *forged.data.last_mut().unwrap() ^= 1;
    h.reject(forged);
    let mut changed = ix.clone();
    changed.data[19 + action.len() - 1] ^= 1;
    h.reject(changed);
    let mut readonly = ix.clone();
    readonly.accounts[4].is_writable = false;
    h.reject(readonly);
    let mut extra = ix.clone();
    extra
        .accounts
        .push(AccountMeta::new_readonly(h.payer, false));
    h.reject(extra);
    let sponsor_action = sol_transfer(h.payer, h.recipient, 500_000);
    let sponsor_proof = h.authorization(2, &sponsor_action, 1, EXPIRY);
    h.reject(h.inline_root(
        2,
        &sponsor_proof,
        vec![
            AccountMeta::new(h.payer, true),
            AccountMeta::new(h.recipient, false),
        ],
    ));
    let expired = h.authorization(2, &action, 1, NOW - 1);
    h.reject(h.inline_root(2, &expired, metas));
    for kind in [0, 5, 6, 11, 127] {
        h.reject(Instruction::new_with_bytes(
            h.program,
            &[0x80 | kind],
            vec![AccountMeta::new(h.wallet, true)],
        ));
    }
    let before = h.balance(h.recipient);
    let payer = h.balance(h.payer);
    h.accept(std::slice::from_ref(&ix));
    assert_eq!(h.balance(h.recipient), before + 500_000);
    assert_eq!(h.balance(h.payer), payer);
    assert_eq!(h.nonce(), 2);
    assert_eq!(h.account(h.wallet).data[8], 0);
    h.reject(ix);
}

#[test]
fn inline_mldsa_failed_cpi_rolls_back_lock_nonce_and_balances_for_same_proof_retry() {
    let mut h = Harness::uninitialized();
    h.accept(&[h.inline_init(7, &h.initialization())]);
    h.activate_root();
    let amount = h.balance(h.vault) + 2_000_000;
    let action = sol_transfer(h.vault, h.recipient, amount);
    let proof = h.authorization(2, &action, 1, EXPIRY);
    let ix = h.inline_root(
        2,
        &proof,
        vec![
            AccountMeta::new(h.vault, false),
            AccountMeta::new(h.recipient, false),
        ],
    );
    h.reject(ix.clone());
    assert_eq!(h.nonce(), 1);
    assert_eq!(h.account(h.wallet).data[8], 0);
    h.accept(&[transfer(&h.payer, &h.vault, 3_000_000)]);
    h.accept(&[ix]);
    assert_eq!(h.nonce(), 2);
    assert_eq!(h.account(h.wallet).data[8], 0);
}

#[test]
fn inline_root_checks_busy_before_parsing_even_empty_proofs() {
    let mut h = Harness::new();
    h.accounts
        .iter_mut()
        .find(|(key, _)| *key == h.wallet)
        .unwrap()
        .1
        .data[8] = 1;
    for kind in [2, 9, 10] {
        let ix = h.inline_root(kind, &[], vec![]);
        let result = h.svm.process_instruction(&ix, &h.accounts);
        assert_eq!(
            result.raw_result,
            Err(solana_instruction::error::InstructionError::Custom(2)),
            "Malformed inline proof parsed before the busy lock"
        );
        assert_eq!(result.resulting_accounts, h.accounts);
    }
}

#[test]
fn inline_root_rejects_nested_entry_before_parsing_and_rolls_back_outer_lock() {
    let mut h = Harness::new();
    let victim_program = h.program;
    let victim_wallet = h.wallet;
    let wrapper_program = address(7);
    let wrapper_wallet = address(8);
    let (wrapper_vault, _) =
        Address::find_program_address(&[VAULT_SEED, wrapper_wallet.as_ref()], &wrapper_program);
    sbpf::add_wallet(&mut h.svm, &wrapper_program);
    h.accounts.push((
        victim_program,
        mollusk_svm::program::create_program_account_loader_v3(&victim_program),
    ));
    h.accounts.push((wrapper_wallet, Account::default()));
    h.accounts
        .push((wrapper_vault, Account::new(1_000_000, 0, &SYSTEM)));
    h.program = wrapper_program;
    h.wallet = wrapper_wallet;
    h.vault = wrapper_vault;
    h.accept(&[create_account(
        &h.payer,
        &h.wallet,
        h.svm.sysvars.rent.minimum_balance(WALLET_LEN),
        WALLET_LEN as u64,
        &h.program,
    )]);
    h.accept(&[h.inline_init(7, &h.initialization())]);
    h.activate_root();
    // A real compiled wrapper performs CPI into an inline root entry. The
    // intentionally absent envelope distinguishes the top-level guard's error
    // from parsing failure and stays within the signed CPI data bound.
    let action = call(victim_program, &[(victim_wallet, 2)], &[0x82]);
    let proof = h.authorization(2, &action, 1, EXPIRY);
    let mut ix = h.inline_root(2, &proof, vec![AccountMeta::new(victim_wallet, false)]);
    ix.accounts[2] = AccountMeta::new_readonly(victim_program, false);
    let result = h.svm.process_instruction(&ix, &h.accounts);
    assert_eq!(
        result.raw_result,
        Err(solana_instruction::error::InstructionError::Custom(5)),
        "Nested inline entry did not fail the top-level guard"
    );
    assert_eq!(result.resulting_accounts, h.accounts);
    assert_eq!(h.nonce(), 1);
    assert_eq!(h.account(h.wallet).data[8], 0);
}

#[test]
fn multi_origin_enrollment_preserves_exact_origin_and_root_signature_enforcement() {
    let mut h = Harness::uninitialized();
    let origins = b"https://wallet.example\nhttps://account.example";
    let mut initialization = DOMAIN.to_vec();
    initialization.extend_from_slice(hash(b"wallet.example").as_ref());
    append_bytes(&mut initialization, origins);
    initialization.extend_from_slice(&h.public);

    let mut init = h.inline_init(7, &initialization);
    init.data[0] = 0x87;
    let mut truncated = init.clone();
    truncated.data.pop();
    h.reject(truncated);
    h.accept(&[init]);
    assert_eq!(h.account(h.wallet).data[11], 1);
    h.activate_root();
    let root = |h: &mut Harness, origin: &str, flags: u8| {
        let approval = h.authorization_with_client(
            2,
            &sol_transfer(h.vault, h.recipient, 1),
            h.nonce(),
            EXPIRY,
            flags,
            origin,
        );
        let payload = approval.to_vec();
        h.inline_root(
            2,
            &payload,
            vec![
                AccountMeta::new(h.vault, false),
                AccountMeta::new(h.recipient, false),
            ],
        )
    };
    let first = root(&mut h, ORIGIN, 5);
    h.accept(std::slice::from_ref(&first));
    h.reject(first); // The shared nonce prevents replay across both hosts.
    let second = root(&mut h, "https://account.example", 0x1d);
    h.accept(&[second]);
    let foreign = root(&mut h, "https://account.example.evil", 5);
    h.reject(foreign);
    let missing_uv = root(&mut h, ORIGIN, 1);
    h.reject(missing_uv);
    let proof = h.authorization_with_client(
        2,
        &sol_transfer(h.vault, h.recipient, 1),
        h.nonce(),
        EXPIRY,
        5,
        "https://account.example",
    );
    let mut forged = proof;
    *forged.last_mut().unwrap() ^= 1;
    let payload = forged.to_vec();
    h.reject(h.inline_root(
        2,
        &payload,
        vec![
            AccountMeta::new(h.vault, false),
            AccountMeta::new(h.recipient, false),
        ],
    ));
    assert_eq!(h.nonce(), 3);
}

#[test]
fn sdk_node_mldsa_fixture_verifies_and_inactive_wallet_rejects_signed_wire() {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture<'a> {
        program: &'a str,
        wallet: &'a str,
        vault: &'a str,
        recipient: &'a str,
        public_key: &'a str,
        initialization: &'a str,
        initialization_hash: &'a str,
        payload: &'a str,
        amount: u64,
    }

    fn hex(value: &str) -> Vec<u8> {
        assert_eq!(value.len() % 2, 0);
        value
            .as_bytes()
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
            .collect()
    }

    fn key(value: &str) -> Address {
        Address::new_from_array(hex(value).try_into().unwrap())
    }

    // The SDK encoded these bytes and Node's standard ML-DSA implementation
    // signed them. This path never calls the Rust authorization/action encoder.
    let (fixture, _) = serde_json_core::from_str::<Fixture>(include_str!(
        "../../../packages/sdk/test/fixtures/passkey-wallet.json"
    ))
    .unwrap();
    let mut h = Harness::uninitialized_at(
        key(fixture.program),
        key(fixture.wallet),
        key(fixture.recipient),
    );
    assert_eq!(h.vault, key(fixture.vault));
    let initialization = hex(fixture.initialization);

    let init = h.inline_init(7, &initialization);
    assert_eq!(
        hash(&initialization).as_ref(),
        hex(fixture.initialization_hash)
    );
    let enrollment_cu = h.accept(&[init]);
    let public: [u8; 1312] = hex(fixture.public_key).try_into().unwrap();
    let compact = solana_ml_dsa::ml_dsa_44::VerifyingKey::<false>::from_bytes(&public);
    assert_eq!(
        &h.account(h.wallet).data[KEY_OFFSET..],
        compact.prepare().as_bytes()
    );

    let authorization = hex(fixture.payload);
    let mut corrupt = authorization.clone();
    *corrupt.last_mut().unwrap() ^= 1;
    let corrupt_payload = corrupt.to_vec();
    let metas = vec![
        AccountMeta::new(h.vault, false),
        AccountMeta::new(h.recipient, false),
    ];
    h.reject(h.inline_root(2, &corrupt_payload, metas.clone()));
    assert_eq!(h.nonce(), 0);

    let signed = vegakey_passkey_wallet::wire::Authorization::parse(&authorization).unwrap();
    let signature: [u8; 2420] = signed.signature.try_into().unwrap();
    let mut message = signed.authenticator.to_vec();
    message.extend_from_slice(hash(signed.client).as_ref());
    let public = ml_dsa_44::PublicKey::try_from_bytes(public).unwrap();
    assert!(public.verify(&message, &signature, b""));
    assert_eq!(
        signed.action,
        sol_transfer(h.vault, h.recipient, fixture.amount)
    );
    let execute = h.inline_root(2, &authorization, metas);
    let before = h.accounts.clone();
    h.reject(execute);
    assert_eq!(h.accounts, before);
    assert_eq!(h.nonce(), 0);
    assert_eq!(h.account(h.wallet).data[13], 0);
    eprintln!("SDK/Node fixture initialization: {enrollment_cu} CU");
}

#[test]
fn real_mldsa_assertion_executes_sponsored_sol_transfer_once() {
    let mut h = Harness::new();
    let vault_before = h.balance(h.vault);
    let recipient_before = h.balance(h.recipient);
    let payer_before = h.balance(h.payer);
    let ix = h.transfer_ix(2_000_000, 1, EXPIRY);
    h.accept(std::slice::from_ref(&ix));
    assert_eq!(h.balance(h.vault), vault_before - 2_000_000);
    assert_eq!(h.balance(h.recipient), recipient_before + 2_000_000);
    assert_eq!(
        h.balance(h.payer),
        payer_before,
        "Sponsor was charged by wallet CPI"
    );
    assert_eq!(h.nonce(), 2);
    h.reject(ix);
}

#[test]
fn signed_action_mutation_expiry_and_missing_uv_reject_atomically() {
    let mut h = Harness::new();
    let action = sol_transfer(h.vault, h.recipient, 500_000);
    let mut bytes = h.authorization(2, &action, 1, EXPIRY);
    // Change the amount in parsed action after the authenticator signed it.
    bytes[18 + action.len() - 1] ^= 1;

    let accounts = vec![
        AccountMeta::new(h.vault, false),
        AccountMeta::new(h.recipient, false),
    ];
    h.reject(h.inline_root(2, &bytes, accounts.clone()));
    let expired = h.transfer_ix(500_000, 1, NOW - 1);
    h.reject(expired);
    // Re-sign policy failures so rejection cannot rely on signature corruption.
    let no_uv = h.authorization_with_client(2, &action, 1, EXPIRY, 1, ORIGIN);
    h.reject(h.inline_root(2, &no_uv, accounts.clone()));
    let wrong_origin =
        h.authorization_with_client(2, &action, 1, EXPIRY, 5, "https://sibling.wallet.example");
    h.reject(h.inline_root(2, &wrong_origin, accounts));
    assert_eq!(h.nonce(), 1);
    let valid = h.transfer_ix(500_000, 1, EXPIRY);
    h.accept(&[valid]);
}

#[test]
fn signed_authenticator_profile_rejects_reserved_extensions_and_invalid_backup_flags() {
    let mut h = Harness::new();
    let action = sol_transfer(h.vault, h.recipient, 100_000);
    let metas = vec![
        AccountMeta::new(h.vault, false),
        AccountMeta::new(h.recipient, false),
    ];
    // Every invalid flag has a cryptographically valid signature and required
    // UP/UV, isolating flag policy from missing consent and signature failure.
    for flags in [0x07, 0x15, 0x25, 0x45, 0x85] {
        let bytes = h.authorization_with_client(2, &action, 1, EXPIRY, flags, ORIGIN);

        h.reject(h.inline_root(2, &bytes, metas.clone()));
        assert_eq!(h.nonce(), 1);
    }
    let client = format!(
        r#"{{"type":"webauthn.get","challenge":"{}","origin":"{}","crossOrigin":false}}"#,
        b64url(&challenge(&h.program, &h.wallet, 1, EXPIRY, 2, &action)),
        ORIGIN
    );
    for length in [36, 38] {
        let mut authenticator = hash(b"wallet.example").to_bytes().to_vec();
        authenticator.resize(length, 0);
        authenticator[32] = 5;
        let bytes = h.pack_assertion(&action, 1, EXPIRY, &authenticator, client.as_bytes());

        h.reject(h.inline_root(2, &bytes, metas.clone()));
    }
    // Both supported backup states work, with the same strict 37-byte profile.
    for flags in [0x0d, 0x1d] {
        let bytes = h.authorization_with_client(2, &action, h.nonce(), EXPIRY, flags, ORIGIN);

        h.accept(&[h.inline_root(2, &bytes, metas.clone())]);
    }
    assert_eq!(h.nonce(), 3);
}

#[test]
fn owner_cannot_forward_the_sponsors_outer_signature() {
    let mut h = Harness::new();
    let action = sol_transfer(h.payer, h.recipient, 1_000_000);
    let payload = h.authorization(2, &action, 1, EXPIRY).to_vec();
    let ix = h.inline_root(
        2,
        &payload,
        vec![
            AccountMeta::new(h.payer, true),
            AccountMeta::new(h.recipient, false),
        ],
    );
    h.reject(ix);
    assert_eq!(h.nonce(), 1);
}

#[test]
fn failed_inner_cpi_rolls_back_nonce_lock_and_balances_then_allows_retry() {
    let mut h = Harness::new();
    let amount = h.balance(h.vault) + 2_000_000;
    let ix = h.transfer_ix(amount, 1, EXPIRY);
    h.reject(ix.clone());
    assert_eq!(h.nonce(), 1);
    assert_eq!(h.account(h.wallet).data[8], 0);
    // Fund the vault without replacing the signed action and retry the same nonce.
    h.accept(&[transfer(&h.payer, &h.vault, 3_000_000)]);
    h.accept(&[ix]);
    assert_eq!(h.nonce(), 2);
}

mod es256 {
    //! Native P-256 fixtures exercise the compiled SBF program and real precompile.
    //! This child module shares only the existing SVM transport and account harness.

    use super::*;
    use fips204::traits::Verifier;
    use openssl::{
        bn::{BigNum, BigNumContext},
        ec::{EcGroup, EcKey, PointConversionForm},
        ecdsa::EcdsaSig,
        nid::Nid,
        pkey::Private,
    };

    fn precompile_id() -> Address {
        "Secp256r1SigVerify1111111111111111111111111"
            .parse()
            .unwrap()
    }

    pub(super) fn instructions_id() -> Address {
        "Sysvar1nstructions1111111111111111111111111"
            .parse()
            .unwrap()
    }

    pub(super) struct P256 {
        key: EcKey<Private>,
        pub(super) public: Vec<u8>,
    }

    impl P256 {
        pub(super) fn generate() -> Self {
            let group = EcGroup::from_curve_name(Nid::X9_62_PRIME256V1).unwrap();
            let key = EcKey::generate(&group).unwrap();
            let public = key
                .public_key()
                .to_bytes(
                    &group,
                    PointConversionForm::COMPRESSED,
                    &mut BigNumContext::new().unwrap(),
                )
                .unwrap();
            assert_eq!(public.len(), 33);
            Self { key, public }
        }

        fn order(&self) -> BigNum {
            let mut order = BigNum::new().unwrap();
            self.key
                .group()
                .order(&mut order, &mut BigNumContext::new().unwrap())
                .unwrap();
            order
        }

        fn sign(&self, authenticator: &[u8], client: &[u8]) -> Vec<u8> {
            let mut message = authenticator.to_vec();
            message.extend_from_slice(hash(client).as_ref());
            // The native precompile hashes this 69-byte WebAuthn message once.
            let signature = EcdsaSig::sign(hash(&message).as_ref(), &self.key).unwrap();
            let order = self.order();
            let mut half = BigNum::new().unwrap();
            half.rshift1(&order).unwrap();
            let mut s = signature.s().to_owned().unwrap();
            if s > half {
                s.checked_sub(&order, signature.s()).unwrap();
            }
            let mut compact = signature.r().to_vec_padded(32).unwrap();
            compact.extend_from_slice(&s.to_vec_padded(32).unwrap());
            assert_eq!(compact.len(), 64);
            compact
        }
    }

    #[derive(Clone)]
    pub(super) struct Proof {
        nonce: u64,
        expiry: i64,
        action: Vec<u8>,
        authenticator: Vec<u8>,
        client: Vec<u8>,
        signature: Vec<u8>,
    }

    impl Proof {
        fn new(h: &Harness, key: &P256, kind: u8, action: &[u8]) -> Self {
            let nonce = h.authorization_nonce(kind);
            let digest = challenge(&h.program, &h.wallet, nonce, EXPIRY, kind, action);
            Self::with_digest(key, action, nonce, EXPIRY, &digest, 5, ORIGIN)
        }

        pub(super) fn with_digest(
            key: &P256,
            action: &[u8],
            nonce: u64,
            expiry: i64,
            digest: &[u8],
            flags: u8,
            origin: &str,
        ) -> Self {
            let mut authenticator = hash(b"wallet.example").to_bytes().to_vec();
            authenticator.push(flags);
            authenticator.extend_from_slice(&0u32.to_be_bytes());
            let client = format!(
                r#"{{"type":"webauthn.get","challenge":"{}","origin":"{}","crossOrigin":false}}"#,
                b64url(digest),
                origin
            )
            .into_bytes();
            let signature = key.sign(&authenticator, &client);
            Self {
                nonce,
                expiry,
                action: action.to_vec(),
                authenticator,
                client,
                signature,
            }
        }

        fn resign(&mut self, key: &P256) {
            self.signature = key.sign(&self.authenticator, &self.client);
        }

        pub(super) fn payload(&self) -> Vec<u8> {
            let mut bytes = self.nonce.to_le_bytes().to_vec();
            bytes.extend_from_slice(&self.expiry.to_le_bytes());
            append_bytes(&mut bytes, &self.action);
            append_bytes(&mut bytes, &self.authenticator);
            append_bytes(&mut bytes, &self.client);
            bytes.extend_from_slice(&self.signature);
            bytes
        }

        pub(super) fn precompile(&self, key: &P256) -> Instruction {
            // Independent encoder: one offset record containing only self references.
            let mut data = vec![1, 0];
            for offset in [49u16, u16::MAX, 16, u16::MAX, 113, 69, u16::MAX] {
                data.extend_from_slice(&offset.to_le_bytes());
            }
            data.extend_from_slice(&key.public);
            data.extend_from_slice(&self.signature);
            data.extend_from_slice(&self.authenticator);
            data.extend_from_slice(hash(&self.client).as_ref());
            assert_eq!(data.len(), 182);
            Instruction::new_with_bytes(precompile_id(), &data, vec![])
        }
    }

    impl Harness {
        fn es256_initialization(&self, key: &P256) -> Vec<u8> {
            let mut bytes = DOMAIN.to_vec();
            bytes.extend_from_slice(hash(b"wallet.example").as_ref());
            append_bytes(
                &mut bytes,
                b"https://wallet.example\nhttps://account.example",
            );
            bytes.extend_from_slice(&key.public);
            bytes
        }

        pub(super) fn new_es256() -> (Self, P256) {
            let mut h = Self::uninitialized();
            let key = P256::generate();
            let bytes = h.es256_initialization(&key);

            let mut init = h.inline_init(7, &bytes);
            init.data[0] = 0x88;
            h.accept(&[init]);
            let state = &h.account(h.wallet).data;
            assert_eq!(state.len(), WALLET_LEN);
            assert_eq!(&state[..8], b"VGWAL001");
            assert_eq!(&state[11..13], &[1, 1]);
            assert_eq!(&state[KEY_OFFSET..KEY_OFFSET + 33], &key.public);
            assert!(state[KEY_OFFSET + 33..].iter().all(|byte| *byte == 0));
            (h, key)
        }

        fn active_es256() -> (Self, P256) {
            let (mut h, key) = Self::new_es256();
            let action = es256_activation_action(&h, &key);
            let proof = Proof::new(&h, &key, 9, &action);
            let ix = h.inline_es256_root(9, &proof);
            h.accept(&[proof.precompile(&key), ix]);
            (h, key)
        }

        fn inline_es256_root(&self, kind: u8, proof: &Proof) -> Instruction {
            let metas = if kind == 2 {
                vec![
                    AccountMeta::new(self.vault, false),
                    AccountMeta::new(self.recipient, false),
                ]
            } else {
                vec![]
            };
            let mut root = self.inline_root(kind, &proof.payload(), metas);
            root.accounts
                .push(AccountMeta::new_readonly(instructions_id(), false));
            root
        }

        fn native_accepts(&self, instructions: &[Instruction]) {
            let result = self.svm.process_transaction_instructions(
                instructions,
                &self.accounts,
                Some(&self.payer),
            );
            assert!(
                result.raw_result.is_ok(),
                "Native precompile control failed: {:?}",
                result
            );
        }

        fn reject_transaction(&self, instructions: &[Instruction]) {
            let result = self.svm.process_transaction_instructions(
                instructions,
                &self.accounts,
                Some(&self.payer),
            );
            assert!(
                result.raw_result.is_err(),
                "Adversarial transaction succeeded"
            );
            assert_eq!(
                result.resulting_accounts, self.accounts,
                "Rejected transaction changed state, nonce or balances"
            );
        }

        fn reject_after_native(&self, prefix: &[Instruction], root: Instruction) {
            self.native_accepts(prefix);
            let mut transaction = prefix.to_vec();
            transaction.push(root);
            self.reject_transaction(&transaction);
        }
    }

    #[test]
    fn inline_es256_initializes_activates_executes_and_reuses_inline_authorization() {
        let mut h = Harness::uninitialized();
        let key = P256::generate();
        let bytes = h.es256_initialization(&key);
        let init = h.inline_init(8, &bytes);
        let mut unsigned = init.clone();
        unsigned.accounts[0].is_signer = false;
        h.reject(unsigned);
        let mut trailing = init.clone();
        trailing.data.push(0);
        h.reject(trailing);
        let mut extra = init.clone();
        extra
            .accounts
            .push(AccountMeta::new_readonly(h.payer, false));
        h.reject(extra);
        let action = es256_activation_action(&h, &key);
        // The keypair signature covers these exact inline initialization bytes.
        // The proof is independent of transport and is signed before storage.
        let proof = Proof::new(&h, &key, 9, &action);
        let activate = h.inline_es256_root(9, &proof);
        h.accept(&[init, proof.precompile(&key), activate.clone()]);
        assert_eq!(h.account(h.wallet).data[13], 1);
        assert_eq!(h.nonce(), 1);
        h.reject_transaction(&[proof.precompile(&key), activate]);
        let repeat = Proof::new(&h, &key, 9, &action);
        h.reject_after_native(&[repeat.precompile(&key)], h.inline_es256_root(9, &repeat));

        let action = sol_transfer(h.vault, h.recipient, 100_000);
        let proof = Proof::new(&h, &key, 2, &action);
        let execute = h.inline_es256_root(2, &proof);
        let before = h.balance(h.recipient);
        h.accept(&[proof.precompile(&key), execute.clone()]);
        assert_eq!(h.balance(h.recipient), before + 100_000);
        assert_eq!(h.nonce(), 2);
        assert_eq!(h.account(h.wallet).data[8], 0);
        h.reject_transaction(&[proof.precompile(&key), execute]);
        // A fresh root proof executes through the same inline transport.
        let revoke = Proof::new(&h, &key, 2, &sol_transfer(h.vault, h.recipient, 1));
        let execute = h.inline_es256_root(2, &revoke);
        h.accept(&[revoke.precompile(&key), execute]);
        assert_eq!(h.nonce(), 3);
    }

    #[test]
    fn inline_es256_requires_exact_envelope_adjacent_precompile_and_last_sysvar() {
        // The active wallet uses the inline proof envelope.
        let (mut h, key) = Harness::active_es256();
        let proof = Proof::new(&h, &key, 2, &sol_transfer(h.vault, h.recipient, 100_000));
        let precompile = proof.precompile(&key);
        let root = h.inline_es256_root(2, &proof);
        h.reject_transaction(std::slice::from_ref(&root));
        let intervening = transfer(&h.payer, &h.recipient, 0);
        h.reject_after_native(&[precompile.clone(), intervening], root.clone());
        let mut misplaced = root.clone();
        let last = misplaced.accounts.len() - 1;
        misplaced.accounts.swap(last, 2);
        h.reject_after_native(std::slice::from_ref(&precompile), misplaced);
        let mut missing = root.clone();
        missing.accounts.pop();
        h.reject_after_native(std::slice::from_ref(&precompile), missing);
        let mut trailing = root.clone();
        trailing.data.push(0);
        h.reject_after_native(std::slice::from_ref(&precompile), trailing);
        for length in [1, 19, root.data.len() - 1] {
            let mut partial = root.clone();
            partial.data.truncate(length);
            h.reject_after_native(std::slice::from_ref(&precompile), partial);
        }
        let mut readonly = root.clone();
        readonly.accounts[4].is_writable = false;
        h.reject_after_native(std::slice::from_ref(&precompile), readonly);
        let mut forged = proof.clone();
        forged.signature[0] ^= 1;
        // Matching forged bytes in both instructions must fail real cryptography.
        h.reject_transaction(&[forged.precompile(&key), h.inline_es256_root(2, &forged)]);
        // Valid cryptography under a different key must fail program linkage.
        let other = P256::generate();
        let mut wrong_key = proof.clone();
        wrong_key.resign(&other);
        h.reject_after_native(
            &[wrong_key.precompile(&other)],
            h.inline_es256_root(2, &wrong_key),
        );
        // A valid preceding precompile cannot authorize different inline bytes.
        let mut mismatched = root.clone();
        *mismatched.data.last_mut().unwrap() ^= 1;
        h.reject_after_native(std::slice::from_ref(&precompile), mismatched);
        h.accept(&[precompile, root]);
        assert_eq!(h.nonce(), 2);
    }

    #[test]
    fn inline_es256_failed_cpi_preserves_nonce_and_lock() {
        let (mut h, key) = Harness::active_es256();
        let amount = h.balance(h.vault) + 2_000_000;
        let proof = Proof::new(&h, &key, 2, &sol_transfer(h.vault, h.recipient, amount));
        let root = h.inline_es256_root(2, &proof);
        h.reject_after_native(&[proof.precompile(&key)], root.clone());
        assert_eq!(h.nonce(), 1);
        assert_eq!(h.account(h.wallet).data[8], 0);
        h.accept(&[transfer(&h.payer, &h.vault, 3_000_000)]);
        h.accept(&[proof.precompile(&key), root]);
        assert_eq!(h.nonce(), 2);
        assert_eq!(h.account(h.wallet).data[8], 0);

        assert_eq!(h.nonce(), 2);
        assert_eq!(h.account(h.wallet).data[8], 0);
    }

    #[test]
    fn native_es256_enrollment_commits_key_policy_and_requires_wallet_signer() {
        let mut h = Harness::uninitialized();
        let key = P256::generate();
        let bytes = h.es256_initialization(&key);

        let mut init = h.inline_init(7, &bytes);
        init.data[0] = 0x88;
        let mut missing_signer = init.clone();
        missing_signer.accounts[0].is_signer = false;
        h.reject(missing_signer);
        let mut truncated = init.clone();
        truncated.data.pop();
        h.reject(truncated);
        let mut retired = init.clone();
        retired.data[0] = 7;
        h.reject(retired);
        h.accept(std::slice::from_ref(&init));
        h.reject(init);
        assert_eq!(&h.account(h.wallet).data[11..13], &[1, 1]);
        assert_eq!(
            &h.account(h.wallet).data[KEY_OFFSET..KEY_OFFSET + 33],
            &key.public
        );
    }

    #[test]
    fn native_es256_batch_preserves_precompile_binding_and_atomic_rollback() {
        {
            let _inline = true;
            let (mut h, key) = Harness::active_es256();
            let table = [SYSTEM, h.vault, h.recipient];
            let action = batch(
                &table,
                &[
                    (
                        0,
                        vec![(1, 3), (2, 2)],
                        transfer(&h.vault, &h.recipient, 100).data,
                    ),
                    (
                        0,
                        vec![(1, 3), (2, 2)],
                        transfer(&h.vault, &h.recipient, 200).data,
                    ),
                ],
            );
            let proof = Proof::new(&h, &key, 10, &action);
            let mut root = h.batch_root(
                &proof.payload(),
                vec![
                    AccountMeta::new_readonly(SYSTEM, false),
                    AccountMeta::new(h.vault, false),
                    AccountMeta::new(h.recipient, false),
                ],
            );
            root.accounts
                .push(AccountMeta::new_readonly(instructions_id(), false));
            let precompile = proof.precompile(&key);
            h.reject_transaction(std::slice::from_ref(&root));
            h.reject_after_native(
                &[precompile.clone(), transfer(&h.payer, &h.recipient, 0)],
                root.clone(),
            );
            let other = P256::generate();
            let other_proof = Proof::new(&h, &other, 10, &action);
            h.reject_after_native(&[other_proof.precompile(&other)], root.clone());
            let mut reordered = root.clone();
            let last = reordered.accounts.len() - 1;
            reordered.accounts.swap(last, last - 1);
            h.reject_after_native(std::slice::from_ref(&precompile), reordered);
            let before = h.balance(h.recipient);
            let transaction = [precompile, root];
            h.accept(&transaction);
            assert_eq!(h.balance(h.recipient), before + 300);
            assert_eq!(h.nonce(), 2);
            h.reject_transaction(&transaction);
            let failing_action = batch(
                &table,
                &[
                    (
                        0,
                        vec![(1, 3), (2, 2)],
                        transfer(&h.vault, &h.recipient, 100).data,
                    ),
                    (
                        0,
                        vec![(1, 3), (2, 2)],
                        transfer(&h.vault, &h.recipient, h.balance(h.vault) + 1).data,
                    ),
                ],
            );
            let failing = Proof::new(&h, &key, 10, &failing_action);
            let mut root = h.batch_root(
                &failing.payload(),
                vec![
                    AccountMeta::new_readonly(SYSTEM, false),
                    AccountMeta::new(h.vault, false),
                    AccountMeta::new(h.recipient, false),
                ],
            );
            root.accounts
                .push(AccountMeta::new_readonly(instructions_id(), false));
            h.reject_after_native(&[failing.precompile(&key)], root);
            assert_eq!(h.balance(h.recipient), before + 300);
            assert_eq!(h.nonce(), 2);
        }
    }

    #[test]
    fn native_es256_precompile_executes_root_sol_transfer_once() {
        let (mut h, key) = Harness::active_es256();
        let action = sol_transfer(h.vault, h.recipient, 1_000_000);
        let proof = Proof::new(&h, &key, 2, &action);
        let precompile = proof.precompile(&key);
        h.native_accepts(std::slice::from_ref(&precompile));
        let root = h.inline_es256_root(2, &proof);
        let vault = h.balance(h.vault);
        let recipient = h.balance(h.recipient);
        let sponsor = h.balance(h.payer);
        let transaction = [precompile, root];
        h.accept(&transaction);
        assert_eq!(h.balance(h.vault), vault - 1_000_000);
        assert_eq!(h.balance(h.recipient), recipient + 1_000_000);
        assert_eq!(h.balance(h.payer), sponsor);
        assert_eq!(h.nonce(), 2);
        h.reject_transaction(&transaction);
    }

    #[test]
    fn native_es256_valid_other_root_cannot_authorize_stored_root() {
        let (mut h, key) = Harness::active_es256();
        let other = P256::generate();
        assert_ne!(key.public, other.public);
        let action = sol_transfer(h.vault, h.recipient, 500_000);
        let proof = Proof::new(&h, &other, 2, &action);
        let root = h.inline_es256_root(2, &proof);
        h.reject_after_native(&[proof.precompile(&other)], root);
        assert_eq!(h.nonce(), 1);
        let legitimate = Proof::new(&h, &key, 2, &action);
        let root = h.inline_es256_root(2, &legitimate);
        h.accept(&[legitimate.precompile(&key), root]);
    }

    #[test]
    fn native_es256_precompile_must_match_authenticator_client_and_signature() {
        let (mut h, key) = Harness::active_es256();
        let proof = Proof::new(&h, &key, 2, &sol_transfer(h.vault, h.recipient, 1));
        let root = h.inline_es256_root(2, &proof);
        let mut other_authenticator = proof.clone();
        other_authenticator.authenticator[36] = 1; // Valid but different counter.
        other_authenticator.resign(&key);
        h.reject_after_native(&[other_authenticator.precompile(&key)], root.clone());
        let mut other_client = proof.clone();
        other_client.client.push(b' '); // Valid JSON with identical semantic fields.
        other_client.resign(&key);
        h.reject_after_native(&[other_client.precompile(&key)], root.clone());
        let mut other_signature = proof.clone();
        other_signature.resign(&key);
        assert_ne!(other_signature.signature, proof.signature);
        h.reject_after_native(&[other_signature.precompile(&key)], root.clone());
        h.accept(&[proof.precompile(&key), root]);
    }

    #[test]
    fn native_es256_requires_adjacent_precompile_and_canonical_instructions_sysvar() {
        let (mut h, key) = Harness::active_es256();
        let proof = Proof::new(&h, &key, 2, &sol_transfer(h.vault, h.recipient, 1));
        let precompile = proof.precompile(&key);
        let root = h.inline_es256_root(2, &proof);
        h.reject_transaction(std::slice::from_ref(&root));
        let mut missing_sysvar = root.clone();
        missing_sysvar.accounts.pop();
        h.reject_after_native(std::slice::from_ref(&precompile), missing_sysvar);
        // Copy the exact instruction-sysvar bytes into an attacker-owned account.
        // Only the canonical account address may attest native verification.
        let fake = address(29);
        let (_, mut fake_account) = mollusk_svm::instructions_sysvar::keyed_account(
            [precompile.clone(), root.clone()].iter(),
        );
        // A forged account must also claim the correct current instruction
        // index. Otherwise rejection could rely on a missing previous entry.
        let length = fake_account.data.len();
        fake_account.data[length - 2..].copy_from_slice(&1u16.to_le_bytes());
        h.accounts.push((fake, fake_account));
        let mut fake_sysvar = root.clone();
        fake_sysvar.accounts.last_mut().unwrap().pubkey = fake;
        h.reject_after_native(std::slice::from_ref(&precompile), fake_sysvar);
        let intervening = transfer(&h.payer, &h.recipient, 0);
        h.reject_after_native(&[precompile.clone(), intervening.clone()], root.clone());
        h.reject_after_native(&[intervening], root.clone());
        h.accept(&[precompile, root]);
    }

    #[test]
    fn native_es256_rejects_runtime_valid_noncanonical_precompile_layouts() {
        let (mut h, key) = Harness::active_es256();
        let proof = Proof::new(&h, &key, 2, &sol_transfer(h.vault, h.recipient, 1));
        let precompile = proof.precompile(&key);
        let root = h.inline_es256_root(2, &proof);
        let mut trailing = precompile.clone();
        trailing.data.push(0);
        h.reject_after_native(&[trailing], root.clone());
        let mut padding = precompile.clone();
        padding.data[1] = 1;
        h.reject_after_native(&[padding], root.clone());
        // Keep the total size unchanged while moving the signature before the key.
        let mut relocated = vec![1, 0];
        for offset in [16u16, u16::MAX, 80, u16::MAX, 113, 69, u16::MAX] {
            relocated.extend_from_slice(&offset.to_le_bytes());
        }
        relocated.extend_from_slice(&precompile.data[49..113]);
        relocated.extend_from_slice(&precompile.data[16..49]);
        relocated.extend_from_slice(&precompile.data[113..]);
        h.reject_after_native(
            &[Instruction::new_with_bytes(
                precompile_id(),
                &relocated,
                vec![],
            )],
            root.clone(),
        );
        let mut accounts = precompile.clone();
        accounts
            .accounts
            .push(AccountMeta::new_readonly(h.recipient, false));
        h.reject_after_native(&[accounts], root.clone());
        // All cross-instruction references resolve to a genuinely verified proof.
        let mut cross_reference = precompile.clone();
        for offset in [4, 8, 14] {
            cross_reference.data[offset..offset + 2].copy_from_slice(&0u16.to_le_bytes());
        }
        h.reject_after_native(&[precompile.clone(), cross_reference], root.clone());
        // Two valid signatures sharing one key/message are accepted by the runtime.
        let mut two = vec![2, 0];
        for _ in 0..2 {
            for offset in [63u16, u16::MAX, 30, u16::MAX, 127, 69, u16::MAX] {
                two.extend_from_slice(&offset.to_le_bytes());
            }
        }
        two.extend_from_slice(&precompile.data[16..]);
        h.reject_after_native(
            &[Instruction::new_with_bytes(precompile_id(), &two, vec![])],
            root.clone(),
        );
        h.accept(&[precompile, root]);
    }

    #[test]
    fn native_es256_runtime_rejects_corrupt_and_high_s_signatures() {
        let (mut h, key) = Harness::active_es256();
        let proof = Proof::new(&h, &key, 2, &sol_transfer(h.vault, h.recipient, 1));
        let root = h.inline_es256_root(2, &proof);
        let precompile = proof.precompile(&key);
        h.native_accepts(std::slice::from_ref(&precompile));
        let mut corrupt = precompile.clone();
        corrupt.data[49] ^= 1;
        h.reject_transaction(std::slice::from_ref(&corrupt));
        h.reject_transaction(&[corrupt, root]);
        let mut high_s = proof.clone();
        let low = BigNum::from_slice(&proof.signature[32..]).unwrap();
        let mut high = BigNum::new().unwrap();
        high.checked_sub(&key.order(), &low).unwrap();
        high_s.signature[32..].copy_from_slice(&high.to_vec_padded(32).unwrap());
        let mut message = high_s.authenticator.clone();
        message.extend_from_slice(hash(&high_s.client).as_ref());
        let openssl_high_s = EcdsaSig::from_private_components(
            BigNum::from_slice(&high_s.signature[..32]).unwrap(),
            high,
        )
        .unwrap();
        assert!(openssl_high_s
            .verify(hash(&message).as_ref(), &key.key)
            .unwrap());
        h.reject_transaction(&[high_s.precompile(&key)]);
        let root = h.inline_es256_root(2, &high_s);
        // Payload and native instruction both contain the same mathematically valid
        // high-S signature. Native verification must reject its malleable encoding.
        h.reject_transaction(&[high_s.precompile(&key), root]);
        let root = h.inline_es256_root(2, &proof);
        h.accept(&[precompile, root]);
    }

    #[test]
    fn native_es256_signed_policy_and_challenge_mutations_reject_atomically() {
        let (mut h, key) = Harness::active_es256();
        let action = sol_transfer(h.vault, h.recipient, 100_000);
        let baseline = Proof::new(&h, &key, 2, &action);
        let mut invalid = Vec::new();
        for flags in [1, 0x07, 0x15, 0x25, 0x45, 0x85] {
            let mut proof = baseline.clone();
            proof.authenticator[32] = flags;
            proof.resign(&key);
            invalid.push(proof);
        }
        let mut wrong_rp = baseline.clone();
        wrong_rp.authenticator[0] ^= 1;
        wrong_rp.resign(&key);
        invalid.push(wrong_rp);
        let digest = challenge(&h.program, &h.wallet, 1, EXPIRY, 2, &action);
        invalid.push(Proof::with_digest(
            &key,
            &action,
            1,
            EXPIRY,
            &digest,
            5,
            "https://sibling.wallet.example",
        ));
        for (program, wallet, domain, kind) in [
            (address(8), h.wallet, DOMAIN, 2),
            (h.program, address(8), DOMAIN, 2),
            (h.program, h.wallet, [48; 32], 2),
            (h.program, h.wallet, DOMAIN, 3),
        ] {
            let digest = hashv(&[
                b"vegakey-passkey-wallet-v1",
                program.as_ref(),
                wallet.as_ref(),
                &domain,
                &1u64.to_le_bytes(),
                &EXPIRY.to_le_bytes(),
                &[kind],
                &(action.len() as u16).to_le_bytes(),
                &action,
            ])
            .to_bytes();
            invalid.push(Proof::with_digest(
                &key, &action, 1, EXPIRY, &digest, 5, ORIGIN,
            ));
        }
        for mutation in 0..4 {
            let mut proof = baseline.clone();
            match mutation {
                0 => *proof.action.last_mut().unwrap() ^= 1,
                1 => proof.nonce += 1,
                2 => proof.expiry += 1,
                3 => proof.expiry = NOW - 1,
                _ => unreachable!(),
            }
            invalid.push(proof);
        }
        // Independently valid signatures isolate stored policy/challenge binding.
        for proof in invalid {
            let root = h.inline_es256_root(2, &proof);
            h.reject_after_native(&[proof.precompile(&key)], root);
            assert_eq!(h.nonce(), 1);
        }
        let root = h.inline_es256_root(2, &baseline);
        h.accept(&[baseline.precompile(&key), root]);
    }

    #[test]
    fn native_es256_failed_cpi_preserves_nonce_and_lock() {
        let (mut h, key) = Harness::active_es256();
        let amount = h.balance(h.vault) + 2_000_000;
        let action = sol_transfer(h.vault, h.recipient, amount);
        let proof = Proof::new(&h, &key, 2, &action);
        let root = h.inline_es256_root(2, &proof);
        let transaction = [proof.precompile(&key), root];
        h.native_accepts(&transaction[..1]);
        h.reject_transaction(&transaction);
        assert_eq!(h.nonce(), 1);
        assert_eq!(h.account(h.wallet).data[8], 0);
        h.accept(&[transfer(&h.payer, &h.vault, 3_000_000)]);
        h.accept(&transaction);
        assert_eq!(h.nonce(), 2);
        assert_eq!(h.account(h.wallet).data[8], 0);
    }

    #[test]
    fn native_and_mldsa_authorization_wire_profiles_cannot_be_substituted() {
        let (h, key) = Harness::active_es256();
        let mldsa = h.authorization(2, &sol_transfer(h.vault, h.recipient, 1), 1, EXPIRY);
        let payload = mldsa.to_vec();
        let mut root = h.inline_root(
            2,
            &payload,
            vec![
                AccountMeta::new(h.vault, false),
                AccountMeta::new(h.recipient, false),
            ],
        );
        root.accounts
            .push(AccountMeta::new_readonly(instructions_id(), false));
        let native = Proof::new(&h, &key, 2, &sol_transfer(h.vault, h.recipient, 1));
        h.reject_after_native(&[native.precompile(&key)], root);
        let mut trailing = native.payload();
        trailing.push(0);
        let payload = trailing.to_vec();
        let mut root = h.inline_root(
            2,
            &payload,
            vec![
                AccountMeta::new(h.vault, false),
                AccountMeta::new(h.recipient, false),
            ],
        );
        root.accounts
            .push(AccountMeta::new_readonly(instructions_id(), false));
        h.reject_after_native(&[native.precompile(&key)], root);
        let mut mldsa = Harness::new();
        assert_eq!(mldsa.account(mldsa.wallet).data[12], 0);
        let proof = Proof::new(
            &mldsa,
            &key,
            2,
            &sol_transfer(mldsa.vault, mldsa.recipient, 1),
        );
        let payload = proof.payload().to_vec();
        mldsa.reject_after_native(
            &[proof.precompile(&key)],
            mldsa.inline_root(
                2,
                &payload,
                vec![
                    AccountMeta::new(mldsa.vault, false),
                    AccountMeta::new(mldsa.recipient, false),
                ],
            ),
        );
        let payload = mldsa
            .authorization(2, &sol_transfer(mldsa.vault, mldsa.recipient, 1), 1, EXPIRY)
            .to_vec();
        mldsa.accept(&[mldsa.inline_root(
            2,
            &payload,
            vec![
                AccountMeta::new(mldsa.vault, false),
                AccountMeta::new(mldsa.recipient, false),
            ],
        )]);
    }

    /// Encode the activation contract independently of the program/SDK helpers.
    /// `policy` is domain || RP hash || u16 origin length || exact origin bytes.
    fn activation_action(
        policy: &[u8],
        origin_mode: u8,
        algorithm: u8,
        identity: &[u8],
        genesis: &[u8; 32],
    ) -> Vec<u8> {
        let commitment = hashv(&[
            b"vegakey-passkey-wallet-activation-v1",
            &policy[..64],
            &[origin_mode],
            &policy[64..],
            &[algorithm],
            identity,
        ]);
        let mut action = genesis.to_vec();
        action.extend_from_slice(commitment.as_ref());
        action.extend_from_slice(&[92; 32]); // Nonzero fixture ceremony context.
        assert_eq!(action.len(), 96);
        action
    }

    fn es256_activation_action(h: &Harness, key: &P256) -> Vec<u8> {
        let initialization = h.es256_initialization(key);
        activation_action(
            &initialization[..initialization.len() - 33],
            1,
            1,
            &key.public,
            &[91; 32],
        )
    }

    #[test]
    fn inline_mldsa_activation_commits_full_policy_and_root_possession() {
        let mut h = Harness::uninitialized();
        let initialization = h.initialization();
        h.accept(&[h.inline_init(7, &initialization)]);
        let mut hasher =
            openssl::hash::Hasher::new(openssl::hash::MessageDigest::shake_256()).unwrap();
        hasher.update(&h.public).unwrap();
        let mut identity = [0u8; 64];
        hasher.finish_xof(&mut identity).unwrap();
        let policy = &initialization[..initialization.len() - 1312];
        let action = activation_action(policy, 1, 0, &identity, &[91; 32]);
        let mut wrong_policy = action.clone();
        wrong_policy[32] ^= 1;
        let proof = h.authorization(9, &wrong_policy, 0, EXPIRY);
        h.reject(h.inline_root(9, &proof, vec![]));
        let proof = h.authorization(9, &action, 0, EXPIRY);
        let mut forged = proof.clone();
        *forged.last_mut().unwrap() ^= 1;
        h.reject(h.inline_root(9, &forged, vec![]));
        let activate = h.inline_root(9, &proof, vec![]);
        h.accept(std::slice::from_ref(&activate));
        assert_eq!(h.account(h.wallet).data[13], 1);
        assert_eq!(h.nonce(), 1);
        h.reject(activate);
        let proof = h.authorization(9, &action, 1, EXPIRY);
        h.reject(h.inline_root(9, &proof, vec![]));
    }

    #[test]
    fn native_es256_activation_proof_can_precede_init_and_records_root_possession_once() {
        let mut h = Harness::uninitialized();
        let key = P256::generate();
        let initialization = h.es256_initialization(&key);

        let mut init = h.inline_init(7, &initialization);
        init.data[0] = 0x88;
        let action = es256_activation_action(&h, &key);
        // Sign before initializing storage. The exact assertion is later used
        // for the first program-verified activation of this wallet and policy.
        let proof = Proof::new(&h, &key, 9, &action);
        let root = h.inline_es256_root(9, &proof);
        let transaction = [proof.precompile(&key), root];
        h.native_accepts(&transaction[..1]);
        h.reject_transaction(&transaction);
        h.accept(&[init]);
        assert_eq!(h.account(h.wallet).data[13], 0);
        assert_eq!(h.nonce(), 0);
        h.reject_transaction(&transaction[1..]);
        let mut corrupted = proof.clone();
        corrupted.signature[0] ^= 1;
        let corrupt_precompile = corrupted.precompile(&key);
        let corrupt_root = h.inline_es256_root(9, &corrupted);
        // Both instructions carry the same corrupt signature, so rejection
        // requires native cryptography rather than an envelope mismatch.
        h.reject_transaction(std::slice::from_ref(&corrupt_precompile));
        h.reject_transaction(&[corrupt_precompile, corrupt_root]);
        assert_eq!(h.account(h.wallet).data[13], 0);
        assert_eq!(h.nonce(), 0);
        let mut expected = h.account(h.wallet).data.clone();
        expected[13] = 1;
        expected[16..24].copy_from_slice(&1u64.to_le_bytes());
        expected[368..376].copy_from_slice(&1u64.to_le_bytes());
        let vault = h.balance(h.vault);
        let recipient = h.balance(h.recipient);
        h.accept(&transaction);
        assert_eq!(h.account(h.wallet).data, expected);
        assert_eq!(h.balance(h.vault), vault);
        assert_eq!(h.balance(h.recipient), recipient);
        h.reject_transaction(&transaction);
        // A fresh valid assertion at the current nonce also cannot reactivate.
        let repeat = Proof::new(&h, &key, 9, &action);
        let root = h.inline_es256_root(9, &repeat);
        h.reject_after_native(&[repeat.precompile(&key)], root);
        let transfer = sol_transfer(h.vault, h.recipient, 100_000);
        let proof = Proof::new(&h, &key, 2, &transfer);
        let root = h.inline_es256_root(2, &proof);
        h.accept(&[proof.precompile(&key), root]);
        assert_eq!(h.nonce(), 2);
        assert_eq!(h.account(h.wallet).data[13], 1);
    }

    #[test]
    fn native_es256_activation_rejects_valid_signatures_for_other_immutable_policies() {
        let (mut h, key) = Harness::new_es256();
        let initialization = h.es256_initialization(&key);
        let policy = &initialization[..initialization.len() - 33];
        let action = es256_activation_action(&h, &key);
        let mut invalid_actions = Vec::new();
        // Each changed policy has a fresh, correct root signature and challenge.
        for position in [0, 32, 66, policy.len() - 1] {
            let mut other_policy = policy.to_vec();
            other_policy[position] ^= 1; // Domain, RP hash or exact origin bytes.
            invalid_actions.push(activation_action(
                &other_policy,
                1,
                1,
                &key.public,
                &[91; 32],
            ));
        }
        invalid_actions.push(activation_action(policy, 0, 1, &key.public, &[91; 32]));
        invalid_actions.push(activation_action(policy, 1, 0, &key.public, &[91; 32]));
        let other = P256::generate();
        invalid_actions.push(activation_action(policy, 1, 1, &other.public, &[91; 32]));
        invalid_actions.push(activation_action(policy, 1, 1, &key.public, &[0; 32]));
        invalid_actions.push(action[..64].to_vec()); // Obsolete context-free action.
        invalid_actions.push(action[..95].to_vec());
        let mut zero_context = action.clone();
        zero_context[64..].fill(0);
        invalid_actions.push(zero_context);
        let mut trailing = action.clone();
        trailing.push(0);
        invalid_actions.push(trailing);
        for invalid in invalid_actions {
            let proof = Proof::new(&h, &key, 9, &invalid);
            let root = h.inline_es256_root(9, &proof);
            h.reject_after_native(&[proof.precompile(&key)], root);
            assert_eq!(h.account(h.wallet).data[13], 0);
            assert_eq!(h.nonce(), 0);
        }
        // A genesis mutation after signing must fail even though policy bytes
        // match. The actual cluster genesis is pinned outside the program.
        let proof = Proof::new(&h, &key, 9, &action);
        let mut changed_genesis = proof.clone();
        changed_genesis.action[0] ^= 1;
        let root = h.inline_es256_root(9, &changed_genesis);
        h.reject_after_native(&[proof.precompile(&key)], root);
        // Same wallet, nonce and expiry second, but a distinct ceremony context.
        // The earlier assertion must not authorize this new ceremony's action.
        let mut changed_context = proof.clone();
        changed_context.action[64..].fill(93);
        let root = h.inline_es256_root(9, &changed_context);
        h.reject_after_native(&[proof.precompile(&key)], root);
        let other_proof = Proof::new(&h, &other, 9, &action);
        let root = h.inline_es256_root(9, &other_proof);
        h.reject_after_native(&[other_proof.precompile(&other)], root);
        let fresh_ceremony = Proof::new(&h, &key, 9, &changed_context.action);
        assert_eq!(fresh_ceremony.nonce, proof.nonce);
        assert_eq!(fresh_ceremony.expiry, proof.expiry);
        assert_ne!(fresh_ceremony.client, proof.client);
        let root = h.inline_es256_root(9, &fresh_ceremony);
        h.accept(&[fresh_ceremony.precompile(&key), root]);
    }

    #[test]
    fn native_es256_activation_renews_expired_proof_at_current_nonce() {
        let (mut h, key) = Harness::new_es256();
        let action = es256_activation_action(&h, &key);
        let expiry = NOW - 1;
        let digest = challenge(&h.program, &h.wallet, h.nonce(), expiry, 9, &action);
        let expired = Proof::with_digest(&key, &action, h.nonce(), expiry, &digest, 5, ORIGIN);
        let root = h.inline_es256_root(9, &expired);
        h.reject_after_native(&[expired.precompile(&key)], root);
        assert_eq!(h.account(h.wallet).data[13], 0);
        assert_eq!(h.nonce(), 0);
        let fresh = Proof::new(&h, &key, 9, &action);
        let root = h.inline_es256_root(9, &fresh);
        h.accept(&[fresh.precompile(&key), root]);
        assert_eq!(h.account(h.wallet).data[13], 1);
        assert_eq!(h.nonce(), 1);
    }

    #[test]
    fn mldsa_activation_uses_independent_shake_root_identity_and_existing_wire() {
        let mut h = Harness::initialized();
        let mut hasher =
            openssl::hash::Hasher::new(openssl::hash::MessageDigest::shake_256()).unwrap();
        hasher.update(&h.public).unwrap();
        let mut identity = [0u8; 64];
        hasher.finish_xof(&mut identity).unwrap();
        assert_eq!(&h.account(h.wallet).data[WALLET_LEN - 64..], &identity);
        let initialization = h.initialization();
        let policy = &initialization[..initialization.len() - 1312];
        let action = activation_action(policy, 1, 0, &identity, &[91; 32]);
        let mut changed_identity = identity;
        changed_identity[0] ^= 1;
        let invalid = activation_action(policy, 1, 0, &changed_identity, &[91; 32]);
        let payload = h.authorization(9, &invalid, h.nonce(), EXPIRY).to_vec();
        h.reject(h.inline_root(9, &payload, vec![]));
        assert_eq!(h.account(h.wallet).data[13], 0);
        let mut zero_context = action.clone();
        zero_context[64..].fill(0);
        let payload = h
            .authorization(9, &zero_context, h.nonce(), EXPIRY)
            .to_vec();
        h.reject(h.inline_root(9, &payload, vec![]));
        let mut changed_context = action.clone();
        changed_context[64] ^= 1;
        let mut assertion = h.authorization(9, &action, h.nonce(), EXPIRY);
        // The envelope's action begins after nonce, expiry and the u16 length.
        assertion[18 + 64] = changed_context[64];
        let payload = assertion.to_vec();
        h.reject(h.inline_root(9, &payload, vec![]));
        let valid = h.authorization(9, &action, h.nonce(), EXPIRY);
        let mut corrupt = valid.clone();
        *corrupt.last_mut().unwrap() ^= 1;
        let payload = corrupt.to_vec();
        h.reject(h.inline_root(9, &payload, vec![]));
        assert_eq!(h.account(h.wallet).data[13], 0);
        assert_eq!(h.nonce(), 0);
        let payload = valid.to_vec();
        let root = h.inline_root(9, &payload, vec![]);
        h.accept(std::slice::from_ref(&root));
        assert_eq!(h.account(h.wallet).data[13], 1);
        assert_eq!(h.nonce(), 1);
        h.reject(root);
        let payload = h.authorization(9, &action, h.nonce(), EXPIRY).to_vec();
        h.reject(h.inline_root(9, &payload, vec![]));
    }

    fn chrome_client_data(client: &[u8]) -> Vec<u8> {
        assert_eq!(client.last(), Some(&b'}'));
        let mut bytes = client[..client.len() - 1].to_vec();
        bytes.extend_from_slice(
            br#","other_keys_can_be_added_here":"do not compare clientDataJSON against a template. See https://goo.gl/yabPex"}"#,
        );
        bytes
    }

    fn unsafe_client_data(client: &[u8]) -> Vec<Vec<u8>> {
        let text = std::str::from_utf8(client).unwrap();
        let without_end = &text[..text.len() - 1];
        vec![
            text.replace("\"crossOrigin\":false", "\"crossOrigin\":true")
                .into_bytes(),
            format!(r#"{without_end},"topOrigin":"https://wallet.example"}}"#).into_bytes(),
            format!(r#"{without_end},"topOrigin":null}}"#).into_bytes(),
            format!(r#"{without_end},"type":"webauthn.get"}}"#).into_bytes(),
            format!(r#"{without_end},"crossOrigin":false}}"#).into_bytes(),
            text.replace(ORIGIN, "https://attacker.example")
                .into_bytes(),
            format!(r#"{without_end},"anotherExtension":tru}}"#).into_bytes(),
            without_end.as_bytes().to_vec(),
        ]
    }

    #[test]
    fn native_es256_activation_accepts_signed_chrome_extension_but_preserves_known_field_policy() {
        let (mut h, key) = Harness::new_es256();
        let action = es256_activation_action(&h, &key);
        let mut proof = Proof::new(&h, &key, 9, &action);
        proof.client = chrome_client_data(&proof.client);
        proof.resign(&key);
        h.native_accepts(&[proof.precompile(&key)]);
        for client in unsafe_client_data(&proof.client) {
            let mut invalid = proof.clone();
            invalid.client = client;
            invalid.resign(&key);
            let root = h.inline_es256_root(9, &invalid);
            h.reject_after_native(&[invalid.precompile(&key)], root);
            assert_eq!(h.account(h.wallet).data[13], 0);
            assert_eq!(h.nonce(), 0);
        }
        let root = h.inline_es256_root(9, &proof);
        h.accept(&[proof.precompile(&key), root]);
        assert_eq!(h.account(h.wallet).data[13], 1);
        assert_eq!(h.nonce(), 1);
    }

    #[test]
    fn mldsa_activation_accepts_signed_chrome_extension_but_preserves_known_field_policy() {
        let mut h = Harness::initialized();
        let mut hasher =
            openssl::hash::Hasher::new(openssl::hash::MessageDigest::shake_256()).unwrap();
        hasher.update(&h.public).unwrap();
        let mut identity = [0u8; 64];
        hasher.finish_xof(&mut identity).unwrap();
        let initialization = h.initialization();
        let action = activation_action(
            &initialization[..initialization.len() - 1312],
            1,
            0,
            &identity,
            &[91; 32],
        );
        let digest = challenge(&h.program, &h.wallet, 0, EXPIRY, 9, &action);
        let client = format!(
            r#"{{"type":"webauthn.get","challenge":"{}","origin":"{}","crossOrigin":false}}"#,
            b64url(&digest),
            ORIGIN,
        );
        let client = chrome_client_data(client.as_bytes());
        let mut authenticator = hash(b"wallet.example").to_bytes().to_vec();
        authenticator.extend_from_slice(&[5, 0, 0, 0, 0]);
        let public = ml_dsa_44::PublicKey::try_from_bytes(h.public).unwrap();
        for invalid in unsafe_client_data(&client) {
            let bytes = h.pack_assertion(&action, 0, EXPIRY, &authenticator, &invalid);
            let signature: [u8; 2420] = bytes[bytes.len() - 2420..].try_into().unwrap();
            let mut message = authenticator.clone();
            message.extend_from_slice(hash(&invalid).as_ref());
            assert!(public.verify(&message, &signature, b""));

            h.reject(h.inline_root(9, &bytes, vec![]));
            assert_eq!(h.account(h.wallet).data[13], 0);
            assert_eq!(h.nonce(), 0);
        }
        let bytes = h.pack_assertion(&action, 0, EXPIRY, &authenticator, &client);

        h.accept(&[h.inline_root(9, &bytes, vec![])]);
        assert_eq!(h.account(h.wallet).data[13], 1);
        assert_eq!(h.nonce(), 1);
    }
}

/// Log capture needs no extra dependency: Mollusk exposes its collector and the
/// expected v1 record can be independently base64-encoded with the fixture helper.
fn capture_events(h: &mut Harness) {
    h.svm.logger = Some(Default::default());
}

fn assert_events(h: &Harness, expected: &[vegakey_passkey_wallet::events::Event<'_>]) {
    let logger = h.svm.logger.as_ref().unwrap().borrow();
    let records: Vec<_> = logger
        .get_recorded_content()
        .iter()
        .filter(|line| line.starts_with("Program data: "))
        .cloned()
        .collect();
    let expected: Vec<_> = expected
        .iter()
        .map(|event| {
            let bytes = event.encode();
            let mut encoded = b64url(bytes.as_ref()).replace('-', "+").replace('_', "/");
            while !encoded.len().is_multiple_of(4) {
                encoded.push('=');
            }
            format!("Program data: {encoded}")
        })
        .collect();
    assert_eq!(
        records, expected,
        "unexpected success record or leaked extra data"
    );
}

#[test]
fn lifecycle_events_follow_successful_state_changes_and_cpi_failures_emit_nothing() {
    use vegakey_passkey_wallet::{auth::activation_policy, events::Event};
    let mut h = Harness::uninitialized();
    let wallet = h.wallet.to_bytes();
    let vault = h.vault.to_bytes();
    let bytes = h.initialization();
    capture_events(&mut h);
    let init = h.inline_init(7, &bytes);
    h.accept(std::slice::from_ref(&init));
    let policy = activation_policy(&h.account(h.wallet).data);
    assert_events(
        &h,
        &[Event::WalletInitialized {
            wallet: &wallet,
            vault: &vault,
            algorithm: 0,
            origin_mode: 1,
            policy: &policy,
        }],
    );
    capture_events(&mut h);
    h.reject(init);
    assert_events(&h, &[]);

    let genesis = [71; 32];
    let action = [genesis.as_slice(), policy.as_slice(), &[91; 32]].concat();
    let proof = h.authorization(9, &action, 0, EXPIRY);
    let activate = h.inline_root(9, &proof, vec![]);
    let mut forged = proof.clone();
    *forged.last_mut().unwrap() ^= 1;
    capture_events(&mut h);
    h.reject(h.inline_root(9, &forged, vec![]));
    assert_events(&h, &[]);
    assert_eq!(h.nonce(), 0);
    capture_events(&mut h);
    h.accept(std::slice::from_ref(&activate));
    assert_eq!(h.nonce(), 1);
    assert_eq!(h.account(h.wallet).data[13], 1);
    assert_events(
        &h,
        &[Event::WalletActivated {
            wallet: &wallet,
            nonce: 0,
            genesis: &genesis,
            policy: &policy,
        }],
    );
    capture_events(&mut h);
    h.reject(activate);
    assert_events(&h, &[]);

    // A valid proof whose inner System transfer fails must leave both lock and
    // nonce unchanged and produce no root_executed record.
    let too_much = h.balance(h.vault) + 1;
    let failed = h.transfer_ix(too_much, h.nonce(), EXPIRY);
    capture_events(&mut h);
    h.reject(failed);
    assert_events(&h, &[]);
    assert_eq!(h.nonce(), 1);
    assert_eq!(h.account(h.wallet).data[8], 0);
    let execution = h.transfer_ix(1, h.nonce(), EXPIRY);
    capture_events(&mut h);
    h.accept(std::slice::from_ref(&execution));
    let action = sol_transfer(h.vault, h.recipient, 1);
    assert_events(
        &h,
        &[Event::RootExecuted {
            wallet: &wallet,
            nonce: 1,
            target: &SYSTEM.to_bytes(),
            action_hash: &hash(&action).to_bytes(),
            account_count: 2,
            data_len: 12,
        }],
    );
    capture_events(&mut h);
    h.reject(execution);
    assert_events(&h, &[]);
}

#[test]
fn batch_mldsa_executes_shared_accounts_once_and_rejects_bound_mutations() {
    for inline in [true] {
        let mut h = Harness::new();
        let table = [SYSTEM, h.vault, h.recipient];
        let action = batch(
            &table,
            &[
                (
                    0,
                    vec![(1, 3), (2, 2)],
                    transfer(&h.vault, &h.recipient, 100).data,
                ),
                (
                    0,
                    vec![(1, 3), (2, 2)],
                    transfer(&h.vault, &h.recipient, 200).data,
                ),
            ],
        );
        let proof = h.authorization(10, &action, 1, EXPIRY);
        let metas = vec![
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new(h.vault, false),
            AccountMeta::new(h.recipient, false),
        ];
        let ix = h.batch_root(&proof, metas);
        for replacement in [h.wallet, h.program, h.payer, h.vault] {
            let mut bad = ix.clone();
            bad.accounts.last_mut().unwrap().pubkey = replacement;
            h.reject(bad);
        }
        let mut wrong_order = ix.clone();
        let n = wrong_order.accounts.len();
        wrong_order.accounts.swap(n - 1, n - 2);
        h.reject(wrong_order);
        let mut readonly = ix.clone();
        readonly.accounts.last_mut().unwrap().is_writable = false;
        h.reject(readonly);
        if inline {
            let mut forged = ix.clone();
            *forged.data.last_mut().unwrap() ^= 1;
            h.reject(forged);
            let mut changed = ix.clone();
            changed.data[19 + action.len() - 1] ^= 1;
            h.reject(changed);
        }
        let before = h.balance(h.recipient);
        capture_events(&mut h);
        let cu = h.accept(std::slice::from_ref(&ix));
        eprintln!("batch shared accounts inline={inline}: {cu} CU");
        assert_eq!(h.balance(h.recipient), before + 300);
        assert_eq!(h.nonce(), 2);
        assert_eq!(h.account(h.wallet).data[8], 0);
        assert_events(
            &h,
            &[vegakey_passkey_wallet::events::Event::BatchExecuted {
                wallet: &h.wallet.to_bytes(),
                nonce: 1,
                action_hash: &hash(&action).to_bytes(),
                instruction_count: 2,
                account_count: 3,
            }],
        );
        h.reject(ix);
    }
}

#[test]
fn batch_failed_second_cpi_and_final_vault_check_roll_back_every_write() {
    let mut h = Harness::new();
    let table = [SYSTEM, h.vault, h.recipient];
    let action = batch(
        &table,
        &[
            (
                0,
                vec![(1, 3), (2, 2)],
                transfer(&h.vault, &h.recipient, 100).data,
            ),
            (
                0,
                vec![(1, 3), (2, 2)],
                transfer(&h.vault, &h.recipient, h.balance(h.vault) + 1).data,
            ),
        ],
    );
    let proof = h.authorization(10, &action, 1, EXPIRY);
    let metas = vec![
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new(h.vault, false),
        AccountMeta::new(h.recipient, false),
    ];
    let ix = h.batch_root(&proof, metas.clone());
    capture_events(&mut h);
    h.reject(ix.clone());
    assert_events(&h, &[]);
    assert_eq!(h.nonce(), 1);
    assert_eq!(h.account(h.wallet).data[8], 0);
    h.accept(&[transfer(&h.payer, &h.vault, 1000)]);
    h.accept(&[ix]);
    assert_eq!(h.nonce(), 2);
    for instruction in [
        solana_system_interface::instruction::assign(&h.vault, &h.payer),
        solana_system_interface::instruction::allocate(&h.vault, 8),
    ] {
        let action = batch(&table, &[(0, vec![(1, 3), (2, 0)], instruction.data)]);
        let proof = h.authorization(10, &action, h.nonce(), EXPIRY);
        capture_events(&mut h);
        h.reject(h.batch_root(&proof, metas.clone()));
        assert_events(&h, &[]);
        assert_eq!(h.account(h.vault).owner, SYSTEM);
        assert!(h.account(h.vault).data.is_empty());
    }
}

#[test]
fn batch_external_signers_are_explicit_and_support_new_temporary_accounts() {
    let mut h = Harness::new();
    let temp = address(20);
    h.accounts.push((temp, Account::default()));
    let table = [SYSTEM, h.vault, temp, h.recipient];
    let calls = vec![
        (
            0,
            vec![(1, 3), (2, 3)],
            create_account(&h.vault, &temp, 1000, 0, &SYSTEM).data,
        ),
        (
            0,
            vec![(2, 3), (3, 2)],
            transfer(&temp, &h.recipient, 500).data,
        ),
    ];
    let action = batch(&table, &calls);
    let proof = h.authorization(10, &action, 1, EXPIRY);
    let metas = vec![
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new(h.vault, false),
        AccountMeta::new(temp, true),
        AccountMeta::new(h.recipient, false),
    ];
    let ix = h.batch_root(&proof, metas.clone());
    let mut unsigned = ix.clone();
    unsigned.accounts[4].is_signer = false;
    h.reject(unsigned);
    let mut no_signed_authority = calls;
    no_signed_authority[0].1[1].1 = 2;
    let action = batch(&table, &no_signed_authority);
    let proof = h.authorization(10, &action, 1, EXPIRY);
    h.reject(h.batch_root(&proof, metas));
    let before = h.balance(h.recipient);
    h.accept(&[ix]);
    assert_eq!(h.balance(temp), 500);
    assert_eq!(h.balance(h.recipient), before + 500);
}

#[test]
fn batch_maximum_table_positions_and_thirty_two_calls_execute_on_sbf() {
    let mut h = Harness::new();
    let mut table = vec![SYSTEM, h.vault, h.recipient];
    for byte in 100..161 {
        let key = address(byte);
        table.push(key);
        h.accounts.push((key, Account::new(1, 0, &SYSTEM)));
    }
    assert_eq!(table.len(), 64);
    let mut wide = vec![(1, 3), (2, 2)];
    for index in 3..64 {
        wide.push((index, 0));
    }
    wide.push((1, 0));
    assert_eq!(wide.len(), 64);
    let mut calls = vec![(0, wide, transfer(&h.vault, &h.recipient, 1).data)];
    for _ in 1..32 {
        calls.push((
            0,
            vec![(1, 3), (2, 2)],
            transfer(&h.vault, &h.recipient, 1).data,
        ));
    }
    let action = batch(&table, &calls);
    let proof = h.authorization(10, &action, 1, EXPIRY);
    let metas = table
        .iter()
        .enumerate()
        .map(|(i, key)| {
            if i == 1 || i == 2 {
                AccountMeta::new(*key, false)
            } else {
                AccountMeta::new_readonly(*key, false)
            }
        })
        .collect();
    let ix = h.batch_root(&proof, metas);
    let before = h.balance(h.recipient);
    let cu = h.accept(&[ix]);
    eprintln!("batch64 table/positions and32calls: {cu} CU");
    assert_eq!(h.balance(h.recipient), before + 32);
    assert_eq!(h.nonce(), 2);
    assert_eq!(h.account(h.wallet).data[8], 0);
}

#[test]
fn batch_cpi_does_not_inherit_outer_signer_or_later_writable_privileges() {
    let mut h = Harness::new();
    let table = [SYSTEM, h.payer, h.recipient];
    for flags in [(2, 2), (3, 0)] {
        let action = batch(
            &table,
            &[
                (
                    0,
                    vec![(1, flags.0), (2, flags.1)],
                    transfer(&h.payer, &h.recipient, 1).data,
                ),
                (
                    0,
                    vec![(1, 3), (2, 2)],
                    transfer(&h.payer, &h.recipient, 1).data,
                ),
            ],
        );
        let proof = h.authorization(10, &action, 1, EXPIRY);
        let ix = h.batch_root(
            &proof,
            vec![
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new(h.payer, true),
                AccountMeta::new(h.recipient, false),
            ],
        );
        h.reject(ix);
    }
}

#[test]
fn batch_signed_excluded_keys_nonexecutable_and_unused_entries_reject() {
    let mut h = Harness::new();
    for case in 0..3 {
        let key = match case {
            0 => h.wallet,
            1 => h.program,
            2 => h.vault,
            _ => unreachable!(),
        };
        let table = [SYSTEM, h.vault, key];
        let action = batch(
            &table,
            &[(0, vec![(1, 3), (2, 2)], transfer(&h.vault, &key, 1).data)],
        );
        let proof = h.authorization(10, &action, 1, EXPIRY);
        let ix = h.batch_root(
            &proof,
            vec![
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new(h.vault, false),
                AccountMeta::new(key, false),
            ],
        );
        h.reject(ix);
    }
    let table = [h.payer, h.vault, h.recipient];
    let action = batch(&table, &[(0, vec![(1, 3), (2, 2)], vec![])]);
    let proof = h.authorization(10, &action, 1, EXPIRY);
    h.reject(h.batch_root(
        &proof,
        vec![
            AccountMeta::new_readonly(h.payer, false),
            AccountMeta::new(h.vault, false),
            AccountMeta::new(h.recipient, false),
        ],
    ));
    let table = [SYSTEM, h.vault, h.recipient, h.delegate];
    let action = batch(
        &table,
        &[(
            0,
            vec![(1, 3), (2, 2)],
            transfer(&h.vault, &h.recipient, 1).data,
        )],
    );
    let proof = h.authorization(10, &action, 1, EXPIRY);
    h.reject(h.batch_root(
        &proof,
        vec![
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new(h.vault, false),
            AccountMeta::new(h.recipient, false),
            AccountMeta::new_readonly(h.delegate, false),
        ],
    ));
}

#[path = "signers/mod.rs"]
mod signer_tests;

#[path = "subaccounts/mod.rs"]
mod subaccount_tests;

#[test]
fn retired_tags_reject_without_reinterpreting_valid_inline_authorization() {
    let mut h = Harness::new();
    let action = sol_transfer(h.vault, h.recipient, 1);
    let proof = h.authorization(2, &action, h.nonce(), EXPIRY);
    let control = h.inline_root(
        2,
        &proof,
        vec![
            AccountMeta::new(h.vault, false),
            AccountMeta::new(h.recipient, false),
        ],
    );
    let before = h.accounts.clone();
    for tag in [
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 40, 41, 42,
        43, 129, 131, 132, 140,
    ] {
        let mut retired = control.clone();
        retired.data[0] = tag;
        let result = h.svm.process_instruction(&retired, &h.accounts);
        assert_eq!(
            result.raw_result,
            Err(solana_instruction::error::InstructionError::InvalidInstructionData),
            "retired tag {tag} was reinterpreted"
        );
        assert_eq!(result.resulting_accounts, before);
    }
    h.accept(&[control]);
    assert_eq!(h.nonce(), 2);
}

#[test]
fn fixed_recipient_wire_rejects_with_previously_valid_envelopes_and_accounts() {
    let mut h = Harness::new();
    let grant = [
        h.delegate.as_ref(),
        h.recipient.as_ref(),
        &10u64.to_le_bytes(),
        &(NOW + 60).to_le_bytes(),
    ]
    .concat();
    for kind in [3, 4] {
        let action = if kind == 3 { grant.as_slice() } else { &[] };
        let proof = h.authorization(kind, action, h.nonce(), EXPIRY);
        let ix = h.inline_root(kind, &proof, vec![]);
        h.reject(ix);
    }
    let data = [&[5][..], &h.nonce().to_le_bytes(), &1u64.to_le_bytes()].concat();
    let ix = Instruction::new_with_bytes(
        h.program,
        &data,
        vec![
            AccountMeta::new(h.wallet, false),
            AccountMeta::new(h.vault, false),
            AccountMeta::new_readonly(h.delegate, true),
            AccountMeta::new(h.recipient, false),
            AccountMeta::new_readonly(SYSTEM, false),
        ],
    );
    h.reject(ix);
    let control = h.transfer_ix(1, h.nonce(), EXPIRY);
    h.accept(&[control]);
}

#[test]
fn root_execution_requires_activation_before_a_valid_proof_can_spend() {
    let mut h = Harness::initialized();
    let before = h.balance(h.recipient);
    let ix = h.transfer_ix(1, h.nonce(), EXPIRY);
    h.reject(ix);
    assert_eq!(h.balance(h.recipient), before);
    assert_eq!(h.nonce(), 0);
    h.activate_root();
    let ix = h.transfer_ix(1, h.nonce(), EXPIRY);
    h.accept(&[ix]);
    assert_eq!(h.balance(h.recipient), before + 1);
}
