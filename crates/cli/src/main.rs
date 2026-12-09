mod device;
mod mcp;
mod policy;
mod rpc;
mod storage;
mod wire;
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use solana_address::Address;
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::{Path, PathBuf},
    str::FromStr,
};

fn exact(v: &Value, fields: &[&str]) -> Result<()> {
    let o = v
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Expected a JSON object."))?;
    ensure!(
        o.len() == fields.len() && fields.iter().all(|k| o.contains_key(*k)),
        "Unexpected or missing JSON fields."
    );
    Ok(())
}
fn string<'a>(v: &'a Value, field: &str) -> Result<&'a str> {
    let s = v[field]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("Missing or invalid {field}."))?;
    ensure!(
        !s.is_empty() && s.len() <= 8192,
        "Invalid text field {field}."
    );
    Ok(s)
}
fn b64(s: &str, len: Option<usize>) -> Result<Vec<u8>> {
    let b = STANDARD.decode(s).context("Invalid canonical base64.")?;
    ensure!(
        STANDARD.encode(&b) == s && len.is_none_or(|n| n == b.len()),
        "Invalid canonical base64."
    );
    Ok(b)
}
fn addr(s: &str) -> Result<Address> {
    let address = Address::from_str(s).context("Invalid address.")?;
    ensure!(address.to_string() == s, "Invalid canonical address.");
    Ok(address)
}
fn output(out: &mut dyn Write, v: &Value) -> Result<()> {
    writeln!(out, "{}", serde_json::to_string_pretty(v)?)?;
    Ok(())
}
fn origin(s: &str) -> Result<url::Url> {
    let u = url::Url::parse(s)?;
    ensure!(
        u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && u.path() == "/"
            && (u.scheme() == "https"
                || (u.scheme() == "http"
                    && ["localhost", "127.0.0.1", "[::1]"].contains(&u.host_str().unwrap_or("")))),
        "Expected an HTTPS origin or a loopback HTTP origin."
    );
    Ok(u)
}

