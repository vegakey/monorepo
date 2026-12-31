//! Exact v1 transaction and wallet authorization wire format. No JavaScript runtime.
use crate::{addr, b64, exact, string};
use anyhow::{bail, ensure, Context, Result};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use ed25519_dalek::{Signer as _, SigningKey as Payer};
use p256::ecdsa::{Signature, SigningKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use vegakey_passkey_wallet_client::{instructions::*, types::AuthorizationEs256};

pub const SYSVAR: &str = "Sysvar1nstructions1111111111111111111111111";
pub fn hash(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}
pub fn meta(key: Address, writable: bool) -> AccountMeta {
    if writable {
        AccountMeta::new(key, false)
    } else {
        AccountMeta::new_readonly(key, false)
    }
}

pub fn payer(v: &Value) -> Result<Payer> {
    let list = v.as_array().ok_or_else(|| {
        anyhow::anyhow!("Expected a private Solana payer keypair JSON array with 64 bytes.")
    })?;
    ensure!(list.len() == 64, "Expected 64 payer keypair bytes.");
    let bytes = list
        .iter()
        .map(|v| {
            v.as_u64()
                .filter(|n| *n < 256)
                .map(|n| n as u8)
                .ok_or_else(|| anyhow::anyhow!("Invalid payer keypair byte."))
        })
        .collect::<Result<Vec<_>>>()?;
    let key = Payer::from_bytes(bytes[..32].try_into()?);
    ensure!(
        key.verifying_key().as_bytes() == &bytes[32..],
        "Payer private and public keys do not match."
    );
    Ok(key)
}

pub fn transfer(vault: Address, recipient: &str, amount: &str) -> Result<Instruction> {
    let recipient = addr(recipient)?;
    let parts = amount.split('.').collect::<Vec<_>>();
    ensure!(
        parts.len() <= 2 && !parts[0].is_empty() && parts[0].bytes().all(|c| c.is_ascii_digit()),
        "Amount must be a positive SOL decimal with at most nine fractional digits."
    );
    let fraction = parts.get(1).copied().unwrap_or("");
    ensure!(
        (parts.len() == 1 || !fraction.is_empty())
            && fraction.len() <= 9
            && fraction.bytes().all(|c| c.is_ascii_digit()),
        "Amount must be a positive SOL decimal with at most nine fractional digits."
    );
    let whole: u64 = parts[0].parse()?;
    let frac: u64 = if fraction.is_empty() {
        0
    } else {
        fraction
            .parse::<u64>()?
            .checked_mul(10u64.pow(9 - fraction.len() as u32))
            .ok_or_else(|| anyhow::anyhow!("Amount overflow."))?
    };
    let lamports = whole
        .checked_mul(1_000_000_000)
        .and_then(|n| n.checked_add(frac))
        .ok_or_else(|| anyhow::anyhow!("Amount exceeds u64."))?;
    ensure!(lamports > 0, "Transfer amount must be positive.");
    Ok(Instruction {
        program_id: addr("11111111111111111111111111111111")?,
        accounts: vec![
            AccountMeta::new(vault, true),
            AccountMeta::new(recipient, false),
        ],
        data: [2u32.to_le_bytes().as_slice(), &lamports.to_le_bytes()].concat(),
    })
}

/// A canonical TransferChecked against existing token accounts. Amounts are
/// base units, so no floating point conversion or mint-decimal inference occurs.
pub fn token_transfer(vault: Address, args: &Value) -> Result<Instruction> {
    exact(
        args,
        &[
            "source",
            "destination",
            "mint",
            "amount",
            "decimals",
            "tokenProgram",
        ],
    )?;
    let program_id = match string(args, "tokenProgram")? {
        "spl-token" => addr("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")?,
        "token-2022" => addr("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")?,
        _ => bail!("Token program must be spl-token or token-2022."),
    };
    let source = addr(string(args, "source")?)?;
    let mint = addr(string(args, "mint")?)?;
    let destination = addr(string(args, "destination")?)?;
    let keys = [source, mint, destination, vault];
    ensure!(
        keys.iter()
            .enumerate()
            .all(|(i, key)| !keys[..i].contains(key)),
        "Token transfer accounts must be unique."
    );
    let amount_text = string(args, "amount")?;
    ensure!(
        amount_text.len() <= 20
            && !amount_text.starts_with('0')
            && amount_text.bytes().all(|c| c.is_ascii_digit()),
        "Token amount must be a positive canonical u64 base-unit string."
    );
    let amount = amount_text
        .parse::<u64>()
        .context("Token amount exceeds u64.")?;
    let decimals = args["decimals"]
        .as_u64()
        .filter(|n| *n <= 255)
        .context("Token decimals must be an integer from 0 to 255.")? as u8;
    Ok(Instruction {
        program_id,
        accounts: vec![
            AccountMeta::new(source, false),
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new(destination, false),
            AccountMeta::new_readonly(vault, true),
        ],
        data: [vec![12], amount.to_le_bytes().to_vec(), vec![decimals]].concat(),
    })
}

/// Close empty vault-owned token accounts. The caller checks finalized token
/// balances before authorizing; simulation and the token program enforce close
/// authority and extension-specific requirements. Refunds go to an explicit
/// destination distinct from the signing vault (scoped CPIs forbid aliases).
pub fn close_token_accounts(vault: Address, args: &Value) -> Result<Vec<Instruction>> {
    exact(args, &["accounts", "destination", "tokenProgram"])?;
    let program_id = match string(args, "tokenProgram")? {
        "spl-token" => addr("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")?,
        "token-2022" => addr("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")?,
        _ => bail!("Token program must be spl-token or token-2022."),
    };
    let destination = addr(string(args, "destination")?)?;
    ensure!(
        destination != vault && destination != program_id,
        "Invalid token rent destination."
    );
    let accounts = args["accounts"]
        .as_array()
        .context("Expected token accounts array.")?;
    ensure!(
        (1..=16).contains(&accounts.len()),
        "Provide 1..16 token accounts to close."
    );
    let mut seen = Vec::new();
    accounts.iter().map(|account| {
        let account = addr(account.as_str().context("Expected a token account address.")?)?;
        ensure!(account != vault && account != destination && account != program_id && !seen.contains(&account), "Token close accounts must be unique and distinct from the authority, destination and program.");
        seen.push(account);
        Ok(Instruction {
            program_id,
            accounts: vec![AccountMeta::new(account, false), AccountMeta::new(destination, false), AccountMeta::new_readonly(vault, true)],
            data: vec![9],
        })
    }).collect()
}

pub fn instructions(v: &Value) -> Result<Vec<Instruction>> {
    let list = v
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("Expected instructions array."))?;
    ensure!(
        !list.is_empty() && list.len() <= 255,
        "Provide 1..255 instructions."
    );
    list.iter()
        .map(|v| {
            exact(v, &["programId", "keys", "dataBase64"])?;
            let keys = v["keys"]
                .as_array()
                .ok_or_else(|| anyhow::anyhow!("Invalid instruction keys."))?;
            ensure!(keys.len() <= 32, "Too many instruction accounts.");
            let accounts = keys
                .iter()
                .map(|v| {
                    exact(v, &["pubkey", "isSigner", "isWritable"])?;
                    Ok(AccountMeta {
                        pubkey: addr(string(v, "pubkey")?)?,
                        is_signer: v["isSigner"]
                            .as_bool()
                            .ok_or_else(|| anyhow::anyhow!("Invalid signer flag."))?,
                        is_writable: v["isWritable"]
                            .as_bool()
                            .ok_or_else(|| anyhow::anyhow!("Invalid writable flag."))?,
                    })
                })
                .collect::<Result<Vec<_>>>()?;
            let data = b64(
                v["dataBase64"]
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("Invalid instruction data."))?,
                None,
            )?;
            ensure!(data.len() <= 1024, "Instruction data exceeds 1024 bytes.");
            Ok(Instruction {
                program_id: addr(string(v, "programId")?)?,
                accounts,
                data,
            })
        })
        .collect()
}

