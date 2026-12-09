//! Signature authority adapters. Add a SignatureScheme and register it
//! once below; shared state, wire and instruction handlers remain generic.
use crate::{auth, errors::*, es256, state::*, wire::Authorization};
use pinocchio::{account_info::AccountInfo, program_error::ProgramError, ProgramResult};
use solana_falcon512::{Falcon512PreparedPubkey, Falcon512Pubkey, Falcon512Signature};
use solana_ml_dsa::ml_dsa_44::{PreparedVerifyingKey, Signature, VerifyingKey};
use solana_sha256_hasher::{hash, hashv};

pub struct AuthorityMetadata {
    pub algorithm: u8,
    pub init_tags: &'static [u8],
    pub wallet_len: usize,
    pub public_key_len: usize,
    pub signature_len: usize,
    pub requires_origin_list: bool,
}

/// Stateless, allocation-free adapters own each algorithm's storage and proof
/// contract. Common WebAuthn policy always runs before verify is dispatched.
pub trait SignatureScheme: Sync {
    fn metadata(&self) -> &'static AuthorityMetadata;
    fn prepare(&self, raw: &[u8], data: &mut [u8]) -> ProgramResult;
    fn policy_identity<'a>(&self, data: &'a [u8]) -> &'a [u8];
    fn verify<'a>(
        &self,
        data: &[u8],
        authorization: &Authorization<'_>,
        accounts: &'a [AccountInfo],
    ) -> Result<&'a [AccountInfo], ProgramError>;
    /// Persist a successfully verified proof before shared handlers run. Called
    /// only by the added-signer path with all immutable state borrows released.
    fn commit_verified(
        &self,
        _data: &mut [u8],
        _authorization: &Authorization<'_>,
    ) -> ProgramResult {
        Ok(())
    }
    fn validate_storage(&self, data: &[u8]) -> ProgramResult {
        let metadata = self.metadata();
        if data.len() != metadata.wallet_len || (metadata.requires_origin_list && data[11] != 1) {
            return Err(BAD_STATE);
        }
        Ok(())
    }
}

pub struct MlDsa44;
pub struct Es256;
pub struct Falcon512;
pub struct Winternitz;

// The sole algorithm registration point. Adapters are static and use no heap.
const SCHEMES: &[&dyn SignatureScheme] = &[&MlDsa44, &Es256, &Falcon512, &Winternitz];

#[derive(Clone, Copy)]
pub struct Authority(&'static dyn SignatureScheme);

impl Authority {
    pub const ML_DSA_44: Self = Self(&MlDsa44);
    pub const ES256: Self = Self(&Es256);
    pub const FALCON_512: Self = Self(&Falcon512);
    pub const WINTERNITZ: Self = Self(&Winternitz);
    pub fn from_byte(byte: u8) -> Result<Self, ProgramError> {
        SCHEMES
            .iter()
            .find(|scheme| scheme.metadata().algorithm == byte)
            .copied()
            .map(Self)
            .ok_or(BAD_STATE)
    }
    pub fn from_init_tag(tag: u8) -> Result<Self, ProgramError> {
        SCHEMES
            .iter()
            .find(|scheme| scheme.metadata().init_tags.contains(&tag))
            .copied()
            .map(Self)
            .ok_or(BAD_WIRE)
    }
    pub fn algorithm(self) -> u8 {
        self.0.metadata().algorithm
    }
    pub fn wallet_len(self) -> usize {
        self.0.metadata().wallet_len
    }
    pub fn public_key_len(self) -> usize {
        self.0.metadata().public_key_len
    }
    pub fn signature_len(self) -> usize {
        self.0.metadata().signature_len
    }
    pub fn validate_storage(self, data: &[u8]) -> ProgramResult {
        // Check length before the adapter reads any algorithm-specific byte.
        if data.len() != self.wallet_len() {
            return Err(BAD_STATE);
        }
        self.0.validate_storage(data)
    }
    pub fn prepare(self, raw: &[u8], data: &mut [u8]) -> ProgramResult {
        if raw.len() != self.public_key_len() || data.len() != self.wallet_len() {
            return Err(BAD_WIRE);
        }
        self.0.prepare(raw, data)
    }
    /// State is validated (or was just initialized by prepare) before use.
    pub fn policy_identity(self, data: &[u8]) -> &[u8] {
        self.0.policy_identity(data)
    }
    pub fn verify<'a>(
        self,
        data: &[u8],
        authorization: &Authorization<'_>,
        accounts: &'a [AccountInfo],
    ) -> Result<&'a [AccountInfo], ProgramError> {
        self.0.verify(data, authorization, accounts)
    }
    pub fn rotates_on_use(self) -> bool {
        self.algorithm() == 3
    }
    pub fn commit_verified(
        self,
        data: &mut [u8],
        authorization: &Authorization<'_>,
    ) -> ProgramResult {
        self.0.commit_verified(data, authorization)
    }
}

