//! Full native command flow against a deterministic finalized RPC fixture.
//! This checks client durability and recovery, not program execution.
use base64::{engine::general_purpose::STANDARD, Engine};
use p256::{
    pkcs8::{EncodePrivateKey, LineEnding},
    SecretKey,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Output, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
};
struct Chain {
    fixture: Value,
    status: Value,
    height: u64,
    sends: usize,
    methods: Vec<String>,
    fail_send: bool,
    fail_simulate: bool,
    closed: bool,
    regress: bool,
    balance_result: Option<Value>,
    token_result: Option<Value>,
    record_result: Option<Value>,
    records_result: Option<Value>,
}
struct Server {
    url: String,
    chain: Arc<Mutex<Chain>>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Server {
    fn new(state_path: PathBuf) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let chain = Arc::new(Mutex::new(Chain {
            fixture: serde_json::from_str(include_str!("../test/fixtures/chain.json")).unwrap(),
            status: Value::Null,
            height: 100,
            sends: 0,
            methods: vec![],
            fail_send: false,
            fail_simulate: false,
            closed: false,
            regress: false,
            balance_result: None,
            token_result: None,
            record_result: None,
            records_result: None,
        }));
        let stop = Arc::new(AtomicBool::new(false));
        let shared = chain.clone();
        let stopped = stop.clone();
        let worker = thread::spawn(move || {
            for stream in listener.incoming() {
                if stopped.load(Ordering::SeqCst) {
                    break;
                }
                let mut stream = stream.unwrap();
                stream
                    .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                let mut bytes = vec![];
                let mut chunk = [0; 8192];
                let (offset, length) = loop {
                    let n = stream.read(&mut chunk).unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&chunk[..n]);
                    if let Some(offset) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = std::str::from_utf8(&bytes[..offset])
                            .unwrap()
                            .to_ascii_lowercase();
                        let length = head
                            .lines()
                            .find_map(|l| {
                                l.strip_prefix("content-length:")
                                    .map(|s| s.trim().parse::<usize>().unwrap())
                            })
                            .unwrap();
                        break (offset + 4, length);
                    }
                };
                while bytes.len() < offset + length {
                    let n = stream.read(&mut chunk).unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&chunk[..n]);
                }
                let request: Value =
                    serde_json::from_slice(&bytes[offset..offset + length]).unwrap();
                let method = request["method"].as_str().unwrap();
                let mut c = shared.lock().unwrap();
                c.methods.push(method.to_owned());
                let fixture = &c.fixture;
                let mut error = None;
                let result = match method {
                    "getGenesisHash" => fixture["binding"]["wallet"]["genesisHash"].clone(),
                    "getAccountInfo" => {
                        if request["params"][0] == fixture["binding"]["wallet"]["programAddress"] {
                            json!({"context":{"slot":20},"value":{"owner":"BPFLoaderUpgradeab1e11111111111111111111111","executable":true,"data":["","base64"]}})
                        } else {
                            assert_eq!(request["params"][1]["commitment"], "finalized");
                            assert_eq!(request["params"][1]["minContextSlot"], 20);
                            c.record_result
                                .clone()
                                .unwrap_or_else(|| json!({"context":{"slot":21},"value":null}))
                        }
                    }
                    "getProgramAccounts" => {
                        assert_eq!(
                            request["params"][0],
                            fixture["binding"]["wallet"]["programAddress"]
                        );
                        assert_eq!(request["params"][1]["commitment"], "finalized");
                        assert_eq!(request["params"][1]["withContext"], true);
                        assert_eq!(request["params"][1]["minContextSlot"], 20);
                        c.records_result
                            .clone()
                            .unwrap_or_else(|| json!({"context":{"slot":21},"value":[]}))
                    }
                    "getMultipleAccounts" => {
                        let mut accounts = vec![];
                        for name in ["wallet", "signer", "policy", "control", "clock"] {
                            if c.closed && name == "policy" {
                                accounts.push(Value::Null);
                                continue;
                            }
                            let owner = if name == "clock" {
                                json!("Sysvar1111111111111111111111111111111111111")
                            } else {
                                fixture["binding"]["wallet"]["programAddress"].clone()
                            };
                            accounts.push(json!({"owner":owner,"executable":false,"data":[fixture[name],"base64"],"lamports":1000000,"rentEpoch":0}));
                        }
                        json!({"context":{"slot":if c.regress{19}else{request["params"][1]["minContextSlot"].as_u64().unwrap().max(20)}},"value":accounts})
                    }
                    "getLatestBlockhash" => {
                        json!({"context":{"slot":20},"value":{"blockhash":"11111111111111111111111111111111","lastValidBlockHeight":150}})
                    }
                    "getBalance" => {
                        assert_eq!(request["params"][1]["commitment"], "finalized");
                        assert!(request["params"][1]["minContextSlot"].as_u64().unwrap() >= 20);
                        let vault = request["params"][0] == fixture["binding"]["wallet"]["address"];
                        c.balance_result.clone().unwrap_or_else(|| json!({"context":{"slot":if vault {21}else{22}},"value":if vault {u64::MAX}else{123456789}}))
                    }
                    "getTokenAccountsByOwner" => {
                        assert_eq!(
                            request["params"][0],
                            fixture["binding"]["wallet"]["address"]
                        );
                        assert_eq!(request["params"][2]["commitment"], "finalized");
                        assert_eq!(request["params"][2]["encoding"], "jsonParsed");
                        assert_eq!(request["params"][2]["minContextSlot"], 20);
                        let program = &request["params"][1]["programId"];
                        let name = if program == "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" {
                            "spl-token"
                        } else {
                            assert_eq!(program, "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
                            "spl-token-2022"
                        };
                        c.token_result.clone().unwrap_or_else(|| json!({"context":{"slot":21},"value":[{"pubkey":bs58::encode([10;32]).into_string(),"account":{"owner":program,"executable":false,"data":{"program":name,"parsed":{"type":"account","info":{"owner":fixture["binding"]["wallet"]["address"],"mint":bs58::encode([7;32]).into_string(),"tokenAmount":{"amount":u64::MAX.to_string(),"decimals":9,"uiAmount":null},"state":"initialized"}}}}}]}))
                    }
                    "simulateTransaction" => {
                        json!({"context":{"slot":20},"value":{"err":if c.fail_simulate { json!("UPSTREAM_PRIVATE_SENTINEL") } else { Value::Null },"logs":["UPSTREAM_LOG_SENTINEL"]}})
                    }
                    "sendTransaction" => {
                        let saved: Value = serde_json::from_slice(
                            &fs::read(&state_path).expect("journal must exist before broadcast"),
                        )
                        .unwrap();
                        assert_eq!(saved["journal"]["transaction"], request["params"][0]);
                        let bytes = STANDARD
                            .decode(request["params"][0].as_str().unwrap())
                            .unwrap();
                        let signature = bs58::encode(&bytes[bytes.len() - 64..]).into_string();
                        assert_eq!(saved["journal"]["signature"], signature);
                        assert_eq!(
                            fs::metadata(&state_path).unwrap().permissions().mode() & 0o777,
                            0o600
                        );
                        c.sends += 1;
                        if c.fail_send {
                            error =
                                Some(json!({"code":-32000,"message":"simulated response loss"}));
                        }
                        json!(signature)
                    }
                    "getSignatureStatuses" => json!({"context":{"slot":20},"value":[c.status]}),
                    "getBlockHeight" => json!(c.height),
                    _ => panic!("unexpected method {method}"),
                };
                let body = serde_json::to_vec(&if let Some(error) = error {
                    json!({"jsonrpc":"2.0","id":1,"error":error})
                } else {
                    json!({"jsonrpc":"2.0","id":1,"result":result})
                })
                .unwrap();
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
                stream.write_all(&body).unwrap();
            }
        });
        Self {
            url: format!("http://{address}"),
            chain,
            stop,
            worker: Some(worker),
        }
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.url.strip_prefix("http://").unwrap());
        self.worker.take().unwrap().join().unwrap();
    }
}
fn private(path: &Path, value: &Value) {
    fs::write(path, serde_json::to_vec(value).unwrap()).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
}
struct Setup {
    _dir: tempfile::TempDir,
    key: PathBuf,
    payer: PathBuf,
    grant: PathBuf,
    state: PathBuf,
    server: Server,
}
impl Setup {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let key = dir.path().join("agent.json");
        let payer = dir.path().join("payer.json");
        let grant = dir.path().join("grant.json");
        let state = dir.path().join("agent.json.state.json");
        let server = Server::new(state.clone());
        let binding = server.chain.lock().unwrap().fixture["binding"].clone();
        // Fixture stores the even-Y generator, so its scalar is group_order - 1.
        let mut scalar = [0; 32];
        let order_minus_one = "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632550";
        for (i, pair) in order_minus_one
            .as_bytes()
            .as_chunks::<2>()
            .0
            .iter()
            .enumerate()
        {
            scalar[i] = u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap();
        }
        let secret = SecretKey::from_slice(&scalar).unwrap();
        private(
            &key,
            &json!({"version":1,"name":"Agent","publicKey":binding["publicKey"],"privateKey":secret.to_pkcs8_pem(LineEnding::LF).unwrap().as_str()}),
        );
        let ed = ed25519_dalek::SigningKey::from_bytes(&[7; 32]);
        let bytes = [ed.to_bytes().as_slice(), ed.verifying_key().as_bytes()].concat();
        private(&payer, &json!(bytes));
        fs::write(&grant, serde_json::to_vec(&binding).unwrap()).unwrap();
        Self {
            _dir: dir,
            key,
            payer,
            grant,
            state,
            server,
        }
    }
    fn run(&self, command: &str, extra: &[&str]) -> Output {
        let mut process = Command::new(env!("CARGO_BIN_EXE_vega"));
        if ["import", "activate"].contains(&command) {
            process.arg("agent");
        }
        process
            .args([
                command,
                "--key",
                self.key.to_str().unwrap(),
                "--payer",
                self.payer.to_str().unwrap(),
                "--rpc",
                &self.server.url,
            ])
            .args(extra)
            .output()
            .unwrap()
    }
    fn good(&self, command: &str, extra: &[&str]) -> Value {
        let output = self.run(command, extra);
        assert!(
            output.status.success(),
            "{command}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).unwrap()
    }
    fn import(&self) {
        assert_eq!(
            self.good("import", &["--grant", self.grant.to_str().unwrap()])["status"],
            "imported"
        );
    }
    fn policy_version_tag(&self, version: u8) {
        let mut c = self.server.chain.lock().unwrap();
        let mut bytes = STANDARD
            .decode(c.fixture["binding"]["policyBase64"].as_str().unwrap())
            .unwrap();
        assert_eq!(bytes[0], 3);
        bytes[0] = version;
        let mut hash = Sha256::new();
        hash.update(b"vegakey-grant-policy-v1");
        hash.update(&bytes);
        let hash = hash.finalize();
        let encoded_hash = hash.iter().map(|b| format!("{b:02x}")).collect::<String>();
        let mut policy = STANDARD
            .decode(c.fixture["policy"].as_str().unwrap())
            .unwrap();
        policy[12..14].copy_from_slice(&(bytes.len() as u16).to_le_bytes());
        policy[200..232].copy_from_slice(&hash);
        policy[256..].fill(0);
        policy[256..256 + bytes.len()].copy_from_slice(&bytes);
        c.fixture["policy"] = json!(STANDARD.encode(policy));
        c.fixture["binding"]["policyBase64"] = json!(STANDARD.encode(bytes));
        c.fixture["binding"]["policyHash"] = json!(encoded_hash);
        fs::write(
            &self.grant,
            serde_json::to_vec(&c.fixture["binding"]).unwrap(),
        )
        .unwrap();
    }
    fn transfer(&self) -> Value {
        self.good(
            "transfer",
            &[
                "--recipient",
                &bs58::encode([8; 32]).into_string(),
                "--amount",
                "0.000000001",
            ],
        )
    }
    fn saved(&self) -> Value {
        serde_json::from_slice(&fs::read(&self.state).unwrap()).unwrap()
    }
}
#[test]
fn journal_precedes_broadcast_and_finalized_recovery_works_after_policy_closure() {
    let s = Setup::new();
    s.import();
    assert_eq!(s.good("status", &[])["signerStatus"], "active");
    let submitted = s.transfer();
    assert_eq!(submitted["status"], "submitted");
    assert_eq!(
        submitted["next"],
        "Run vega reconcile before another mutation."
    );
    assert_eq!(s.server.chain.lock().unwrap().sends, 1);
    assert_eq!(s.saved()["journal"]["signature"], submitted["signature"]);
    assert!(!s
        .run(
            "transfer",
            &[
                "--recipient",
                &bs58::encode([8; 32]).into_string(),
                "--amount",
                "0.000000001"
            ]
        )
        .status
        .success());
    assert_eq!(s.server.chain.lock().unwrap().sends, 1);
    {
        let mut c = s.server.chain.lock().unwrap();
        c.closed = true;
        c.status = json!({"confirmationStatus":"confirmed","err":null});
    }
    assert_eq!(s.good("reconcile", &[])["status"], "pending");
    assert!(s.saved().get("journal").is_some());
    {
        let mut c = s.server.chain.lock().unwrap();
        c.status = json!({"confirmationStatus":"finalized","err":null});
        c.methods.clear();
    }
    assert_eq!(s.good("reconcile", &[])["status"], "confirmed");
    assert!(s.saved().get("journal").is_none());
    assert_eq!(s.saved()["lastResult"]["outcome"], "confirmed");
    assert_eq!(
        s.server.chain.lock().unwrap().methods,
        vec!["getGenesisHash", "getSignatureStatuses"]
    );
    assert_eq!(s.good("reconcile", &[])["status"], "none");
}
#[test]
fn response_loss_retains_exact_wire_and_expiry_rechecks_history_without_resending() {
    let s = Setup::new();
    s.import();
    s.server.chain.lock().unwrap().fail_send = true;
    let result = s.run(
        "transfer",
        &[
            "--recipient",
            &bs58::encode([8; 32]).into_string(),
            "--amount",
            "0.000000001",
        ],
    );
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("run vega reconcile"));
    let pending = s.saved()["journal"].clone();
    assert_eq!(s.good("reconcile", &[])["status"], "pending");
    assert_eq!(s.saved()["journal"], pending);
    {
        let mut c = s.server.chain.lock().unwrap();
        c.height = 151;
        c.methods.clear();
        c.closed = true;
    }
    assert_eq!(s.good("reconcile", &[])["status"], "failed");
    let c = s.server.chain.lock().unwrap();
    assert_eq!(c.sends, 1);
    assert_eq!(
        c.methods,
        vec![
            "getGenesisHash",
            "getSignatureStatuses",
            "getBlockHeight",
            "getSignatureStatuses"
        ]
    );
}
#[test]
fn activation_signs_shared_nonce_and_finalized_errors_clear_journal() {
    let s = Setup::new();
    {
        let mut c = s.server.chain.lock().unwrap();
        let mut signer = STANDARD
            .decode(c.fixture["signer"].as_str().unwrap())
            .unwrap();
        signer[10] = 0;
        c.fixture["signer"] = json!(STANDARD.encode(signer));
    }
    s.import();
    assert_eq!(s.good("activate", &[])["status"], "submitted");
    let state = s.saved();
    assert_eq!(state["journal"]["kind"], "activateSigner");
    {
        let mut c = s.server.chain.lock().unwrap();
        c.status =
            json!({"confirmationStatus":"finalized","err":{"InstructionError":[1,"Custom"]}});
    }
    assert_eq!(s.good("reconcile", &[])["status"], "failed");
    assert!(s.saved().get("journal").is_none());
}
#[test]
fn genesis_mismatch_prevents_state_import() {
    let s = Setup::new();
    let mut grant: Value = serde_json::from_slice(&fs::read(&s.grant).unwrap()).unwrap();
    grant["wallet"]["genesisHash"] = json!(bs58::encode([6; 32]).into_string());
    fs::write(&s.grant, serde_json::to_vec(&grant).unwrap()).unwrap();
    assert!(!s
        .run("import", &["--grant", s.grant.to_str().unwrap()])
        .status
        .success());
    assert!(!s.state.exists());
    assert_eq!(
        s.server.chain.lock().unwrap().methods,
        vec!["getGenesisHash"]
    );
}

