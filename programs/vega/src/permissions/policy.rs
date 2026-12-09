//! Canonical, bounded grant policy codec. No heap or implicit token profiles.
use crate::{errors::*, wire::Reader};
use pinocchio::{program_error::ProgramError, ProgramResult};
// Keep primitive length/remainder operations stable for the captured MIR.
#[allow(clippy::len_zero, clippy::manual_is_multiple_of)]
#[path = "policy_core.rs"]
pub mod core;
pub const MAX_POLICY: usize = 1280;
pub const POLICY_VERSION: u8 = 3;
#[derive(Clone, Copy)]
pub struct Policy<'a> {
    pub bytes: &'a [u8],
    pub version: u8,
    pub mode: u8,
    pub valid_from: i64,
    pub valid_until: i64,
    pub max_transactions: u64,
    pub native_kind: u8,
    pub native_limit: u64,
    pub selector: u8,
    pub program_mask: u8,
    pub rules: &'a [u8],
    pub recipient_kind: u8,
    pub recipients: &'a [u8],
    pub profile: u8,
    pub trusted: &'a [u8],
}
impl<'a> Policy<'a> {
    /// Enrollment and execution use the same canonical policy format.
    pub fn parse_for_enrollment(bytes: &'a [u8]) -> Result<Self, ProgramError> {
        Self::parse(bytes)
    }
    pub fn parse(bytes: &'a [u8]) -> Result<Self, ProgramError> {
        if bytes.len() > MAX_POLICY {
            return Err(BAD_WIRE);
        }
        let mut r = Reader::new(bytes);
        let version = r.u8()?;
        if version != POLICY_VERSION {
            return Err(BAD_POLICY);
        }
        let mut p = Self {
            bytes,
            version,
            mode: r.u8()?,
            valid_from: r.i64()?,
            valid_until: r.i64()?,
            max_transactions: r.u64()?,
            native_kind: 0,
            native_limit: 0,
            selector: 0,
            program_mask: 0,
            rules: &[],
            recipient_kind: 0,
            recipients: &[],
            profile: 0,
            trusted: &[],
        };
        if p.valid_from < 0 || p.valid_from >= p.valid_until || p.max_transactions == u64::MAX {
            return Err(BAD_POLICY);
        }
        match p.mode {
            0 => {
                p.native_kind = r.u8()?;
                p.native_limit = r.u64()?;
                valid_limit(p.native_kind, p.native_limit, true)?;
                p.selector = r.u8()?;
                p.program_mask = r.u8()?;
                let n = r.u8()? as usize;
                if n > 8 || p.program_mask & !3 != 0 {
                    return Err(BAD_POLICY);
                }
                p.rules = r.take(n * 42)?;
                if !core::token_rules_canonical(p.selector, p.program_mask, p.rules) {
                    return Err(BAD_POLICY);
                }
                p.recipient_kind = r.u8()?;
                let n = r.u8()? as usize;
                if !matches!((p.recipient_kind, n), (0, 0) | (1, 1..=8)) {
                    return Err(BAD_POLICY);
                }
                p.recipients = r.take(n * 32)?;
                if !core::recipients_canonical(p.recipient_kind, p.recipients) {
                    return Err(BAD_POLICY);
                }
                p.profile = r.u8()?;
                if p.profile > 2
                    || (p.program_mask & 2 != 0 && p.profile == 0)
                    || (p.native_kind == 0 && p.selector == 0)
                {
                    return Err(BAD_POLICY);
                }
            }
            1 => {
                let n = r.u8()? as usize;
                if !(1..=8).contains(&n) {
                    return Err(BAD_POLICY);
                }
                p.trusted = r.take(n * 41)?;
                if !core::trusted_records_canonical(p.trusted) {
                    return Err(BAD_POLICY);
                }
            }
            2 => (),
            _ => return Err(BAD_POLICY),
        }
        r.end()?;
        Ok(p)
    }
    pub fn flags(self) -> u8 {
        u8::from(self.max_transactions != 0)
    }
    pub fn recipient(self, key: &[u8; 32]) -> ProgramResult {
        if core::recipient_allowed(self.recipient_kind, self.recipients, key) {
            Ok(())
        } else {
            Err(BAD_POLICY)
        }
    }
    pub fn target(self, program: &[u8; 32], data: &[u8]) -> ProgramResult {
        if core::trusted_target_allowed(self.mode, self.trusted, program, data) {
            Ok(())
        } else {
            Err(BAD_POLICY)
        }
    }
    /// Selects the same exact program/mint rule whose remaining budget is charged.
    /// `None` denotes a permitted wildcard mint; wrapped SOL requires an exact rule.
    pub fn token_rule(
        self,
        kind: u8,
        mint: &[u8; 32],
        native_mint: &[u8; 32],
    ) -> Result<Option<usize>, ProgramError> {
        match core::token_rule_index(
            self.selector,
            self.program_mask,
            self.rules,
            kind,
            mint,
            native_mint,
        ) {
            core::TOKEN_WILDCARD => Ok(None),
            core::TOKEN_DENIED => Err(BAD_POLICY),
            index => Ok(Some(index)),
        }
    }
}
fn valid_limit(kind: u8, value: u64, deny: bool) -> ProgramResult {
    if (kind == 2 && value > 0) || ((kind == 1 || (kind == 0 && deny)) && value == 0) {
        Ok(())
    } else {
        Err(BAD_POLICY)
    }
}