/// Return challenge kind, signed action and ordered account tail (before sysvar).
pub fn execution(
    binding: &Value,
    calls: &[Instruction],
) -> Result<(u8, Vec<u8>, Vec<AccountMeta>)> {
    ensure!(
        !calls.is_empty() && calls.len() <= 255,
        "Provide 1..255 instructions."
    );
    let w = &binding["wallet"];
    let program = addr(string(w, "programAddress")?)?;
    let wallet = addr(string(w, "walletAddress")?)?;
    let vault = addr(string(w, "address")?)?;
    let signer = addr(string(binding, "signerAddress")?)?;
    let policy = addr(string(binding, "policyAddress")?)?;
    let (control, _) =
        Address::find_program_address(&[b"vegakey-grants-v1", wallet.as_ref()], &program);
    let protected = [program, wallet, signer, policy, control, addr(SYSVAR)?];
    let mut table: Vec<AccountMeta> = vec![];
    let add = |key: Address, writable: bool, table: &mut Vec<AccountMeta>| -> Result<u8> {
        if let Some(i) = table.iter().position(|m| m.pubkey == key) {
            table[i].is_writable |= writable;
            return Ok(i as u8);
        }
        ensure!(table.len() < 32, "Scoped batch exceeds 32 table keys.");
        table.push(meta(key, writable));
        Ok((table.len() - 1) as u8)
    };
    for call in calls {
        ensure!(
            call.program_id != vault && !protected.contains(&call.program_id),
            "Invalid scoped target program."
        );
        ensure!(
            call.data.len() <= 1024 && call.accounts.len() <= 32,
            "Instruction exceeds bounds."
        );
        let mut seen = vec![];
        for m in &call.accounts {
            ensure!(
                !protected.contains(&m.pubkey) && !seen.contains(&m.pubkey),
                "CPI receives a protected or duplicate account."
            );
            ensure!(
                !m.is_signer || m.pubkey == vault,
                "Only the vault may sign a scoped CPI."
            );
            seen.push(m.pubkey);
        }
    }
    let mut action = signer.as_ref().to_vec();
    let mut tail = vec![meta(policy, true), meta(control, false), meta(vault, true)];
    if calls.len() == 1 {
        let c = &calls[0];
        ensure!(c.accounts.len() <= 16, "Single CPI exceeds 16 accounts.");
        action.extend_from_slice(c.program_id.as_ref());
        action.push(c.accounts.len() as u8);
        for m in &c.accounts {
            action.extend_from_slice(m.pubkey.as_ref());
            action.push(u8::from(m.is_signer) | (u8::from(m.is_writable) * 2));
        }
        action.extend_from_slice(&(c.data.len() as u16).to_le_bytes());
        action.extend_from_slice(&c.data);
        ensure!(action.len() <= 1619, "Scoped action exceeds wire bound.");
        tail.push(meta(c.program_id, false));
        tail.extend(c.accounts.iter().map(|m| meta(m.pubkey, m.is_writable)));
        Ok((16, action, tail))
    } else {
        let mut encoded = vec![];
        for c in calls {
            encoded.push(add(c.program_id, false, &mut table)?);
            encoded.push(c.accounts.len() as u8);
            for m in &c.accounts {
                encoded.push(add(m.pubkey, m.is_writable, &mut table)?);
                encoded.push(u8::from(m.is_signer) | (u8::from(m.is_writable) * 2));
            }
            encoded.extend_from_slice(&(c.data.len() as u16).to_le_bytes());
            encoded.extend_from_slice(&c.data);
        }
        let mut preimage = b"vegakey-passkey-wallet-accounts-v1".to_vec();
        preimage.push(table.len() as u8);
        for m in &table {
            preimage.extend_from_slice(m.pubkey.as_ref());
        }
        action.push(table.len() as u8);
        action.extend_from_slice(&hash(&preimage));
        action.push(calls.len() as u8);
        action.extend(encoded);
        ensure!(
            action.len() <= 1619,
            "Scoped batch action exceeds wire bound."
        );
        tail.extend(table);
        Ok((17, action, tail))
    }
}