#[test]
fn native_execute_submits_an_atomic_batch_and_excess_budget_never_signs_or_journals() {
    let s = Setup::new();
    s.import();
    let too_much = s.run(
        "transfer",
        &[
            "--recipient",
            &bs58::encode([8; 32]).into_string(),
            "--amount",
            "0.000000401",
        ],
    );
    assert!(!too_much.status.success());
    assert!(s.saved().get("journal").is_none());
    assert!(!s
        .server
        .chain
        .lock()
        .unwrap()
        .methods
        .iter()
        .any(|m| m == "simulateTransaction" || m == "sendTransaction"));
    let grant: Value = serde_json::from_slice(&fs::read(&s.grant).unwrap()).unwrap();
    let call = json!({"programId":"11111111111111111111111111111111","keys":[{"pubkey":grant["wallet"]["address"],"isSigner":true,"isWritable":true},{"pubkey":bs58::encode([8;32]).into_string(),"isSigner":false,"isWritable":true}],"dataBase64":STANDARD.encode([2,0,0,0,1,0,0,0,0,0,0,0])});
    let path = s._dir.path().join("instructions.json");
    fs::write(&path, serde_json::to_vec(&json!([call, call])).unwrap()).unwrap();
    assert_eq!(
        s.good("execute", &["--instructions", path.to_str().unwrap()])["status"],
        "submitted"
    );
    assert_eq!(s.saved()["journal"]["kind"], "execute");
    assert_eq!(s.server.chain.lock().unwrap().sends, 1);
}

