//! Allocation-free asset snapshots for permission checks.
//!
//! Layout sources (version pinned, independently implemented):
//! - https://docs.rs/spl-token-interface/3.0.0/src/spl_token_interface/state.rs.html
//! - https://docs.rs/spl-token-2022-interface/4.0.0/src/spl_token_2022_interface/extension/mod.rs.html
//! - https://docs.rs/spl-token-2022-interface/4.0.0/src/spl_token_2022_interface/extension/transfer_fee/mod.rs.html
//! - spl-token-metadata-interface 1.0.0 and spl-token-group-interface 0.7.2 state.rs.
//!
//! This is deliberately a strict subset of Token-2022. Account extensions: 2
//! (transfer fee amount) and 7 (immutable owner). Mint extensions: 1 (transfer
//! fee config), 3 (mint close authority), 18/19 (metadata pointer/metadata) and
//! 20..=23 (group pointer/group/member pointer/member). All other extensions,
//! including confidential balances, transfer hooks and permanent delegates,
//! return BAD_POLICY. Malformed encodings return BAD_STATE.
//!
//! Callers must bind snapshots to the same account address, runtime owner and
//! executable status, reparse after every CPI and charge gross source amount
//! decreases separately. A fingerprint is integrity evidence, not a spend
//! budget. NFT amounts use the same integer base units as fungible tokens.

use crate::errors::{BAD_POLICY, BAD_STATE};
use pinocchio::program_error::ProgramError;
use solana_sha256_hasher::hashv;

pub const TOKEN_ACCOUNT_LEN: usize = 165;
pub const MINT_LEN: usize = 82;
/// Frozen permission-profile limit, including base data and extension storage.
pub const MAX_TOKEN_DATA_LEN: usize = 4096;
pub const SYSTEM_PROGRAM_ID: [u8; 32] = [0; 32];

// Decoded offline from the declare_id! strings in the pinned official crates.
// TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA
pub const TOKEN_PROGRAM_ID: [u8; 32] = [
    6, 221, 246, 225, 215, 101, 161, 147, 217, 203, 225, 70, 206, 235, 121, 172, 28, 180, 133, 237,
    95, 91, 55, 145, 58, 140, 245, 133, 126, 255, 0, 169,
];
// TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb
pub const TOKEN_2022_PROGRAM_ID: [u8; 32] = [
    6, 221, 246, 225, 238, 117, 143, 222, 24, 66, 93, 188, 228, 108, 205, 218, 182, 26, 252, 77,
    131, 185, 13, 39, 254, 189, 249, 40, 216, 161, 139, 252,
];
// So11111111111111111111111111111111111111112
pub const NATIVE_MINT: [u8; 32] = [
    6, 155, 136, 87, 254, 171, 129, 132, 251, 104, 127, 99, 70, 24, 192, 53, 218, 196, 57, 220, 26,
    235, 59, 85, 152, 160, 240, 0, 0, 0, 0, 1,
];
// 9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP (Token-2022 native mint).
pub const NATIVE_2022_MINT: [u8; 32] = [
    131, 13, 252, 159, 222, 95, 230, 184, 170, 124, 4, 164, 118, 233, 30, 138, 198, 187, 38, 74,
    173, 144, 250, 25, 201, 223, 73, 216, 92, 62, 91, 94,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenProgram {
    Classic,
    Token2022,
}

impl TokenProgram {
    /// Use the account's runtime owner, never an instruction-supplied claim.
    pub fn from_owner(owner: &[u8; 32]) -> Result<Self, ProgramError> {
        match *owner {
            TOKEN_PROGRAM_ID => Ok(Self::Classic),
            TOKEN_2022_PROGRAM_ID => Ok(Self::Token2022),
            _ => Err(BAD_POLICY),
        }
    }

    pub const fn id(self) -> &'static [u8; 32] {
        match self {
            Self::Classic => &TOKEN_PROGRAM_ID,
            Self::Token2022 => &TOKEN_2022_PROGRAM_ID,
        }
    }

    pub const fn native_mint(self) -> &'static [u8; 32] {
        match self {
            Self::Classic => &NATIVE_MINT,
            Self::Token2022 => &NATIVE_2022_MINT,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenState {
    Initialized,
    Frozen,
}

/// Permission profiles are narrower than the parser's understood layouts.
/// Neither shipped profile authorizes transfer fees or mint-close authority.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum TokenProfile {
    Basic = 1,
    Metadata = 2,
}

impl TokenProfile {
    pub fn from_byte(value: u8) -> Result<Self, ProgramError> {
        match value {
            1 => Ok(Self::Basic),
            2 => Ok(Self::Metadata),
            _ => Err(BAD_POLICY),
        }
    }
}

/// Only a System-owned, empty-data account is a plain SOL balance.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SolAccount {
    lamports: u64,
}