#[allow(clippy::too_many_arguments)] // Mirrors the signed domain tuple and its ordered account tail.
pub fn authorized(
    binding: &Value,
    key: &SigningKey,
    origin: &str,
    nonce: u64,
    expiry: i64,
    kind: u8,
    action: Vec<u8>,
    mut tail: Vec<AccountMeta>,
) -> Result<Vec<Instruction>> {
    ensure!(nonce < u64::MAX, "Authorization nonce is exhausted.");
    let w = &binding["wallet"];
    let program = addr(string(w, "programAddress")?)?;
    let wallet = addr(string(w, "walletAddress")?)?;
    let signer = addr(string(binding, "signerAddress")?)?;
    let mut preimage = b"vegakey-passkey-wallet-v1".to_vec();
    preimage.extend_from_slice(program.as_ref());
    preimage.extend_from_slice(wallet.as_ref());
    preimage.extend(b64(string(w, "domain")?, Some(32))?);
    preimage.extend(nonce.to_le_bytes());
    preimage.extend(expiry.to_le_bytes());
    preimage.push(kind);
    preimage.extend((action.len() as u16).to_le_bytes());
    preimage.extend(&action);
    let challenge = URL_SAFE_NO_PAD.encode(hash(&preimage));
    // Keep the exact software assertion field order used by the SDK.
    let client = format!(
        "{{\"type\":\"webauthn.get\",\"challenge\":{},\"origin\":{},\"crossOrigin\":false}}",
        serde_json::to_string(&challenge)?,
        serde_json::to_string(origin)?
    )
    .into_bytes();
    let mut auth = [0u8; 37];
    auth[..32].copy_from_slice(&hash(string(w, "rpId")?.as_bytes()));
    auth[32] = 5;
    let message = [auth.as_slice(), &hash(&client)].concat();
    let signature: Signature = key.sign(&message);
    let signature = signature.normalize_s().unwrap_or(signature).to_bytes();
    let payload = borsh::to_vec(&AuthorizationEs256 {
        nonce,
        expiry,
        action: action.into(),
        authenticator_length: 37,
        authenticator_data: auth,
        client_data_json: client.into(),
        signature: signature.into(),
    })?;
    let mut verify = vec![1, 0];
    for v in [49u16, 65535, 16, 65535, 113, 69, 65535] {
        verify.extend(v.to_le_bytes());
    }
    verify.extend(key.verifying_key().to_encoded_point(true).as_bytes());
    verify.extend(signature);
    verify.extend(message);
    ensure!(verify.len() == 182, "Invalid precompile encoding.");
    tail.push(meta(addr(SYSVAR)?, false));
    let root = match kind {
        14 => InlineActivateSigner {
            program_address: program,
            wallet,
            signer,
        }
        .instruction_with_remaining_accounts(
            InlineActivateSignerInstructionArgs {
                authorization_payload: payload.into(),
            },
            &tail,
        ),
        16 => InlineExecuteSigner {
            program_address: program,
            wallet,
            signer,
        }
        .instruction_with_remaining_accounts(
            InlineExecuteSignerInstructionArgs {
                authorization_payload: payload.into(),
            },
            &tail,
        ),
        17 => InlineExecuteSignerBatch {
            program_address: program,
            wallet,
            signer,
        }
        .instruction_with_remaining_accounts(
            InlineExecuteSignerBatchInstructionArgs {
                authorization_payload: payload.into(),
            },
            &tail,
        ),
        _ => bail!("Unsupported agent authorization kind."),
    };
    Ok(vec![
        Instruction {
            program_id: addr("Secp256r1SigVerify1111111111111111111111111")?,
            accounts: vec![],
            data: verify,
        },
        root,
    ])
}

