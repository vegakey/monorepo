//! WebAuthn policy and standard ML-DSA-44 verification with an empty context.
use crate::wire::{Authorization, MAX_ORIGIN};
use pinocchio::program_error::ProgramError;
use serde::Deserialize;
use solana_ml_dsa::ml_dsa_44::{PreparedVerifyingKey, Signature};
use solana_sha256_hasher::{hash, hashv};

pub use crate::auth_binding::{CHALLENGE_DOMAIN, REVOCATION_DOMAIN};
pub const ACTIVATION_DOMAIN: &[u8] = b"vegakey-passkey-wallet-activation-v1";
use crate::errors::BAD_AUTH;

/// Commit the actual immutable policy, including every allowed host and root
/// identity. Prepared ML-DSA keys retain SHAKE256(raw key, 64) as their tail.
pub fn activation_policy(data: &[u8]) -> [u8; 32] {
    let origin_len = crate::state::u16_at(data, 88) as usize;
    let root = crate::authority::Authority::from_byte(data[12])
        .expect("validated immutable authority")
        .policy_identity(data);
    hashv(&[
        ACTIVATION_DOMAIN,
        &data[24..56],
        &data[56..88],
        &data[11..12],
        &data[88..90],
        &data[90..90 + origin_len],
        &data[12..13],
        root,
    ])
    .to_bytes()
}

#[derive(Deserialize)]
struct ClientData<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    challenge: &'a str,
    origin: &'a str,
    #[serde(rename = "crossOrigin", default)]
    cross_origin: bool,
    #[serde(rename = "topOrigin", default, deserialize_with = "reject_top_origin")]
    _top_origin: (),
}

fn reject_top_origin<'de, D: serde::Deserializer<'de>>(_: D) -> Result<(), D::Error> {
    Err(serde::de::Error::custom(
        "cross-origin assertions are unsupported",
    ))
}

/// Validate ignored extension values too: serde-json-core's IgnoredAny skips
/// unknown scalar tokens without validating their JSON grammar. Recursion is
/// explicitly bounded so attacker-controlled extensions cannot exhaust SBF stack.
fn valid_json(bytes: &[u8]) -> bool {
    fn whitespace(bytes: &[u8], offset: &mut usize) {
        while bytes.get(*offset).is_some_and(|b| b" \t\r\n".contains(b)) {
            *offset += 1;
        }
    }
    fn string(bytes: &[u8], offset: &mut usize) -> bool {
        if bytes.get(*offset) != Some(&b'"') {
            return false;
        }
        *offset += 1;
        while let Some(&byte) = bytes.get(*offset) {
            *offset += 1;
            if byte == b'"' {
                return true;
            }
            if byte < 32 || byte == b'\\' {
                return false;
            }
        }
        false
    }
    fn digits(bytes: &[u8], offset: &mut usize) -> bool {
        let start = *offset;
        while bytes.get(*offset).is_some_and(u8::is_ascii_digit) {
            *offset += 1;
        }
        *offset != start
    }
    fn value(bytes: &[u8], offset: &mut usize, depth: usize) -> bool {
        if depth > 8 {
            return false;
        }
        whitespace(bytes, offset);
        match bytes.get(*offset).copied() {
            Some(b'"') => string(bytes, offset),
            Some(open @ (b'{' | b'[')) => {
                if depth >= 8 {
                    return false;
                }
                let close = if open == b'{' { b'}' } else { b']' };
                *offset += 1;
                whitespace(bytes, offset);
                if bytes.get(*offset) == Some(&close) {
                    *offset += 1;
                    return true;
                }
                loop {
                    whitespace(bytes, offset);
                    if open == b'{' {
                        if !string(bytes, offset) {
                            return false;
                        }
                        whitespace(bytes, offset);
                        if bytes.get(*offset) != Some(&b':') {
                            return false;
                        }
                        *offset += 1;
                    }
                    if !value(bytes, offset, depth + 1) {
                        return false;
                    }
                    whitespace(bytes, offset);
                    match bytes.get(*offset) {
                        Some(byte) if *byte == close => {
                            *offset += 1;
                            return true;
                        }
                        Some(b',') => *offset += 1,
                        _ => return false,
                    }
                }
            }
            Some(b't' | b'f' | b'n') => {
                let literal: &[u8] = match bytes[*offset] {
                    b't' => b"true",
                    b'f' => b"false",
                    _ => b"null",
                };
                if !bytes[*offset..].starts_with(literal) {
                    return false;
                }
                *offset += literal.len();
                true
            }
            Some(b'-' | b'0'..=b'9') => {
                if bytes.get(*offset) == Some(&b'-') {
                    *offset += 1;
                }
                if bytes.get(*offset) == Some(&b'0') {
                    *offset += 1;
                } else if !bytes
                    .get(*offset)
                    .is_some_and(|b| (b'1'..=b'9').contains(b))
                    || !digits(bytes, offset)
                {
                    return false;
                }
                if bytes.get(*offset) == Some(&b'.') {
                    *offset += 1;
                    if !digits(bytes, offset) {
                        return false;
                    }
                }
                if bytes.get(*offset).is_some_and(|b| b"eE".contains(b)) {
                    *offset += 1;
                    if bytes.get(*offset).is_some_and(|b| b"+-".contains(b)) {
                        *offset += 1;
                    }
                    if !digits(bytes, offset) {
                        return false;
                    }
                }
                true
            }
            _ => false,
        }
    }
    let mut offset = 0;
    if core::str::from_utf8(bytes).is_err() || !value(bytes, &mut offset, 0) {
        return false;
    }
    whitespace(bytes, &mut offset);
    offset == bytes.len()
}