impl SolAccount {
    pub fn parse(owner: &[u8; 32], data: &[u8], lamports: u64) -> Result<Self, ProgramError> {
        if owner != &SYSTEM_PROGRAM_ID || !data.is_empty() {
            return Err(BAD_POLICY);
        }
        Ok(Self { lamports })
    }

    pub const fn lamports(self) -> u64 {
        self.lamports
    }
}

#[derive(Clone, Copy, Debug)]
pub struct TokenAccount<'a> {
    program: TokenProgram,
    data: &'a [u8],
    extensions: Extensions,
    state: TokenState,
    native_reserve: Option<u64>,
}

impl<'a> TokenAccount<'a> {
    pub fn parse(program: TokenProgram, data: &'a [u8]) -> Result<Self, ProgramError> {
        let extensions = parse_extensions(program, data, TOKEN_ACCOUNT_LEN, 2)?;
        option_key(data, 72)?;
        option_key(data, 129)?;
        let native_reserve = option_u64(data, 109)?;
        let state = match data[108] {
            1 => TokenState::Initialized,
            2 => TokenState::Frozen,
            _ => return Err(BAD_STATE),
        };
        // Initialized accounts of the canonical native mint always have a
        // reserve. Never allow a non-native mint to masquerade as wrapped SOL.
        if (key(data, 0) == program.native_mint()) != native_reserve.is_some() {
            return Err(BAD_STATE);
        }
        Ok(Self {
            program,
            data,
            extensions,
            state,
            native_reserve,
        })
    }