fn binding(v: &Value) -> Result<()> {
    exact(
        v,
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
    ensure!(v["version"] == 1, "Unsupported grant version.");
    validate_name(string(v, "name")?)?;
    p256::PublicKey::from_sec1_bytes(&b64(string(v, "publicKey")?, Some(33))?)?;
    let w = &v["wallet"];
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
    for f in ["walletAddress", "address", "programAddress", "genesisHash"] {
        addr(string(w, f)?)?;
    }
    let key = b64(string(w, "publicKey")?, None)?;
    match string(w, "algorithm")? {
        "es256" => {
            ensure!(key.len() == 33, "Invalid root key.");
            p256::PublicKey::from_sec1_bytes(&key)?;
        }
        "ml-dsa-44" => ensure!(key.len() == 1312, "Invalid root key."),
        _ => bail!("Unsupported root algorithm."),
    };
    ensure!(
        b64(string(w, "domain")?, Some(32))?.iter().any(|n| *n != 0),
        "Invalid deployment domain."
    );
    ensure!(
        ["localnet", "devnet", "testnet"].contains(&string(w, "network")?),
        "Unsupported network."
    );
    let origins = w["origins"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("Invalid origins."))?;
    ensure!(
        !origins.is_empty() && origins.len() <= 16,
        "Invalid origin allowlist."
    );
    let mut unique = HashSet::new();
    let rp = string(w, "rpId")?;
    for value in origins {
        let s = value
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("Invalid origin."))?;
        let u = origin(s)?;
        ensure!(
            u.origin().ascii_serialization() == s && unique.insert(s),
            "Invalid canonical or duplicate origin."
        );
        let host = u.host_str().unwrap_or("");
        ensure!(
            host == rp || host.ends_with(&format!(".{rp}")),
            "Invalid RP/origin binding."
        );
    }
    let bytes = b64(string(v, "policyBase64")?, None)?;
    policy::validate_policy(&bytes)?;
    let digest = wire::hash(&[b"vegakey-grant-policy-v1".as_slice(), &bytes].concat());
    let hex = digest
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    ensure!(
        string(v, "policyHash")? == hex,
        "Policy hash does not match policy bytes."
    );
    let program = addr(string(w, "programAddress")?)?;
    let wallet = addr(string(w, "walletAddress")?)?;
    let signer = addr(string(v, "signerAddress")?)?;
    let (policy, _) = Address::find_program_address(
        &[b"vegakey-grant-v1", wallet.as_ref(), signer.as_ref()],
        &program,
    );
    ensure!(
        policy.to_string() == string(v, "policyAddress")?,
        "Policy PDA does not match wallet and signer."
    );
    let (vault, _) =
        Address::find_program_address(&[b"vegakey-vault-v1", wallet.as_ref()], &program);
    ensure!(
        vault.to_string() == string(w, "address")?,
        "Derived wallet vault does not match the imported binding."
    );
    Ok(())
}
fn validate_name(s: &str) -> Result<()> {
    ensure!(
        !s.trim().is_empty()
            && s.encode_utf16().count() <= 80
            && !s.chars().any(|c| (c as u32) < 32 || c == '\u{7f}'),
        "Invalid v1 agent name."
    );
    Ok(())
}
fn read_state(path: &Path) -> Result<Option<Value>> {
    match storage::read_json(path, true) {
        Ok(state) => {
            ensure!(state["version"] == 1, "Unsupported state version.");
            binding(&state["binding"])?;
            if let Some(journal) = state.get("journal") {
                rpc::validate_journal(journal)?;
            }
            Ok(Some(state))
        }
        Err(error)
            if error
                .downcast_ref::<std::io::Error>()
                .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}
const AGENTS: &[(&str, &str)] = &[
    ("claude", "Claude"),
    ("codex", "Codex"),
    ("chatgpt", "ChatGPT"),
    ("nanocodex", "Nanocodex"),
    ("vercel-ai-sdk", "Vercel AI SDK"),
    ("cursor", "Cursor"),
    ("opencode", "OpenCode"),
    ("copilot", "GitHub Copilot"),
    ("pi", "Pi"),
    ("omp", "Oh My Pi"),
    ("amp", "Amp"),
    ("cline", "Cline"),
    ("openclaw", "OpenClaw"),
    ("hermes", "Hermes"),
    ("grok", "Grok"),
    ("kimi", "Kimi"),
    ("antigravity", "Antigravity"),
    ("tact", "Tact"),
    ("opencode2", "OpenCode 2"),
    ("droid", "Droid"),
    ("prime-agent", "Prime Agent"),
    ("fx", "FX"),
    ("deepseek", "DeepSeek"),
    ("gemini-cli", "Gemini CLI"),
    ("aider", "Aider"),
    ("continue", "Continue"),
    ("kilo-code", "Kilo Code"),
    ("goose", "Goose"),
    ("qwen-code", "Qwen Code"),
    ("other", "Agent"),
];
const HELP:&str="Vega CLI — native local wallet tooling\n\nvega agent init --agent claude\nvega agent login --agent claude\nvega agent login --agent codex --no-open\nvega agent import --agent claude --grant ./grant.json --rpc <url> --payer ./payer.json\nvega agent identity --agent claude\nvega address-balance --agent claude --address <address> --rpc <url> --payer ./payer.json\nvega signers --agent claude --rpc <url> --payer ./payer.json\nvega signer --agent claude --signer-address <address> --rpc <url> --payer ./payer.json\nvega subaccounts --agent claude --rpc <url> --payer ./payer.json\nvega subaccount --agent claude --subaccount-address <address> --rpc <url> --payer ./payer.json\nvega close-token-accounts --agent claude --accounts-stdin --destination <rent recipient> --token-program <spl-token|token-2022> --rpc <url> --payer ./payer.json\nvega status --agent claude --rpc <url> --payer ./payer.json\nvega wallet --agent claude --rpc <url> --payer ./payer.json\nvega balance --agent claude --rpc <url> --payer ./payer.json\nvega tokens --agent claude --token-program <spl-token|token-2022> --rpc <url> --payer ./payer.json\nvega transfer-token --agent claude --source <token account> --destination <token account> --mint <address> --amount <base units> --decimals <0..255> --token-program <spl-token|token-2022> --rpc <url> --payer ./payer.json\nvega agent activate --agent claude --rpc <url> --payer ./payer.json\nvega transfer --agent claude --recipient <address> --amount <SOL decimal> --rpc <url> --payer ./payer.json\nvega execute --agent claude --instructions ./instructions.json --rpc <url> --payer ./payer.json\nvega reconcile --agent claude --rpc <url> --payer ./payer.json\nvega mcp serve --agent <id>|--key <path> --rpc <url> --payer <path> [--origin <origin>] [--account-url <origin>] [--allow-write]\n\n--instructions-stdin replaces --instructions for inline execute JSON.\n--grant-stdin replaces --grant for inline public import JSON.\n--key <path> replaces the default ~/.vegakey/agents/<agent>.key.json.\nlogin: --name <display name> --account-url <HTTPS origin> --no-open\n--timeout <1..900 seconds> bounds device waiting (default 900).\n--no-wait prints an offline manual request instead of device delivery.\n--origin <exact allowed origin> selects an imported wallet origin.\nInstructions: [{programId,keys:[{pubkey,isSigner,isWritable}],dataBase64}]\nLogin creates a local software P-256 key, prints a device code and waits for approval.\nApprove with your main passkey. Login imports the exact public grant before acknowledgement.\nRun vega agent activate explicitly to prove key possession. Login never activates or spends. Private keys never leave this device.\nSoftware delegate proofs do not establish native passkey user verification.\nFull execution grants are unsupported. Trusted programs have no financial cap.\nAn unresolved signed journal blocks mutations. Reconcile reads finalized history\nand never broadcasts. After a crash, check the PID before removing a stale .lock.\n";
fn main() {
    if let Err(error) = run() {
        eprintln!("{error:#}");
        std::process::exit(1)
    }
}
fn run() -> Result<()> {
    let args = std::env::args()
        .skip(1)
        .filter(|s| s != "--")
        .collect::<Vec<_>>();
    if args.first().is_some_and(|a| a == "mcp") {
        return mcp::serve(&args[1..]);
    }
    run_with_io(
        args,
        &mut std::io::stdin().lock(),
        &mut std::io::stdout().lock(),
    )
}

fn is_agent_command(command: &str) -> bool {
    matches!(
        command,
        "init" | "login" | "identity" | "import" | "activate"
    )
}

// Shared by the terminal and MCP. Every wallet action retains the same lock,
// binding validation, finalized chain checks, policy checks and signed journal.
fn run_with_io(mut args: Vec<String>, input: &mut dyn Read, out: &mut dyn Write) -> Result<()> {
    if args == ["--version"] {
        writeln!(out, "vega {}", env!("CARGO_PKG_VERSION"))?;
        return Ok(());
    }
    if args.is_empty() || args[0] == "--help" || args[0] == "help" {
        writeln!(
            out,
            "{HELP}\nAgents: {}",
            AGENTS.iter().map(|a| a.0).collect::<Vec<_>>().join(", ")
        )?;
        return Ok(());
    }
    let agent_namespace = args[0] == "agent";
    if agent_namespace {
        args.remove(0);
    }
    if args.is_empty() || args[0] == "--help" {
        write!(out, "{HELP}")?;
        return Ok(());
    }
    let command = args.remove(0);
    ensure!(
        agent_namespace == is_agent_command(&command),
        "Unknown command in this namespace. Run vega --help."
    );
    let specific = match command.as_str() {
        "login" => vec!["name", "account-url", "no-open", "no-wait", "timeout"],
        "init" => vec!["name"],
        "identity" => vec![],
        "import" => vec!["grant", "grant-stdin"],
        "address-balance" => vec!["address"],
        "signer" => vec!["signer-address"],
        "subaccount" => vec!["subaccount-address"],
        "close-token-accounts" => vec!["accounts-stdin", "destination", "token-program"],
        "transfer" => vec!["recipient", "amount"],
        "transfer-token" => vec![
            "source",
            "destination",
            "mint",
            "amount",
            "decimals",
            "token-program",
        ],
        "tokens" => vec!["token-program"],
        "execute" => vec!["instructions", "instructions-stdin"],
        "status" | "wallet" | "balance" | "activate" | "reconcile" | "signers" | "subaccounts" => {
            vec![]
        }
        _ => bail!("Unknown command. Run vega --help."),
    };
    if args.iter().any(|s| s == "--help") {
        write!(out, "{HELP}")?;
        return Ok(());
    }
    let mut options = HashMap::new();
    let mut iter = args.into_iter();
    while let Some(flag) = iter.next() {
        let name = flag
            .strip_prefix("--")
            .ok_or_else(|| anyhow::anyhow!("Invalid option."))?
            .to_owned();
        let common = ["agent", "key"];
        let chain = ["rpc", "payer", "origin"];
        ensure!(
            (common.contains(&name.as_str())
                || specific.contains(&name.as_str())
                || (!["login", "init", "identity"].contains(&command.as_str())
                    && chain.contains(&name.as_str())))
                && !options.contains_key(&name),
            "Invalid or duplicated option. Run vega --help."
        );
        let value = if [
            "no-open",
            "no-wait",
            "instructions-stdin",
            "grant-stdin",
            "accounts-stdin",
        ]
        .contains(&name.as_str())
        {
            "true".to_owned()
        } else {
            iter.next()
                .filter(|s| !s.is_empty() && !s.starts_with("--"))
                .ok_or_else(|| anyhow::anyhow!("Invalid or missing option value."))?
        };
        options.insert(name, value);
    }
    if command == "execute" {
        ensure!(
            options.contains_key("instructions") != options.contains_key("instructions-stdin"),
            "Select exactly one of --instructions or --instructions-stdin."
        );
    }
    if command == "import" {
        ensure!(
            options.contains_key("grant") != options.contains_key("grant-stdin"),
            "Select exactly one of --grant or --grant-stdin."
        );
    }
    let required = |name: &str| {
        options
            .get(name)
            .map(String::as_str)
            .ok_or_else(|| anyhow::anyhow!("--{name} is required."))
    };
    let agent = options
        .get("agent")
        .map(|a| {
            AGENTS
                .iter()
                .find(|x| x.0 == a)
                .ok_or_else(|| anyhow::anyhow!("--agent must be a supported ID. Run vega --help."))
        })
        .transpose()?;
    let path = if let Some(p) = options.get("key") {
        PathBuf::from(p)
    } else {
        let agent = agent.ok_or_else(|| anyhow::anyhow!("Select --agent or --key."))?;
        PathBuf::from(
            std::env::var_os("HOME")
                .ok_or_else(|| anyhow::anyhow!("Home directory unavailable; use --key."))?,
        )
        .join(".vegakey/agents")
        .join(format!("{}.key.json", agent.0))
    };
    let path = if path.is_absolute() {
        path
    } else {
        std::env::current_dir()?.join(path)
    };
    if command == "identity" {
        let saved = storage::read_json(&path, true)?;
        storage::key(&saved)?;
        return output(
            out,
            &json!({"version":1,"name":saved["name"],"publicKey":saved["publicKey"]}),
        );
    }
    if command == "login" || command == "init" {
        let name = options
            .get("name")
            .map(String::as_str)
            .unwrap_or(agent.map(|a| a.1).unwrap_or("Agent"));
        validate_name(name)?;
        let mut page = origin(
            options
                .get("account-url")
                .map(String::as_str)
                .unwrap_or("https://account.vegakey.org"),
        )?;
        let timeout = options
            .get("timeout")
            .map(|s| s.parse::<u64>())
            .transpose()
            .context("--timeout must be an integer from 1 to 900 seconds.")?
            .unwrap_or(900);
        ensure!(
            (1..=900).contains(&timeout),
            "--timeout must be an integer from 1 to 900 seconds."
        );
        ensure!(
            !(options.contains_key("no-wait") && options.contains_key("timeout")),
            "--timeout cannot be used with --no-wait."
        );
        if !options.contains_key("key") {
            private_directory(path.parent().unwrap())?;
        }
        let saved = if command == "init" {
            let k = storage::create_key(name)?;
            storage::write_json(&path, &k, true)?;
            k
        } else {
            match storage::read_json(&path, true) {
                Ok(v) => v,
                Err(e)
                    if e.downcast_ref::<std::io::Error>()
                        .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
                {
                    let k = storage::create_key(name)?;
                    storage::write_json(&path, &k, true)?;
                    k
                }
                Err(e) => return Err(e),
            }
        };
        storage::key(&saved)?;
        if options.contains_key("name") {
            ensure!(saved["name"]==name,"Existing key has another display name. Use its saved name or choose a new --key path.")
        }
        let request = json!({"version":1,"name":saved["name"],"publicKey":saved["publicKey"]});
        if command == "init" {
            return output(out, &request);
        }
        if !options.contains_key("no-wait") {
            return device::login(
                &path,
                &saved,
                page,
                timeout,
                options.contains_key("no-open"),
                out,
            );
        }
        let lock = storage::Lock::acquire(&path)?;
        ensure!(
            storage::read_json(&lock.key, true)? == saved,
            "Agent key changed before login."
        );
        if device::manual(&lock, &saved)? {
            return output(
                out,
                &json!({"status":"already-imported","next":"Use status to inspect this grant. Activation remains an explicit command."}),
            );
        }
        page.set_path("/agents");
        let encoded =
            url::form_urlencoded::byte_serialize(serde_json::to_string(&request)?.as_bytes())
                .collect::<String>()
                .replace('+', "%20");
        page.set_fragment(Some(&format!("request={encoded}")));
        let account_url = page.to_string();
        output(
            out,
            &json!({"status":"approval-required","keyPath":path,"request":request,"accountUrl":account_url,"next":"Review permissions in your account and approve with your main passkey. Download the public grant, then run vega agent import and vega agent activate. Login grants no wallet authority."}),
        )?;
        if !options.contains_key("no-open") {
            open_browser(&account_url)
        }
        return Ok(());
    }
    // Inline import is bounded and validated before opening any wallet files.
    // File imports retain the same validation and immutable binding checks.
    let imported = if command == "import" {
        let grant = if options.contains_key("grant-stdin") {
            storage::read_json_stream(input)?
        } else {
            storage::read_json(Path::new(required("grant")?), false)?
        };
        binding(&grant)?;
        Some(grant)
    } else {
        None
    };
    let closing = if command == "close-token-accounts" {
        ensure!(
            options.contains_key("accounts-stdin"),
            "--accounts-stdin is required."
        );
        let args = json!({"accounts":storage::read_json_stream(input)?,"destination":required("destination")?,"tokenProgram":required("token-program")?});
        wire::close_token_accounts(addr("11111111111111111111111111111111")?, &args)?;
        Some(args)
    } else {
        None
    };
    let lock = storage::Lock::acquire(&path)?;
    let key_json = storage::read_json(&lock.key, true)?;
    let key = storage::key(&key_json)?;
    let mut state = read_state(&lock.state)?;
    let grant = if let Some(grant) = imported {
        ensure!(
            state.as_ref().is_none_or(|s| s.get("journal").is_none()),
            "An unresolved signed journal blocks import. Run vega reconcile first."
        );
        grant
    } else {
        state
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("Import a grant first."))?["binding"]
            .clone()
    };
    binding(&grant)?;
    if let Some(s) = &state {
        ensure!(s["binding"]==grant,"This key already has a different imported binding. Use a separate agent key for another grant.")
    }
    ensure!(
        key_json["publicKey"] == grant["publicKey"],
        "Selected agent key does not match the imported grant."
    );
    let payer = wire::payer(&storage::read_json(Path::new(required("payer")?), true)?)?;
    let w = &grant["wallet"];
    let selected_origin = options
        .get("origin")
        .map(String::as_str)
        .unwrap_or(w["origins"][0].as_str().unwrap());
    ensure!(
        w["origins"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == selected_origin),
        "Origin is not in the immutable wallet allowlist."
    );
    let rpc = rpc::Rpc::new(required("rpc")?)?;
    rpc.genesis(string(w, "genesisHash")?)?;
    let state = state.get_or_insert_with(|| json!({"version":1,"binding":grant}));
    if command == "reconcile" {
        let Some(j) = state.get("journal") else {
            return output(
                out,
                &json!({"status":"none","lastResult":state.get("lastResult").unwrap_or(&Value::Null)}),
            );
        };
        let result = rpc.reconcile(j)?;
        let signature = j["signature"].clone();
        if result != "pending" {
            state["lastResult"] = json!({"signature":signature,"outcome":result});
            state.as_object_mut().unwrap().remove("journal");
            storage::write_json(&lock.state, state, false)?;
        }
        return output(out, &json!({"status":result,"signature":signature}));
    }
    let snapshot = rpc.snapshot(&grant)?;
    if command == "address-balance" {
        return output(out, &rpc.address_balance(required("address")?)?);
    }
    if ["signers", "signer", "subaccounts", "subaccount"].contains(&command.as_str()) {
        // This ephemeral guard is never written into the exact imported binding.
        let mut inspection = grant.clone();
        inspection["payerAddress"] =
            json!(bs58::encode(payer.verifying_key().as_bytes()).into_string());
        let value = match command.as_str() {
            "signers" => rpc.signers(&inspection, None)?,
            "signer" => rpc.signers(&inspection, Some(required("signer-address")?))?,
            "subaccounts" => rpc.subaccounts(&inspection, None)?,
            _ => rpc.subaccounts(&inspection, Some(required("subaccount-address")?))?,
        };
        return output(out, &value);
    }
    if command == "wallet" {
        let policy = policy::validate_policy(&b64(string(&grant, "policyBase64")?, None)?)?;
        return output(
            out,
            &json!({"wallet":w,"agent":{"name":grant["name"],"publicKey":grant["publicKey"],"signerAddress":grant["signerAddress"],"policyAddress":grant["policyAddress"],"policyHash":grant["policyHash"],"policyBase64":grant["policyBase64"]},"policy":policy.describe(),"origin":selected_origin,"payerAddress":bs58::encode(payer.verifying_key().as_bytes()).into_string(),"observedSlot":snapshot["observedSlot"]}),
        );
    }
    if command == "balance" {
        return output(
            out,
            &rpc.balances(
                string(w, "address")?,
                &bs58::encode(payer.verifying_key().as_bytes()).into_string(),
            )?,
        );
    }
    if command == "tokens" {
        return output(
            out,
            &rpc.token_accounts(string(w, "address")?, required("token-program")?)?,
        );
    }
    if command == "import" {
        storage::write_json(&lock.state, state, false)?;
        return output(
            out,
            &json!({"status":"imported","signerAddress":grant["signerAddress"]}),
        );
    }
    if command == "status" {
        let mut value = snapshot.clone();
        value["expiresAt"] = snapshot["validUntil"].clone();
        value["remainingNativeLamports"] = snapshot["remainingNative"].clone();
        value["signerAddress"] = grant["signerAddress"].clone();
        value["policyAddress"] = grant["policyAddress"].clone();
        value["pendingTransaction"] = state
            .get("journal")
            .map(|j| json!({"signature":j["signature"],"kind":j["kind"]}))
            .unwrap_or(Value::Null);
        return output(out, &value);
    }
    ensure!(
        state.get("journal").is_none(),
        "A signed transaction needs reconciliation. Run vega reconcile before another mutation."
    );
    let time = number_i64(&snapshot["chainTime"])?;
    let mut calls_for_validation = None;
    let (kind, action, tail, nonce) = if command == "activate" {
        ensure!(
            snapshot["policyStatus"] == "active"
                && snapshot["enrollmentEpoch"] == snapshot["controlEpoch"]
                && time < number_i64(&snapshot["validUntil"])?
                && snapshot["signerStatus"] != "revoked",
            "Grant is expired or revoked."
        );
        if snapshot["signerStatus"] == "active" {
            return output(out, &json!({"status":"active","signature":Value::Null}));
        }
        ensure!(
            snapshot["signerStatus"] == "pending",
            "Signer is not pending activation."
        );
        (
            14,
            addr(string(&grant, "signerAddress")?)?.as_ref().to_vec(),
            vec![],
            number_u64(&snapshot["nonce"])?,
        )
    } else {
        ensure!(
            snapshot["executable"] == true,
            "Grant is not currently executable. Check activation, expiry, revocation and limits."
        );
        let calls = if command == "transfer" {
            vec![wire::transfer(
                addr(string(w, "address")?)?,
                required("recipient")?,
                required("amount")?,
            )?]
        } else if command == "transfer-token" {
            let decimals = required("decimals")?
                .parse::<u8>()
                .context("Token decimals must be an integer from 0 to 255.")?;
            vec![wire::token_transfer(
                addr(string(w, "address")?)?,
                &json!({"source":required("source")?,"destination":required("destination")?,"mint":required("mint")?,"amount":required("amount")?,"decimals":decimals,"tokenProgram":required("token-program")?}),
            )?]
        } else if let Some(args) = &closing {
            let calls = wire::close_token_accounts(addr(string(w, "address")?)?, args)?;
            let inventory =
                rpc.token_accounts(string(w, "address")?, required("token-program")?)?;
            let owned = inventory["accounts"]
                .as_array()
                .context("Invalid token inventory.")?;
            for address in args["accounts"]
                .as_array()
                .expect("validated closure array")
            {
                ensure!(
                    owned
                        .iter()
                        .any(|account| account["address"] == *address && account["amount"] == "0"),
                    "Token closure requires empty vault-owned token accounts."
                );
            }
            calls
        } else {
            let instructions = if options.contains_key("instructions-stdin") {
                storage::read_json_stream(input)?
            } else {
                storage::read_json(Path::new(required("instructions")?), false)?
            };
            wire::instructions(&instructions)?
        };
        policy::validate_calls(&grant, &snapshot, &calls)?;
        let (kind, action, tail) = wire::execution(&grant, &calls)?;
        calls_for_validation = Some(calls);
        (kind, action, tail, number_u64(&snapshot["sequence"])?)
    };
    let instructions = wire::authorized(
        &grant,
        &key,
        selected_origin,
        nonce,
        time.checked_add(300).context("Chain time overflow.")?,
        kind,
        action,
        tail,
    )?;
    let (blockhash, height) = rpc.latest_blockhash()?;
    let (transaction, signature) = wire::transaction(&instructions, &payer, &blockhash)?;
    rpc.simulate(&transaction)?;
    // Persist exact signed wire and fsync both file and directory before any broadcast.
    state["journal"] = wire::journal(
        &transaction,
        &signature,
        if kind == 14 {
            "activateSigner"
        } else {
            "execute"
        },
        height,
    );
    storage::write_json(&lock.state, state, false)?;
    let latest = rpc.snapshot(&grant)?;
    ensure!(
        latest[if kind == 14 { "nonce" } else { "sequence" }]
            == snapshot[if kind == 14 { "nonce" } else { "sequence" }],
        "Authorization state changed. The signed journal requires reconciliation."
    );
    if kind == 14 {
        ensure!(
            latest["signerStatus"] == "pending"
                && latest["policyStatus"] == "active"
                && latest["controlEpoch"] == latest["enrollmentEpoch"]
                && number_i64(&latest["chainTime"])? < number_i64(&latest["validUntil"])?,
            "Grant changed before broadcast. Run vega reconcile."
        );
    } else {
        if let Some(calls) = &calls_for_validation {
            policy::validate_calls(&grant, &latest, calls)?;
        }
        ensure!(
            latest["executable"] == true,
            "Grant changed before broadcast. Run vega reconcile."
        );
    }
    rpc.broadcast(&transaction, &signature)?;
    output(
        out,
        &json!({"status":"submitted","signature":signature,"next":"Run vega reconcile before another mutation."}),
    )
}
fn number_u64(v: &Value) -> Result<u64> {
    v.as_u64()
        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        .ok_or_else(|| anyhow::anyhow!("Invalid chain counter."))
}
fn number_i64(v: &Value) -> Result<i64> {
    v.as_i64()
        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        .ok_or_else(|| anyhow::anyhow!("Invalid chain time."))
}
fn private_directory(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path)?;
    }
    #[cfg(not(unix))]
    {
        bail!("Secure private file permissions require a Unix platform.")
    }
    Ok(())
}
fn open_browser(url: &str) {
    let mut command = if cfg!(target_os = "macos") {
        std::process::Command::new("/usr/bin/open")
    } else {
        std::process::Command::new("xdg-open")
    };
    if command
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .is_err()
    {
        eprintln!("Browser could not open. Open accountUrl from the output to review access.")
    }
}
