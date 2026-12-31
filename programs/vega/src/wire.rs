//! Strict bounded wire parsing shared by the runtime and native tests.
use crate::authority::Authority;
use pinocchio::program_error::ProgramError;

pub const MAX_ACCOUNTS: usize = 16;
pub const MAX_CPI_DATA: usize = 1024;
pub const MAX_ACTION: usize = 32 + 1 + 33 * MAX_ACCOUNTS + 2 + MAX_CPI_DATA;
pub const MAX_AUTH_DATA: usize = 37;
pub const MAX_CLIENT_DATA: usize = 1024;
pub const MAX_ORIGIN: usize = 192;
pub const MAX_BATCH_ACCOUNTS: usize = 64;
pub const BATCH_ACCOUNTS_DOMAIN: &[u8] = b"vegakey-passkey-wallet-accounts-v1";
use crate::errors::BAD_WIRE;

pub struct Reader<'a> {
    bytes: &'a [u8],
}
impl<'a> Reader<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self { bytes }
    }
    pub fn take(&mut self, len: usize) -> Result<&'a [u8], ProgramError> {
        if len > self.bytes.len() {
            return Err(BAD_WIRE);
        }
        let (head, rest) = self.bytes.split_at(len);
        self.bytes = rest;
        Ok(head)
    }
    pub fn key(&mut self) -> Result<&'a [u8; 32], ProgramError> {
        self.take(32)?.try_into().map_err(|_| BAD_WIRE)
    }
    pub fn u8(&mut self) -> Result<u8, ProgramError> {
        Ok(self.take(1)?[0])
    }
    pub fn u16(&mut self) -> Result<u16, ProgramError> {
        Ok(u16::from_le_bytes(
            self.take(2)?.try_into().map_err(|_| BAD_WIRE)?,
        ))
    }
    pub fn u64(&mut self) -> Result<u64, ProgramError> {
        Ok(u64::from_le_bytes(
            self.take(8)?.try_into().map_err(|_| BAD_WIRE)?,
        ))
    }
    pub fn i64(&mut self) -> Result<i64, ProgramError> {
        Ok(i64::from_le_bytes(
            self.take(8)?.try_into().map_err(|_| BAD_WIRE)?,
        ))
    }
    pub fn bounded(&mut self, min: usize, max: usize) -> Result<&'a [u8], ProgramError> {
        let len = self.u16()? as usize;
        if !(min..=max).contains(&len) {
            return Err(BAD_WIRE);
        }
        self.take(len)
    }
    pub fn end(self) -> Result<(), ProgramError> {
        if self.bytes.is_empty() {
            Ok(())
        } else {
            Err(BAD_WIRE)
        }
    }
}

pub struct Authorization<'a> {
    pub nonce: u64,
    pub expiry: i64,
    pub action: &'a [u8],
    pub authenticator: &'a [u8],
    pub client: &'a [u8],
    pub signature: &'a [u8],
}
impl<'a> Authorization<'a> {
    pub fn parse(bytes: &'a [u8]) -> Result<Self, ProgramError> {
        Self::parse_for_authority(bytes, Authority::ML_DSA_44)
    }
    pub fn parse_es256(bytes: &'a [u8]) -> Result<Self, ProgramError> {
        Self::parse_for_authority(bytes, Authority::ES256)
    }
    pub fn parse_falcon(bytes: &'a [u8]) -> Result<Self, ProgramError> {
        Self::parse_for_authority(bytes, Authority::FALCON_512)
    }
    pub fn parse_for_authority(
        bytes: &'a [u8],
        authority: Authority,
    ) -> Result<Self, ProgramError> {
        Self::parse_bounded(bytes, authority.signature_len(), MAX_ACTION)
    }
    pub fn parse_for_signer(
        bytes: &'a [u8],
        authority: Authority,
        execution: bool,
    ) -> Result<Self, ProgramError> {
        Self::parse_bounded(
            bytes,
            authority.signature_len(),
            MAX_ACTION + if execution { 32 } else { 0 },
        )
    }
    /// Tag 18 alone accepts the larger, policy-bearing action.
    pub fn parse_for_scoped_enrollment(
        bytes: &'a [u8],
        authority: Authority,
    ) -> Result<Self, ProgramError> {
        Self::parse_bounded(bytes, authority.signature_len(), 4096)
    }
    fn parse_bounded(
        bytes: &'a [u8],
        signature_len: usize,
        max_action: usize,
    ) -> Result<Self, ProgramError> {
        let mut r = Reader::new(bytes);
        let value = Self {
            nonce: r.u64()?,
            expiry: r.i64()?,
            action: r.bounded(0, max_action)?,
            authenticator: r.bounded(37, MAX_AUTH_DATA)?,
            client: r.bounded(1, MAX_CLIENT_DATA)?,
            signature: r.take(signature_len)?,
        };
        r.end()?;
        Ok(value)
    }
}