    pub const fn program(&self) -> TokenProgram {
        self.program
    }
    pub fn mint(&self) -> &'a [u8; 32] {
        key(self.data, 0)
    }
    pub fn owner(&self) -> &'a [u8; 32] {
        key(self.data, 32)
    }
    pub fn amount(&self) -> u64 {
        read_u64(self.data, 64)
    }
    pub fn delegate(&self) -> Option<&'a [u8; 32]> {
        option_key(self.data, 72).unwrap()
    }
    pub fn delegated_amount(&self) -> u64 {
        read_u64(self.data, 121)
    }
    pub fn close_authority(&self) -> Option<&'a [u8; 32]> {
        option_key(self.data, 129).unwrap()
    }
    pub const fn state(&self) -> TokenState {
        self.state
    }
    pub const fn native_reserve(&self) -> Option<u64> {
        self.native_reserve
    }
    pub fn has_extension(&self, extension_type: u16) -> bool {
        self.extensions.has(extension_type)
    }
    pub fn withheld_amount(&self) -> u64 {
        self.extensions
            .fee_offset
            .map_or(0, |o| read_u64(self.data, o))
    }

    pub fn validate_profile(&self, _profile: TokenProfile) -> Result<(), ProgramError> {
        // Both profiles allow only ImmutableOwner on holding accounts.
        self.extensions.validate_mask(1u32 << 7)
    }

    /// Checks only the expected mint, token owner and initialized state.
    /// A guarded direct-transfer caller must also require no delegate, zero
    /// delegated amount and close authority absent or equal to the vault.
    /// Use validate_direct_transfer with the vault as owner for those checks,
    /// then validate both account/mint profiles and the native reserve balance.
    pub fn validate_source(&self, mint: &[u8; 32], owner: &[u8; 32]) -> Result<(), ProgramError> {
        if self.mint() != mint || self.owner() != owner || self.state != TokenState::Initialized {
            return Err(BAD_POLICY);
        }
        Ok(())
    }

    /// Direct transfers require exclusive owner control. Native tokens still
    /// require validate_native_balance and an explicit token-denominated cap.
    pub fn validate_direct_transfer(
        &self,
        mint: &[u8; 32],
        owner: &[u8; 32],
    ) -> Result<(), ProgramError> {
        self.validate_source(mint, owner)?;
        if self.delegate().is_some()
            || self.delegated_amount() != 0
            || self
                .close_authority()
                .is_some_and(|authority| authority != owner)
        {
            return Err(BAD_POLICY);
        }
        Ok(())
    }

    /// Additional conservative account integrity checks for arbitrary CPI.
    /// These checks alone do not provide a financial cap on arbitrary CPI:
    /// foreign programs can create durable withdrawal rights outside this data.
    pub fn validate_bounded_cpi(
        &self,
        mint: &[u8; 32],
        owner: &[u8; 32],
    ) -> Result<(), ProgramError> {
        self.validate_direct_transfer(mint, owner)?;
        if self.native_reserve.is_some() {
            return Err(BAD_POLICY);
        }
        Ok(())
    }

    /// Unsynchronized SOL deposits are legal: amount may be below available
    /// lamports. This does NOT make amount-only arbitrary-CPI accounting safe:
    /// SyncNative can turn those deposits into tokens and mask a later debit.
    pub fn validate_native_balance(&self, lamports: u64) -> Result<(), ProgramError> {
        if let Some(reserve) = self.native_reserve {
            if lamports.checked_sub(reserve).ok_or(BAD_STATE)? < self.amount() {
                return Err(BAD_STATE);
            }
        }
        Ok(())
    }

    /// Binds length, program and every byte except amount and withheld fees.
    /// Delegated amount, state, reserve, authorities and TLV headers stay bound.
    pub fn fingerprint(&self) -> [u8; 32] {
        let fee = self.extensions.fee_offset.unwrap_or(self.data.len());
        let fee_end = self.extensions.fee_offset.map_or(fee, |o| o + 8);
        let zero_fee: &[u8] = if self.extensions.fee_offset.is_some() {
            &[0; 8]
        } else {
            &[]
        };
        hashv(&[
            b"vegakey-token-account-integrity-v1",
            self.program.id(),
            &(self.data.len() as u64).to_le_bytes(),
            &self.data[..64],
            &[0; 8],
            &self.data[72..fee],
            zero_fee,
            &self.data[fee_end..],
        ])
        .to_bytes()
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Mint<'a> {
    program: TokenProgram,
    data: &'a [u8],
    extensions: Extensions,
}

impl<'a> Mint<'a> {
    pub fn parse(program: TokenProgram, data: &'a [u8]) -> Result<Self, ProgramError> {
        let extensions = parse_extensions(program, data, MINT_LEN, 1)?;
        option_key(data, 0)?;
        option_key(data, 46)?;
        if data[45] != 1 {
            return Err(BAD_STATE);
        }
        Ok(Self {
            program,
            data,
            extensions,
        })
    }