#[test]
fn current_policy_import_and_execution_preserve_canonical_bytes() {
    let s = Setup::new();
    s.import();
    let status = s.good("status", &[]);
    assert_eq!(status["policyVersion"], 3);
    assert_eq!(status["executable"], true);
    assert!(status.get("maxInstructions").is_none());
    assert!(status.get("remainingInstructions").is_none());
    assert!(status.get("maxInstructionsPerTransaction").is_none());
    let grant: Value = serde_json::from_slice(&fs::read(&s.grant).unwrap()).unwrap();
    assert_eq!(s.saved()["binding"]["policyBase64"], grant["policyBase64"]);
    assert_eq!(s.saved()["binding"]["policyHash"], grant["policyHash"]);
    let call = transfer_instruction(&s);
    let calls = serde_json::to_vec(&json!([call, call])).unwrap();
    let path = s._dir.path().join("batch.json");
    fs::write(&path, calls).unwrap();
    assert_eq!(
        s.good("execute", &["--instructions", path.to_str().unwrap()])["status"],
        "submitted"
    );
    assert_eq!(s.server.chain.lock().unwrap().sends, 1);
    assert_eq!(s.saved()["journal"]["kind"], "execute");
}

#[test]
fn old_policy_tags_fail_import_before_signing_or_journaling() {
    for version in [1, 2] {
        let s = Setup::new();
        s.policy_version_tag(version);
        let result = s.run("import", &["--grant", s.grant.to_str().unwrap()]);
        assert!(!result.status.success());
        assert!(String::from_utf8_lossy(&result.stderr).contains("Unsupported policy version"));
        assert!(!s.state.exists());
        let chain = s.server.chain.lock().unwrap();
        assert_eq!(chain.sends, 0);
        assert!(!chain
            .methods
            .iter()
            .any(|m| m == "simulateTransaction" || m == "sendTransaction"));
    }
}