pub struct Call<'a> {
    pub target: &'a [u8; 32],
    pub count: usize,
    pub metas: &'a [u8],
    pub data: &'a [u8],
}
impl<'a> Call<'a> {
    pub fn parse(bytes: &'a [u8]) -> Result<Self, ProgramError> {
        let mut r = Reader::new(bytes);
        let target = r.key()?;
        let count = r.u8()? as usize;
        if count > MAX_ACCOUNTS {
            return Err(BAD_WIRE);
        }
        let metas = r.take(count * 33)?;
        let data = r.bounded(0, MAX_CPI_DATA)?;
        r.end()?;
        for (i, meta) in metas.as_chunks::<33>().0.iter().enumerate() {
            if meta[32] & !3 != 0
                || metas[..i * 33]
                    .as_chunks::<33>()
                    .0
                    .iter()
                    .any(|prior| prior[..32] == meta[..32])
            {
                return Err(BAD_WIRE);
            }
        }
        Ok(Self {
            target,
            count,
            metas,
            data,
        })
    }
}

/// A compact signed message commits the ordered outer table without duplicating its keys.
pub struct Batch<'a> {
    pub account_count: usize,
    pub accounts_hash: &'a [u8; 32],
    pub instruction_count: usize,
    pub calls: &'a [u8],
}
impl<'a> Batch<'a> {
    pub fn parse(bytes: &'a [u8]) -> Result<Self, ProgramError> {
        if bytes.len() > MAX_ACTION {
            return Err(BAD_WIRE);
        }
        let mut r = Reader::new(bytes);
        let account_count = r.u8()? as usize;
        if !(1..=MAX_BATCH_ACCOUNTS).contains(&account_count) {
            return Err(BAD_WIRE);
        }
        let accounts_hash = r.key()?;
        let instruction_count = r.u8()? as usize;
        if instruction_count == 0 {
            return Err(BAD_WIRE);
        }
        let calls = r.bytes;
        let mut used = 0u64;
        for _ in 0..instruction_count {
            let call = BatchCall::read(&mut r, account_count)?;
            used |= 1u64 << call.target;
            for meta in call.metas.as_chunks::<2>().0 {
                used |= 1u64 << meta[0];
            }
        }
        r.end()?;
        let all = if account_count == 64 {
            u64::MAX
        } else {
            (1u64 << account_count) - 1
        };
        if used != all {
            return Err(BAD_WIRE);
        }
        Ok(Self {
            account_count,
            accounts_hash,
            instruction_count,
            calls,
        })
    }
}

pub struct BatchCall<'a> {
    pub target: usize,
    pub metas: &'a [u8],
    pub data: &'a [u8],
}
impl<'a> BatchCall<'a> {
    pub fn read(r: &mut Reader<'a>, account_count: usize) -> Result<Self, ProgramError> {
        let target = r.u8()? as usize;
        let count = r.u8()? as usize;
        if target >= account_count || count > MAX_BATCH_ACCOUNTS {
            return Err(BAD_WIRE);
        }
        let metas = r.take(count * 2)?;
        for meta in metas.as_chunks::<2>().0 {
            if meta[0] as usize >= account_count || meta[1] & !3 != 0 {
                return Err(BAD_WIRE);
            }
        }
        let data = r.bounded(0, MAX_CPI_DATA)?;
        Ok(Self {
            target,
            metas,
            data,
        })
    }
}