    pub const fn program(&self) -> TokenProgram {
        self.program
    }
    pub fn mint_authority(&self) -> Option<&'a [u8; 32]> {
        option_key(self.data, 0).unwrap()
    }
    pub fn freeze_authority(&self) -> Option<&'a [u8; 32]> {
        option_key(self.data, 46).unwrap()
    }
    pub fn supply(&self) -> u64 {
        read_u64(self.data, 36)
    }
    pub fn decimals(&self) -> u8 {
        self.data[44]
    }
    pub fn has_extension(&self, extension_type: u16) -> bool {
        self.extensions.has(extension_type)
    }
    pub fn withheld_amount(&self) -> u64 {
        self.extensions
            .fee_offset
            .map_or(0, |o| read_u64(self.data, o))
    }

    pub fn validate_profile(&self, profile: TokenProfile) -> Result<(), ProgramError> {
        let allowed = match profile {
            TokenProfile::Basic => 0,
            TokenProfile::Metadata => (18..=23).fold(0, |mask, kind| mask | (1u32 << kind)),
        };
        self.extensions.validate_mask(allowed)
    }

    /// Account/mint/program pairing is checked separately from byte parsing.
    pub fn validate_account(
        &self,
        mint_address: &[u8; 32],
        account: &TokenAccount<'_>,
    ) -> Result<(), ProgramError> {
        if self.program != account.program
            || account.mint() != mint_address
            || self.has_extension(1) != account.has_extension(2)
        {
            return Err(BAD_POLICY);
        }
        Ok(())
    }

    pub fn transfer_fee(&self, epoch: u64, gross_amount: u64) -> Option<u64> {
        let withheld = self.extensions.fee_offset?;
        let newer = withheld + 26;
        let fee = if epoch >= read_u64(self.data, newer) {
            newer
        } else {
            withheld + 8
        };
        let basis_points = read_u16(self.data, fee + 16) as u128;
        let rounded = ((gross_amount as u128) * basis_points).div_ceil(10_000);
        Some(core::cmp::min(rounded, read_u64(self.data, fee + 8) as u128) as u64)
    }

    /// Supply remains bound. Only the mint's withheld-fee accumulator may vary.
    pub fn fingerprint(&self) -> [u8; 32] {
        let fee = self.extensions.fee_offset.unwrap_or(self.data.len());
        let fee_end = self.extensions.fee_offset.map_or(fee, |o| o + 8);
        let zero_fee: &[u8] = if self.extensions.fee_offset.is_some() {
            &[0; 8]
        } else {
            &[]
        };
        hashv(&[
            b"vegakey-token-mint-integrity-v1",
            self.program.id(),
            &(self.data.len() as u64).to_le_bytes(),
            &self.data[..fee],
            zero_fee,
            &self.data[fee_end..],
        ])
        .to_bytes()
    }
}

#[derive(Clone, Copy, Debug, Default)]
struct Extensions {
    mask: u32,
    fee_offset: Option<usize>,
}

impl Extensions {
    fn has(self, kind: u16) -> bool {
        kind < 32 && self.mask & (1u32 << kind) != 0
    }
    fn validate_mask(self, allowed: u32) -> Result<(), ProgramError> {
        if self.mask & !allowed == 0 {
            Ok(())
        } else {
            Err(BAD_POLICY)
        }
    }
}

fn parse_extensions(
    program: TokenProgram,
    data: &[u8],
    base: usize,
    account_type: u8,
) -> Result<Extensions, ProgramError> {
    if data.len() > MAX_TOKEN_DATA_LEN {
        return Err(BAD_POLICY);
    }
    if data.len() < base {
        return Err(BAD_STATE);
    }
    if program == TokenProgram::Classic {
        return if data.len() == base {
            Ok(Extensions::default())
        } else {
            Err(BAD_STATE)
        };
    }
    if data.len() == base {
        return Ok(Extensions::default());
    }
    // 355 is a multisig, never an extensible account. Mints have zero padding
    // from 82 to 165. Both extended kinds put AccountType at byte 165.
    if data.len() < 166
        || data.len() == 355
        || data[165] != account_type
        || data[base..165].iter().any(|b| *b != 0)
    {
        return Err(BAD_STATE);
    }
    let mut result = Extensions::default();
    let mut offset = 166;
    while offset < data.len() {
        // Zero allocation slack is canonical. A one-byte zero tail is allowed
        // by upstream realloc, as is the two-byte multisig-size adjustment.
        if data[offset..].iter().all(|b| *b == 0) {
            break;
        }
        let header = data.get(offset..offset + 4).ok_or(BAD_STATE)?;
        let kind = read_u16(header, 0);
        if kind == 0 {
            return Err(BAD_STATE);
        } // hidden data after terminator
        let len = read_u16(header, 2) as usize;
        let start = offset + 4;
        let end = start.checked_add(len).ok_or(BAD_STATE)?;
        let value = data.get(start..end).ok_or(BAD_STATE)?;
        if kind >= 32 {
            return Err(BAD_POLICY);
        }
        if result.has(kind) {
            return Err(BAD_STATE);
        }
        result.mask |= 1u32 << kind;
        match (account_type, kind) {
            (2, 2) => {
                exact(value, 8)?;
                result.fee_offset = Some(start);
            }
            (2, 7) => exact(value, 0)?,
            (1, 1) => {
                exact(value, 108)?;
                if read_u16(value, 88) > 10_000 || read_u16(value, 106) > 10_000 {
                    return Err(BAD_STATE);
                }
                result.fee_offset = Some(start + 64);
            }
            (1, 3) => exact(value, 32)?,
            (1, 18 | 20 | 22) => exact(value, 64)?,
            (1, 19) => validate_metadata(value)?,
            (1, 21) => {
                exact(value, 80)?;
                if read_u64(value, 64) > read_u64(value, 72) {
                    return Err(BAD_STATE);
                }
            }
            (1, 23) => exact(value, 72)?,
            // Known supported extensions in the wrong account kind are malformed.
            (_, 1 | 2 | 3 | 7 | 18..=23) => return Err(BAD_STATE),
            _ => return Err(BAD_POLICY),
        }
        offset = end;
    }
    Ok(result)
}

