use crate::{addr, b64, string};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::blocking::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use solana_address::Address;
use std::{cell::Cell, collections::HashSet, io::Read, time::Duration};
use vegakey_passkey_wallet_client::accounts::{
    FalconSigner, NativeSigner, Signer, Subaccount, WinternitzSigner,
};

pub struct Rpc {
    client: Client,
    url: String,
    min_slot: Cell<u64>,
}
impl Rpc {
    pub fn new(url: &str) -> Result<Self> {
        let parsed = url::Url::parse(url)?;
        ensure!(
            ["http", "https"].contains(&parsed.scheme()),
            "RPC must use HTTP or HTTPS."
        );
        Ok(Self {
            client: Client::builder()
                .timeout(Duration::from_secs(30))
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            url: url.to_owned(),
            min_slot: Cell::new(0),
        })
    }
    pub fn call(&self, method: &str, params: Value) -> Result<Value> {
        self.call_bounded(method, params, 2_097_152)
    }
    fn call_bounded(&self, method: &str, params: Value, bound: usize) -> Result<Value> {
        let response = self
            .client
            .post(&self.url)
            .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
            .send()
            .context("RPC request failed.")?
            .error_for_status()?;
        let mut bytes = vec![];
        response.take(bound as u64 + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= bound, "RPC response exceeds bound.");
        let value: Value = serde_json::from_slice(&bytes)?;
        if let Some(error) = value.get("error") {
            bail!("RPC {method} failed: {error}")
        }
        value
            .get("result")
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("Missing RPC result for {method}."))
    }
    pub fn genesis(&self, expected: &str) -> Result<()> {
        ensure!(
            self.call("getGenesisHash", json!([]))?.as_str() == Some(expected),
            "RPC genesis does not match the imported deployment."
        );
        Ok(())
    }
    pub fn address_balance(&self, address: &str) -> Result<Value> {
        addr(address)?;
        let result = self.call(
            "getBalance",
            json!([address, {
                "commitment":"finalized", "minContextSlot":self.min_slot.get()
            }]),
        )?;
        let balance = parse_balance(&result, address, self.min_slot.get())?;
        self.min_slot
            .set(balance["observedSlot"].as_u64().expect("validated slot"));
        Ok(balance)
    }

    /// Call after genesis verification and the configured grant snapshot.
    pub fn subaccounts(&self, binding: &Value, address: Option<&str>) -> Result<Value> {
        self.inspect_records(binding, address, RecordKind::Subaccount)
    }

    /// Includes the four cryptographic algorithms and native Solana authorities.
    /// Call after genesis verification and the configured grant snapshot.
    pub fn signers(&self, binding: &Value, address: Option<&str>) -> Result<Value> {
        self.inspect_records(binding, address, RecordKind::Signer)
    }

    fn inspect_records(
        &self,
        binding: &Value,
        address: Option<&str>,
        kind: RecordKind,
    ) -> Result<Value> {
        let parent = InspectionParent::new(binding)?;
        if let Some(address) = address {
            parent.record_address(address)?;
        }
        let config = json!({"encoding":"base64", "commitment":"finalized",
            "minContextSlot":self.min_slot.get()});
        let result = if let Some(address) = address {
            self.call("getAccountInfo", json!([address, config]))?
        } else {
            let mut config = config;
            config["withContext"] = json!(true);
            config["filters"] = match kind {
                RecordKind::Subaccount => json!([
                    {"dataSize":Subaccount::LEN},
                    {"memcmp":{"offset":0,"bytes":bs58::encode(b"VGSUB001").into_string()}},
                    {"memcmp":{"offset":16,"bytes":parent.wallet.to_string()}}
                ]),
                RecordKind::Signer => json!([
                    {"memcmp":{"offset":0,"bytes":bs58::encode(b"VGSIG001").into_string()}},
                    {"memcmp":{"offset":288,"bytes":parent.wallet.to_string()}}
                ]),
            };
            // 256 base64-encoded maximum-size signer records fit below 8 MiB.
            // Other RPC calls retain their existing 2 MiB bound.
            self.call_bounded(
                "getProgramAccounts",
                json!([parent.program.to_string(), config]),
                8_388_608,
            )?
        };
        let parsed = parse_records(&result, &parent, address, kind, self.min_slot.get())?;
        self.min_slot
            .set(parsed["observedSlot"].as_u64().expect("validated slot"));
        Ok(parsed)
    }
    /// Each finalized balance has its own observation slot; the reads may differ.
    pub fn balances(&self, vault: &str, payer: &str) -> Result<Value> {
        addr(vault)?;
        addr(payer)?;
        let mut balance = self.address_balance(vault)?;
        balance["payer"] = self.address_balance(payer)?;
        Ok(balance)
    }

    /// Token accounts are observed at their returned slot, which may differ from
    /// earlier balance or account reads on this RPC client.
    pub fn token_accounts(&self, vault: &str, token_program: &str) -> Result<Value> {
        addr(vault)?;
        let (program, _) = token_program_ids(token_program)?;
        let result = self.call("getTokenAccountsByOwner", json!([vault, {"programId": program}, {
            "commitment": "finalized", "encoding": "jsonParsed", "minContextSlot": self.min_slot.get()
        }]))?;
        let accounts = parse_token_accounts(&result, vault, token_program, self.min_slot.get())?;
        self.min_slot
            .set(accounts["observedSlot"].as_u64().expect("validated slot"));
        Ok(accounts)
    }
    pub fn snapshot(&self, binding: &Value) -> Result<Value> {
        let w = &binding["wallet"];
        let deployment = self.call("getAccountInfo", json!([string(w,"programAddress")?, {"encoding":"base64","commitment":"finalized","minContextSlot":self.min_slot.get()}]))?;
        ensure!(
            deployment["value"]["executable"] == true
                && deployment["value"]["owner"] == "BPFLoaderUpgradeab1e11111111111111111111111",
            "Wallet program must be executable and owned by the upgradeable loader."
        );

        let program = addr(string(w, "programAddress")?)?;
        let wallet = addr(string(w, "walletAddress")?)?;
        let (control, _) = solana_address::Address::find_program_address(
            &[b"vegakey-grants-v1", wallet.as_ref()],
            &program,
        );
        let addresses = vec![
            string(w, "walletAddress")?.to_owned(),
            string(binding, "signerAddress")?.to_owned(),
            string(binding, "policyAddress")?.to_owned(),
            control.to_string(),
            "SysvarC1ock11111111111111111111111111111111".to_owned(),
        ];
        let response = self.call(
            "getMultipleAccounts",
            json!([addresses,{"encoding":"base64","commitment":"finalized","minContextSlot":self.min_slot.get()}]),
        )?;
        let observed = response["context"]["slot"]
            .as_u64()
            .context("Invalid finalized context slot.")?;
        ensure!(
            observed >= self.min_slot.get(),
            "Finalized RPC snapshot regressed."
        );
        self.min_slot.set(observed);
        let accounts = response["value"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("Invalid finalized accounts response."))?;
        ensure!(accounts.len() == 5, "Invalid finalized accounts count.");
        let mut data = vec![];
        for (index, account) in accounts.iter().enumerate() {
            ensure!(
                account.is_object(),
                "Required finalized grant account is missing or closed."
            );
            let expected_owner = if index == 4 {
                "Sysvar1111111111111111111111111111111111111"
            } else {
                string(w, "programAddress")?
            };
            ensure!(
                account["owner"].as_str() == Some(expected_owner) && account["executable"] == false,
                "Invalid finalized account ownership."
            );
            ensure!(account["data"][1] == "base64", "Invalid account encoding.");
            data.push(b64(
                account["data"][0]
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("Invalid account data."))?,
                None,
            )?);
        }
        let mut result = crate::policy::validate_accounts(
            binding, &data[0], &data[1], &data[2], &data[3], &data[4],
        )?;
        result["observedSlot"] = response["context"]["slot"].clone();
        Ok(result)
    }
    pub fn reconcile(&self, journal: &Value) -> Result<&'static str> {
        let signature = string(journal, "signature")?;
        let read = || -> Result<Value> {
            let result = self.call(
                "getSignatureStatuses",
                json!([[signature],{"searchTransactionHistory":true}]),
            )?;
            let values = result["value"]
                .as_array()
                .ok_or_else(|| anyhow::anyhow!("Invalid transaction status response."))?;
            ensure!(values.len() == 1, "Invalid transaction status count.");
            Ok(values[0].clone())
        };
        let mut status = read()?;
        if status.is_null() {
            let height = self
                .call("getBlockHeight", json!([{"commitment":"finalized"}]))?
                .as_u64()
                .ok_or_else(|| anyhow::anyhow!("Invalid finalized block height."))?;
            let expiry = string(journal, "lastValidBlockHeight")?.parse::<u64>()?;
            if height <= expiry {
                return Ok("pending");
            }
            status = read()?;
            if status.is_null() {
                return Ok("failed");
            }
        }
        if status["confirmationStatus"] != "finalized" {
            return Ok("pending");
        }
        let err = status
            .get("err")
            .ok_or_else(|| anyhow::anyhow!("Invalid finalized transaction status."))?;
        Ok(if err.is_null() { "confirmed" } else { "failed" })
    }
    pub fn latest_blockhash(&self) -> Result<(String, u64)> {
        let result = self.call(
            "getLatestBlockhash",
            json!([{"commitment":"confirmed","minContextSlot":self.min_slot.get()}]),
        )?;
        let value = &result["value"];
        let hash = string(value, "blockhash")?.to_owned();
        addr(&hash)?;
        Ok((
            hash,
            value["lastValidBlockHeight"]
                .as_u64()
                .ok_or_else(|| anyhow::anyhow!("Invalid last valid block height."))?,
        ))
    }
    pub fn simulate(&self, transaction: &[u8]) -> Result<()> {
        let result=self.call("simulateTransaction",json!([STANDARD.encode(transaction),{"encoding":"base64","sigVerify":true,"commitment":"confirmed","minContextSlot":self.min_slot.get()}]))?;
        let error = result["value"]
            .get("err")
            .ok_or_else(|| anyhow::anyhow!("Invalid simulation result."))?;
        ensure!(
            error.is_null(),
            "Wallet simulation failed: {error} {}",
            result["value"]["logs"]
        );
        Ok(())
    }
    pub fn broadcast(&self, transaction: &[u8], signature: &str) -> Result<()> {
        let returned=self.call("sendTransaction",json!([STANDARD.encode(transaction),{"encoding":"base64","skipPreflight":false,"preflightCommitment":"confirmed","maxRetries":0,"minContextSlot":self.min_slot.get()}])).context("Submission did not return a result. The signed transaction remains journaled; run vega reconcile.")?;
        ensure!(returned.as_str()==Some(signature),"RPC returned a different signature. The signed transaction remains journaled; run vega reconcile.");
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum RecordKind {
    Subaccount,
    Signer,
}

struct InspectionParent {
    program: Address,
    wallet: Address,
    vault: Address,
    vault_bump: u8,
    protected: HashSet<Address>,
    // Exact immutable bytes copied by every signer enrollment.
    policy_identity: [u8; 264],
}

impl InspectionParent {
    fn new(binding: &Value) -> Result<Self> {
        let w = &binding["wallet"];
        let program = addr(string(w, "programAddress")?)?;
        let wallet = addr(string(w, "walletAddress")?)?;
        let vault = addr(string(w, "address")?)?;
        let (derived_vault, vault_bump) =
            Address::try_find_program_address(&[b"vegakey-vault-v1", wallet.as_ref()], &program)
                .context("Invalid parent vault seeds.")?;
        ensure!(vault == derived_vault, "Noncanonical parent vault.");
        let mut protected = HashSet::from([program, wallet, vault]);
        // The caller can supply its local payer after validating the imported binding.
        if let Some(payer) = binding.get("payerAddress") {
            protected.insert(addr(payer.as_str().context("Invalid payer address.")?)?);
        }
        let mut policy_identity = [0; 264];
        let domain = b64(string(w, "domain")?, Some(32))?;
        ensure!(domain.iter().any(|b| *b != 0), "Invalid parent domain.");
        policy_identity[..32].copy_from_slice(&domain);
        policy_identity[32..64].copy_from_slice(&Sha256::digest(string(w, "rpId")?.as_bytes()));
        let origins = w["origins"].as_array().context("Invalid parent origins.")?;
        ensure!(
            (1..=8).contains(&origins.len()),
            "Invalid parent origin count."
        );
        let origins = origins
            .iter()
            .map(|v| v.as_str().context("Invalid parent origin."))
            .collect::<Result<Vec<_>>>()?;
        let joined = origins.join("\n");
        ensure!(
            !joined.is_empty() && joined.len() <= 192,
            "Invalid parent origin storage."
        );
        // The snapshot validates canonical origins, RP scope, and duplicates.
        policy_identity[64..66].copy_from_slice(&(joined.len() as u16).to_le_bytes());
        policy_identity[66..66 + joined.len()].copy_from_slice(joined.as_bytes());
        Ok(Self {
            program,
            wallet,
            vault,
            vault_bump,
            protected,
            policy_identity,
        })
    }

    fn record_address(&self, address: &str) -> Result<Address> {
        let key = addr(address)?;
        ensure!(
            key != Address::new_from_array([0; 32]) && !self.protected.contains(&key),
            "Record aliases a protected account."
        );
        Ok(key)
    }
}

fn record_data(account: &Value, parent: &InspectionParent) -> Result<Vec<u8>> {
    ensure!(
        account.is_object()
            && account["owner"].as_str() == Some(parent.program.to_string().as_str())
            && account["executable"] == false,
        "Invalid record ownership or executable flag."
    );
    let data = account["data"]
        .as_array()
        .context("Invalid record encoding.")?;
    ensure!(
        data.len() == 2 && data[1] == "base64",
        "Invalid record encoding."
    );
    b64(data[0].as_str().context("Invalid record data.")?, None)
}

fn parse_subaccount(address: &str, account: &Value, parent: &InspectionParent) -> Result<Value> {
    let key = parent.record_address(address)?;
    let data = record_data(account, parent)?;
    let state = Subaccount::from_bytes(&data).context("Invalid subaccount format.")?;
    ensure!(
        state.wallet.as_slice() == parent.wallet.as_ref(),
        "Subaccount has a different parent wallet."
    );
    let vault = Address::create_program_address(
        &[b"vegakey-subvault-v1", key.as_ref(), &[state.vault_bump]],
        &parent.program,
    )
    .context("Invalid stored subaccount vault bump.")?;
    ensure!(
        vault != key && !parent.protected.contains(&vault),
        "Subaccount vault aliases a protected account."
    );
    Ok(
        json!({"subaccountAddress":address, "vaultAddress":vault.to_string(),
        "enabled":state.enabled == 1, "createdNonce":state.created_nonce.to_string()}),
    )
}

fn parse_signer(address: &str, account: &Value, parent: &InspectionParent) -> Result<Value> {
    let key = parent.record_address(address)?;
    let data = record_data(account, parent)?;
    // Each generated decoder enforces the exact algorithm-specific layout,
    // discriminator, supported status and all reserved header bytes.
    let (algorithm, public_key, authority) = match data.get(12) {
        Some(0) => {
            Signer::from_bytes(&data).context("Invalid ML-DSA signer format.")?;
            ("ml-dsa-44", None, None)
        }
        Some(1) => {
            let state = Signer::from_bytes(&data).context("Invalid ES256 signer format.")?;
            ensure!(
                matches!(state.root_storage[0], 2 | 3)
                    && state.root_storage[33..].iter().all(|b| *b == 0),
                "Invalid ES256 signer key storage."
            );
            p256::PublicKey::from_sec1_bytes(&state.root_storage[..33])
                .context("Invalid ES256 signer public key.")?;
            (
                "es256",
                Some(STANDARD.encode(&state.root_storage[..33])),
                None,
            )
        }
        Some(2) => {
            FalconSigner::from_bytes(&data).context("Invalid Falcon signer format.")?;
            ("falcon-512", None, None)
        }
        Some(3) => {
            let state =
                WinternitzSigner::from_bytes(&data).context("Invalid Winternitz signer format.")?;
            ensure!(
                state.initial_public_key.iter().any(|b| *b != 0)
                    && state.current_public_key.iter().any(|b| *b != 0),
                "Invalid Winternitz signer key."
            );
            (
                "winternitz",
                Some(STANDARD.encode(state.initial_public_key)),
                None,
            )
        }
        Some(4) => {
            let state = NativeSigner::from_bytes(&data).context("Invalid native signer format.")?;
            (
                "solana",
                None,
                Some(Address::new_from_array(state.authority)),
            )
        }
        _ => bail!("Unsupported signer algorithm."),
    };
    ensure!(
        data[9] == parent.vault_bump
            && data[24..288] == parent.policy_identity
            && data[288..320] == *parent.wallet.as_ref(),
        "Signer does not match its parent wallet policy."
    );
    let pointer: [u8; 32] = data[320..352].try_into().expect("decoded signer header");
    let policy = if pointer == [0; 32] {
        None
    } else {
        ensure!(
            data[10] != 3,
            "Prepared signer cannot have a policy binding."
        );
        let (expected, _) = Address::try_find_program_address(
            &[b"vegakey-grant-v1", parent.wallet.as_ref(), key.as_ref()],
            &parent.program,
        )
        .context("Invalid signer policy seeds.")?;
        ensure!(
            expected.as_ref() == pointer,
            "Noncanonical signer policy address."
        );
        Some(expected)
    };
    if let Some(authority) = authority {
        let (control, _) = Address::try_find_program_address(
            &[b"vegakey-grants-v1", parent.wallet.as_ref()],
            &parent.program,
        )
        .context("Invalid permission control seeds.")?;
        ensure!(
            authority != key
                && Some(authority) != policy
                && authority != control
                && ![parent.program, parent.wallet, parent.vault].contains(&authority),
            "Native authority aliases a protected account."
        );
    }
    let status = ["pending", "active", "revoked", "prepared"][data[10] as usize];
    Ok(
        json!({"signerAddress":address, "algorithm":algorithm, "status":status,
        "policyAddress":policy.map(|p| p.to_string()), "publicKeyBase64":public_key,
        "authorityAddress":authority.map(|a| a.to_string())}),
    )
}

fn parse_records(
    result: &Value,
    parent: &InspectionParent,
    address: Option<&str>,
    kind: RecordKind,
    min_slot: u64,
) -> Result<Value> {
    let slot = observed_slot(result, min_slot)?;
    let value = result
        .get("value")
        .context("Missing record response value.")?;
    let decode = |address: &str, account: &Value| match kind {
        RecordKind::Subaccount => parse_subaccount(address, account, parent),
        RecordKind::Signer => parse_signer(address, account, parent),
    };
    let (singular, plural) = match kind {
        RecordKind::Subaccount => ("subaccount", "subaccounts"),
        RecordKind::Signer => ("signer", "signers"),
    };
    let mut response = json!({"walletAddress":parent.wallet.to_string(), "observedSlot":slot});
    if let Some(address) = address {
        parent.record_address(address)?;
        response[singular] = if value.is_null() {
            Value::Null
        } else {
            decode(address, value)?
        };
    } else {
        let entries = value
            .as_array()
            .context("Invalid record discovery response.")?;
        ensure!(
            entries.len() <= 256,
            "Record discovery exceeds 256 entries; refusing to truncate."
        );
        let mut seen = HashSet::new();
        let mut occupied = HashSet::new();
        let mut records = Vec::with_capacity(entries.len());
        for entry in entries {
            let address = string(entry, "pubkey")?;
            ensure!(
                seen.insert(address.to_owned()),
                "Duplicate record in RPC response."
            );
            let record = decode(address, &entry["account"])?;
            if matches!(kind, RecordKind::Subaccount) {
                ensure!(
                    occupied.insert(address.to_owned())
                        && occupied.insert(string(&record, "vaultAddress")?.to_owned()),
                    "Subaccount records or vaults alias each other."
                );
            }
            records.push(record);
        }
        response[plural] = json!(records);
    }
    Ok(response)
}

fn observed_slot(result: &Value, min_slot: u64) -> Result<u64> {
    let slot = result["context"]["slot"]
        .as_u64()
        .context("Invalid finalized context slot.")?;
    ensure!(slot >= min_slot, "Finalized RPC context regressed.");
    Ok(slot)
}

fn parse_balance(result: &Value, address: &str, min_slot: u64) -> Result<Value> {
    let slot = observed_slot(result, min_slot)?;
    let lamports = result["value"]
        .as_u64()
        .context("Invalid balance lamports.")?;
    Ok(json!({"address": address, "lamports": lamports.to_string(), "observedSlot": slot}))
}

fn token_program_ids(selector: &str) -> Result<(&'static str, &'static str)> {
    match selector {
        "spl-token" => Ok(("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "spl-token")),
        "token-2022" => Ok((
            "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
            "spl-token-2022",
        )),
        _ => bail!("Token program must be spl-token or token-2022."),
    }
}

fn parse_token_accounts(
    result: &Value,
    vault: &str,
    selector: &str,
    min_slot: u64,
) -> Result<Value> {
    let (program, parsed_program) = token_program_ids(selector)?;
    let slot = observed_slot(result, min_slot)?;
    let entries = result["value"]
        .as_array()
        .context("Invalid token accounts response.")?;
    ensure!(
        entries.len() <= 256,
        "Token accounts response exceeds 256 entries."
    );
    let mut accounts = Vec::with_capacity(entries.len());
    for entry in entries {
        let pubkey = string(entry, "pubkey")?;
        addr(pubkey)?;
        let account = &entry["account"];
        ensure!(
            account["owner"].as_str() == Some(program) && account["executable"] == false,
            "Invalid token account ownership."
        );
        let data = &account["data"];
        ensure!(
            data["program"].as_str() == Some(parsed_program) && data["parsed"]["type"] == "account",
            "Invalid parsed token account program or type."
        );
        let info = &data["parsed"]["info"];
        ensure!(
            info["owner"].as_str() == Some(vault),
            "Token account has a different authority."
        );
        let mint = string(info, "mint")?;
        addr(mint)?;
        let amount = string(&info["tokenAmount"], "amount")?;
        let value = amount.parse::<u64>().context("Invalid token amount.")?;
        ensure!(
            value.to_string() == amount,
            "Invalid canonical token amount."
        );
        let decimals = info["tokenAmount"]["decimals"]
            .as_u64()
            .context("Invalid token decimals.")?;
        ensure!(decimals <= 255, "Invalid token decimals.");
        let state = string(info, "state")?;
        ensure!(
            ["initialized", "frozen"].contains(&state),
            "Invalid token account state."
        );
        accounts.push(json!({"address": pubkey, "mint": mint, "amount": amount, "decimals": decimals, "state": state}));
    }
    Ok(
        json!({"address": vault, "tokenProgram": selector, "observedSlot": slot, "accounts": accounts}),
    )
}

pub fn validate_journal(j: &Value) -> Result<()> {
    crate::exact(
        j,
        &["signature", "kind", "lastValidBlockHeight", "transaction"],
    )?;
    ensure!(
        ["activateSigner", "execute"].contains(&string(j, "kind")?),
        "Unexpected journal transaction kind."
    );
    let sig = bs58::decode(string(j, "signature")?).into_vec()?;
    ensure!(
        sig.len() == 64 && bs58::encode(&sig).into_string() == string(j, "signature")?,
        "Invalid journal signature."
    );
    string(j, "lastValidBlockHeight")?.parse::<u64>()?;
    let tx = b64(string(j, "transaction")?, None)?;
    ensure!(
        tx.len() <= 4096 && tx.len() >= 65,
        "Invalid journal transaction."
    );
    // The prior TS helper also uses v1, so retain its message-first journal format.
    ensure!(
        tx[0] == 129 && tx[1] == 1 && tx[tx.len() - 64..] == sig,
        "Journal transaction does not match its signature."
    );
    let key = tx
        .get(42..74)
        .ok_or_else(|| anyhow::anyhow!("Truncated journal payer."))?;
    let public = ed25519_dalek::VerifyingKey::from_bytes(key.try_into()?)?;
    public.verify_strict(
        &tx[..tx.len() - 64],
        &ed25519_dalek::Signature::from_slice(&sig)?,
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_rpc(responses: Vec<Value>) -> (Rpc, std::thread::JoinHandle<Vec<Value>>) {
        use std::{io::Write, net::TcpListener};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let rpc = Rpc::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let thread = std::thread::spawn(move || {
            let mut requests = vec![];
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut received = vec![];
                let (header_end, length) = loop {
                    let mut bytes = [0; 4096];
                    let n = stream.read(&mut bytes).unwrap();
                    assert_ne!(n, 0);
                    received.extend_from_slice(&bytes[..n]);
                    if let Some(end) = received.windows(4).position(|s| s == b"\r\n\r\n") {
                        let header = std::str::from_utf8(&received[..end]).unwrap();
                        let length = header
                            .lines()
                            .find_map(|line| {
                                let (name, value) = line.split_once(':')?;
                                name.eq_ignore_ascii_case("content-length")
                                    .then(|| value.trim().parse::<usize>().unwrap())
                            })
                            .unwrap();
                        break (end + 4, length);
                    }
                };
                while received.len() < header_end + length {
                    let mut bytes = [0; 4096];
                    let n = stream.read(&mut bytes).unwrap();
                    assert_ne!(n, 0);
                    received.extend_from_slice(&bytes[..n]);
                }
                requests.push(
                    serde_json::from_slice(&received[header_end..header_end + length]).unwrap(),
                );
                let body = json!({"jsonrpc":"2.0", "id":1, "result":response}).to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}", body.len(), body).unwrap();
            }
            requests
        });
        (rpc, thread)
    }

    #[test]
    fn inspection_requests_use_finalized_filters_and_monotonic_context() {
        let binding = inspection_binding();
        let parent = InspectionParent::new(&binding).unwrap();
        let address = key(4);
        let signer_account = record_account(&parent, &signer_data(&parent, &address, 4));
        let responses = vec![
            json!({"context":{"slot":12}, "value":u64::MAX}),
            discovery(
                &address,
                record_account(&parent, &subaccount_data(&parent, &address)),
            ),
            json!({"context":{"slot":13}, "value":null}),
            discovery(&address, signer_account.clone()),
            json!({"context":{"slot":14}, "value":signer_account}),
            json!({"context":{"slot":13}, "value":0}),
            json!({"context":{"slot":15}, "value":1}),
        ];
        // Align discovery slots with the preceding single-account observations.
        let mut responses = responses;
        responses[1]["context"]["slot"] = json!(12);
        responses[3]["context"]["slot"] = json!(13);
        let (rpc, server) = mock_rpc(responses);
        assert!(rpc.address_balance("bad").is_err());
        assert!(rpc.address_balance(&format!(" {}", key(1))).is_err());
        assert_eq!(
            rpc.address_balance(&key(5)).unwrap()["lamports"],
            u64::MAX.to_string()
        );
        assert!(rpc.subaccounts(&binding, None).is_ok());
        assert!(rpc.subaccounts(&binding, Some(&address)).unwrap()["subaccount"].is_null());
        assert!(rpc.signers(&binding, None).is_ok());
        assert_eq!(
            rpc.signers(&binding, Some(&address)).unwrap()["signer"]["algorithm"],
            "solana"
        );
        assert!(rpc.address_balance(&key(5)).is_err());
        assert_eq!(rpc.min_slot.get(), 14);
        assert!(rpc.address_balance(&key(5)).is_ok());
        assert_eq!(rpc.min_slot.get(), 15);
        let requests = server.join().unwrap();
        for (index, request) in requests.iter().enumerate() {
            let config = request["params"].as_array().unwrap().last().unwrap();
            assert_eq!(config["commitment"], "finalized");
            assert_eq!(config["minContextSlot"], [0, 12, 12, 13, 13, 14, 14][index]);
        }
        assert_eq!(requests[1]["method"], "getProgramAccounts");
        assert_eq!(requests[1]["params"][1]["withContext"], true);
        assert_eq!(
            requests[1]["params"][1]["filters"],
            json!([
                {"dataSize":128}, {"memcmp":{"offset":0,"bytes":bs58::encode(b"VGSUB001").into_string()}},
                {"memcmp":{"offset":16,"bytes":parent.wallet.to_string()}}
            ])
        );
        assert_eq!(requests[2]["method"], "getAccountInfo");
        assert_eq!(
            requests[3]["params"][1]["filters"],
            json!([
                {"memcmp":{"offset":0,"bytes":bs58::encode(b"VGSIG001").into_string()}},
                {"memcmp":{"offset":288,"bytes":parent.wallet.to_string()}}
            ])
        );
    }

    #[test]
    fn invalid_inspection_response_does_not_advance_observed_slot() {
        let binding = inspection_binding();
        let parent = InspectionParent::new(&binding).unwrap();
        let address = key(4);
        let mut malformed = subaccount_data(&parent, &address);
        malformed[16] ^= 1;
        let (rpc, server) = mock_rpc(vec![
            json!({"context":{"slot":12}, "value":0}),
            json!({"context":{"slot":20}, "value":record_account(&parent, &malformed)}),
            json!({"context":{"slot":13}, "value":0}),
        ]);
        rpc.address_balance(&key(5)).unwrap();
        assert!(rpc.subaccounts(&binding, Some(&address)).is_err());
        assert_eq!(rpc.min_slot.get(), 12);
        rpc.address_balance(&key(5)).unwrap();
        let requests = server.join().unwrap();
        assert_eq!(requests[2]["params"][1]["minContextSlot"], 12);
    }

    #[test]
    fn discovery_transport_accepts_256_maximum_size_signers() {
        let binding = inspection_binding();
        let parent = InspectionParent::new(&binding).unwrap();
        let entries = (0u16..256).map(|index| {
            let mut key_bytes = [19; 32];
            key_bytes[..2].copy_from_slice(&index.to_le_bytes());
            let address = bs58::encode(key_bytes).into_string();
            json!({"pubkey":address, "account":record_account(&parent, &signer_data(&parent, &address, 0))})
        }).collect::<Vec<_>>();
        let response = json!({"context":{"slot":12}, "value":entries});
        let encoded_length = response.to_string().len();
        assert!(encoded_length > 2_097_152 && encoded_length < 8_388_608);
        let (rpc, server) = mock_rpc(vec![response]);
        assert_eq!(
            rpc.signers(&binding, None).unwrap()["signers"]
                .as_array()
                .unwrap()
                .len(),
            256
        );
        assert_eq!(rpc.min_slot.get(), 12);
        server.join().unwrap();
    }

    fn inspection_binding() -> Value {
        let program = addr(&key(1)).unwrap();
        let wallet = addr(&key(2)).unwrap();
        let (vault, _) =
            Address::find_program_address(&[b"vegakey-vault-v1", wallet.as_ref()], &program);
        json!({"wallet":{"programAddress":program.to_string(), "walletAddress":wallet.to_string(),
            "address":vault.to_string(), "domain":STANDARD.encode([3;32]), "rpId":"example.com",
            "origins":["https://example.com"]}, "payerAddress":key(9)})
    }

    fn record_account(parent: &InspectionParent, data: &[u8]) -> Value {
        json!({"owner":parent.program.to_string(), "executable":false,
            "data":[STANDARD.encode(data), "base64"]})
    }

    fn subaccount_data(parent: &InspectionParent, address: &str) -> Vec<u8> {
        let address = addr(address).unwrap();
        let (_, bump) = Address::find_program_address(
            &[b"vegakey-subvault-v1", address.as_ref()],
            &parent.program,
        );
        let mut data = vec![0; Subaccount::LEN];
        data[..8].copy_from_slice(b"VGSUB001");
        data[8] = bump;
        data[9] = 1;
        data[16..48].copy_from_slice(parent.wallet.as_ref());
        data[48..56].copy_from_slice(&u64::MAX.to_le_bytes());
        data
    }

    fn signer_data(parent: &InspectionParent, address: &str, algorithm: u8) -> Vec<u8> {
        let size = match algorithm {
            0 | 1 => Signer::LEN,
            2 => FalconSigner::LEN,
            3 => WinternitzSigner::LEN,
            4 => NativeSigner::LEN,
            _ => unreachable!(),
        };
        let mut data = vec![0; size];
        data[..8].copy_from_slice(b"VGSIG001");
        data[9] = parent.vault_bump;
        data[10] = 1;
        data[11] = 1;
        data[12] = algorithm;
        data[24..288].copy_from_slice(&parent.policy_identity);
        data[288..320].copy_from_slice(parent.wallet.as_ref());
        let address = addr(address).unwrap();
        let (policy, _) = Address::find_program_address(
            &[
                b"vegakey-grant-v1",
                parent.wallet.as_ref(),
                address.as_ref(),
            ],
            &parent.program,
        );
        data[320..352].copy_from_slice(policy.as_ref());
        match algorithm {
            0 => data[size - 64..].fill(7),
            1 => {
                let secret = p256::SecretKey::from_slice(&[1; 32]).unwrap();
                use p256::elliptic_curve::sec1::ToEncodedPoint;
                data[384..417]
                    .copy_from_slice(secret.public_key().to_encoded_point(true).as_bytes());
            }
            2 => data[1408..].fill(7),
            3 => data[384..].fill(7),
            4 => data[384..].copy_from_slice(addr(&key(9)).unwrap().as_ref()),
            _ => unreachable!(),
        }
        data
    }

    fn discovery(address: &str, account: Value) -> Value {
        json!({"context":{"slot":12}, "value":[{"pubkey":address, "account":account}]})
    }

    #[test]
    fn subaccount_inspection_preserves_exact_nonce_and_stored_bump() {
        let parent = InspectionParent::new(&inspection_binding()).unwrap();
        let address = key(4);
        let mut data = subaccount_data(&parent, &address);
        // A valid stored bump need not be the canonical find_program_address bump.
        let address_key = addr(&address).unwrap();
        let canonical = data[8];
        data[8] = (0..canonical)
            .find(|bump| {
                Address::create_program_address(
                    &[b"vegakey-subvault-v1", address_key.as_ref(), &[*bump]],
                    &parent.program,
                )
                .is_ok()
            })
            .unwrap();
        let expected_vault = Address::create_program_address(
            &[b"vegakey-subvault-v1", address_key.as_ref(), &[data[8]]],
            &parent.program,
        )
        .unwrap();
        let result = discovery(&address, record_account(&parent, &data));
        let parsed = parse_records(&result, &parent, None, RecordKind::Subaccount, 12).unwrap();
        assert_eq!(
            parsed["subaccounts"][0],
            json!({"subaccountAddress":address,
            "vaultAddress":expected_vault.to_string(), "enabled":true, "createdNonce":u64::MAX.to_string()})
        );
        let single = json!({"context":{"slot":12}, "value":result["value"][0]["account"]});
        assert_eq!(
            parse_records(&single, &parent, Some(&address), RecordKind::Subaccount, 12).unwrap()
                ["subaccount"],
            parsed["subaccounts"][0]
        );
    }

    #[test]
    fn subaccount_inspection_rejects_foreign_malformed_and_invalid_stored_bumps() {
        let parent = InspectionParent::new(&inspection_binding()).unwrap();
        let address = key(4);
        let data = subaccount_data(&parent, &address);
        for offset in [0, 9, 10, 16, 56, 127] {
            let mut bad = data.clone();
            bad[offset] ^= 7;
            assert!(
                parse_subaccount(&address, &record_account(&parent, &bad), &parent).is_err(),
                "offset {offset}"
            );
        }
        for length in [127, 129] {
            let mut bad = data.clone();
            bad.resize(length, 0);
            assert!(parse_subaccount(&address, &record_account(&parent, &bad), &parent).is_err());
        }
        let mut bad = data;
        let address_key = addr(&address).unwrap();
        bad[8] = (0..=255)
            .find(|bump| {
                Address::create_program_address(
                    &[b"vegakey-subvault-v1", address_key.as_ref(), &[*bump]],
                    &parent.program,
                )
                .is_err()
            })
            .unwrap();
        assert!(parse_subaccount(&address, &record_account(&parent, &bad), &parent).is_err());
    }

    #[test]
    fn inspection_rejects_bad_rpc_envelopes_duplicate_overlarge_and_protected_records() {
        let parent = InspectionParent::new(&inspection_binding()).unwrap();
        let address = key(4);
        let account = record_account(&parent, &subaccount_data(&parent, &address));
        let valid = discovery(&address, account.clone());
        assert!(parse_records(&valid, &parent, None, RecordKind::Subaccount, 13).is_err());
        for (pointer, bad) in [
            ("/context/slot", json!("12")),
            ("/value/0/pubkey", json!("bad")),
            ("/value/0/account/owner", json!(key(8))),
            ("/value/0/account/executable", json!(true)),
            ("/value/0/account/data/1", json!("base64+zstd")),
            ("/value/0/account/data/0", json!("====")),
        ] {
            let mut result = valid.clone();
            *result.pointer_mut(pointer).unwrap() = bad;
            assert!(
                parse_records(&result, &parent, None, RecordKind::Subaccount, 0).is_err(),
                "{pointer}"
            );
        }
        for count in [2, 257] {
            let mut result = valid.clone();
            result["value"] = json!(vec![valid["value"][0].clone(); count]);
            assert!(parse_records(&result, &parent, None, RecordKind::Subaccount, 0).is_err());
        }
        for address in [
            parent.program.to_string(),
            parent.wallet.to_string(),
            parent.vault.to_string(),
            key(9),
            key(0),
        ] {
            assert!(parse_records(
                &json!({"context":{"slot":12}, "value":null}),
                &parent,
                Some(&address),
                RecordKind::Subaccount,
                0
            )
            .is_err());
        }
        for kind in [RecordKind::Subaccount, RecordKind::Signer] {
            assert!(parse_records(
                &json!({"context":{"slot":12}}),
                &parent,
                Some(&address),
                kind,
                0
            )
            .is_err());
            assert!(parse_records(
                &json!({"context":{"slot":12}, "value":null}),
                &parent,
                Some(&address),
                kind,
                0
            )
            .is_ok());
            assert!(parse_records(
                &json!({"context":{"slot":12}, "value":[]}),
                &parent,
                None,
                kind,
                0
            )
            .is_ok());
        }
    }

    #[test]
    fn signer_inspection_includes_every_algorithm_and_native_payer_authority() {
        let parent = InspectionParent::new(&inspection_binding()).unwrap();
        let mut entries = vec![];
        for (id, name) in ["ml-dsa-44", "es256", "falcon-512", "winternitz", "solana"]
            .iter()
            .enumerate()
        {
            let address = key(10 + id as u8);
            let data = signer_data(&parent, &address, id as u8);
            let account = record_account(&parent, &data);
            let record = parse_signer(&address, &account, &parent).unwrap();
            assert_eq!(record["algorithm"], *name);
            assert_eq!(record["status"], "active");
            assert_eq!(record["publicKeyBase64"].is_string(), matches!(id, 1 | 3));
            assert_eq!(record["authorityAddress"].is_string(), id == 4);
            if id == 4 {
                assert_eq!(record["authorityAddress"], key(9));
            }
            let single = json!({"context":{"slot":12}, "value":account});
            assert_eq!(
                parse_records(&single, &parent, Some(&address), RecordKind::Signer, 12).unwrap()
                    ["signer"],
                record
            );
            entries.push(json!({"pubkey":address, "account":account}));
        }
        let result = json!({"context":{"slot":12}, "value":entries});
        assert_eq!(
            parse_records(&result, &parent, None, RecordKind::Signer, 12).unwrap()["signers"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
    }

    #[test]
    fn signer_inspection_rejects_invalid_policy_identity_and_format_for_every_algorithm() {
        let parent = InspectionParent::new(&inspection_binding()).unwrap();
        let address = key(4);
        for algorithm in 0..=4 {
            let valid = signer_data(&parent, &address, algorithm);
            for offset in [0, 8, 9, 11, 13, 24, 56, 88, 90, 281, 282, 288, 320, 352] {
                let mut bad = valid.clone();
                bad[offset] ^= 7;
                assert!(
                    parse_signer(&address, &record_account(&parent, &bad), &parent).is_err(),
                    "algorithm {algorithm}, offset {offset}"
                );
            }
            for status in [4, 255] {
                let mut bad = valid.clone();
                bad[10] = status;
                assert!(parse_signer(&address, &record_account(&parent, &bad), &parent).is_err());
            }
            for length in [valid.len() - 1, valid.len() + 1] {
                let mut bad = valid.clone();
                bad.resize(length, 0);
                assert!(parse_signer(&address, &record_account(&parent, &bad), &parent).is_err());
            }
            let mut unrestricted = valid.clone();
            unrestricted[320..352].fill(0);
            assert_eq!(
                parse_signer(&address, &record_account(&parent, &unrestricted), &parent).is_ok(),
                algorithm != 4
            );
            for status in [0, 2, 3] {
                let mut state = unrestricted.clone();
                state[10] = status;
                assert_eq!(
                    parse_signer(&address, &record_account(&parent, &state), &parent).is_ok(),
                    algorithm != 4 && (status != 3 || algorithm == 0)
                );
            }
        }
        for (algorithm, range) in [(1, 417..418), (3, 384..425), (3, 425..466), (4, 384..416)] {
            let mut bad = signer_data(&parent, &address, algorithm);
            if algorithm == 1 {
                bad[range].fill(1);
            } else {
                bad[range].fill(0);
            }
            assert!(parse_signer(&address, &record_account(&parent, &bad), &parent).is_err());
        }
        for protected in [
            parent.wallet,
            parent.program,
            parent.vault,
            addr(&address).unwrap(),
        ] {
            let mut bad = signer_data(&parent, &address, 4);
            bad[384..416].copy_from_slice(protected.as_ref());
            assert!(parse_signer(&address, &record_account(&parent, &bad), &parent).is_err());
        }
    }

    #[test]
    fn discovery_accepts_256_distinct_records_and_rejects_257_without_truncation() {
        let parent = InspectionParent::new(&inspection_binding()).unwrap();
        for kind in [RecordKind::Subaccount, RecordKind::Signer] {
            let entries = (0u16..257)
                .map(|index| {
                    let mut key_bytes = [19; 32];
                    key_bytes[..2].copy_from_slice(&index.to_le_bytes());
                    let address = bs58::encode(key_bytes).into_string();
                    let data = match kind {
                        RecordKind::Subaccount => subaccount_data(&parent, &address),
                        RecordKind::Signer => signer_data(&parent, &address, 4),
                    };
                    json!({"pubkey":address, "account":record_account(&parent, &data)})
                })
                .collect::<Vec<_>>();
            let mut result = json!({"context":{"slot":12}, "value":entries});
            assert!(parse_records(&result, &parent, None, kind, 12).is_err());
            result["value"].as_array_mut().unwrap().pop();
            assert!(parse_records(&result, &parent, None, kind, 12).is_ok());
            result["value"][1] = result["value"][0].clone();
            assert!(parse_records(&result, &parent, None, kind, 12).is_err());
        }
    }

    fn key(byte: u8) -> String {
        bs58::encode([byte; 32]).into_string()
    }

    fn token_result(selector: &str) -> Value {
        let (owner, program) = token_program_ids(selector).unwrap();
        json!({"context":{"slot":12}, "value":[{
            "pubkey":key(2), "account":{"owner":owner, "executable":false, "data":{
                "program":program, "parsed":{"type":"account", "info":{
                    "owner":key(1), "mint":key(3), "state":"initialized",
                    "tokenAmount":{"amount":u64::MAX.to_string(), "decimals":255, "uiAmount":null}
                }}
            }}
        }]})
    }

    #[test]
    fn balance_requires_integer_amount_and_monotonic_integer_slot() {
        let valid = json!({"context":{"slot":12}, "value":u64::MAX});
        assert_eq!(
            parse_balance(&valid, &key(1), 12).unwrap(),
            json!({
                "address":key(1), "lamports":u64::MAX.to_string(), "observedSlot":12
            })
        );
        assert!(parse_balance(&valid, &key(1), 13).is_err());
        for invalid in [json!(-1), json!(1.5), json!("1"), Value::Null] {
            let mut response = valid.clone();
            response["value"] = invalid.clone();
            assert!(parse_balance(&response, &key(1), 0).is_err());
            response = valid.clone();
            response["context"]["slot"] = invalid;
            assert!(parse_balance(&response, &key(1), 0).is_err());
        }
    }

    #[test]
    fn parses_both_token_programs_with_minimal_exact_amounts() {
        for selector in ["spl-token", "token-2022"] {
            let result = token_result(selector);
            assert_eq!(
                parse_token_accounts(&result, &key(1), selector, 12).unwrap(),
                json!({
                    "address":key(1), "tokenProgram":selector, "observedSlot":12,
                    "accounts":[{"address":key(2), "mint":key(3), "amount":u64::MAX.to_string(),
                        "decimals":255, "state":"initialized"}]
                })
            );
            assert!(parse_token_accounts(&result, &key(1), selector, 13).is_err());
            let mut frozen = result.clone();
            frozen["value"][0]["account"]["data"]["parsed"]["info"]["state"] = json!("frozen");
            assert!(parse_token_accounts(&frozen, &key(1), selector, 0).is_ok());
        }
        assert!(token_program_ids("all").is_err());
    }

    #[test]
    fn rejects_malformed_token_accounts_and_overflow() {
        let valid = token_result("spl-token");
        let invalids = [
            ("/value/0/pubkey", json!("bad")),
            ("/value/0/account/owner", json!(key(4))),
            ("/value/0/account/executable", json!(true)),
            ("/value/0/account/data/program", json!("spl-token-2022")),
            ("/value/0/account/data/parsed/type", json!("mint")),
            ("/value/0/account/data/parsed/info/owner", json!(key(4))),
            ("/value/0/account/data/parsed/info/mint", json!("bad")),
            (
                "/value/0/account/data/parsed/info/state",
                json!("uninitialized"),
            ),
            (
                "/value/0/account/data/parsed/info/tokenAmount/decimals",
                json!(256),
            ),
            (
                "/value/0/account/data/parsed/info/tokenAmount/decimals",
                json!(1.5),
            ),
        ];
        for (pointer, value) in invalids {
            let mut result = valid.clone();
            *result.pointer_mut(pointer).unwrap() = value;
            assert!(
                parse_token_accounts(&result, &key(1), "spl-token", 0).is_err(),
                "{pointer}"
            );
        }
        for amount in ["", "01", "+1", "-1", "1.0", "18446744073709551616"] {
            let mut result = valid.clone();
            result["value"][0]["account"]["data"]["parsed"]["info"]["tokenAmount"]["amount"] =
                json!(amount);
            assert!(
                parse_token_accounts(&result, &key(1), "spl-token", 0).is_err(),
                "{amount}"
            );
        }
        let mut result = valid.clone();
        result["value"] = json!(vec![valid["value"][0].clone(); 256]);
        assert!(parse_token_accounts(&result, &key(1), "spl-token", 0).is_ok());
        result["value"]
            .as_array_mut()
            .unwrap()
            .push(valid["value"][0].clone());
        assert!(parse_token_accounts(&result, &key(1), "spl-token", 0).is_err());
    }
}