struct Mcp {
    child: Child,
    input: Option<ChildStdin>,
    output: Option<BufReader<ChildStdout>>,
}
impl Mcp {
    fn new(s: &Setup, write: bool) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_vega"));
        command.args([
            "mcp",
            "serve",
            "--key",
            s.key.to_str().unwrap(),
            "--payer",
            s.payer.to_str().unwrap(),
            "--rpc",
            &s.server.url,
        ]);
        if write {
            command.arg("--allow-write");
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let input = child.stdin.take();
        let output = Some(BufReader::new(child.stdout.take().unwrap()));
        let mut mcp = Self {
            child,
            input,
            output,
        };
        mcp.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"recovery-test","version":"1"}}}));
        assert_eq!(mcp.read()["result"]["protocolVersion"], "2025-06-18");
        mcp.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
        mcp
    }
    fn send(&mut self, value: Value) {
        writeln!(self.input.as_mut().unwrap(), "{value}").unwrap();
    }
    fn read(&mut self) -> Value {
        let mut line = String::new();
        assert!(self.output.as_mut().unwrap().read_line(&mut line).unwrap() > 0);
        serde_json::from_str(&line).unwrap()
    }
    fn call(&mut self, name: &str, arguments: Value) -> Value {
        self.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":name,"arguments":arguments}}));
        let reply = self.read();
        assert!(reply.get("error").is_none(), "{reply}");
        reply["result"].clone()
    }
    fn good(&mut self, name: &str, arguments: Value) -> Value {
        let result = self.call(name, arguments);
        assert_eq!(result["isError"], false, "{result}");
        assert_eq!(
            serde_json::from_str::<Value>(result["content"][0]["text"].as_str().unwrap()).unwrap(),
            result["structuredContent"]
        );
        result["structuredContent"].clone()
    }
}
impl Drop for Mcp {
    fn drop(&mut self) {
        self.input.take();
        self.output.take();
        self.child.wait().unwrap();
    }
}
fn transfer_arguments(amount: &str) -> Value {
    json!({"recipient":bs58::encode([8;32]).into_string(),"amount":amount})
}
fn transfer_instruction(s: &Setup) -> Value {
    let grant = s.saved()["binding"].clone();
    json!({"programId":"11111111111111111111111111111111","keys":[{"pubkey":grant["wallet"]["address"],"isSigner":true,"isWritable":true},{"pubkey":bs58::encode([8;32]).into_string(),"isSigner":false,"isWritable":true}],"dataBase64":STANDARD.encode([2,0,0,0,1,0,0,0,0,0,0,0])})
}

fn token_transfer_arguments(amount: &str, program: &str) -> Value {
    json!({"source":bs58::encode([10;32]).into_string(),"destination":bs58::encode([11;32]).into_string(),"mint":bs58::encode([7;32]).into_string(),"amount":amount,"decimals":9,"tokenProgram":program})
}

