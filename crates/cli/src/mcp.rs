//! Bounded MCP 2025-06-18 stdio transport over the native wallet command path.
use crate::{storage, wire, AGENTS};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Cursor, Read, Write},
    path::PathBuf,
    time::Instant,
};

const VERSION: &str = "2025-06-18";
const MAX_FRAME: u64 = storage::MAX_JSON_BYTES;

struct Config {
    args: Vec<String>,
    allow_write: bool,
    account_url: String,
    named_agent: bool,
}
impl Config {
    fn parse(args: &[String]) -> Result<Self> {
        ensure!(
            args.first().is_some_and(|a| a == "serve"),
            "Use vega mcp serve. See vega --help."
        );
        let mut options = HashMap::new();
        let mut iter = args[1..].iter();
        while let Some(flag) = iter.next() {
            let name = flag.strip_prefix("--").context("Invalid MCP option.")?;
            ensure!(
                [
                    "agent",
                    "key",
                    "rpc",
                    "payer",
                    "origin",
                    "account-url",
                    "allow-write"
                ]
                .contains(&name)
                    && !options.contains_key(name),
                "Invalid or duplicated MCP option."
            );
            let value = if name == "allow-write" {
                "true"
            } else {
                iter.next()
                    .filter(|s| !s.is_empty() && !s.starts_with("--"))
                    .context("Missing MCP option value.")?
            };
            options.insert(name, value);
        }
        ensure!(
            options.contains_key("agent") != options.contains_key("key"),
            "Select exactly one of --agent or --key."
        );
        let key = if let Some(path) = options.get("key") {
            PathBuf::from(path)
        } else {
            let agent = options["agent"];
            ensure!(
                AGENTS.iter().any(|a| a.0 == agent),
                "Unsupported --agent ID. See vega --help."
            );
            PathBuf::from(
                std::env::var_os("HOME").context("Home directory unavailable; use --key.")?,
            )
            .join(".vegakey/agents")
            .join(format!("{agent}.key.json"))
        };
        let absolute = |path: PathBuf| -> Result<String> {
            let path = if path.is_absolute() {
                path
            } else {
                std::env::current_dir()?.join(path)
            };
            path.into_os_string()
                .into_string()
                .map_err(|_| anyhow::anyhow!("Expected a UTF-8 wallet path."))
        };
        let rpc = options.get("rpc").context("--rpc is required.")?;
        crate::rpc::Rpc::new(rpc).context("Invalid startup RPC configuration.")?;
        let payer = options.get("payer").context("--payer is required.")?;
        let mut pinned = vec![
            "--key".into(),
            absolute(key)?,
            "--rpc".into(),
            (*rpc).into(),
            "--payer".into(),
            absolute(PathBuf::from(payer))?,
        ];
        if let Some(origin) = options.get("origin") {
            crate::origin(origin).context("Invalid startup origin.")?;
            pinned.extend(["--origin".into(), (*origin).into()]);
        }
        let account_url = options
            .get("account-url")
            .copied()
            .unwrap_or("https://account.vegakey.org");
        let account = crate::origin(account_url).context("Invalid startup account origin.")?;
        ensure!(
            account.origin().ascii_serialization() == account_url,
            "Expected an exact startup account origin."
        );
        Ok(Self {
            args: pinned,
            allow_write: options.contains_key("allow-write"),
            account_url: account_url.into(),
            named_agent: options.contains_key("agent"),
        })
    }

