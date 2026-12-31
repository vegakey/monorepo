//! Strict, transport-independent decoding of current permission contracts.
//! Account ownership, executable flags and a coherent RPC snapshot are checked by
//! the caller before these bytes are passed in. Reads do not prove key possession.
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sha3::{
    digest::{ExtendableOutput, Update, XofReader},
    Shake256,
};
use solana_address::Address;

const WALLET_LEN: usize = 20_928;
const POLICY_DOMAIN: &[u8] = b"vegakey-grant-policy-v1";

#[derive(Clone, Debug)]
pub struct Policy {
    pub version: u8,
    pub mode: u8,
    pub valid_from: i64,
    pub valid_until: i64,
    pub max_transactions: u64,
    pub token_rules: usize,
    native_kind: u8,
    native_limit: u64,
    selector: u8,
    program_mask: u8,
    token2022_profile: u8,
    token_mints: Vec<(u8, [u8; 32])>,
    token_limits: [u64; 8],
    unlimited_tokens: bool,
    recipients: Vec<[u8; 32]>,
    trusted_rules: Vec<([u8; 32], Vec<u8>)>,
}

impl Policy {
    /// Describe configured policy limits, not the remaining on-chain budgets.
    pub fn describe(&self) -> Value {
        let rules: Vec<Value> = self
            .token_mints
            .iter()
            .enumerate()
            .map(|(i, (program, mint))| {
                json!({
                    "tokenProgram": if *program == 0 { "spl-token" } else { "token-2022" },
                    "mint": bs58::encode(mint).into_string(),
                    "kind": if self.token_limits[i] == 0 { "unlimited" } else { "limited" },
                    "limit": self.token_limits[i].to_string(),
                })
            })
            .collect();
        json!({
            "version": self.version,
            "mode": if self.mode == 0 { "direct" } else { "trustedPrograms" },
            "validFrom": self.valid_from.to_string(),
            "validUntil": self.valid_until.to_string(),
            "maxTransactions": self.max_transactions.to_string(),
            "native": {
                "kind": match self.native_kind { 0 => "denied", 1 => "unlimited", _ => "limited" },
                "limit": self.native_limit.to_string(),
            },
            "tokens": {
                "selector": match self.selector { 0 => "none", 1 => "listed", _ => "all" },
                "programMask": self.program_mask,
                "token2022Profile": self.token2022_profile,
                "rules": rules,
            },
            "recipients": self.recipients.iter().map(|key| bs58::encode(key).into_string()).collect::<Vec<_>>(),
            "trustedPrograms": self.trusted_rules.iter().map(|(program, prefix)| json!({
                "programId": bs58::encode(program).into_string(),
                "dataPrefixBase64": STANDARD.encode(prefix),
            })).collect::<Vec<_>>(),
        })
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, length: usize) -> Result<&'a [u8]> {
        let end = self
            .offset
            .checked_add(length)
            .context("Policy length overflow")?;
        let value = self
            .bytes
            .get(self.offset..end)
            .context("Truncated policy")?;
        self.offset = end;
        Ok(value)
    }

    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }

    fn integer(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into()?))
    }
}

fn valid_limit(kind: u8, value: u64, deny: bool) -> bool {
    (kind == 2 && value > 0) || ((kind == 1 || (kind == 0 && deny)) && value == 0)
}

/// Decode canonical V3 rules with the CLI's finite transaction and restricted-mode
/// requirements.
pub fn validate_policy(bytes: &[u8]) -> Result<Policy> {
    ensure!(bytes.len() <= 1280, "Policy exceeds 1280 bytes");
    let mut r = Reader { bytes, offset: 0 };
    let version = r.byte()?;
    ensure!(version == 3, "Unsupported policy version");
    let mode = r.byte()?;
    ensure!(
        mode <= 1,
        "Full execution and unknown policy modes are unsupported by the CLI"
    );
    let from = r.integer()?;
    let until = r.integer()?;
    let max_transactions = r.integer()?;
    ensure!(
        from < until && until <= i64::MAX as u64,
        "Invalid policy validity interval"
    );
    ensure!(
        (1..u64::MAX).contains(&max_transactions),
        "Agent grants require finite transaction limits below u64::MAX"
    );
    let mut p = Policy {
        version,
        mode,
        valid_from: from as i64,
        valid_until: until as i64,
        max_transactions,
        token_rules: 0,
        native_kind: 0,
        native_limit: 0,
        selector: 0,
        program_mask: 0,
        token2022_profile: 0,
        token_mints: Vec::new(),
        token_limits: [0; 8],
        unlimited_tokens: false,
        recipients: Vec::new(),
        trusted_rules: Vec::new(),
    };
    if mode == 0 {
        p.native_kind = r.byte()?;
        p.native_limit = r.integer()?;
        ensure!(
            valid_limit(p.native_kind, p.native_limit, true),
            "Invalid native limit"
        );
        p.selector = r.byte()?;
        let mask = r.byte()?;
        p.program_mask = mask;
        p.token_rules = r.byte()? as usize;
        ensure!(
            p.token_rules <= 8 && mask <= 3,
            "Invalid token selector or rule count"
        );
        let rules = r.take(p.token_rules * 42)?;
        let mut actual_mask = 0u8;
        for (i, rule) in rules.as_chunks::<42>().0.iter().enumerate() {
            ensure!(rule[0] <= 1, "Unknown token program");
            if i > 0 {
                ensure!(
                    rules[(i - 1) * 42..(i - 1) * 42 + 33] < rule[..33],
                    "Token rules must be sorted and unique"
                );
            }
            let limit = u64_at(rule, 34);
            ensure!(valid_limit(rule[33], limit, false), "Invalid token limit");
            if rule[33] == 2 {
                p.token_limits[i] = limit;
            }
            if rule[33] == 1 {
                p.unlimited_tokens = true;
            }
            actual_mask |= 1 << rule[0];
            p.token_mints.push((rule[0], rule[1..33].try_into()?));
        }
        ensure!(
            match p.selector {
                0 => p.token_rules == 0 && mask == 0,
                1 => p.token_rules > 0 && mask == actual_mask,
                2 => p.token_rules == 0 && mask != 0,
                _ => false,
            },
            "Token selector, mask and rules do not match"
        );
        let recipient_kind = r.byte()?;
        let recipients = r.byte()? as usize;
        ensure!(
            matches!((recipient_kind, recipients), (0, 0) | (1, 1..=8)),
            "Invalid recipient selector"
        );
        let owners = r.take(recipients * 32)?;
        p.recipients.extend_from_slice(owners.as_chunks::<32>().0);
        for i in 1..recipients {
            ensure!(
                owners[(i - 1) * 32..i * 32] < owners[i * 32..(i + 1) * 32],
                "Recipients must be sorted and unique"
            );
        }
        let profile = r.byte()?;
        ensure!(
            profile <= 2 && (mask & 2 == 0 || profile != 0),
            "Invalid Token2022 profile"
        );
        p.token2022_profile = profile;
        ensure!(
            p.native_kind != 0 || p.selector != 0,
            "Empty direct permission"
        );
    } else {
        let count = r.byte()? as usize;
        ensure!(
            (1..=8).contains(&count),
            "Invalid trusted program rule count"
        );
        let rules = r.take(count * 41)?;
        for (i, rule) in rules.as_chunks::<41>().0.iter().enumerate() {
            let length = rule[32] as usize;
            ensure!(length <= 8, "Program prefix exceeds eight bytes");
            ensure!(
                rule[33 + length..].iter().all(|b| *b == 0),
                "Nonzero program prefix padding"
            );
            if i > 0 {
                ensure!(
                    rules[(i - 1) * 41..i * 41] < rule[..],
                    "Program rules must be sorted and unique"
                );
            }
            for prior in rules[..i * 41].as_chunks::<41>().0 {
                let common = usize::min(prior[32] as usize, length);
                ensure!(
                    prior[..32] != rule[..32] || prior[33..33 + common] != rule[33..33 + common],
                    "Overlapping program prefixes"
                );
            }
            p.trusted_rules
                .push((rule[..32].try_into()?, rule[33..33 + length].to_vec()));
        }
    }
    ensure!(r.offset == bytes.len(), "Trailing policy bytes");
    Ok(p)
}