#[test]
fn mcp_wallet_reads_expose_public_addresses_policy_and_exact_balances_without_mutation() {
    let s = Setup::new();
    s.import();
    let saved = fs::read(&s.state).unwrap();
    let private_key = fs::read(&s.key).unwrap();
    let mut mcp = Mcp::new(&s, false);
    let wallet = mcp.good("vega_wallet", json!({}));
    assert_eq!(wallet["wallet"], s.saved()["binding"]["wallet"]);
    assert_ne!(
        wallet["wallet"]["address"],
        wallet["wallet"]["walletAddress"]
    );
    assert_eq!(wallet["policy"]["mode"], "direct");
    assert_eq!(wallet["policy"]["native"]["limit"], "500");
    assert_eq!(wallet["policy"]["tokens"]["rules"][0]["limit"], "700");
    assert_eq!(
        wallet["policy"]["tokens"]["rules"][0]["mint"],
        bs58::encode([7; 32]).into_string()
    );
    assert!(wallet.get("privateKey").is_none());
    assert!(!wallet.to_string().contains("PRIVATE KEY"));
    assert!(!wallet.to_string().contains(s.key.to_str().unwrap()));
    let balance = mcp.good("vega_balance", json!({}));
    assert_eq!(balance["address"], wallet["wallet"]["address"]);
    assert_eq!(balance["lamports"], u64::MAX.to_string());
    assert_eq!(balance["observedSlot"], 21);
    assert_eq!(balance["payer"]["address"], wallet["payerAddress"]);
    assert_eq!(balance["payer"]["lamports"], "123456789");
    assert_eq!(balance["payer"]["observedSlot"], 22);
    for program in ["spl-token", "token-2022"] {
        let tokens = mcp.good("vega_tokens", json!({"tokenProgram":program}));
        assert_eq!(tokens["address"], wallet["wallet"]["address"]);
        assert_eq!(tokens["tokenProgram"], program);
        assert_eq!(tokens["accounts"][0]["amount"], u64::MAX.to_string());
        assert_eq!(tokens["accounts"][0]["decimals"], 9);
    }
    assert_eq!(s.good("wallet", &[]), wallet);
    assert_eq!(fs::read(&s.state).unwrap(), saved);
    assert_eq!(fs::read(&s.key).unwrap(), private_key);
    let chain = s.server.chain.lock().unwrap();
    assert_eq!(chain.sends, 0);
    assert!(!chain.methods.iter().any(|m| m == "simulateTransaction"));
}

#[test]
fn mcp_balance_and_token_reads_reject_invalid_finalized_rpc_data() {
    let s = Setup::new();
    s.import();
    let saved = fs::read(&s.state).unwrap();
    let mut mcp = Mcp::new(&s, false);
    for response in [
        json!({"context":{"slot":19},"value":100}),
        json!({"context":{"slot":20},"value":-1}),
    ] {
        s.server.chain.lock().unwrap().balance_result = Some(response);
        assert_eq!(mcp.call("vega_balance", json!({}))["isError"], true);
    }
    s.server.chain.lock().unwrap().token_result = Some(json!({"context":{"slot":19},"value":[]}));
    assert_eq!(
        mcp.call("vega_tokens", json!({"tokenProgram":"spl-token"}))["isError"],
        true
    );
    s.server.chain.lock().unwrap().token_result = Some(
        json!({"context":{"slot":20},"value":[{"pubkey":bs58::encode([10;32]).into_string(),"account":{"owner":"11111111111111111111111111111111","executable":false}}]}),
    );
    assert_eq!(
        mcp.call("vega_tokens", json!({"tokenProgram":"spl-token"}))["isError"],
        true
    );
    s.server.chain.lock().unwrap().token_result =
        Some(json!({"context":{"slot":20},"value":vec![Value::Null;257]}));
    assert_eq!(
        mcp.call("vega_tokens", json!({"tokenProgram":"spl-token"}))["isError"],
        true
    );
    assert_eq!(fs::read(&s.state).unwrap(), saved);
    assert_eq!(s.server.chain.lock().unwrap().sends, 0);
}