pub const WINTERNITZ_DOMAIN: &[u8] = b"vegakey-winternitz-delegate-v1";

impl SignatureScheme for Winternitz {
    fn metadata(&self) -> &'static AuthorityMetadata {
        &AuthorityMetadata {
            algorithm: 3,
            init_tags: &[],
            wallet_len: WINTERNITZ_SIGNER_LEN,
            public_key_len: solana_winternitz::PUBLIC_KEY_LEN,
            signature_len: solana_winternitz::PUBLIC_KEY_LEN + solana_winternitz::SIGNATURE_LEN,
            requires_origin_list: true,
        }
    }
    fn validate_storage(&self, data: &[u8]) -> ProgramResult {
        if data.len() != WINTERNITZ_SIGNER_LEN
            || data[11] != 1
            || data[KEY_OFFSET..WINTERNITZ_CURRENT_OFFSET]
                .iter()
                .all(|b| *b == 0)
            || data[WINTERNITZ_CURRENT_OFFSET..].iter().all(|b| *b == 0)
        {
            return Err(BAD_STATE);
        }
        Ok(())
    }
    fn prepare(&self, raw: &[u8], data: &mut [u8]) -> ProgramResult {
        if raw.iter().all(|b| *b == 0) {
            return Err(BAD_WIRE);
        }
        data[KEY_OFFSET..WINTERNITZ_CURRENT_OFFSET].copy_from_slice(raw);
        data[WINTERNITZ_CURRENT_OFFSET..].copy_from_slice(raw);
        Ok(())
    }
    fn policy_identity<'a>(&self, data: &'a [u8]) -> &'a [u8] {
        &data[KEY_OFFSET..WINTERNITZ_CURRENT_OFFSET]
    }
    fn verify<'a>(
        &self,
        data: &[u8],
        authorization: &Authorization<'_>,
        accounts: &'a [AccountInfo],
    ) -> Result<&'a [AccountInfo], ProgramError> {
        let (next, signature) = authorization
            .signature
            .split_at_checked(solana_winternitz::PUBLIC_KEY_LEN)
            .ok_or(BAD_AUTH)?;
        let current = &data[WINTERNITZ_CURRENT_OFFSET..];
        if next.iter().all(|b| *b == 0) || next == current || next == self.policy_identity(data) {
            return Err(BAD_AUTH);
        }
        let digest = hashv(&[
            WINTERNITZ_DOMAIN,
            &auth::signed_message(authorization)?,
            next,
        ])
        .to_bytes();
        let key =
            solana_winternitz::VerifyingKey::ref_from_bytes(current).map_err(|_| BAD_STATE)?;
        let signature =
            solana_winternitz::Signature::ref_from_bytes(signature).map_err(|_| BAD_AUTH)?;
        key.verify(&digest, signature).map_err(|_| BAD_AUTH)?;
        Ok(accounts)
    }
    fn commit_verified(&self, data: &mut [u8], authorization: &Authorization<'_>) -> ProgramResult {
        let next = authorization
            .signature
            .get(..solana_winternitz::PUBLIC_KEY_LEN)
            .ok_or(BAD_AUTH)?;
        data[WINTERNITZ_CURRENT_OFFSET..].copy_from_slice(next);
        Ok(())
    }
}

impl SignatureScheme for MlDsa44 {
    fn metadata(&self) -> &'static AuthorityMetadata {
        &AuthorityMetadata {
            algorithm: 0,
            init_tags: &[7],
            wallet_len: WALLET_LEN,
            public_key_len: solana_ml_dsa::ml_dsa_44::PUBLIC_KEY_LEN,
            signature_len: solana_ml_dsa::ml_dsa_44::SIGNATURE_LEN,
            requires_origin_list: true,
        }
    }
    fn prepare(&self, raw: &[u8], data: &mut [u8]) -> ProgramResult {
        let prepared = PreparedVerifyingKey::<false>::mut_from_bytes(&mut data[KEY_OFFSET..])
            .map_err(|_| BAD_STATE)?;
        VerifyingKey::<false>::ref_from_bytes(raw)
            .map_err(|_| BAD_WIRE)?
            .prepare_into(prepared);
        Ok(())
    }
    fn policy_identity<'a>(&self, data: &'a [u8]) -> &'a [u8] {
        &data[WALLET_LEN - 64..]
    }
    fn verify<'a>(
        &self,
        data: &[u8],
        authorization: &Authorization<'_>,
        accounts: &'a [AccountInfo],
    ) -> Result<&'a [AccountInfo], ProgramError> {
        let key = PreparedVerifyingKey::<false>::ref_from_bytes(&data[KEY_OFFSET..])
            .map_err(|_| BAD_STATE)?;
        let signature = Signature::ref_from_bytes(authorization.signature).map_err(|_| BAD_AUTH)?;
        key.verify_with_context(&auth::signed_message(authorization)?, b"", signature)
            .map_err(|_| BAD_AUTH)?;
        Ok(accounts)
    }
}