/// Accept serialized origins only. Production uses HTTPS; HTTP is loopback only.
pub fn valid_origin(origin: &[u8]) -> bool {
    if origin.is_empty()
        || origin.len() > MAX_ORIGIN
        || !origin.is_ascii()
        || origin.iter().any(|b| *b <= 32 || *b >= 127)
    {
        return false;
    }
    let (https, authority) = if let Some(a) = origin.strip_prefix(b"https://") {
        (true, a)
    } else if let Some(a) = origin.strip_prefix(b"http://") {
        (false, a)
    } else {
        return false;
    };
    if authority.is_empty()
        || authority
            .iter()
            .any(|b| !b.is_ascii_alphanumeric() && !b".-:".contains(b))
    {
        return false;
    }
    let mut parts = authority.split(|b| *b == b':');
    let host = parts.next().unwrap_or_default();
    if host.is_empty()
        || host.starts_with(b".")
        || host.ends_with(b".")
        || host.starts_with(b"-")
        || host.ends_with(b"-")
        || host.windows(2).any(|w| w == b"..")
    {
        return false;
    }
    if let Some(port) = parts.next() {
        if port.is_empty()
            || !port.iter().all(u8::is_ascii_digit)
            || (port.len() > 1 && port[0] == b'0')
        {
            return false;
        }
        let mut n = 0u32;
        for b in port {
            n = match n
                .checked_mul(10)
                .and_then(|n| n.checked_add((b - b'0') as u32))
            {
                Some(n) => n,
                None => return false,
            };
        }
        if n == 0 || n > 65535 || (https && n == 443) || (!https && n == 80) {
            return false;
        }
    }
    parts.next().is_none() && (https || host == b"localhost" || host == b"127.0.0.1")
}

/// A bounded immutable list of exact serialized origins, separated by LF.
/// LF cannot occur in an origin, so membership has no prefix or delimiter ambiguity.
pub fn valid_origin_list(origins: &[u8]) -> bool {
    if origins.is_empty() || origins.len() > MAX_ORIGIN {
        return false;
    }
    let mut count = 0;
    let mut start = 0;
    for origin in origins.split(|b| *b == b'\n') {
        count += 1;
        if count > 8
            || !valid_origin(origin)
            || origins[..start]
                .split(|b| *b == b'\n')
                .any(|previous| previous == origin)
        {
            return false;
        }
        start += origin.len() + 1;
    }
    true
}

pub fn challenge(
    program: &[u8; 32],
    wallet: &[u8; 32],
    domain: &[u8],
    nonce: u64,
    expiry: i64,
    kind: u8,
    action: &[u8],
) -> [u8; 32] {
    let separator = if crate::state::is_revocation(kind) {
        REVOCATION_DOMAIN
    } else {
        CHALLENGE_DOMAIN
    };
    if let Ok(deployment) = <&[u8; 32]>::try_from(domain) {
        let header = crate::auth_binding::challenge_header(
            program,
            wallet,
            deployment,
            nonce,
            expiry,
            kind,
            action.len() as u16,
        );
        let kind_bytes = [header.kind];
        // Hash the protocol's field order explicitly, independently of struct layout.
        return hashv(&[
            separator,
            &header.program,
            &header.wallet,
            &header.deployment,
            &header.nonce,
            &header.expiry,
            &kind_bytes,
            &header.action_len,
            action,
        ])
        .to_bytes();
    }
    hashv(&[
        separator,
        program,
        wallet,
        domain,
        &nonce.to_le_bytes(),
        &expiry.to_le_bytes(),
        &[kind],
        &(action.len() as u16).to_le_bytes(),
        action,
    ])
    .to_bytes()
}