    fn call(&self, name: &str, args: &Value) -> Result<Value> {
        let command = match name {
            "vega_agent_identity" => "identity",
            "vega_status" => "status",
            "vega_reconcile" => "reconcile",
            "vega_wallet" => "wallet",
            "vega_balance" => "balance",
            "vega_tokens" => "tokens",
            "vega_address_balance" => "address-balance",
            "vega_signers" => "signers",
            "vega_signer" => "signer",
            "vega_subaccounts" => "subaccounts",
            "vega_subaccount" => "subaccount",
            "vega_agent_activate" if self.allow_write => "activate",
            "vega_transfer" if self.allow_write => "transfer",
            "vega_transfer_token" if self.allow_write => "transfer-token",
            "vega_execute" if self.allow_write => "execute",
            "vega_agent_init" if self.allow_write => "init",
            "vega_agent_login" if self.allow_write => "login",
            "vega_agent_import" if self.allow_write => "import",
            "vega_close_token_accounts" if self.allow_write => "close-token-accounts",
            _ => bail!("Unknown or disabled tool."),
        };
        let mut argv = Vec::new();
        if crate::is_agent_command(command) {
            argv.push("agent".into());
        }
        argv.push(command.into());
        let setup = ["init", "login"].contains(&command);
        let local = setup || command == "identity";
        argv.extend(
            if local { &self.args[..2] } else { &self.args }
                .iter()
                .cloned(),
        );
        let mut input = Vec::new();
        match command {
            "address-balance" | "signer" | "subaccount" => {
                let (field, flag) = match command {
                    "address-balance" => ("address", "address"),
                    "signer" => ("signerAddress", "signer-address"),
                    _ => ("subaccountAddress", "subaccount-address"),
                };
                crate::exact(args, &[field])?;
                let address = crate::string(args, field)?;
                crate::addr(address)?;
                argv.extend([format!("--{flag}"), address.into()]);
            }
            "close-token-accounts" => {
                wire::close_token_accounts(crate::addr("11111111111111111111111111111111")?, args)?;
                input = serde_json::to_vec(&args["accounts"])?;
                argv.extend([
                    "--accounts-stdin".into(),
                    "--destination".into(),
                    crate::string(args, "destination")?.into(),
                    "--token-program".into(),
                    crate::string(args, "tokenProgram")?.into(),
                ]);
            }
            "init" | "login" => {
                crate::exact(args, &["name"])?;
                let name = crate::string(args, "name")?;
                crate::validate_name(name)?;
                ensure!(!name.starts_with("--"), "Invalid v1 agent name.");
                argv.extend(["--name".into(), name.into()]);
                if command == "login" {
                    // An offline public approval link: never device polling or
                    // a browser launch from the MCP process.
                    argv.extend([
                        "--account-url".into(),
                        self.account_url.clone(),
                        "--no-wait".into(),
                        "--no-open".into(),
                    ]);
                }
            }
            "import" => {
                crate::exact(args, &["grant"])?;
                input = serde_json::to_vec(&args["grant"])?;
                ensure!(
                    input.len() as u64 <= storage::MAX_JSON_BYTES,
                    "Grant exceeds input bound."
                );
                crate::binding(&args["grant"])?;
                argv.push("--grant-stdin".into());
            }
            "tokens" => {
                crate::exact(args, &["tokenProgram"])?;
                let program = crate::string(args, "tokenProgram")?;
                ensure!(
                    ["spl-token", "token-2022"].contains(&program),
                    "Token program must be spl-token or token-2022."
                );
                argv.extend(["--token-program".into(), program.into()]);
            }
            "transfer-token" => {
                // Validate all fields before any wallet or RPC I/O. The real
                // vault authority is supplied by the native command path.
                wire::token_transfer(crate::addr("11111111111111111111111111111111")?, args)?;
                for (field, flag) in [
                    ("source", "source"),
                    ("destination", "destination"),
                    ("mint", "mint"),
                    ("amount", "amount"),
                    ("tokenProgram", "token-program"),
                ] {
                    argv.extend([format!("--{flag}"), crate::string(args, field)?.into()]);
                }
                argv.extend(["--decimals".into(), args["decimals"].to_string()]);
            }
            "transfer" => {
                crate::exact(args, &["recipient", "amount"])?;
                let recipient = crate::string(args, "recipient")?;
                let amount = crate::string(args, "amount")?;
                // Validate before the native parser sees any values. These are
                // canonical addresses and decimals, never options or paths.
                wire::transfer(
                    crate::addr("11111111111111111111111111111111")?,
                    recipient,
                    amount,
                )?;
                argv.extend([
                    "--recipient".into(),
                    recipient.into(),
                    "--amount".into(),
                    amount.into(),
                ]);
            }
            "execute" => {
                crate::exact(args, &["instructions"])?;
                wire::instructions(&args["instructions"])?;
                input = serde_json::to_vec(&args["instructions"])?;
                ensure!(
                    input.len() as u64 <= storage::MAX_JSON_BYTES,
                    "Instructions exceed input bound."
                );
                argv.push("--instructions-stdin".into());
            }
            _ => crate::exact(args, &[])?,
        }
        let mut output = Vec::new();
        let result = (|| -> Result<()> {
            if setup && self.named_agent {
                crate::private_directory(
                    std::path::Path::new(&self.args[1])
                        .parent()
                        .context("Invalid configured key path.")?,
                )
                .context("Cannot prepare configured agent directory.")?;
            }
            crate::run_with_io(argv, &mut Cursor::new(input), &mut output)
        })();
        match result {
            Ok(()) => {
                let mut value: Value =
                    serde_json::from_slice(&output).context("Invalid native command result.")?;
                if let Some(object) = value.as_object_mut() {
                    object.remove("keyPath");
                }
                Ok(tool_result(value, false))
            }
            Err(error) => {
                // Only the outer native context is exposed. Do not serialize
                // source chains containing URLs, credentials or private paths.
                let mut message = error.to_string();
                if message.starts_with("Cannot open ") {
                    message = "Cannot open a configured wallet file. Check startup paths and mode 600 permissions.".into();
                } else if message.starts_with("Agent wallet is locked.") {
                    message = "Agent wallet is locked. Check the recorded owner before manually removing its stale lock.".into();
                } else if message.starts_with("Wallet simulation failed:") {
                    message = "Wallet simulation failed. No transaction was broadcast. Check the instruction and imported policy.".into();
                } else if (message.starts_with("RPC ")
                    && message != "RPC genesis does not match the imported deployment."
                    && message != "RPC returned a different signature. The signed transaction remains journaled; run vega reconcile.")
                    || error.downcast_ref::<reqwest::Error>().is_some()
                {
                    message = "RPC operation failed. Check the configured endpoint, then run vega reconcile before any new mutation.".into();
                }
                message.truncate(message.floor_char_boundary(1024));
                Ok(tool_result(json!({"error":message}), true))
            }
        }
    }
}