fn exact(value: &[u8], length: usize) -> Result<(), ProgramError> {
    if value.len() == length {
        Ok(())
    } else {
        Err(BAD_STATE)
    }
}

fn validate_metadata(data: &[u8]) -> Result<(), ProgramError> {
    if data.len() < 80 {
        return Err(BAD_STATE);
    }
    let mut offset = 64; // MaybeNull update authority + mint address
    for _ in 0..3 {
        metadata_string(data, &mut offset)?;
    }
    let count_bytes = data.get(offset..offset + 4).ok_or(BAD_STATE)?;
    let count = u32::from_le_bytes(count_bytes.try_into().map_err(|_| BAD_STATE)?) as usize;
    offset += 4;
    if count > (data.len() - offset) / 8 {
        return Err(BAD_STATE);
    }
    for _ in 0..count {
        metadata_string(data, &mut offset)?;
        metadata_string(data, &mut offset)?;
    }
    if offset == data.len() {
        Ok(())
    } else {
        Err(BAD_STATE)
    }
}

fn metadata_string<'a>(data: &'a [u8], offset: &mut usize) -> Result<&'a str, ProgramError> {
    let size = data.get(*offset..*offset + 4).ok_or(BAD_STATE)?;
    let length = u32::from_le_bytes(size.try_into().map_err(|_| BAD_STATE)?) as usize;
    let start = *offset + 4;
    let end = start.checked_add(length).ok_or(BAD_STATE)?;
    let value =
        core::str::from_utf8(data.get(start..end).ok_or(BAD_STATE)?).map_err(|_| BAD_STATE)?;
    *offset = end;
    Ok(value)
}

fn key(data: &[u8], offset: usize) -> &[u8; 32] {
    data[offset..offset + 32].try_into().unwrap()
}
fn read_u16(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(data[offset..offset + 2].try_into().unwrap())
}
fn read_u64(data: &[u8], offset: usize) -> u64 {
    u64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}
fn option_key(data: &[u8], offset: usize) -> Result<Option<&[u8; 32]>, ProgramError> {
    match &data[offset..offset + 4] {
        [0, 0, 0, 0] => Ok(None),
        [1, 0, 0, 0] => Ok(Some(key(data, offset + 4))),
        _ => Err(BAD_STATE),
    }
}
fn option_u64(data: &[u8], offset: usize) -> Result<Option<u64>, ProgramError> {
    match &data[offset..offset + 4] {
        [0, 0, 0, 0] => Ok(None),
        [1, 0, 0, 0] => Ok(Some(read_u64(data, offset + 4))),
        _ => Err(BAD_STATE),
    }
}