/// SIMD-0385 message first envelope, matching web3.js 3.2.1 compileToV1Message.
pub fn transaction(
    instructions: &[Instruction],
    payer: &Payer,
    blockhash: &str,
) -> Result<(Vec<u8>, String)> {
    let payer_address = Address::new_from_array(payer.verifying_key().to_bytes());
    let mut keys = vec![AccountMeta::new(payer_address, true)];
    for ix in instructions {
        for m in std::iter::once(meta(ix.program_id, false)).chain(ix.accounts.iter().cloned()) {
            if let Some(k) = keys.iter_mut().find(|k| k.pubkey == m.pubkey) {
                k.is_signer |= m.is_signer;
                k.is_writable |= m.is_writable;
            } else {
                keys.push(m);
            }
        }
    }
    // Stable ordering within privilege groups preserves compiler insertion order.
    keys.sort_by_key(|k| {
        if k.pubkey == payer_address {
            0
        } else if k.is_signer && k.is_writable {
            1
        } else if k.is_signer {
            2
        } else if k.is_writable {
            3
        } else {
            4
        }
    });
    ensure!(
        keys.len() <= 255 && instructions.len() <= 64,
        "Transaction exceeds account or instruction bound."
    );
    ensure!(
        keys.iter().filter(|k| k.is_signer).count() == 1,
        "Only the external fee payer may sign the transaction."
    );
    let readonly = keys
        .iter()
        .filter(|k| !k.is_signer && !k.is_writable)
        .count() as u8;
    let mut message = vec![129, 1, 0, readonly];
    message.extend(15u32.to_le_bytes());
    message.extend(addr(blockhash)?.as_ref());
    message.push(instructions.len() as u8);
    message.push(keys.len() as u8);
    for k in &keys {
        message.extend_from_slice(k.pubkey.as_ref());
    }
    message.extend(0u64.to_le_bytes());
    message.extend(1_400_000u32.to_le_bytes());
    message.extend((64u32 * 1024 * 1024).to_le_bytes());
    let index = |a: &Address| keys.iter().position(|k| &k.pubkey == a).unwrap() as u8;
    for ix in instructions {
        ensure!(
            ix.accounts.len() <= 255 && ix.data.len() <= u16::MAX as usize,
            "Instruction exceeds transaction wire bound."
        );
        message.push(index(&ix.program_id));
        message.push(ix.accounts.len() as u8);
        message.extend((ix.data.len() as u16).to_le_bytes());
    }
    for ix in instructions {
        for m in &ix.accounts {
            message.push(index(&m.pubkey));
        }
        message.extend_from_slice(&ix.data);
    }
    let sig = payer.sign(&message);
    payer.verifying_key().verify_strict(&message, &sig)?;
    let signature = bs58::encode(sig.to_bytes()).into_string();
    message.extend(sig.to_bytes());
    ensure!(
        message.len() <= 4096,
        "Transaction exceeds Solana's 4096-byte limit; reduce the action."
    );
    Ok((message, signature))
}