// These fixed-width reads are only called after the enclosing account or rule
// length has been checked. Policy wire reads use the bounds-checked Reader.
fn u16_at(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(
        bytes[offset..offset + 2]
            .try_into()
            .expect("validated fixed-width record"),
    )
}
fn u64_at(bytes: &[u8], offset: usize) -> u64 {
    u64::from_le_bytes(
        bytes[offset..offset + 8]
            .try_into()
            .expect("validated fixed-width record"),
    )
}
fn i64_at(bytes: &[u8], offset: usize) -> i64 {
    i64::from_le_bytes(
        bytes[offset..offset + 8]
            .try_into()
            .expect("validated fixed-width record"),
    )
}
fn zero(bytes: &[u8], start: usize, end: usize) -> Result<()> {
    ensure!(
        bytes[start..end].iter().all(|b| *b == 0),
        "Nonzero reserved account bytes at {start}..{end}"
    );
    Ok(())
}
fn nonzero(bytes: &[u8], name: &str) -> Result<()> {
    ensure!(bytes.iter().any(|b| *b != 0), "{name} must be nonzero");
    Ok(())
}
fn exact(value: &Value, names: &[&str]) -> Result<()> {
    let object = value.as_object().context("Expected a JSON object")?;
    ensure!(
        object.len() == names.len() && names.iter().all(|key| object.contains_key(*key)),
        "Unexpected or missing binding fields"
    );
    Ok(())
}
fn text<'a>(value: &'a Value, name: &str) -> Result<&'a str> {
    let s = value.as_str().with_context(|| format!("Invalid {name}"))?;
    ensure!(!s.is_empty() && s.len() <= 8192, "Invalid {name}");
    Ok(s)
}
fn base64(value: &Value, length: Option<usize>, name: &str) -> Result<Vec<u8>> {
    let encoded = text(value, name)?;
    let bytes = STANDARD
        .decode(encoded)
        .with_context(|| format!("Invalid {name} base64"))?;
    ensure!(
        STANDARD.encode(&bytes) == encoded && length.is_none_or(|n| bytes.len() == n),
        "Invalid canonical {name} base64 or length"
    );
    Ok(bytes)
}
fn address(value: &Value, name: &str) -> Result<[u8; 32]> {
    let encoded = text(value, name)?;
    let bytes = bs58::decode(encoded)
        .into_vec()
        .with_context(|| format!("Invalid {name}"))?;
    ensure!(
        bytes.len() == 32 && bs58::encode(&bytes).into_string() == encoded,
        "Invalid canonical {name}"
    );
    Ok(bytes.try_into().expect("length checked"))
}
fn compressed(bytes: &[u8]) -> Result<()> {
    ensure!(
        bytes.len() == 33 && matches!(bytes[0], 2 | 3),
        "Expected a compressed P-256 public key"
    );
    p256::PublicKey::from_sec1_bytes(bytes).context("Invalid P-256 public key")?;
    Ok(())
}
fn policy_hash(bytes: &[u8]) -> [u8; 32] {
    let mut hash = Sha256::new();
    Digest::update(&mut hash, POLICY_DOMAIN);
    Digest::update(&mut hash, bytes);
    hash.finalize().into()
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Match both the on-chain ASCII origin profile and the SDK's exact URL origin
/// serialization. In particular default ports, case folding and IPv4 aliases
/// cannot silently change the origin committed in the account.
fn origin_host(origin: &str) -> Result<String> {
    ensure!(
        !origin.is_empty() && origin.len() <= 192 && origin.bytes().all(|b| (33..127).contains(&b)),
        "Origin must be 1..192 printable ASCII bytes"
    );
    let parsed = url::Url::parse(origin).context("Invalid origin")?;
    let host = parsed.host_str().context("Missing origin host")?;
    ensure!(
        host.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
            && !host.starts_with(['.', '-'])
            && !host.ends_with(['.', '-'])
            && !host.contains(".."),
        "Origin host is outside the program profile"
    );
    ensure!(
        parsed.origin().ascii_serialization() == origin
            && parsed.username().is_empty()
            && parsed.password().is_none()
            && (parsed.scheme() == "https"
                || (parsed.scheme() == "http" && matches!(host, "localhost" | "127.0.0.1"))),
        "Origin must be an exact HTTPS or local HTTP origin"
    );
    // URL accepts port 0 but the on-chain parser rejects it.
    ensure!(parsed.port() != Some(0), "Origin port must be positive");
    Ok(host.to_owned())
}

fn origins(bytes: &[u8], mode: u8) -> Result<Vec<String>> {
    let length = u16_at(bytes, 88) as usize;
    ensure!((1..=192).contains(&length), "Invalid account origin length");
    zero(bytes, 90 + length, 282)?;
    let storage =
        std::str::from_utf8(&bytes[90..90 + length]).context("Invalid account origin UTF-8")?;
    let result: Vec<_> = if mode == 1 {
        storage.split('\n').map(str::to_owned).collect()
    } else {
        vec![storage.to_owned()]
    };
    ensure!(
        !result.is_empty() && result.len() <= 8,
        "Invalid account origin count"
    );
    for (i, origin) in result.iter().enumerate() {
        origin_host(origin)?;
        ensure!(!result[..i].contains(origin), "Duplicate account origin");
    }
    Ok(result)
}

/// Validate a complete imported binding against five account data snapshots.
/// The caller must check owners, executable flags, PDA addresses, RPC genesis
/// and program deployment before calling. PDA bumps and addresses are also
/// rederived here to bind their serialized header fields.
pub fn validate_accounts(
    binding: &Value,
    wallet: &[u8],
    signer: &[u8],
    policy: &[u8],
    control: &[u8],
    clock: &[u8],
) -> Result<Value> {
    exact(
        binding,
        &[
            "version",
            "name",
            "publicKey",
            "signerAddress",
            "policyAddress",
            "policyBase64",
            "policyHash",
            "wallet",
        ],
    )?;
    ensure!(
        binding["version"].as_u64() == Some(1),
        "Unsupported agent binding version"
    );
    let name = text(&binding["name"], "agent name")?;
    ensure!(
        !name.trim().is_empty()
            && name.encode_utf16().count() <= 80
            && !name.chars().any(|c| c < '\u{20}' || c == '\u{7f}'),
        "Invalid agent name"
    );
    let w = &binding["wallet"];
    exact(
        w,
        &[
            "walletAddress",
            "address",
            "programAddress",
            "genesisHash",
            "domain",
            "publicKey",
            "algorithm",
            "rpId",
            "origins",
            "network",
        ],
    )?;
    let wallet_address = address(&w["walletAddress"], "wallet address")?;
    let vault_address = address(&w["address"], "vault address")?;
    let program_address = address(&w["programAddress"], "program address")?;
    address(&w["genesisHash"], "genesis hash")?;
    let signer_address = address(&binding["signerAddress"], "signer address")?;
    nonzero(&signer_address, "Signer address")?;
    let policy_address = address(&binding["policyAddress"], "policy address")?;
    ensure!(
        matches!(
            text(&w["network"], "network")?,
            "localnet" | "devnet" | "testnet"
        ),
        "Unsupported network"
    );
    let program = Address::new_from_array(program_address);
    let (vault, vault_bump) =
        Address::try_find_program_address(&[b"vegakey-vault-v1", &wallet_address], &program)
            .context("Invalid vault seeds")?;
    let (grant, grant_bump) = Address::try_find_program_address(
        &[b"vegakey-grant-v1", &wallet_address, &signer_address],
        &program,
    )
    .context("Invalid policy seeds")?;
    let (_, control_bump) =
        Address::try_find_program_address(&[b"vegakey-grants-v1", &wallet_address], &program)
            .context("Invalid control seeds")?;
    ensure!(
        vault.as_ref() == vault_address && grant.as_ref() == policy_address,
        "Noncanonical vault or policy address"
    );
    let domain = base64(&w["domain"], Some(32), "domain")?;
    nonzero(&domain, "Deployment domain")?;
    let rp = text(&w["rpId"], "RP ID")?;
    let rp_hash: [u8; 32] = Sha256::digest(rp.as_bytes()).into();
    let expected_origins = w["origins"].as_array().context("Invalid binding origins")?;
    ensure!(
        (1..=8).contains(&expected_origins.len()),
        "Invalid binding origin count"
    );
    let mut configured_origins = Vec::new();
    for value in expected_origins {
        let origin = text(value, "origin")?;
        let host = origin_host(origin)?;
        ensure!(
            host == rp || host.ends_with(&format!(".{rp}")),
            "Invalid RP/origin binding"
        );
        ensure!(
            !configured_origins.iter().any(|prior| prior == origin),
            "Duplicate binding origin"
        );
        configured_origins.push(origin.to_owned());
    }
    ensure!(
        wallet.len() == WALLET_LEN && &wallet[..8] == b"VGWAL001",
        "Invalid wallet size or magic"
    );
    let root_algorithm = match text(&w["algorithm"], "root algorithm")? {
        "ml-dsa-44" => 0,
        "es256" => 1,
        _ => bail!("Unsupported root algorithm"),
    };
    ensure!(
        wallet[8] == 0
            && wallet[9] == vault_bump
            && wallet[10] <= 1
            && wallet[11] <= 1
            && wallet[12] == root_algorithm
            && wallet[13] <= 1
            && (root_algorithm != 1 || wallet[11] == 1),
        "Invalid wallet header or immutable configuration"
    );
    let nonce = u64_at(wallet, 16);
    ensure!(
        wallet[13] == 0 || nonce != 0,
        "Activated wallet has a zero nonce"
    );
    ensure!(
        wallet[13] == 1,
        "Activate the wallet before managing or using permissions"
    );
    zero(wallet, 14, 16)?;
    zero(wallet, 282, 288)?;
    zero(wallet, 368, 384)?;
    ensure!(
        wallet[24..56] == domain && wallet[56..88] == rp_hash,
        "Wallet domain or RP ID mismatch"
    );
    nonzero(&wallet[56..88], "RP ID hash")?;
    ensure!(
        origins(wallet, wallet[11])? == configured_origins,
        "Wallet origin policy mismatch"
    );
    if wallet[10] == 1 {
        nonzero(&wallet[288..320], "Session key")?;
        nonzero(&wallet[320..352], "Session recipient")?;
    }
    let root_key = base64(
        &w["publicKey"],
        Some(if root_algorithm == 0 { 1312 } else { 33 }),
        "root public key",
    )?;
    if root_algorithm == 1 {
        compressed(&root_key)?;
        ensure!(wallet[384..417] == root_key, "Wallet root key mismatch");
        zero(wallet, 417, WALLET_LEN)?;
    } else {
        let mut hash = Shake256::default();
        Update::update(&mut hash, &root_key);
        let mut identity = [0u8; 64];
        hash.finalize_xof().read(&mut identity);
        ensure!(
            wallet[WALLET_LEN - 64..] == identity,
            "Wallet ML-DSA root identity mismatch"
        );
    }
    let signer_key = base64(&binding["publicKey"], Some(33), "agent public key")?;
    compressed(&signer_key)?;
    ensure!(
        signer.len() == WALLET_LEN && &signer[..8] == b"VGSIG001",
        "Invalid signer size or magic"
    );
    ensure!(
        signer[8] == 0
            && signer[9] == vault_bump
            && signer[10] <= 2
            && signer[11] == 1
            && signer[12] == 1,
        "Invalid ES256 scoped signer header"
    );
    zero(signer, 13, 24)?;
    zero(signer, 282, 288)?;
    zero(signer, 352, 384)?;
    ensure!(
        signer[24..288] == wallet[24..288] && origins(signer, 1)? == configured_origins,
        "Signer copied wallet configuration mismatch"
    );
    ensure!(
        signer[288..320] == wallet_address && signer[320..352] == policy_address,
        "Signer parent or immutable policy pointer mismatch"
    );
    ensure!(signer[384..417] == signer_key, "Signer public key mismatch");
    zero(signer, 417, WALLET_LEN)?;
    ensure!(
        control.len() == 64
            && &control[..8] == b"VGGC0001"
            && control[8] == 1
            && control[9] == control_bump,
        "Invalid permission control header"
    );
    zero(control, 10, 16)?;
    zero(control, 56, 64)?;
    ensure!(
        control[16..48] == wallet_address,
        "Permission control parent mismatch"
    );
    let control_epoch = u64_at(control, 48);
    ensure!(
        policy.len() == 1536
            && &policy[..8] == b"VGGRT001"
            && policy[8] == 1
            && matches!(policy[9], 1 | 2)
            && policy[10] == grant_bump
            && policy[11] == 1
            && policy[15] == 0,
        "Invalid finite ES256 permission state header"
    );
    zero(policy, 240, 256)?;
    let length = u16_at(policy, 12) as usize;
    ensure!(
        (26..=1280).contains(&length),
        "Invalid stored policy length"
    );
    zero(policy, 256 + length, 1536)?;
    let bytes = &policy[256..256 + length];
    let p = validate_policy(bytes)?;
    ensure!(policy[14] == 1, "Invalid finite counter flags");
    ensure!(
        base64(&binding["policyBase64"], None, "policy")? == bytes,
        "Imported canonical policy bytes mismatch"
    );
    let hash = policy_hash(bytes);
    ensure!(
        policy[200..232] == hash && text(&binding["policyHash"], "policy hash")? == hex(&hash),
        "Permission policy hash mismatch"
    );
    ensure!(
        policy[16..48] == wallet_address
            && policy[56..88] == signer_address
            && i64_at(policy, 88) == p.valid_from
            && i64_at(policy, 96) == p.valid_until,
        "Permission immutable fields mismatch"
    );
    let transactions = u64_at(policy, 112);
    zero(policy, 120, 128)?;
    ensure!(
        transactions <= p.max_transactions,
        "Permission counters exceed policy limits"
    );
    let native = u64_at(policy, 128);
    let native_limit = if p.mode == 0 && p.native_kind == 2 {
        p.native_limit
    } else {
        0
    };
    counter(native, native_limit)?;
    let mut tokens = [0u64; 8];
    for (i, remaining) in tokens.iter_mut().enumerate() {
        *remaining = u64_at(policy, 136 + i * 8);
        counter(*remaining, p.token_limits[i])?;
    }
    let enrollment_epoch = u64_at(policy, 232);
    ensure!(
        enrollment_epoch <= control_epoch,
        "Permission enrollment epoch is ahead of control"
    );
    ensure!(clock.len() == 40, "Invalid clock sysvar size");
    let time = i64_at(clock, 32);
    ensure!(time >= 0, "Clock sysvar has a negative time");
    let sequence = u64_at(policy, 104);
    let has_budget = p.mode != 0
        || p.native_kind == 1
        || (p.native_kind == 2 && native > 0)
        || p.selector == 2
        || p.unlimited_tokens
        || tokens.iter().any(|n| *n > 0);
    let executable = has_budget
        && signer[10] == 1
        && policy[9] == 1
        && enrollment_epoch == control_epoch
        && p.valid_from <= time
        && time < p.valid_until
        && sequence < u64::MAX
        && nonce < u64::MAX
        && transactions > 0;
    let result = json!({
        "nonce": nonce.to_string(), "walletNonce": nonce.to_string(), "sequence": sequence.to_string(),
        "signerStatus": (["pending", "active", "revoked"][signer[10] as usize]),
        "policyStatus": if policy[9] == 1 { "active" } else { "revoked" },
        "walletActivated": wallet[13] == 1, "executable": executable,
        "chainTime": time.to_string(), "unixTime": time.to_string(),
        "controlEpoch": control_epoch.to_string(), "enrollmentEpoch": enrollment_epoch.to_string(),
        "grantId": u64_at(policy, 48).to_string(), "policyHash": hex(&hash),
        "mode": if p.mode == 0 { "direct-transfers" } else { "trusted-programs" },
        "validFrom": p.valid_from.to_string(), "validUntil": p.valid_until.to_string(), "expiresAt": p.valid_until.to_string(),
        "policyVersion": p.version,
        "maxTransactions": p.max_transactions.to_string(),
        "remainingTransactions": transactions.to_string(),
        "remainingNative": native.to_string(), "remainingNativeLamports": native.to_string(), "remainingTokens": tokens.map(|n| n.to_string()),
        "tokenRules": p.token_rules,
    });
    Ok(result)
}

fn counter(value: u64, limit: u64) -> Result<()> {
    ensure!(
        (limit == 0 && value == 0) || (limit != 0 && value <= limit),
        "Invalid or unused financial counter"
    );
    Ok(())
}

fn status_count(value: &Value, name: &str) -> Result<u64> {
    if let Some(number) = value.as_u64() {
        return Ok(number);
    }
    let encoded = value
        .as_str()
        .with_context(|| format!("Missing snapshot {name}"))?;
    let number = encoded
        .parse::<u64>()
        .with_context(|| format!("Invalid snapshot {name}"))?;
    ensure!(
        number.to_string() == encoded,
        "Noncanonical snapshot {name}"
    );
    Ok(number)
}

/// Check policy semantics before generating an assertion. The binding and full
/// snapshot must already have passed validate_accounts. Token account contents,
/// owner restrictions, decimals and Token2022 profiles still require on-chain
/// validation through simulation and execution. Wire limits and protected CPI
/// accounts are independently enforced by the instruction encoder.
pub fn validate_calls(
    binding: &Value,
    snapshot: &Value,
    calls: &[solana_instruction::Instruction],
) -> Result<()> {
    ensure!(
        !calls.is_empty() && calls.len() <= 255,
        "Provide 1..255 instructions"
    );
    ensure!(
        snapshot["signerStatus"] == "active" && snapshot["executable"] == true,
        "Scoped permission is inactive, expired, exhausted or has a stale epoch"
    );
    let bytes = base64(&binding["policyBase64"], None, "policy")?;
    let p = validate_policy(&bytes)?;
    ensure!(
        snapshot["policyHash"].as_str() == Some(hex(&policy_hash(&bytes)).as_str()),
        "Snapshot and imported policy do not match"
    );
    ensure!(
        status_count(&snapshot["remainingTransactions"], "remaining transactions")? > 0,
        "Scoped transaction budget is exhausted"
    );
    if p.mode == 1 {
        ensure!(
            calls
                .iter()
                .all(|call| p.trusted_rules.iter().any(|(program, prefix)| call
                    .program_id
                    .as_ref()
                    == program
                    && call.data.starts_with(prefix))),
            "Scoped target or instruction prefix is outside the trusted program policy"
        );
        return Ok(());
    }
    let vault = address(&binding["wallet"]["address"], "vault address")?;
    let spl = address(
        &json!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
        "SPL Token program",
    )?;
    let token2022 = address(
        &json!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"),
        "Token2022 program",
    )?;
    let wrapped = [
        address(
            &json!("So11111111111111111111111111111111111111112"),
            "wrapped SOL mint",
        )?,
        address(
            &json!("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP"),
            "Token2022 wrapped SOL mint",
        )?,
    ];
    let mut native = 0u128;
    let mut tokens = [0u128; 8];
    for call in calls {
        for (index, meta) in call.accounts.iter().enumerate() {
            ensure!(
                !call.accounts[..index]
                    .iter()
                    .any(|prior| prior.pubkey == meta.pubkey),
                "Direct transfer accounts must be unique"
            );
        }
        if call.program_id.as_ref() == [0u8; 32] {
            ensure!(
                call.data.len() == 12
                    && call.data[..4] == 2u32.to_le_bytes()
                    && call.accounts.len() == 2
                    && call.accounts[0].pubkey.as_ref() == vault,
                "Direct permissions require canonical native transfers"
            );
            ensure!(
                call.accounts[0].is_signer
                    && call.accounts[0].is_writable
                    && !call.accounts[1].is_signer
                    && call.accounts[1].is_writable,
                "Direct native transfers require exact signer and writable flags"
            );
            let amount = u64_at(&call.data, 4);
            ensure!(
                amount > 0
                    && p.native_kind != 0
                    && (p.recipients.is_empty()
                        || p.recipients
                            .iter()
                            .any(|owner| call.accounts[1].pubkey.as_ref() == owner)),
                "Native transfer is outside the scoped permission"
            );
            native += u128::from(amount);
        } else {
            let kind = if call.program_id.as_ref() == spl {
                0u8
            } else if call.program_id.as_ref() == token2022 {
                1u8
            } else {
                bail!("Direct permissions require canonical checked token transfers");
            };
            ensure!(
                call.data.len() == 10
                    && call.data[0] == 12
                    && call.accounts.len() == 4
                    && call.accounts[3].pubkey.as_ref() == vault,
                "Direct permissions require canonical checked token transfers"
            );
            ensure!(
                !call.accounts[0].is_signer
                    && call.accounts[0].is_writable
                    && !call.accounts[1].is_signer
                    && !call.accounts[1].is_writable
                    && !call.accounts[2].is_signer
                    && call.accounts[2].is_writable
                    && call.accounts[3].is_signer
                    && !call.accounts[3].is_writable,
                "Direct token transfers require exact signer and writable flags"
            );
            let amount = u64_at(&call.data, 1);
            ensure!(
                amount > 0 && p.selector != 0 && p.program_mask & (1 << kind) != 0,
                "Token transfer is outside the scoped permission"
            );
            let mint = call.accounts[1].pubkey.as_ref();
            if p.selector == 2 {
                ensure!(
                    !wrapped.iter().any(|native_mint| mint == native_mint),
                    "Token program or wrapped SOL requires an explicit scoped mint rule"
                );
            } else {
                let index = p
                    .token_mints
                    .iter()
                    .position(|(program, key)| *program == kind && mint == key)
                    .context("Token mint is outside the scoped permission")?;
                tokens[index] += u128::from(amount);
            }
        }
    }
    if p.native_kind == 2 {
        ensure!(
            native
                <= u128::from(status_count(
                    &snapshot["remainingNative"],
                    "remaining native budget"
                )?),
            "Scoped native budget is exhausted"
        );
    }
    for (i, amount) in tokens.iter().enumerate() {
        if p.token_limits[i] != 0 {
            ensure!(
                *amount
                    <= u128::from(status_count(
                        &snapshot["remainingTokens"][i],
                        "remaining token budget"
                    )?),
                "Scoped token budget is exhausted"
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use solana_instruction::{AccountMeta, Instruction};

    fn native_call(f: &Fixture, amount: u64) -> Instruction {
        Instruction {
            program_id: Address::new_from_array([0; 32]),
            accounts: vec![
                AccountMeta::new(
                    Address::new_from_array(
                        address(&f.binding["wallet"]["address"], "vault").unwrap(),
                    ),
                    true,
                ),
                AccountMeta::new(Address::new_from_array([9; 32]), false),
            ],
            data: [2u32.to_le_bytes().as_slice(), &amount.to_le_bytes()].concat(),
        }
    }

    fn token_call(f: &Fixture, amount: u64) -> Instruction {
        Instruction {
            program_id: Address::new_from_array(
                address(
                    &json!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
                    "token program",
                )
                .unwrap(),
            ),
            accounts: vec![
                AccountMeta::new(Address::new_from_array([8; 32]), false),
                AccountMeta::new_readonly(Address::new_from_array([7; 32]), false),
                AccountMeta::new(Address::new_from_array([9; 32]), false),
                AccountMeta::new_readonly(
                    Address::new_from_array(
                        address(&f.binding["wallet"]["address"], "vault").unwrap(),
                    ),
                    true,
                ),
            ],
            data: [&[12], amount.to_le_bytes().as_slice(), &[6]].concat(),
        }
    }

    fn header(mode: u8) -> Vec<u8> {
        let mut bytes = vec![3, mode];
        for value in [10u64, 1000, 10] {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        bytes
    }

    fn direct() -> Vec<u8> {
        let mut bytes = header(0);
        bytes.push(2); // Capped native SOL.
        bytes.extend_from_slice(&500u64.to_le_bytes());
        bytes.extend_from_slice(&[1, 1, 1, 0]); // Exact, SPL mask, one SPL rule.
        bytes.extend_from_slice(&[7; 32]);
        bytes.push(2);
        bytes.extend_from_slice(&700u64.to_le_bytes());
        bytes.extend_from_slice(&[0, 0, 0]); // Any recipient, no entries, no Token2022.
        bytes
    }

    fn trusted(rules: &[(u8, &[u8])]) -> Vec<u8> {
        let mut bytes = header(1);
        bytes.push(rules.len() as u8);
        for (program, prefix) in rules {
            bytes.extend_from_slice(&[*program; 32]);
            bytes.push(prefix.len() as u8);
            bytes.extend_from_slice(prefix);
            bytes.resize(bytes.len() + 8 - prefix.len(), 0);
        }
        bytes
    }

    #[test]
    fn describes_configured_direct_limits() {
        let p = validate_policy(&direct()).unwrap();
        assert_eq!(
            p.describe(),
            json!({
                "version": 3, "mode": "direct", "validFrom": "10", "validUntil": "1000",
                "maxTransactions": "10", "native": {"kind": "limited", "limit": "500"},
                "tokens": {"selector": "listed", "programMask": 1, "token2022Profile": 0, "rules": [{
                    "tokenProgram": "spl-token", "mint": bs58::encode([7; 32]).into_string(),
                    "kind": "limited", "limit": "700"
                }]}, "recipients": [], "trustedPrograms": []
            })
        );
        let mut p = p;
        p.native_kind = 1;
        p.native_limit = 0;
        p.token_limits[0] = 0;
        p.token_mints[0].0 = 1;
        p.program_mask = 2;
        p.recipients.push([9; 32]);
        let description = p.describe();
        assert_eq!(
            description["native"],
            json!({"kind":"unlimited", "limit":"0"})
        );
        assert_eq!(description["tokens"]["rules"][0]["kind"], "unlimited");
        assert_eq!(
            description["tokens"]["rules"][0]["tokenProgram"],
            "token-2022"
        );
        assert_eq!(
            description["recipients"],
            json!([bs58::encode([9; 32]).into_string()])
        );
        p.selector = 2;
        p.token_mints.clear();
        assert_eq!(p.describe()["tokens"]["selector"], "all");
        for profile in [1, 2] {
            let mut bytes = direct();
            *bytes.last_mut().unwrap() = profile;
            assert_eq!(
                validate_policy(&bytes).unwrap().describe()["tokens"]["token2022Profile"],
                profile
            );
        }
    }

    #[test]
    fn describes_trusted_program_prefixes() {
        let p = validate_policy(&trusted(&[(8, &[0, 255])])).unwrap();
        let description = p.describe();
        assert_eq!(description["mode"], "trustedPrograms");
        assert_eq!(description["native"], json!({"kind":"denied", "limit":"0"}));
        assert_eq!(
            description["tokens"],
            json!({"selector":"none", "programMask":0, "token2022Profile":0, "rules":[]})
        );
        assert_eq!(
            description["trustedPrograms"],
            json!([{
                "programId":bs58::encode([8; 32]).into_string(), "dataPrefixBase64":"AP8="
            }])
        );
    }

    fn put(bytes: &mut [u8], offset: usize, value: u64) {
        bytes[offset..offset + 8].copy_from_slice(&value.to_le_bytes());
    }

    struct Fixture {
        binding: Value,
        wallet: Vec<u8>,
        signer: Vec<u8>,
        policy: Vec<u8>,
        control: Vec<u8>,
        clock: Vec<u8>,
    }

    impl Fixture {
        fn new() -> Self {
            let program = Address::new_from_array([1; 32]);
            let wallet_address = [2; 32];
            let signer_address = [3; 32];
            let (vault, vault_bump) =
                Address::find_program_address(&[b"vegakey-vault-v1", &wallet_address], &program);
            let (policy_address, policy_bump) = Address::find_program_address(
                &[b"vegakey-grant-v1", &wallet_address, &signer_address],
                &program,
            );
            let (_, control_bump) =
                Address::find_program_address(&[b"vegakey-grants-v1", &wallet_address], &program);
            // SEC1 compressed even-Y negation of the P-256 generator.
            // Its signing scalar is the group order minus one.
            let key = [
                2, 0x6b, 0x17, 0xd1, 0xf2, 0xe1, 0x2c, 0x42, 0x47, 0xf8, 0xbc, 0xe6, 0xe5, 0x63,
                0xa4, 0x40, 0xf2, 0x77, 0x03, 0x7d, 0x81, 0x2d, 0xeb, 0x33, 0xa0, 0xf4, 0xa1, 0x39,
                0x45, 0xd8, 0x98, 0xc2, 0x96,
            ];
            let origin = "https://account.example.com";
            let rp = "example.com";
            let mut wallet = vec![0; WALLET_LEN];
            wallet[..8].copy_from_slice(b"VGWAL001");
            wallet[9] = vault_bump;
            wallet[11..14].copy_from_slice(&[1, 1, 1]);
            put(&mut wallet, 16, 9_007_199_254_740_993); // Deliberately exceeds JS safe integer.
            wallet[24..56].fill(4);
            wallet[56..88].copy_from_slice(&Sha256::digest(rp.as_bytes()));
            wallet[88..90].copy_from_slice(&(origin.len() as u16).to_le_bytes());
            wallet[90..90 + origin.len()].copy_from_slice(origin.as_bytes());
            wallet[384..417].copy_from_slice(&key);
            let mut signer = wallet.clone();
            signer[..8].copy_from_slice(b"VGSIG001");
            signer[10] = 1;
            signer[13..24].fill(0);
            signer[288..320].copy_from_slice(&wallet_address);
            signer[320..352].copy_from_slice(policy_address.as_ref());
            let mut control = vec![0; 64];
            control[..8].copy_from_slice(b"VGGC0001");
            control[8] = 1;
            control[9] = control_bump;
            control[16..48].copy_from_slice(&wallet_address);
            put(&mut control, 48, 4);
            let bytes = direct();
            let hash = policy_hash(&bytes);
            let mut policy = vec![0; 1536];
            policy[..8].copy_from_slice(b"VGGRT001");
            policy[8..12].copy_from_slice(&[1, 1, policy_bump, 1]);
            policy[12..14].copy_from_slice(&(bytes.len() as u16).to_le_bytes());
            policy[14] = 1;
            policy[16..48].copy_from_slice(&wallet_address);
            put(&mut policy, 48, 123);
            policy[56..88].copy_from_slice(&signer_address);
            put(&mut policy, 88, 10);
            put(&mut policy, 96, 1000);
            put(&mut policy, 104, 8);
            put(&mut policy, 112, 9);
            put(&mut policy, 128, 400);
            put(&mut policy, 136, 600);
            policy[200..232].copy_from_slice(&hash);
            put(&mut policy, 232, 4);
            policy[256..256 + bytes.len()].copy_from_slice(&bytes);
            let mut clock = vec![0; 40];
            put(&mut clock, 32, 100);
            let binding = json!({
                "version": 1, "name": "Agent", "publicKey": STANDARD.encode(key),
                "signerAddress": bs58::encode(signer_address).into_string(),
                "policyAddress": policy_address.to_string(), "policyBase64": STANDARD.encode(&bytes), "policyHash": hex(&hash),
                "wallet": {
                    "walletAddress": bs58::encode(wallet_address).into_string(), "address": vault.to_string(),
                    "programAddress": program.to_string(), "genesisHash": bs58::encode([5; 32]).into_string(),
                    "domain": STANDARD.encode([4; 32]), "publicKey": STANDARD.encode(key), "algorithm": "es256",
                    "rpId": rp, "origins": [origin], "network": "devnet"
                }
            });
            Self {
                binding,
                wallet,
                signer,
                policy,
                control,
                clock,
            }
        }

        fn check(&self) -> Result<Value> {
            validate_accounts(
                &self.binding,
                &self.wallet,
                &self.signer,
                &self.policy,
                &self.control,
                &self.clock,
            )
        }

        fn set_policy(&mut self, bytes: &[u8]) {
            let p = validate_policy(bytes).unwrap();
            let hash = policy_hash(bytes);
            self.binding["policyBase64"] = json!(STANDARD.encode(bytes));
            self.binding["policyHash"] = json!(hex(&hash));
            self.policy[12..14].copy_from_slice(&(bytes.len() as u16).to_le_bytes());
            put(&mut self.policy, 88, p.valid_from as u64);
            put(&mut self.policy, 96, p.valid_until as u64);
            self.policy[112..200].fill(0);
            put(&mut self.policy, 112, p.max_transactions);
            self.policy[14] = 1;
            if p.native_kind == 2 {
                put(&mut self.policy, 128, p.native_limit);
            }
            for (i, limit) in p.token_limits.into_iter().enumerate() {
                put(&mut self.policy, 136 + i * 8, limit);
            }
            self.policy[200..232].copy_from_slice(&hash);
            self.policy[256..].fill(0);
            self.policy[256..256 + bytes.len()].copy_from_slice(bytes);
        }
    }

    #[test]
    fn canonical_modes_and_full_width_limits() {
        let mut bytes = direct();
        put(&mut bytes, 18, u64::MAX - 1);
        let p = validate_policy(&bytes).unwrap();
        assert_eq!(
            (p.mode, p.valid_from, p.valid_until, p.token_rules),
            (0, 10, 1000, 1)
        );
        assert_eq!(p.max_transactions, u64::MAX - 1);
        assert_eq!(
            validate_policy(&trusted(&[(1, &[3]), (1, &[1, 2]), (2, &[])]))
                .unwrap()
                .mode,
            1
        );
    }

    #[test]
    fn policy_rejects_every_truncation_and_trailing_bytes() {
        for bytes in [direct(), trusted(&[(1, &[1, 2])])] {
            for end in 0..bytes.len() {
                assert!(
                    validate_policy(&bytes[..end]).is_err(),
                    "accepted truncation {end}"
                );
            }
            let mut trailing = bytes;
            trailing.push(0);
            assert!(validate_policy(&trailing).is_err());
        }
        assert!(validate_policy(&vec![0; 1281]).is_err());
    }

    #[test]
    fn v3_has_no_instruction_cap_and_retains_transaction_and_financial_authority() {
        for bytes in [direct(), trusted(&[(1, &[7])])] {
            let p = validate_policy(&bytes).unwrap();
            assert_eq!(p.version, 3);
            assert_eq!(p.max_transactions, 10);
            let mut f = Fixture::new();
            f.set_policy(&bytes);
            let snapshot = f.check().unwrap();
            assert_eq!(snapshot["policyVersion"], 3);
            assert_eq!(snapshot["maxTransactions"], "10");
            assert_eq!(snapshot["remainingTransactions"], "10");
            assert!(snapshot.get("maxInstructions").is_none());
            assert!(snapshot.get("remainingInstructions").is_none());
            assert!(snapshot.get("maxInstructionsPerTransaction").is_none());
            assert_eq!(snapshot["executable"], true);
            let call = if p.mode == 0 {
                native_call(&f, 1)
            } else {
                Instruction {
                    program_id: Address::new_from_array([1; 32]),
                    accounts: vec![],
                    data: vec![7],
                }
            };
            assert!(validate_calls(&f.binding, &snapshot, &vec![call.clone(); 255]).is_ok());
            assert!(validate_calls(&f.binding, &snapshot, &vec![call; 256]).is_err());
            put(&mut f.policy, 112, 0);
            let exhausted = f.check().unwrap();
            assert_eq!(exhausted["executable"], false);
            assert!(validate_calls(&f.binding, &exhausted, &[native_call(&f, 1)]).is_err());
            put(&mut f.policy, 112, 11);
            assert!(f.check().is_err());
            put(&mut f.policy, 112, 10);
            put(&mut f.policy, 120, 1);
            assert!(f.check().is_err()); // Reserved counter storage must stay zero.
            put(&mut f.policy, 120, 0);
            f.policy[14] = 3;
            assert!(f.check().is_err()); // Only the transaction counter flag is supported.
            for value in [0, u64::MAX] {
                let mut invalid = bytes.clone();
                put(&mut invalid, 18, value);
                assert!(validate_policy(&invalid).is_err());
            }
        }
        let mut f = Fixture::new();
        f.set_policy(&direct());
        assert!(validate_calls(&f.binding, &f.check().unwrap(), &[native_call(&f, 501)]).is_err());
    }

    #[test]
    fn policy_rejects_old_and_unknown_version_tags() {
        for version in [0, 1, 2, 4, 255] {
            for mut bytes in [direct(), trusted(&[(1, &[7])])] {
                bytes[0] = version;
                assert!(
                    validate_policy(&bytes).is_err(),
                    "accepted version {version}"
                );
            }
        }
    }

    #[test]
    fn policy_rejects_unbounded_modes_and_invalid_intervals() {
        assert!(validate_policy(&header(2)).is_err());
        for (offset, value) in [
            (2, 1000),
            (2, u64::MAX),
            (10, i64::MAX as u64 + 1),
            (18, 0),
            (18, u64::MAX),
        ] {
            let mut bytes = direct();
            put(&mut bytes, offset, value);
            assert!(
                validate_policy(&bytes).is_err(),
                "accepted offset {offset}, value {value}"
            );
        }
    }

    #[test]
    fn policy_rejects_inconsistent_direct_selectors_and_limits() {
        for (offset, value) in [
            (26, 3),
            (35, 0),
            (35, 2),
            (36, 0),
            (36, 2),
            (37, 9),
            (38, 2),
            (71, 0),
            (80, 1),
            (81, 1),
            (82, 3),
        ] {
            let mut bytes = direct();
            bytes[offset] = value;
            assert!(
                validate_policy(&bytes).is_err(),
                "accepted malformed direct byte {offset}={value}"
            );
        }
        for offset in [27, 72] {
            let mut bytes = direct();
            put(&mut bytes, offset, 0);
            assert!(validate_policy(&bytes).is_err());
        }
        let mut bytes = direct();
        bytes[36] = 2;
        bytes[38] = 1;
        assert!(validate_policy(&bytes).is_err()); // Token2022 requires an explicit profile.
        bytes[82] = 1;
        assert!(validate_policy(&bytes).is_ok());
    }

    #[test]
    fn program_rules_reject_padding_sorting_duplicates_and_all_prefix_overlap() {
        for bytes in [
            trusted(&[(1, &[]), (1, &[1])]),
            trusted(&[(1, &[1]), (1, &[1, 2])]),
            trusted(&[(1, &[1]), (1, &[1])]),
            trusted(&[(2, &[1]), (1, &[2])]),
        ] {
            assert!(validate_policy(&bytes).is_err());
        }
        let mut bytes = trusted(&[(1, &[1])]);
        bytes[61] = 1; // Nonzero byte after the one-byte prefix.
        assert!(validate_policy(&bytes).is_err());
    }

    #[test]
    fn direct_mints_and_recipients_require_strict_lexicographic_order() {
        let mut bytes = direct();
        let second = bytes[38..80].to_vec();
        bytes.splice(80..80, second);
        bytes[37] = 2;
        assert!(validate_policy(&bytes).is_err()); // Identical program and mint.
        bytes[81..113].fill(8);
        assert!(validate_policy(&bytes).is_ok());
        bytes[39..71].fill(9);
        assert!(validate_policy(&bytes).is_err()); // Descending mint order.

        let mut bytes = direct();
        bytes.truncate(80);
        bytes.extend_from_slice(&[1, 2]);
        bytes.extend_from_slice(&[3; 32]);
        bytes.extend_from_slice(&[4; 32]);
        bytes.push(0);
        assert!(validate_policy(&bytes).is_ok());
        bytes[114..146].fill(3);
        assert!(validate_policy(&bytes).is_err()); // Duplicate owner.
        bytes[114..146].fill(2);
        assert!(validate_policy(&bytes).is_err()); // Descending owner order.
    }

    #[test]
    fn snapshot_exposes_exact_shared_and_scoped_nonces() {
        let result = Fixture::new().check().unwrap();
        assert_eq!(result["nonce"], "9007199254740993");
        assert_eq!(result["walletNonce"], "9007199254740993");
        assert_eq!(result["sequence"], "8");
        assert_eq!(result["signerStatus"], "active");
        assert_eq!(result["remainingTokens"][0], "600");
        assert_eq!(result["remainingNativeLamports"], "400");
        assert_eq!(result["expiresAt"], "1000");
        assert_eq!(result["executable"], true);
    }

    #[test]
    fn call_preflight_checks_state_hash_instruction_count_and_native_aggregate() {
        let f = Fixture::new();
        let snapshot = f.check().unwrap();
        assert!(validate_calls(&f.binding, &snapshot, &[native_call(&f, 400)]).is_ok());
        assert!(validate_calls(
            &f.binding,
            &snapshot,
            &[native_call(&f, 200), native_call(&f, 200)]
        )
        .is_ok());
        assert!(validate_calls(
            &f.binding,
            &snapshot,
            &[native_call(&f, 200), native_call(&f, 201)]
        )
        .is_err());
        assert!(validate_calls(
            &f.binding,
            &snapshot,
            &[native_call(&f, u64::MAX), native_call(&f, u64::MAX)]
        )
        .is_err());
        assert!(validate_calls(&f.binding, &snapshot, &[]).is_err());
        let mut invalid = snapshot.clone();
        invalid["executable"] = json!(false);
        assert!(validate_calls(&f.binding, &invalid, &[native_call(&f, 1)]).is_err());
        invalid = snapshot.clone();
        invalid["policyHash"] = json!("bad");
        assert!(validate_calls(&f.binding, &invalid, &[native_call(&f, 1)]).is_err());
    }

    #[test]
    fn call_preflight_native_requires_canonical_shape_and_recipient() {
        let mut f = Fixture::new();
        let snapshot = f.check().unwrap();
        for variant in 0..8 {
            let mut call = native_call(&f, 1);
            match variant {
                0 => call.data[0] = 3,
                1 => call.data.push(0),
                2 => {
                    call.accounts.pop();
                }
                3 => call.accounts[0].pubkey = Address::new_from_array([8; 32]),
                4 => call.accounts[0].is_signer = false,
                5 => call.accounts[1].is_signer = true,
                6 => call.accounts[1].is_writable = false,
                _ => call.accounts[1].pubkey = call.accounts[0].pubkey,
            }
            assert!(
                validate_calls(&f.binding, &snapshot, &[call]).is_err(),
                "native variant {variant}"
            );
        }
        assert!(validate_calls(&f.binding, &snapshot, &[native_call(&f, 0)]).is_err());
        let mut bytes = direct();
        bytes.truncate(80);
        bytes.extend_from_slice(&[1, 1]);
        bytes.extend_from_slice(&[9; 32]);
        bytes.push(0);
        f.set_policy(&bytes);
        let snapshot = f.check().unwrap();
        assert!(validate_calls(&f.binding, &snapshot, &[native_call(&f, 1)]).is_ok());
        let mut outside = native_call(&f, 1);
        outside.accounts[1].pubkey = Address::new_from_array([10; 32]);
        assert!(validate_calls(&f.binding, &snapshot, &[outside]).is_err());
        bytes[26] = 0;
        put(&mut bytes, 27, 0);
        f.set_policy(&bytes);
        assert!(validate_calls(&f.binding, &f.check().unwrap(), &[native_call(&f, 1)]).is_err());
    }

    #[test]
    fn call_preflight_trusted_rules_require_target_and_complete_prefix() {
        let mut f = Fixture::new();
        f.set_policy(&trusted(&[(1, &[7, 8]), (2, &[])]));
        let snapshot = f.check().unwrap();
        let allowed = Instruction {
            program_id: Address::new_from_array([1; 32]),
            accounts: vec![],
            data: vec![7, 8, 9],
        };
        assert!(validate_calls(&f.binding, &snapshot, std::slice::from_ref(&allowed)).is_ok());
        let mut denied = allowed.clone();
        denied.data = vec![7];
        assert!(validate_calls(&f.binding, &snapshot, &[denied]).is_err());
        let mut denied = allowed.clone();
        denied.data[1] = 9;
        assert!(validate_calls(&f.binding, &snapshot, &[denied]).is_err());
        let mut denied = allowed;
        denied.program_id = Address::new_from_array([3; 32]);
        assert!(validate_calls(&f.binding, &snapshot, &[denied]).is_err());
        let any_data = Instruction {
            program_id: Address::new_from_array([2; 32]),
            accounts: vec![],
            data: vec![],
        };
        assert!(validate_calls(&f.binding, &snapshot, &[any_data]).is_ok());
    }

    #[test]
    fn call_preflight_token_shape_mint_program_and_aggregate_limits() {
        let f = Fixture::new();
        let snapshot = f.check().unwrap();
        assert!(validate_calls(
            &f.binding,
            &snapshot,
            &[token_call(&f, 300), token_call(&f, 300)]
        )
        .is_ok());
        assert!(validate_calls(
            &f.binding,
            &snapshot,
            &[token_call(&f, 300), token_call(&f, 301)]
        )
        .is_err());
        assert!(validate_calls(&f.binding, &snapshot, &[token_call(&f, 0)]).is_err());
        for variant in 0..10 {
            let mut call = token_call(&f, 1);
            match variant {
                0 => call.data[0] = 3,
                1 => call.data.push(0),
                2 => {
                    call.accounts.pop();
                }
                3 => call.accounts[3].pubkey = Address::new_from_array([10; 32]),
                4 => call.accounts[0].is_signer = true,
                5 => call.accounts[1].is_writable = true,
                6 => call.accounts[3].is_writable = true,
                7 => call.accounts[1].pubkey = Address::new_from_array([10; 32]),
                8 => call.program_id = Address::new_from_array([10; 32]),
                _ => call.accounts[2].pubkey = call.accounts[0].pubkey,
            }
            assert!(
                validate_calls(&f.binding, &snapshot, &[call]).is_err(),
                "token variant {variant}"
            );
        }
    }

    #[test]
    fn call_preflight_wildcard_excludes_both_wrapped_mints_but_exact_allows_them() {
        let mut f = Fixture::new();
        let mut bytes = header(0);
        bytes.push(0);
        bytes.extend_from_slice(&0u64.to_le_bytes());
        bytes.extend_from_slice(&[2, 3, 0, 0, 0, 1]);
        f.set_policy(&bytes);
        let token2022 = Address::new_from_array(
            address(
                &json!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"),
                "program",
            )
            .unwrap(),
        );
        let snapshot = f.check().unwrap();
        assert!(validate_calls(
            &f.binding,
            &snapshot,
            &[token_call(&f, u64::MAX), token_call(&f, u64::MAX)]
        )
        .is_ok());
        let mut token2022_call = token_call(&f, 1);
        token2022_call.program_id = token2022;
        assert!(validate_calls(&f.binding, &snapshot, &[token2022_call]).is_ok());
        for mint in [
            "So11111111111111111111111111111111111111112",
            "9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP",
        ] {
            let mint_key = address(&json!(mint), "mint").unwrap();
            let mut call = token_call(&f, 1);
            call.accounts[1].pubkey = Address::new_from_array(mint_key);
            assert!(validate_calls(&f.binding, &snapshot, std::slice::from_ref(&call)).is_err());
            let mut exact = direct();
            exact[39..71].copy_from_slice(&mint_key);
            f.set_policy(&exact);
            assert!(validate_calls(&f.binding, &f.check().unwrap(), &[call]).is_ok());
        }
        bytes[36] = 1; // Wildcard SPL only.
        bytes[40] = 0;
        f.set_policy(&bytes);
        let mut call = token_call(&f, 1);
        call.program_id = token2022;
        assert!(validate_calls(&f.binding, &f.check().unwrap(), &[call]).is_err());
    }

    #[test]
    fn call_preflight_unlimited_amount_aggregates_do_not_wrap() {
        let mut f = Fixture::new();
        let mut bytes = direct();
        bytes[26] = 1;
        put(&mut bytes, 27, 0);
        bytes[71] = 1;
        put(&mut bytes, 72, 0);
        f.set_policy(&bytes);
        let snapshot = f.check().unwrap();
        assert!(validate_calls(
            &f.binding,
            &snapshot,
            &[native_call(&f, u64::MAX), native_call(&f, u64::MAX)]
        )
        .is_ok());
        assert!(validate_calls(
            &f.binding,
            &snapshot,
            &[token_call(&f, u64::MAX), token_call(&f, u64::MAX)]
        )
        .is_ok());
    }

    #[test]
    fn snapshot_rejects_corrupt_headers_reserved_bytes_and_padding() {
        for (account, offsets) in [
            (
                0,
                vec![
                    0,
                    8,
                    9,
                    10,
                    11,
                    12,
                    13,
                    14,
                    15,
                    282,
                    287,
                    368,
                    383,
                    417,
                    WALLET_LEN - 1,
                ],
            ),
            (
                1,
                vec![
                    0,
                    8,
                    9,
                    10,
                    11,
                    12,
                    13,
                    23,
                    282,
                    287,
                    352,
                    383,
                    417,
                    WALLET_LEN - 1,
                ],
            ),
            (2, vec![0, 8, 9, 10, 11, 14, 15, 240, 255, 1535]),
            (3, vec![0, 8, 9, 10, 15, 56, 63]),
        ] {
            for offset in offsets {
                let mut f = Fixture::new();
                let bytes = match account {
                    0 => &mut f.wallet,
                    1 => &mut f.signer,
                    2 => &mut f.policy,
                    _ => &mut f.control,
                };
                // Change every byte, including canonical bumps that may be 255.
                // The high bit also makes each small header enum invalid.
                bytes[offset] ^= 128;
                assert!(
                    f.check().is_err(),
                    "accepted account {account} corrupt byte {offset}"
                );
            }
        }
        for account in 0..5 {
            let mut f = Fixture::new();
            match account {
                0 => &mut f.wallet,
                1 => &mut f.signer,
                2 => &mut f.policy,
                3 => &mut f.control,
                _ => &mut f.clock,
            }
            .pop();
            assert!(f.check().is_err());
        }
    }

    #[test]
    fn snapshot_rejects_binding_pointer_hash_and_counter_mismatches() {
        for (account, offset) in [
            (0, 24),
            (0, 56),
            (0, 90),
            (0, 384),
            (1, 24),
            (1, 56),
            (1, 90),
            (1, 288),
            (1, 320),
            (1, 384),
            (2, 16),
            (2, 56),
            (2, 88),
            (2, 96),
            (2, 200),
            (2, 256),
            (3, 16),
        ] {
            let mut f = Fixture::new();
            let bytes = match account {
                0 => &mut f.wallet,
                1 => &mut f.signer,
                2 => &mut f.policy,
                _ => &mut f.control,
            };
            bytes[offset] ^= 1;
            assert!(
                f.check().is_err(),
                "accepted account {account} mismatched byte {offset}"
            );
        }
        for (offset, value) in [
            (112, 11),
            (120, 21),
            (128, 501),
            (136, 701),
            (144, 1),
            (232, 5),
        ] {
            let mut f = Fixture::new();
            put(&mut f.policy, offset, value);
            assert!(f.check().is_err(), "accepted invalid counter at {offset}");
        }
        for field in ["publicKey", "policyBase64", "policyHash"] {
            let mut f = Fixture::new();
            f.binding[field] = json!(format!("{}=", f.binding[field].as_str().unwrap()));
            assert!(f.check().is_err());
        }
        let mut f = Fixture::new();
        f.binding["unexpected"] = json!(true);
        assert!(f.check().is_err());
    }

    #[test]
    fn financial_counter_zero_distinguishes_unlimited_from_exhausted() {
        let mut f = Fixture::new();
        put(&mut f.policy, 128, 0);
        put(&mut f.policy, 136, 0);
        assert_eq!(f.check().unwrap()["executable"], false);

        let mut bytes = direct();
        bytes[71] = 1;
        put(&mut bytes, 72, 0); // Exact mint is unlimited, serialized counter is zero.
        f.set_policy(&bytes);
        put(&mut f.policy, 128, 0);
        assert_eq!(f.check().unwrap()["executable"], true);
        put(&mut f.policy, 136, 1);
        assert!(f.check().is_err());

        f.set_policy(&trusted(&[(1, &[7])]));
        assert_eq!(f.check().unwrap()["executable"], true);
        put(&mut f.policy, 128, 1);
        assert!(f.check().is_err());
        put(&mut f.policy, 128, 0);
        put(&mut f.policy, 136, 1);
        assert!(f.check().is_err());

        let mut wildcard = header(0);
        wildcard.push(0); // Denied native SOL, all supported SPL tokens.
        wildcard.extend_from_slice(&0u64.to_le_bytes());
        wildcard.extend_from_slice(&[2, 1, 0, 0, 0, 0]);
        f.set_policy(&wildcard);
        assert_eq!(f.check().unwrap()["executable"], true);
        put(&mut f.policy, 136, 1);
        assert!(f.check().is_err());
    }

    #[test]
    fn parent_activation_nonce_and_active_session_fields_are_validated() {
        let mut f = Fixture::new();
        f.wallet[13] = 0;
        assert!(f.check().is_err());
        f.wallet[13] = 1;
        put(&mut f.wallet, 16, 0);
        assert!(f.check().is_err());
        put(&mut f.wallet, 16, 1);
        f.wallet[10] = 1;
        assert!(f.check().is_err());
        f.wallet[288..320].fill(7);
        assert!(f.check().is_err());
        f.wallet[320..352].fill(8);
        assert!(f.check().is_ok());
    }

    #[test]
    fn snapshot_distinguishes_valid_inactive_states_from_corruption() {
        for (kind, value) in [
            (0, 0),
            (0, 2),
            (1, 2),
            (2, 3),
            (3, 1000),
            (4, 0),
            (6, u64::MAX),
            (7, u64::MAX),
        ] {
            let mut f = Fixture::new();
            match kind {
                0 => f.signer[10] = value as u8,
                1 => f.policy[9] = value as u8,
                2 => put(&mut f.policy, 232, value),
                3 => put(&mut f.clock, 32, value),
                4 => put(&mut f.policy, 112, value),
                6 => put(&mut f.policy, 104, value),
                _ => put(&mut f.wallet, 16, value),
            }
            assert_eq!(f.check().unwrap()["executable"], false, "kind {kind}");
        }
        let mut f = Fixture::new();
        put(&mut f.clock, 32, 9);
        assert_eq!(f.check().unwrap()["executable"], false);
        put(&mut f.clock, 32, 10);
        assert_eq!(f.check().unwrap()["executable"], true);
        put(&mut f.clock, 32, 999);
        assert_eq!(f.check().unwrap()["executable"], true);
        put(&mut f.clock, 32, u64::MAX);
        assert!(f.check().is_err());
    }

    #[test]
    fn ml_dsa_root_identity_is_bound_to_raw_imported_key() {
        let mut f = Fixture::new();
        let key = vec![6; 1312];
        f.binding["wallet"]["algorithm"] = json!("ml-dsa-44");
        f.binding["wallet"]["publicKey"] = json!(STANDARD.encode(&key));
        f.wallet[12] = 0;
        f.wallet[384..].fill(0);
        let mut hash = Shake256::default();
        Update::update(&mut hash, &key);
        hash.finalize_xof().read(&mut f.wallet[WALLET_LEN - 64..]);
        assert!(f.check().is_ok());
        f.wallet[WALLET_LEN - 1] ^= 1;
        assert!(f.check().is_err());
    }

    #[test]
    fn origins_match_program_profile_and_exact_url_serialization() {
        for origin in [
            "https://example.com",
            "https://example.com:8443",
            "http://localhost",
            "http://127.0.0.1:8899",
        ] {
            assert!(origin_host(origin).is_ok(), "rejected {origin}");
        }
        for origin in [
            "https://example.com/",
            "https://EXAMPLE.com",
            "https://example.com:443",
            "https://example.com:0",
            "https://example.com:08443",
            "https://example.com:",
            "https://user@example.com",
            "https://example.com?x=1",
            "https://.example.com",
            "https://example..com",
            "http://example.com",
            "http://[::1]",
            "http://127.1",
            "https://example.com\n",
            "https://example.com:65536",
        ] {
            assert!(origin_host(origin).is_err(), "accepted {origin}");
        }
    }
}