pub fn base64_challenge(input: &[u8; 32]) -> [u8; 43] {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = [0; 43];
    let mut bits = 0u32;
    let mut n = 0;
    let mut offset = 0;
    for b in input {
        bits = (bits << 8) | *b as u32;
        n += 8;
        while n >= 6 {
            n -= 6;
            out[offset] = A[((bits >> n) & 63) as usize];
            offset += 1;
        }
    }
    out[42] = A[((bits << (6 - n)) & 63) as usize];
    out
}

pub fn validate_client(
    client: &[u8],
    origin: &[u8],
    expected: &[u8; 32],
) -> Result<(), ProgramError> {
    // This v1 profile rejects escaped strings explicitly. Parsing still uses serde,
    // including duplicate known fields, types and object shape. Full syntax
    // validation above also covers extension values ignored by serde.
    if client.is_empty()
        || client.len() > crate::wire::MAX_CLIENT_DATA
        || client.contains(&b'\\')
        || client.iter().any(|b| *b < 32 && !b"\t\r\n".contains(b))
        || !valid_json(client)
    {
        return Err(BAD_AUTH);
    }
    let (parsed, used): (ClientData<'_>, usize) =
        serde_json_core::from_slice(client).map_err(|_| BAD_AUTH)?;
    if used != client.len()
        || parsed.kind != "webauthn.get"
        || !origin
            .split(|b| *b == b'\n')
            .any(|allowed| parsed.origin.as_bytes() == allowed)
        || parsed.cross_origin
        || parsed.challenge.as_bytes() != base64_challenge(expected)
    {
        return Err(BAD_AUTH);
    }
    Ok(())
}

pub fn verify(
    key: &PreparedVerifyingKey<false>,
    auth: &Authorization<'_>,
    origin: &[u8],
    rp: &[u8],
    expected: &[u8; 32],
) -> Result<(), ProgramError> {
    validate_assertion(auth, origin, rp, expected)?;
    let message = signed_message(auth)?;
    let signature = Signature::ref_from_bytes(auth.signature).map_err(|_| BAD_AUTH)?;
    key.verify_with_context(&message, b"", signature)
        .map_err(|_| BAD_AUTH)
}

/// Every scheme authenticates this exact message. Client JSON is never
/// reconstructed and the authenticator header has the bounded v1 length.
pub(crate) fn signed_message(
    authorization: &Authorization<'_>,
) -> Result<[u8; crate::wire::MAX_AUTH_DATA + 32], ProgramError> {
    if authorization.authenticator.len() != crate::wire::MAX_AUTH_DATA {
        return Err(BAD_AUTH);
    }
    let mut message = [0u8; crate::wire::MAX_AUTH_DATA + 32];
    message[..crate::wire::MAX_AUTH_DATA].copy_from_slice(authorization.authenticator);
    message[crate::wire::MAX_AUTH_DATA..].copy_from_slice(hash(authorization.client).as_ref());
    Ok(message)
}

/// Algorithm-independent WebAuthn policy over the original signed bytes.
pub fn validate_assertion(
    auth: &Authorization<'_>,
    origin: &[u8],
    rp: &[u8],
    expected: &[u8; 32],
) -> Result<(), ProgramError> {
    if !(37..=crate::wire::MAX_AUTH_DATA).contains(&auth.authenticator.len())
        || rp.len() != 32
        || auth.authenticator[..32] != *rp
        || auth.authenticator[32] & 5 != 5
    {
        return Err(BAD_AUTH);
    }
    let flags = auth.authenticator[32];
    // V1 accepts assertion headers without attested credentials or extensions.
    // Only UP, UV, BE and BS are defined here. A backed-up key must be eligible.
    if flags & !0x1d != 0 || (flags & 0x10 != 0 && flags & 0x08 == 0) {
        return Err(BAD_AUTH);
    }
    validate_client(auth.client, origin, expected)
}