pub fn journal(transaction: &[u8], signature: &str, kind: &str, height: u64) -> Value {
    json!({"signature":signature,"kind":kind,"lastValidBlockHeight":height.to_string(),"transaction":STANDARD.encode(transaction)})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn token_closure_preserves_authority_and_explicit_rent_destination() {
        let vault = Address::new_from_array([4; 32]);
        let source = Address::new_from_array([5; 32]).to_string();
        let destination = Address::new_from_array([6; 32]);
        for selector in ["spl-token", "token-2022"] {
            let args = json!({"accounts":[source],"destination":destination.to_string(),"tokenProgram":selector});
            let calls = close_token_accounts(vault, &args).unwrap();
            assert_eq!(calls[0].data, vec![9]);
            assert_eq!(
                calls[0].accounts,
                vec![
                    AccountMeta::new(addr(&source).unwrap(), false),
                    AccountMeta::new(destination, false),
                    AccountMeta::new_readonly(vault, true)
                ]
            );
            for (field, value) in [
                ("accounts", json!([])),
                ("accounts", json!(vec![source.clone(); 17])),
                ("accounts", json!([source, source])),
                ("accounts", json!([destination.to_string()])),
                ("accounts", json!([vault.to_string()])),
                ("accounts", json!(["--key"])),
                ("destination", json!(vault.to_string())),
                ("tokenProgram", json!("all")),
                ("payer", json!("/etc/passwd")),
            ] {
                let mut invalid = args.clone();
                invalid[field] = value;
                assert!(close_token_accounts(vault, &invalid).is_err(), "{invalid}");
            }
        }
    }
    #[test]
    fn checked_token_transfer_preserves_u64_amount_and_exact_authority_flags() {
        let vault = Address::new_from_array([4; 32]);
        for (selector, program) in [
            ("spl-token", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
            ("token-2022", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"),
        ] {
            let args = json!({"source":Address::new_from_array([5;32]).to_string(),"destination":Address::new_from_array([6;32]).to_string(),"mint":Address::new_from_array([7;32]).to_string(),"amount":"18446744073709551615","decimals":9,"tokenProgram":selector});
            let ix = token_transfer(vault, &args).unwrap();
            assert_eq!(ix.program_id.to_string(), program);
            assert_eq!(ix.data, [12, 255, 255, 255, 255, 255, 255, 255, 255, 9]);
            assert_eq!(
                ix.accounts,
                vec![
                    AccountMeta::new(addr(args["source"].as_str().unwrap()).unwrap(), false),
                    AccountMeta::new_readonly(addr(args["mint"].as_str().unwrap()).unwrap(), false),
                    AccountMeta::new(addr(args["destination"].as_str().unwrap()).unwrap(), false),
                    AccountMeta::new_readonly(vault, true)
                ]
            );
            let mut aliased = args;
            aliased["source"] = json!(vault.to_string());
            assert!(token_transfer(vault, &aliased).is_err());
        }
    }
    #[test]
    fn decimal_transfer_is_integer_exact() {
        let v = Address::new_from_array([4; 32]);
        let r = Address::new_from_array([5; 32]).to_string();
        for (amount, lamports) in [("0.000000001", 1), ("1.23", 1_230_000_000)] {
            let ix = transfer(v, &r, amount).unwrap();
            assert_eq!(&ix.data[4..], &u64::to_le_bytes(lamports));
        }
        for a in ["0", "-1", "1e3", ".1", "1.", "0.0000000001", "18446744074"] {
            assert!(transfer(v, &r, a).is_err(), "{a}");
        }
    }
    #[test]
    fn v1_message_first_signed_envelope() {
        let p = Payer::from_bytes(&[7; 32]);
        let ix = transfer(
            Address::new_from_array(p.verifying_key().to_bytes()),
            &Address::new_from_array([8; 32]).to_string(),
            "1",
        )
        .unwrap();
        let (tx, sig) = transaction(&[ix], &p, "11111111111111111111111111111111").unwrap();
        assert_eq!(&tx[..8], &[129, 1, 0, 1, 15, 0, 0, 0]);
        assert_eq!(tx[40], 1);
        assert_eq!(tx[41], 3);
        assert_eq!(bs58::decode(sig).into_vec().unwrap(), tx[tx.len() - 64..]);
        p.verifying_key()
            .verify_strict(
                &tx[..tx.len() - 64],
                &ed25519_dalek::Signature::from_slice(&tx[tx.len() - 64..]).unwrap(),
            )
            .unwrap();
    }
    #[test]
    fn matches_independent_web3_v1_fixture() {
        let fixture: Value =
            serde_json::from_str(include_str!("../test/fixtures/v1-transfer.json")).unwrap();
        let p = Payer::from_bytes(&[7; 32]);
        let ix = transfer(
            Address::new_from_array(p.verifying_key().to_bytes()),
            &Address::new_from_array([8; 32]).to_string(),
            "1",
        )
        .unwrap();
        let (tx, _) = transaction(&[ix], &p, "11111111111111111111111111111111").unwrap();
        assert_eq!(STANDARD.encode(tx), fixture["transactionBase64"]);
    }
    #[test]
    fn sdk_authorization_domain_actions_and_precompile_match() {
        use p256::ecdsa::signature::Verifier;
        let f: Value =
            serde_json::from_str(include_str!("../test/fixtures/authorization.json")).unwrap();
        let binding = &f["binding"];
        let mut scalar = [0; 32];
        scalar[31] = 1;
        let key = SigningKey::from_slice(&scalar).unwrap();
        let vault = addr(binding["wallet"]["address"].as_str().unwrap()).unwrap();
        let call = transfer(
            vault,
            &Address::new_from_array([8; 32]).to_string(),
            "0.000000001",
        )
        .unwrap();
        for case in f["cases"].as_array().unwrap() {
            let kind = case["kind"].as_u64().unwrap() as u8;
            let (action, tail) = if kind == 14 {
                (
                    addr(binding["signerAddress"].as_str().unwrap())
                        .unwrap()
                        .as_ref()
                        .to_vec(),
                    vec![],
                )
            } else {
                let calls = if kind == 16 {
                    vec![call.clone()]
                } else {
                    vec![call.clone(), call.clone()]
                };
                let (actual, a, t) = execution(binding, &calls).unwrap();
                assert_eq!(actual, kind);
                (a, t)
            };
            assert_eq!(STANDARD.encode(&action), case["actionBase64"]);
            let ix = authorized(
                binding,
                &key,
                "https://account.example.com",
                9_007_199_254_740_993,
                400,
                kind,
                action,
                tail,
            )
            .unwrap();
            let payload = &ix[1].data[1..];
            let expected = STANDARD
                .decode(case["payloadBase64"].as_str().unwrap())
                .unwrap();
            assert_eq!(
                &payload[..payload.len() - 64],
                &expected[..expected.len() - 64]
            );
            let verify = &ix[0].data;
            let expected_verify = STANDARD
                .decode(case["verifyBase64"].as_str().unwrap())
                .unwrap();
            assert_eq!(&verify[..49], &expected_verify[..49]);
            assert_eq!(&verify[113..], &expected_verify[113..]);
            assert_eq!(&verify[49..113], &payload[payload.len() - 64..]);
            let sig = Signature::from_slice(&verify[49..113]).unwrap();
            assert!(sig.normalize_s().is_none());
            key.verifying_key().verify(&verify[113..], &sig).unwrap();
            assert_eq!(
                ix[1].accounts.last().unwrap(),
                &meta(addr(SYSVAR).unwrap(), false)
            );
        }
    }
}