fn tool_result(value: Value, is_error: bool) -> Value {
    json!({"content":[{"type":"text","text":value.to_string()}],"structuredContent":value,"isError":is_error})
}
fn object_schema(properties: Value, required: &[&str]) -> Value {
    json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
}
fn text_schema() -> Value {
    json!({"type":"string","minLength":1,"maxLength":8192})
}
fn token_program_schema() -> Value {
    json!({"type":"string","enum":["spl-token","token-2022"]})
}
fn name_schema() -> Value {
    json!({"type":"string","minLength":1,"maxLength":80,"pattern":"^(?!--)(?=.*\\S)[^\\u0000-\\u001f\\u007f]+$","description":"Exact saved display name, at most 80 UTF-16 code units. Cannot start with --."})
}
fn binding_schema() -> Value {
    let wallet = object_schema(
        json!({
            "walletAddress":text_schema(),"address":text_schema(),
            "programAddress":text_schema(),"genesisHash":text_schema(),
            "domain":{"type":"string","minLength":44,"maxLength":44},
            "publicKey":{"type":"string","minLength":44,"maxLength":1752},
            "algorithm":{"type":"string","enum":["es256","ml-dsa-44"]},
            "rpId":text_schema(),
            "origins":{"type":"array","minItems":1,"maxItems":8,"uniqueItems":true,"items":text_schema()},
            "network":{"type":"string","enum":["localnet","devnet","testnet"]}
        }),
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
    );
    object_schema(
        json!({"version":{"type":"integer","const":1},"name":{"type":"string","minLength":1,"maxLength":80},"publicKey":{"type":"string","minLength":44,"maxLength":44},"signerAddress":text_schema(),"policyAddress":text_schema(),"policyBase64":text_schema(),"policyHash":{"type":"string","pattern":"^[0-9a-f]{64}$"},"wallet":wallet}),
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
    )
}
fn tools(allow_write: bool) -> Value {
    let empty = object_schema(json!({}), &[]);
    let mut tools = vec![
        json!({"name":"vega_status","description":"Read the configured wallet's finalized grant status and pending journal summary.","inputSchema":empty,"annotations":{"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true}}),
        // Reconcile can durably settle a local journal. It never broadcasts.
        json!({"name":"vega_reconcile","description":"Check finalized transaction history and settle the configured local journal. Never broadcasts.","inputSchema":empty,"annotations":{"readOnlyHint":false,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true}}),
        json!({"name":"vega_wallet","description":"Inspect the configured wallet's public deposit and control addresses, agent binding, fee payer, origin and decoded policy limits. Limits are configured authority, not balances or remaining budgets; use status for current authority. Native, token and recipient limits apply only in direct mode; trusted-program mode has no financial cap.","inputSchema":empty,"annotations":{"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true}}),
        json!({"name":"vega_balance","description":"Read finalized SOL balances of the configured deposit vault and fee payer in exact lamport strings. Each balance includes its observed slot.","inputSchema":empty,"annotations":{"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true}}),
        json!({"name":"vega_tokens","description":"List up to 256 finalized token accounts owned by the configured deposit vault for one token program. Returns exact base-unit amount strings, mint, decimals and account state. Fails rather than truncating a larger result.","inputSchema":object_schema(json!({"tokenProgram":token_program_schema()}), &["tokenProgram"]),"annotations":{"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true}}),
        json!({"name":"vega_agent_identity","description":"Read the selected existing agent's public request: version, exact saved name and publicKey. Uses no fee payer or RPC and never creates a key.","inputSchema":empty,"annotations":{"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":false}}),
    ];
    for (name, description, schema) in [
        ("vega_address_balance", "Read finalized SOL for an explicit address on the pinned deployment. Returns exact lamports and observedSlot after verifying the imported grant snapshot.", object_schema(json!({"address":text_schema()}), &["address"])),
        ("vega_signers", "List up to 256 finalized public signer records belonging to the configured parent wallet, including native authorities. Validates account format and immutable parent identity; rejects duplicates and larger results. Discovery grants no authority.", empty.clone()),
        ("vega_signer", "Read one finalized public signer record belonging to the configured parent wallet. Missing records return null; foreign or malformed records reject. Discovery grants no authority.", object_schema(json!({"signerAddress":text_schema()}), &["signerAddress"])),
        ("vega_subaccounts", "List up to 256 finalized subaccounts of the configured parent, including asset vault, enabled flag and exact createdNonce. Rejects duplicate, foreign or malformed records and larger results. Discovery grants no subaccount execution authority.", empty.clone()),
        ("vega_subaccount", "Read one finalized subaccount of the configured parent, including its asset vault and enabled flag. Missing records return null; foreign or malformed records reject. Discovery grants no execution authority.", object_schema(json!({"subaccountAddress":text_schema()}), &["subaccountAddress"])),
    ] {
        tools.push(json!({"name":name,"description":description,"inputSchema":schema,"annotations":{"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true}}));
    }
    if allow_write {
        for (name, description, schema, idempotent, open_world) in [
            ("vega_agent_init", "Create a local agent key at the pinned startup location with the exact display name. Returns only the public request. Fails if a key already exists. Grants no authority and never activates.", object_schema(json!({"name":name_schema()}), &["name"]), false, false),
            ("vega_agent_login", "Create or reuse the selected local key with the exact display name and immediately return a manual public approval link at the pinned account origin. Never opens a browser, polls, approves or activates. Import the approved public grant separately.", object_schema(json!({"name":name_schema()}), &["name"]), true, false),
            ("vega_agent_import", "Import an inline public grant for the existing selected key after verifying the pinned RPC genesis and finalized grant snapshot. Preserves immutable bindings and rejects unresolved signed journals. Never activates or approves authority. Accepts no file paths or private key material.", object_schema(json!({"grant":binding_schema()}), &["grant"]), true, true),
        ] {
            tools.push(json!({"name":name,"description":description,"inputSchema":schema,"annotations":{"readOnlyHint":false,"destructiveHint":false,"idempotentHint":idempotent,"openWorldHint":open_world}}));
        }
        let key = object_schema(
            json!({"pubkey":text_schema(),"isSigner":{"type":"boolean"},"isWritable":{"type":"boolean"}}),
            &["pubkey", "isSigner", "isWritable"],
        );
        let instruction = object_schema(
            json!({"programId":text_schema(),"keys":{"type":"array","maxItems":32,"items":key},"dataBase64":{"type":"string","maxLength":1368}}),
            &["programId", "keys", "dataBase64"],
        );
        for (name, description, schema, destructive) in [
            ("vega_agent_activate", "Activate the configured pending signer. May pay a transaction fee. Reconcile after submission.", empty, true),
            ("vega_transfer", "Transfer a positive SOL decimal to a recipient under the imported policy. May spend funds and pay fees. Reconcile after submission.", object_schema(json!({"recipient":text_schema(),"amount":text_schema()}), &["recipient","amount"]), true),
            ("vega_transfer_token", "Transfer tokens between existing token accounts with TransferChecked under the imported policy. Amount is a positive u64 base-unit string; destination is a token account, not an owner address. Supply the mint's decimals and token program. Does not create accounts or support extra extension accounts. May spend funds and pay fees. Reconcile after submission.", object_schema(json!({"source":text_schema(),"destination":text_schema(),"mint":text_schema(),"amount":{"type":"string","pattern":"^[1-9][0-9]{0,19}$","maxLength":20},"decimals":{"type":"integer","minimum":0,"maximum":255},"tokenProgram":token_program_schema()}), &["source","destination","mint","amount","decimals","tokenProgram"]), true),
            ("vega_execute", "Execute an inline atomic instruction array under the imported policy. May spend funds, grant external allowances and pay fees. Reconcile after submission.", object_schema(json!({"instructions":{"type":"array","minItems":1,"maxItems":255,"items":instruction}}), &["instructions"]), true),
            ("vega_close_token_accounts", "Close 1–16 explicitly selected empty vault-owned token accounts. Requires a trusted-program policy permitting CloseAccount for the selected token program; direct transfer grants reject. Rent goes to the explicit destination, which must differ from the vault and sources. Simulation enforces close authority and extension constraints. May pay fees; reconcile after submission.", object_schema(json!({"accounts":{"type":"array","minItems":1,"maxItems":16,"uniqueItems":true,"items":text_schema()},"destination":text_schema(),"tokenProgram":token_program_schema()}), &["accounts","destination","tokenProgram"]), true),
        ] {
            tools.push(json!({"name":name,"description":description,"inputSchema":schema,"annotations":{"readOnlyHint":false,"destructiveHint":destructive,"idempotentHint":false,"openWorldHint":true}}));
        }
    }
    json!({"tools":tools})
}
fn error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
fn response(id: Value, result: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"result":result})
}
fn fields(value: &Value, required: &[&str], optional: &[&str]) -> bool {
    value.as_object().is_some_and(|o| {
        required.iter().all(|k| o.contains_key(*k))
            && o.keys()
                .all(|k| required.contains(&k.as_str()) || optional.contains(&k.as_str()))
    })
}

struct Session {
    initialized: bool,
    ready: bool,
    tokens: f64,
    refilled: Instant,
}
impl Default for Session {
    fn default() -> Self {
        Self {
            initialized: false,
            ready: false,
            tokens: 32.0,
            refilled: Instant::now(),
        }
    }
}
impl Session {
    fn handle(&mut self, value: Value, config: &Config) -> Option<Value> {
        // Notifications never invoke tools and never receive a reply, including
        // unsupported or malformed notification methods.
        if value.is_object() && value.get("id").is_none() && value["method"].is_string() {
            if value["jsonrpc"] == "2.0"
                && value["method"] == "notifications/initialized"
                && fields(&value, &["jsonrpc", "method"], &["params"])
                && value.get("params").is_none_or(Value::is_object)
                && self.initialized
            {
                self.ready = true;
            }
            return None;
        }
        let id = value
            .get("id")
            .filter(|id| id.is_string() || id.is_i64() || id.is_u64())
            .cloned()
            .unwrap_or(Value::Null);
        if id.is_null()
            || value["jsonrpc"] != "2.0"
            || !value["method"].is_string()
            || !fields(&value, &["jsonrpc", "id", "method"], &["params"])
            || value.get("params").is_some_and(|p| !p.is_object())
        {
            return Some(error(id, -32600, "Invalid JSON-RPC request."));
        }
        let method = value["method"].as_str().unwrap();
        let params = value.get("params").cloned().unwrap_or_else(|| json!({}));
        let result = match method {
            "ping" => {
                if !fields(&params, &[], &["_meta"]) {
                    error(id, -32602, "Invalid ping params.")
                } else {
                    response(id, json!({}))
                }
            }
            "initialize" => {
                if self.initialized {
                    error(id, -32600, "Already initialized.")
                } else if !fields(
                    &params,
                    &["protocolVersion", "capabilities", "clientInfo"],
                    &["_meta"],
                ) || !params["protocolVersion"].is_string()
                    || !params["capabilities"].is_object()
                    || !params["clientInfo"].is_object()
                    || !params["clientInfo"]["name"].is_string()
                    || !params["clientInfo"]["version"].is_string()
                {
                    error(id, -32602, "Invalid initialize params.")
                } else {
                    self.initialized = true;
                    response(
                        id,
                        json!({"protocolVersion":VERSION,"capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"vega","version":env!("CARGO_PKG_VERSION")},"instructions":"Local wallet access uses startup configuration. Reconcile after submission or transport failure before another mutation. No automatic retries."}),
                    )
                }
            }
            _ if !self.ready => error(
                id,
                -32002,
                "Complete initialize and notifications/initialized first.",
            ),
            "tools/list" => {
                if !fields(&params, &[], &["_meta"]) {
                    error(
                        id,
                        -32602,
                        "Invalid tools/list params. This server has no pagination.",
                    )
                } else {
                    response(id, tools(config.allow_write))
                }
            }
            "tools/call" => {
                if !fields(&params, &["name"], &["arguments", "_meta"])
                    || !params["name"].is_string()
                {
                    error(id, -32602, "Invalid tools/call params.")
                } else {
                    // Bound wallet I/O independently of serialization. A
                    // monotonic token bucket permits 32 calls initially then
                    // refills one call per second. Throttling never retries.
                    let now = Instant::now();
                    self.tokens =
                        (self.tokens + now.duration_since(self.refilled).as_secs_f64()).min(32.0);
                    self.refilled = now;
                    if self.tokens < 1.0 {
                        return Some(response(
                            id,
                            tool_result(
                                json!({"error":"Tool rate limit reached. Wait at least one second before an explicit new call; never automatically retry a mutation."}),
                                true,
                            ),
                        ));
                    }
                    self.tokens -= 1.0;
                    let args = params
                        .get("arguments")
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    match config.call(params["name"].as_str().unwrap(), &args) {
                        Ok(result) => response(id, result),
                        Err(e) => error(id, -32602, &e.to_string()),
                    }
                }
            }
            _ => error(id, -32601, "Method not found."),
        };
        Some(result)
    }
}

pub fn serve(args: &[String]) -> Result<()> {
    let config = Config::parse(args)?;
    let mut input = BufReader::new(std::io::stdin().lock());
    let mut output = std::io::stdout().lock();
    let mut session = Session::default();
    loop {
        let mut frame = Vec::new();
        let n = input
            .by_ref()
            .take(MAX_FRAME + 1)
            .read_until(b'\n', &mut frame)?;
        if n == 0 {
            break;
        }
        let terminal = n as u64 > MAX_FRAME || !frame.ends_with(b"\n");
        let reply = if terminal {
            Some(error(
                Value::Null,
                -32700,
                "MCP frame exceeds 131072 bytes or is missing its newline. Closing transport.",
            ))
        } else {
            match serde_json::from_slice::<Value>(&frame) {
                Ok(value) => session.handle(value, &config),
                Err(_) => Some(error(Value::Null, -32700, "Invalid JSON frame.")),
            }
        };
        if let Some(reply) = reply {
            // One compact JSON object per line. Never log on stdout.
            writeln!(output, "{reply}")?;
            output.flush()?;
        }
        if terminal {
            break;
        }
    }
    Ok(())
}