#[test]
fn mcp_inspects_addresses_signers_and_subaccounts_without_mutating_the_binding() {
    use solana_address::Address;
    let s = Setup::new();
    s.import();
    let saved = fs::read(&s.state).unwrap();
    let binding = s.saved()["binding"].clone();
    let mut mcp = Mcp::new(&s, false);
    let balance = mcp.good(
        "vega_address_balance",
        json!({"address":bs58::encode([15;32]).into_string()}),
    );
    assert_eq!(balance["lamports"], "123456789");
    assert_eq!(balance["observedSlot"], 22);
    let signer = json!({"owner":binding["wallet"]["programAddress"],"executable":false,"data":[s.server.chain.lock().unwrap().fixture["signer"],"base64"]});
    {
        let mut c = s.server.chain.lock().unwrap();
        c.records_result = Some(
            json!({"context":{"slot":21},"value":[{"pubkey":binding["signerAddress"],"account":signer}]}),
        );
        c.record_result = Some(json!({"context":{"slot":21},"value":signer}));
    }
    let signers = mcp.good("vega_signers", json!({}));
    assert_eq!(
        signers["signers"][0]["signerAddress"],
        binding["signerAddress"]
    );
    assert_eq!(
        signers["signers"][0]["policyAddress"],
        binding["policyAddress"]
    );
    let record = mcp.good(
        "vega_signer",
        json!({"signerAddress":binding["signerAddress"]}),
    );
    assert_eq!(record["signer"], signers["signers"][0]);
    assert!(!record.to_string().contains("PRIVATE KEY"));

    let address = Address::new_from_array([14; 32]);
    let program: Address = binding["wallet"]["programAddress"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let wallet: Address = binding["wallet"]["walletAddress"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let (vault, bump) =
        Address::find_program_address(&[b"vegakey-subvault-v1", address.as_ref()], &program);
    let mut data = vec![0; 128];
    data[..8].copy_from_slice(b"VGSUB001");
    data[8] = bump;
    data[9] = 1;
    data[16..48].copy_from_slice(wallet.as_ref());
    data[48..56].copy_from_slice(&u64::MAX.to_le_bytes());
    let account = json!({"owner":program.to_string(),"executable":false,"data":[STANDARD.encode(&data),"base64"]});
    {
        let mut c = s.server.chain.lock().unwrap();
        c.records_result = Some(
            json!({"context":{"slot":21},"value":[{"pubkey":address.to_string(),"account":account}]}),
        );
        c.record_result = Some(json!({"context":{"slot":21},"value":account}));
    }
    let subaccounts = mcp.good("vega_subaccounts", json!({}));
    let expected = json!({"subaccountAddress":address.to_string(),"vaultAddress":vault.to_string(),"enabled":true,"createdNonce":u64::MAX.to_string()});
    assert_eq!(subaccounts["subaccounts"][0], expected);
    assert_eq!(
        mcp.good(
            "vega_subaccount",
            json!({"subaccountAddress":address.to_string()})
        )["subaccount"],
        expected
    );
    s.server.chain.lock().unwrap().record_result = None;
    assert!(mcp.good(
        "vega_subaccount",
        json!({"subaccountAddress":address.to_string()})
    )["subaccount"]
        .is_null());
    data[16..48].fill(18);
    s.server.chain.lock().unwrap().record_result = Some(
        json!({"context":{"slot":21},"value":{"owner":program.to_string(),"executable":false,"data":[STANDARD.encode(data),"base64"]}}),
    );
    assert_eq!(
        mcp.call(
            "vega_subaccount",
            json!({"subaccountAddress":address.to_string()})
        )["isError"],
        true
    );
    assert_eq!(fs::read(&s.state).unwrap(), saved);
    let c = s.server.chain.lock().unwrap();
    assert_eq!(c.sends, 0);
    assert!(!c.methods.iter().any(|m| m == "simulateTransaction"));
}

#[test]
fn mcp_token_closure_rejects_nonempty_and_direct_policy_before_signing() {
    let s = Setup::new();
    s.import();
    let args = json!({"accounts":[bs58::encode([10;32]).into_string()],"destination":bs58::encode([11;32]).into_string(),"tokenProgram":"spl-token"});
    let mut mcp = Mcp::new(&s, true);
    assert_eq!(
        mcp.call("vega_close_token_accounts", args.clone())["isError"],
        true
    );
    let mut response = {
        let c = s.server.chain.lock().unwrap();
        json!({"context":{"slot":21},"value":[{"pubkey":args["accounts"][0],"account":{"owner":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","executable":false,"data":{"program":"spl-token","parsed":{"type":"account","info":{"owner":c.fixture["binding"]["wallet"]["address"],"mint":bs58::encode([7;32]).into_string(),"tokenAmount":{"amount":"0","decimals":9},"state":"initialized"}}}}}]})
    };
    s.server.chain.lock().unwrap().token_result = Some(response.clone());
    assert_eq!(
        mcp.call("vega_close_token_accounts", args.clone())["isError"],
        true
    );
    response["value"][0]["account"]["data"]["parsed"]["info"]["owner"] =
        json!(bs58::encode([19; 32]).into_string());
    s.server.chain.lock().unwrap().token_result = Some(response);
    assert_eq!(mcp.call("vega_close_token_accounts", args)["isError"], true);
    assert!(s.saved().get("journal").is_none());
    let c = s.server.chain.lock().unwrap();
    assert_eq!(c.sends, 0);
    assert!(!c.methods.iter().any(|m| m == "simulateTransaction"));
}

#[test]
fn mcp_token_closure_uses_trusted_policy_simulation_and_recoverable_submission() {
    for (selector, program, parser) in [
        (
            "spl-token",
            "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
            "spl-token",
        ),
        (
            "token-2022",
            "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
            "spl-token-2022",
        ),
    ] {
        let s = Setup::new();
        let args = json!({"accounts":[bs58::encode([10;32]).into_string()],"destination":bs58::encode([11;32]).into_string(),"tokenProgram":selector});
        {
            let mut c = s.server.chain.lock().unwrap();
            let mut policy_bytes = STANDARD
                .decode(c.fixture["binding"]["policyBase64"].as_str().unwrap())
                .unwrap()[..26]
                .to_vec();
            policy_bytes[1] = 1;
            policy_bytes.push(1);
            policy_bytes.extend(bs58::decode(program).into_vec().unwrap());
            policy_bytes.extend([1, 9, 0, 0, 0, 0, 0, 0, 0]);
            let mut hasher = Sha256::new();
            hasher.update(b"vegakey-grant-policy-v1");
            hasher.update(&policy_bytes);
            let hash = hasher.finalize();
            let mut policy = STANDARD
                .decode(c.fixture["policy"].as_str().unwrap())
                .unwrap();
            policy[12..14].copy_from_slice(&(policy_bytes.len() as u16).to_le_bytes());
            policy[128..200].fill(0);
            policy[200..232].copy_from_slice(&hash);
            policy[256..].fill(0);
            policy[256..256 + policy_bytes.len()].copy_from_slice(&policy_bytes);
            c.fixture["policy"] = json!(STANDARD.encode(policy));
            c.fixture["binding"]["policyBase64"] = json!(STANDARD.encode(policy_bytes));
            c.fixture["binding"]["policyHash"] =
                json!(hash.iter().map(|b| format!("{b:02x}")).collect::<String>());
            fs::write(&s.grant, serde_json::to_vec(&c.fixture["binding"]).unwrap()).unwrap();
            c.token_result = Some(
                json!({"context":{"slot":21},"value":[{"pubkey":args["accounts"][0],"account":{"owner":program,"executable":false,"data":{"program":parser,"parsed":{"type":"account","info":{"owner":c.fixture["binding"]["wallet"]["address"],"mint":bs58::encode([7;32]).into_string(),"tokenAmount":{"amount":"0","decimals":9},"state":"initialized"}}}}}]}),
            );
        }
        s.import();
        let mut mcp = Mcp::new(&s, true);
        s.server.chain.lock().unwrap().fail_simulate = true;
        assert_eq!(
            mcp.call("vega_close_token_accounts", args.clone())["isError"],
            true
        );
        assert!(s.saved().get("journal").is_none());
        s.server.chain.lock().unwrap().fail_simulate = false;
        assert_eq!(
            mcp.good("vega_close_token_accounts", args.clone())["status"],
            "submitted"
        );
        let retained = s.saved()["journal"].clone();
        assert_eq!(mcp.call("vega_close_token_accounts", args)["isError"], true);
        assert_eq!(s.saved()["journal"], retained);
        assert_eq!(s.server.chain.lock().unwrap().sends, 1);
        s.server.chain.lock().unwrap().status =
            json!({"confirmationStatus":"finalized","err":null});
        assert_eq!(mcp.good("vega_reconcile", json!({}))["status"], "confirmed");
        assert!(s.saved().get("journal").is_none());
    }
}

#[test]
fn mcp_token_transfer_enforces_budget_program_simulation_and_pending_journal() {
    let s = Setup::new();
    s.import();
    let mut mcp = Mcp::new(&s, true);
    for args in [
        token_transfer_arguments("601", "spl-token"),
        token_transfer_arguments("1", "token-2022"),
    ] {
        assert_eq!(mcp.call("vega_transfer_token", args)["isError"], true);
    }
    assert_eq!(s.server.chain.lock().unwrap().sends, 0);
    assert!(s.saved().get("journal").is_none());
    s.server.chain.lock().unwrap().fail_simulate = true;
    assert_eq!(
        mcp.call(
            "vega_transfer_token",
            token_transfer_arguments("1", "spl-token")
        )["isError"],
        true
    );
    assert!(s.saved().get("journal").is_none());
    s.server.chain.lock().unwrap().fail_simulate = false;
    let result = mcp.good(
        "vega_transfer_token",
        token_transfer_arguments("600", "spl-token"),
    );
    assert_eq!(result["status"], "submitted");
    assert_eq!(s.saved()["journal"]["kind"], "execute");
    let journaled = fs::read(&s.state).unwrap();
    assert_eq!(
        mcp.call(
            "vega_transfer_token",
            token_transfer_arguments("1", "spl-token")
        )["isError"],
        true
    );
    // Reads remain available while a transaction needs reconciliation.
    mcp.good("vega_wallet", json!({}));
    mcp.good("vega_balance", json!({}));
    assert_eq!(fs::read(&s.state).unwrap(), journaled);
    assert_eq!(s.server.chain.lock().unwrap().sends, 1);
    s.server.chain.lock().unwrap().status = json!({"confirmationStatus":"finalized","err":null});
    assert_eq!(mcp.good("vega_reconcile", json!({}))["status"], "confirmed");
    assert!(s.saved().get("journal").is_none());
}
#[test]
fn mcp_reuses_native_finalized_policy_checks_lock_and_signed_journal_recovery() {
    let s = Setup::new();
    s.import();
    let mut mcp = Mcp::new(&s, true);
    assert_eq!(mcp.good("vega_status", json!({}))["signerStatus"], "active");
    assert_eq!(
        mcp.call("vega_transfer", transfer_arguments("0.000000401"))["isError"],
        true
    );
    assert!(s.saved().get("journal").is_none());
    assert_eq!(s.server.chain.lock().unwrap().sends, 0);
    // The MCP path takes the very same adjacent lock as terminal commands.
    let lock = s.key.with_extension("json.lock");
    fs::write(&lock, b"another process").unwrap();
    let locked = mcp.call("vega_transfer", transfer_arguments("0.000000001"));
    assert_eq!(locked["isError"], true);
    assert!(!locked.to_string().contains(s.key.to_str().unwrap()));
    assert!(s.saved().get("journal").is_none());
    fs::remove_file(lock).unwrap();
    let submitted = mcp.good("vega_transfer", transfer_arguments("0.000000001"));
    assert_eq!(submitted["status"], "submitted");
    let journal = s.saved()["journal"].clone();
    assert_eq!(journal["signature"], submitted["signature"]);
    // The fixture asserts that the journal's exact bytes already exist at sendTransaction.
    assert_eq!(
        mcp.call("vega_transfer", transfer_arguments("0.000000001"))["isError"],
        true
    );
    assert_eq!(s.saved()["journal"], journal);
    drop(mcp);
    {
        let mut chain = s.server.chain.lock().unwrap();
        chain.closed = true;
        chain.status = json!({"confirmationStatus":"confirmed","err":null});
    }
    let mut readonly = Mcp::new(&s, false);
    assert_eq!(
        readonly.good("vega_reconcile", json!({}))["status"],
        "pending"
    );
    assert_eq!(s.saved()["journal"], journal);
    {
        let mut chain = s.server.chain.lock().unwrap();
        chain.status = json!({"confirmationStatus":"finalized","err":null});
        chain.methods.clear();
    }
    assert_eq!(
        readonly.good("vega_reconcile", json!({}))["status"],
        "confirmed"
    );
    assert!(s.saved().get("journal").is_none());
    let chain = s.server.chain.lock().unwrap();
    assert_eq!(chain.sends, 1);
    assert_eq!(
        chain.methods,
        vec!["getGenesisHash", "getSignatureStatuses"]
    );
}
#[test]
fn mcp_lost_rpc_response_preserves_wire_and_never_retries() {
    let s = Setup::new();
    s.import();
    s.server.chain.lock().unwrap().fail_send = true;
    let mut mcp = Mcp::new(&s, true);
    let result = mcp.call("vega_transfer", transfer_arguments("0.000000001"));
    assert_eq!(result["isError"], true);
    assert_eq!(
        result["structuredContent"]["error"],
        "Submission did not return a result. The signed transaction remains journaled; run vega reconcile."
    );
    assert!(!result.to_string().contains("simulated response loss"));
    assert!(!result.to_string().contains(&s.server.url));
    let journal = s.saved()["journal"].clone();
    assert_eq!(mcp.good("vega_reconcile", json!({}))["status"], "pending");
    assert_eq!(s.saved()["journal"], journal);
    drop(mcp);
    {
        let mut chain = s.server.chain.lock().unwrap();
        chain.height = 151;
        chain.closed = true;
        chain.methods.clear();
    }
    let mut readonly = Mcp::new(&s, false);
    assert_eq!(
        readonly.good("vega_reconcile", json!({}))["status"],
        "failed"
    );
    let chain = s.server.chain.lock().unwrap();
    assert_eq!(chain.sends, 1);
    assert_eq!(
        chain.methods,
        vec![
            "getGenesisHash",
            "getSignatureStatuses",
            "getBlockHeight",
            "getSignatureStatuses"
        ]
    );
}
#[test]
fn mcp_inline_execute_uses_native_atomic_batch_and_disconnect_retains_signed_journal() {
    let s = Setup::new();
    s.import();
    let mut mcp = Mcp::new(&s, true);
    let call = transfer_instruction(&s);
    mcp.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"vega_execute","arguments":{"instructions":[call,call]}}}));
    // Disconnect both transport directions after submitting an explicit call.
    // The serialized native action completes without any retry and retains its
    // exact journal even though returning the response gets a broken pipe.
    drop(mcp);
    assert_eq!(s.server.chain.lock().unwrap().sends, 1);
    let journal = s.saved()["journal"].clone();
    assert_eq!(journal["kind"], "execute");
    let mut readonly = Mcp::new(&s, false);
    assert_eq!(
        readonly.good("vega_reconcile", json!({}))["status"],
        "pending"
    );
    assert_eq!(s.saved()["journal"], journal);
    assert_eq!(s.server.chain.lock().unwrap().sends, 1);
}
#[test]
fn mcp_activation_uses_native_nonce_and_readonly_notifications_cannot_mutate() {
    let s = Setup::new();
    {
        let mut chain = s.server.chain.lock().unwrap();
        let mut signer = STANDARD
            .decode(chain.fixture["signer"].as_str().unwrap())
            .unwrap();
        signer[10] = 0;
        chain.fixture["signer"] = json!(STANDARD.encode(signer));
    }
    s.import();
    let mut mcp = Mcp::new(&s, true);
    mcp.send(json!({"jsonrpc":"2.0","method":"tools/call","params":{"name":"vega_agent_activate","arguments":{}}}));
    assert_eq!(
        mcp.good("vega_status", json!({}))["signerStatus"],
        "pending"
    );
    assert!(s.saved().get("journal").is_none());
    assert_eq!(s.server.chain.lock().unwrap().sends, 0);
    assert_eq!(
        mcp.good("vega_agent_activate", json!({}))["status"],
        "submitted"
    );
    assert_eq!(s.saved()["journal"]["kind"], "activateSigner");
    assert_eq!(s.server.chain.lock().unwrap().sends, 1);
}
#[test]
fn execute_stdin_is_bounded_and_mutually_exclusive_with_caller_files() {
    let s = Setup::new();
    s.import();
    let run = |bytes: &[u8], extra: &[&str]| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_vega"))
            .args([
                "execute",
                "--key",
                s.key.to_str().unwrap(),
                "--payer",
                s.payer.to_str().unwrap(),
                "--rpc",
                &s.server.url,
                "--instructions-stdin",
            ])
            .args(extra)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(bytes).unwrap();
        child.wait_with_output().unwrap()
    };
    let both = s.run(
        "execute",
        &["--instructions-stdin", "--instructions", "/etc/passwd"],
    );
    assert!(!both.status.success());
    assert!(String::from_utf8_lossy(&both.stderr).contains("exactly one"));
    let oversized = run(&vec![b' '; 131073], &[]);
    assert!(!oversized.status.success());
    assert!(String::from_utf8_lossy(&oversized.stderr).contains("exceeds 131072"));
    assert!(s.saved().get("journal").is_none());
    assert_eq!(s.server.chain.lock().unwrap().sends, 0);
    let bytes = serde_json::to_vec(&json!([transfer_instruction(&s)])).unwrap();
    let good = run(&bytes, &[]);
    assert!(
        good.status.success(),
        "{}",
        String::from_utf8_lossy(&good.stderr)
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&good.stdout).unwrap()["status"],
        "submitted"
    );
    assert_eq!(s.server.chain.lock().unwrap().sends, 1);
}
#[test]
fn mcp_rpc_genesis_mismatch_prevents_signing_and_broadcast() {
    let s = Setup::new();
    s.import();
    s.server.chain.lock().unwrap().fixture["binding"]["wallet"]["genesisHash"] =
        json!(bs58::encode([6; 32]).into_string());
    s.server.chain.lock().unwrap().methods.clear();
    let mut mcp = Mcp::new(&s, true);
    let result = mcp.call("vega_transfer", transfer_arguments("0.000000001"));
    assert_eq!(result["isError"], true);
    assert!(result["structuredContent"]["error"]
        .as_str()
        .unwrap()
        .contains("genesis"));
    assert!(s.saved().get("journal").is_none());
    let chain = s.server.chain.lock().unwrap();
    assert_eq!(chain.methods, vec!["getGenesisHash"]);
    assert_eq!(chain.sends, 0);
}
#[test]
fn mcp_sanitizes_untrusted_simulation_errors_without_journaling() {
    let s = Setup::new();
    s.import();
    s.server.chain.lock().unwrap().fail_simulate = true;
    let mut mcp = Mcp::new(&s, true);
    let result = mcp.call("vega_transfer", transfer_arguments("0.000000001"));
    assert_eq!(result["isError"], true);
    assert!(result["structuredContent"]["error"]
        .as_str()
        .unwrap()
        .contains("simulation failed"));
    assert!(!result.to_string().contains("SENTINEL"));
    assert!(!result.to_string().contains(s.key.to_str().unwrap()));
    assert!(s.saved().get("journal").is_none());
    assert_eq!(s.server.chain.lock().unwrap().sends, 0);
}
#[test]
fn mcp_rate_limit_stops_native_rpc_io_and_refills_without_retrying() {
    let s = Setup::new();
    s.import();
    let mut mcp = Mcp::new(&s, false);
    let mut throttled = false;
    for _ in 0..100 {
        let result = mcp.call("vega_status", json!({}));
        if result["isError"] == true {
            assert!(result["structuredContent"]["error"]
                .as_str()
                .unwrap()
                .contains("rate limit"));
            throttled = true;
            break;
        }
    }
    assert!(throttled);
    let before = s.server.chain.lock().unwrap().methods.clone();
    let result = mcp.call("vega_reconcile", json!({}));
    assert_eq!(result["isError"], true);
    assert!(result["structuredContent"]["error"]
        .as_str()
        .unwrap()
        .contains("rate limit"));
    assert_eq!(s.server.chain.lock().unwrap().methods, before);
    thread::sleep(std::time::Duration::from_millis(1100));
    assert_eq!(mcp.good("vega_status", json!({}))["signerStatus"], "active");
    assert_eq!(s.server.chain.lock().unwrap().sends, 0);
}