impl SignatureScheme for Es256 {
    fn metadata(&self) -> &'static AuthorityMetadata {
        &AuthorityMetadata {
            algorithm: 1,
            init_tags: &[8],
            wallet_len: WALLET_LEN,
            public_key_len: ES256_KEY_LEN,
            signature_len: 64,
            requires_origin_list: true,
        }
    }
    fn validate_storage(&self, data: &[u8]) -> ProgramResult {
        if data.len() != self.metadata().wallet_len
            || data[11] != 1
            || !matches!(data[KEY_OFFSET], 2 | 3)
        {
            return Err(BAD_STATE);
        }
        Ok(())
    }
    fn prepare(&self, raw: &[u8], data: &mut [u8]) -> ProgramResult {
        if !matches!(raw[0], 2 | 3) {
            return Err(BAD_WIRE);
        }
        data[KEY_OFFSET..KEY_OFFSET + ES256_KEY_LEN].copy_from_slice(raw);
        Ok(())
    }
    fn policy_identity<'a>(&self, data: &'a [u8]) -> &'a [u8] {
        &data[KEY_OFFSET..KEY_OFFSET + ES256_KEY_LEN]
    }
    fn verify<'a>(
        &self,
        data: &[u8],
        authorization: &Authorization<'_>,
        accounts: &'a [AccountInfo],
    ) -> Result<&'a [AccountInfo], ProgramError> {
        let (instructions, action_accounts) = accounts.split_last().ok_or(BAD_WIRE)?;
        es256::verify_precompile(
            instructions,
            &data[KEY_OFFSET..KEY_OFFSET + ES256_KEY_LEN],
            authorization,
        )?;
        Ok(action_accounts)
    }
}

impl SignatureScheme for Falcon512 {
    fn metadata(&self) -> &'static AuthorityMetadata {
        &AuthorityMetadata {
            algorithm: 2,
            init_tags: &[11],
            wallet_len: FALCON_WALLET_LEN,
            public_key_len: solana_falcon512::FALCON_512_PUBKEY_LEN,
            signature_len: solana_falcon512::FALCON_512_SIGNATURE_LEN,
            requires_origin_list: true,
        }
    }
    // Keep the prepared-key return buffer in its own SBF stack frame.
    #[inline(never)]
    fn prepare(&self, raw: &[u8], data: &mut [u8]) -> ProgramResult {
        let key = Falcon512Pubkey::<false>::try_from_slice(raw).map_err(|_| BAD_WIRE)?;
        let prepared = key.try_prepare_pubkey().map_err(|_| BAD_WIRE)?;
        data[KEY_OFFSET..FALCON_HASH_OFFSET].copy_from_slice(prepared.as_bytes());
        // Never accept client-supplied prepared bytes or a client-supplied hash.
        data[FALCON_HASH_OFFSET..].copy_from_slice(hash(raw).as_ref());
        Ok(())
    }
    fn policy_identity<'a>(&self, data: &'a [u8]) -> &'a [u8] {
        &data[FALCON_HASH_OFFSET..FALCON_WALLET_LEN]
    }
    fn verify<'a>(
        &self,
        data: &[u8],
        authorization: &Authorization<'_>,
        accounts: &'a [AccountInfo],
    ) -> Result<&'a [AccountInfo], ProgramError> {
        let key =
            Falcon512PreparedPubkey::<false>::try_from_slice(&data[KEY_OFFSET..FALCON_HASH_OFFSET])
                .map_err(|_| BAD_STATE)?;
        let signature =
            Falcon512Signature::try_from_slice(authorization.signature).map_err(|_| BAD_AUTH)?;
        // Upstream returns a bool. Parsing alone proves nothing.
        if !signature.verify_with_prepared(&auth::signed_message(authorization)?, key) {
            return Err(BAD_AUTH);
        }
        Ok(accounts)
    }
}
