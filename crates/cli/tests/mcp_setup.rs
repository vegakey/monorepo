//! Native onboarding stays public, pinned, offline until grant verification.
use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::Signer;
use p256::{
    pkcs8::{EncodePrivateKey, LineEnding},
    SecretKey,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../test/fixtures/chain.json")).unwrap()
}
fn private(path: &Path, value: &Value) {
    fs::write(path, serde_json::to_vec(value).unwrap()).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
}
fn key(path: &Path) {
    let scalar = "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632550";
    let bytes: Vec<_> = (0..32)
        .map(|i| u8::from_str_radix(&scalar[i * 2..i * 2 + 2], 16).unwrap())
        .collect();
    let secret = SecretKey::from_slice(&bytes).unwrap();
    private(
        path,
        &json!({"version":1,"name":"Agent","publicKey":fixture()["binding"]["publicKey"],"privateKey":secret.to_pkcs8_pem(LineEnding::LF).unwrap().as_str()}),
    );
}
fn payer(path: &Path) {
    let signer = ed25519_dalek::SigningKey::from_bytes(&[7; 32]);
    private(
        path,
        &json!([
            signer.to_bytes().as_slice(),
            signer.verifying_key().as_bytes()
        ]
        .concat()),
    );
}
fn call(name: &str, args: Value) -> Value {
    json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":name,"arguments":args}})
}
fn list() -> Value {
    json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})
}
fn run(
    home: &Path,
    selection: &[&str],
    rpc: &str,
    write: bool,
    extra: &[&str],
    messages: &[Value],
) -> Vec<Value> {
    let mut command = Command::new(env!("CARGO_BIN_EXE_vega"));
    command
        .env("HOME", home)
        .args(["mcp", "serve"])
        .args(selection)
        .args([
            "--rpc",
            rpc,
            "--payer",
            home.join("payer.json").to_str().unwrap(),
        ])
        .args(extra);
    if write {
        command.arg("--allow-write");
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    writeln!(input, "{}", json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}})).unwrap();
    writeln!(
        input,
        "{}",
        json!({"jsonrpc":"2.0","method":"notifications/initialized"})
    )
    .unwrap();
    for message in messages {
        writeln!(input, "{message}").unwrap();
    }
    drop(input);
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stderr.is_empty(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .skip(1)
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}
fn content(reply: &Value) -> &Value {
    &reply["result"]["structuredContent"]
}

#[test]
fn startup_is_inert_and_setup_tools_are_gated_with_exact_public_schemas() {
    let home = tempfile::tempdir().unwrap();
    let replies = run(
        home.path(),
        &["--agent", "claude"],
        "http://127.0.0.1:1",
        false,
        &[],
        &[
            list(),
            call("vega_agent_identity", json!({})),
            call("vega_agent_init", json!({"name":"Claude"})),
            call("vega_agent_login", json!({"name":"Claude"})),
            call("vega_agent_import", json!({"grant":fixture()["binding"]})),
        ],
    );
    let tools = replies[0]["result"]["tools"].as_array().unwrap();
    let identity = tools
        .iter()
        .find(|t| t["name"] == "vega_agent_identity")
        .unwrap();
    assert_eq!(
        identity["inputSchema"],
        json!({"type":"object","properties":{},"required":[],"additionalProperties":false})
    );
    assert_eq!(
        identity["annotations"],
        json!({"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":false})
    );
    assert_eq!(replies[1]["result"]["isError"], true);
    assert!(!replies[1]
        .to_string()
        .contains(home.path().to_str().unwrap()));
    for reply in &replies[2..] {
        assert_eq!(reply["error"]["code"], -32602);
    }
    assert!(!home.path().join(".vegakey").exists());
    let replies = run(
        home.path(),
        &["--agent", "claude"],
        "http://127.0.0.1:1",
        true,
        &[],
        &[list()],
    );
    let tools = replies[0]["result"]["tools"].as_array().unwrap();
    for (name, idempotent, open_world) in [
        ("init", false, false),
        ("login", true, false),
        ("import", true, true),
    ] {
        let tool = tools
            .iter()
            .find(|t| t["name"] == format!("vega_agent_{name}"))
            .unwrap();
        assert_eq!(
            tool["annotations"],
            json!({"readOnlyHint":false,"destructiveHint":false,"idempotentHint":idempotent,"openWorldHint":open_world})
        );
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
        assert_eq!(
            tool["inputSchema"]["required"],
            json!([if name == "import" { "grant" } else { "name" }])
        );
    }
    let import = tools
        .iter()
        .find(|t| t["name"] == "vega_agent_import")
        .unwrap();
    assert_eq!(
        import["inputSchema"]["properties"]["grant"]["additionalProperties"],
        false
    );
    assert_eq!(
        import["inputSchema"]["properties"]["grant"]["properties"]["wallet"]
            ["additionalProperties"],
        false
    );
    assert!(!home.path().join(".vegakey").exists());
}

#[test]
fn explicit_setup_creates_private_named_directory_and_returns_public_exact_identity() {
    let home = tempfile::tempdir().unwrap();
    let name = "My agent 🪴";
    let replies = run(
        home.path(),
        &["--agent", "claude"],
        "http://127.0.0.1:1",
        true,
        &["--account-url", "https://account.example.com:8443"],
        &[
            call("vega_agent_init", json!({"name":name})),
            call("vega_agent_identity", json!({})),
            call("vega_agent_login", json!({"name":name})),
            call("vega_agent_init", json!({"name":name})),
            call("vega_agent_login", json!({"name":"Other"})),
        ],
    );
    let request = content(&replies[0]);
    assert_eq!(request.as_object().unwrap().len(), 3);
    assert_eq!(request["name"], name);
    assert_eq!(request["version"], 1);
    assert_eq!(
        STANDARD
            .decode(request["publicKey"].as_str().unwrap())
            .unwrap()
            .len(),
        33
    );
    assert_eq!(request, content(&replies[1]));
    assert_eq!(content(&replies[2])["status"], "approval-required");
    assert_eq!(content(&replies[2])["request"], *request);
    let url = url::Url::parse(content(&replies[2])["accountUrl"].as_str().unwrap()).unwrap();
    assert_eq!(
        url.origin().ascii_serialization(),
        "https://account.example.com:8443"
    );
    assert_eq!(url.path(), "/agents");
    let fragment = url.fragment().unwrap().strip_prefix("request=").unwrap();
    let decoded = url::form_urlencoded::parse(format!("request={fragment}").as_bytes())
        .next()
        .unwrap()
        .1
        .into_owned();
    assert_eq!(serde_json::from_str::<Value>(&decoded).unwrap(), *request);
    assert_eq!(replies[3]["result"]["isError"], true);
    assert_eq!(replies[4]["result"]["isError"], true);
    let path = home.path().join(".vegakey/agents/claude.key.json");
    let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    for dir in [
        home.path().join(".vegakey"),
        home.path().join(".vegakey/agents"),
    ] {
        assert_eq!(
            fs::metadata(dir).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(saved["publicKey"], request["publicKey"]);
    assert!(!home.path().join("payer.json").exists());
    assert!(!path.with_file_name("claude.key.json.state.json").exists());
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    let rendered = serde_json::to_string(&replies).unwrap();
    for secret in [
        "privateKey",
        "BEGIN PRIVATE KEY",
        "keyPath",
        home.path().to_str().unwrap(),
    ] {
        assert!(!rendered.contains(secret), "{secret}");
    }
}

#[test]
fn login_creates_absent_explicit_key_and_uses_default_account_without_network_or_payer() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("new-key.json");
    let replies = run(
        home.path(),
        &["--key", path.to_str().unwrap()],
        "http://127.0.0.1:1",
        true,
        &[],
        &[
            call("vega_agent_login", json!({"name":"Exact"})),
            call("vega_agent_identity", json!({})),
        ],
    );
    assert_eq!(content(&replies[0])["status"], "approval-required");
    assert!(content(&replies[0])["accountUrl"]
        .as_str()
        .unwrap()
        .starts_with("https://account.vegakey.org/agents#request="));
    assert_eq!(content(&replies[0])["request"], *content(&replies[1]));
    assert!(path.exists());
    assert!(!home.path().join("payer.json").exists());
}

#[test]
fn setup_rejects_option_injection_private_material_and_invalid_grants_before_wallet_io() {
    let home = tempfile::tempdir().unwrap();
    let mut messages = vec![];
    for name in [
        "",
        " ",
        "--help",
        "--key",
        "a\n",
        "a\u{7f}",
        &"🪴".repeat(41),
    ] {
        for tool in ["vega_agent_init", "vega_agent_login"] {
            messages.push(call(tool, json!({"name":name})));
        }
    }
    for args in [
        json!({}),
        json!({"name":"Agent","key":"/tmp/key"}),
        json!({"name":"Agent","accountUrl":"https://evil.example"}),
        json!({"name":7}),
    ] {
        messages.push(call("vega_agent_login", args));
    }
    messages.push(call("vega_agent_identity", json!({"key":"/tmp/key"})));
    messages.push(call("vega_agent_import", json!({"grant":"/tmp/grant"})));
    for (field, value) in [
        ("privateKey", json!("SECRET")),
        ("policyHash", json!("bad")),
        ("publicKey", json!("bad")),
    ] {
        let mut grant = fixture()["binding"].clone();
        grant[field] = value;
        messages.push(call("vega_agent_import", json!({"grant":grant})));
    }
    let mut grant = fixture()["binding"].clone();
    grant["wallet"]["filename"] = json!("/tmp/grant");
    messages.push(call("vega_agent_import", json!({"grant":grant})));
    let replies = run(
        home.path(),
        &["--agent", "claude"],
        "http://127.0.0.1:1",
        true,
        &[],
        &messages,
    );
    for reply in &replies {
        assert_eq!(reply["error"]["code"], -32602, "{reply}");
    }
    assert!(!home.path().join(".vegakey").exists());
    // A valid grant reaches wallet access, unlike the invalid requests above.
    let replies = run(
        home.path(),
        &["--key", home.path().join("absent").to_str().unwrap()],
        "http://127.0.0.1:1",
        true,
        &[],
        &[call(
            "vega_agent_import",
            json!({"grant":fixture()["binding"]}),
        )],
    );
    assert_eq!(replies[0]["result"]["isError"], true);
    assert!(content(&replies[0])["error"]
        .as_str()
        .unwrap()
        .contains("configured wallet file"));
}

struct Server {
    url: String,
    methods: Arc<Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Server {
    fn new(wrong_genesis: bool, wrong_snapshot: bool) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let methods = Arc::new(Mutex::new(vec![]));
        let seen = methods.clone();
        let worker = thread::spawn(move || {
            for stream in listener.incoming() {
                if stopped.load(Ordering::SeqCst) {
                    break;
                }
                let mut stream = stream.unwrap();
                stream
                    .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&mut stream);
                let mut size = None;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        size = Some(n.trim().parse::<usize>().unwrap());
                    }
                }
                let mut bytes = vec![0; size.unwrap()];
                reader.read_exact(&mut bytes).unwrap();
                let request: Value = serde_json::from_slice(&bytes).unwrap();
                let method = request["method"].as_str().unwrap();
                seen.lock().unwrap().push(method.into());
                let f = fixture();
                let binding = &f["binding"];
                let result = match method {
                    "getGenesisHash" => {
                        if wrong_genesis {
                            json!("11111111111111111111111111111111")
                        } else {
                            binding["wallet"]["genesisHash"].clone()
                        }
                    }
                    "getAccountInfo" => {
                        json!({"context":{"slot":20},"value":{"owner":"BPFLoaderUpgradeab1e11111111111111111111111","executable":true,"data":["","base64"]}})
                    }
                    "getMultipleAccounts" => {
                        assert_eq!(request["params"][1]["commitment"], "finalized");
                        let accounts: Vec<_> = ["wallet", "signer", "policy", "control", "clock"].iter().map(|name| {
                            if wrong_snapshot && *name == "signer" { return Value::Null; }
                            let owner = if *name == "clock" { json!("Sysvar1111111111111111111111111111111111111") } else { binding["wallet"]["programAddress"].clone() };
                            json!({"owner":owner,"executable":false,"data":[f[*name],"base64"],"lamports":1000000,"rentEpoch":0})
                        }).collect();
                        json!({"context":{"slot":20},"value":accounts})
                    }
                    _ => panic!("onboarding must never broadcast or device poll: {method}"),
                };
                let body = json!({"jsonrpc":"2.0","id":1,"result":result}).to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        Self {
            url,
            methods,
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

#[test]
fn inline_import_verifies_finalized_binding_and_preserves_state_and_recovery_locks() {
    for (wrong_genesis, wrong_snapshot) in [(false, false), (true, false), (false, true)] {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("key.json");
        key(&path);
        payer(&home.path().join("payer.json"));
        let server = Server::new(wrong_genesis, wrong_snapshot);
        let grant = fixture()["binding"].clone();
        let replies = run(
            home.path(),
            &["--key", path.to_str().unwrap()],
            &server.url,
            true,
            &[],
            &[call("vega_agent_import", json!({"grant":grant}))],
        );
        let state_path = home.path().join("key.json.state.json");
        if wrong_genesis || wrong_snapshot {
            assert_eq!(replies[0]["result"]["isError"], true);
            assert!(!state_path.exists());
            continue;
        }
        assert_eq!(content(&replies[0])["status"], "imported");
        let initial: Value = serde_json::from_slice(&fs::read(&state_path).unwrap()).unwrap();
        assert_eq!(initial, json!({"version":1,"binding":grant}));
        assert_eq!(
            fs::metadata(&state_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            *server.methods.lock().unwrap(),
            ["getGenesisHash", "getAccountInfo", "getMultipleAccounts"]
        );
        // Idempotent import preserves retained settlement metadata.
        let mut state = initial;
        state["lastResult"] = json!({"signature":"retained","outcome":"confirmed"});
        private(&state_path, &state);
        let replies = run(
            home.path(),
            &["--key", path.to_str().unwrap()],
            &server.url,
            true,
            &[],
            &[call("vega_agent_import", json!({"grant":grant}))],
        );
        assert_eq!(content(&replies[0])["status"], "imported");
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&state_path).unwrap()).unwrap(),
            state
        );
        let retained = fs::read(&state_path).unwrap();
        let mut different = grant.clone();
        different["name"] = json!("Another grant");
        let count = server.methods.lock().unwrap().len();
        let replies = run(
            home.path(),
            &["--key", path.to_str().unwrap()],
            &server.url,
            true,
            &[],
            &[call("vega_agent_import", json!({"grant":different}))],
        );
        assert!(content(&replies[0])["error"]
            .as_str()
            .unwrap()
            .contains("different imported binding"));
        assert_eq!(fs::read(&state_path).unwrap(), retained);
        assert_eq!(server.methods.lock().unwrap().len(), count);
        // A valid signed journal rejects import before payer or RPC access.
        let signer = ed25519_dalek::SigningKey::from_bytes(&[7; 32]);
        let mut message = vec![0; 74];
        message[0] = 129;
        message[1] = 1;
        message[42..74].copy_from_slice(signer.verifying_key().as_bytes());
        let signature = signer.sign(&message).to_bytes();
        message.extend_from_slice(&signature);
        state["journal"] = json!({"signature":bs58::encode(signature).into_string(),"kind":"execute","lastValidBlockHeight":"150","transaction":STANDARD.encode(message)});
        private(&state_path, &state);
        let retained = fs::read(&state_path).unwrap();
        let count = server.methods.lock().unwrap().len();
        fs::remove_file(home.path().join("payer.json")).unwrap();
        let replies = run(
            home.path(),
            &["--key", path.to_str().unwrap()],
            &server.url,
            true,
            &[],
            &[
                call("vega_agent_import", json!({"grant":grant})),
                call("vega_agent_login", json!({"name":"Agent"})),
            ],
        );
        for reply in &replies {
            assert_eq!(reply["result"]["isError"], true);
            assert!(content(reply)["error"]
                .as_str()
                .unwrap()
                .contains("unresolved signed journal"));
            assert!(content(reply)["error"]
                .as_str()
                .unwrap()
                .contains("Run vega reconcile first."));
        }
        assert_eq!(fs::read(&state_path).unwrap(), retained);
        assert_eq!(server.methods.lock().unwrap().len(), count);
        let lock_path = home.path().join("key.json.lock");
        private(&lock_path, &json!({"pid":0}));
        let retained_lock = fs::read(&lock_path).unwrap();
        let replies = run(
            home.path(),
            &["--key", path.to_str().unwrap()],
            &server.url,
            true,
            &[],
            &[call("vega_agent_import", json!({"grant":grant}))],
        );
        assert!(content(&replies[0])["error"]
            .as_str()
            .unwrap()
            .starts_with("Agent wallet is locked."));
        assert!(!replies[0]
            .to_string()
            .contains(home.path().to_str().unwrap()));
        assert_eq!(fs::read(lock_path).unwrap(), retained_lock);
        assert_eq!(fs::read(state_path).unwrap(), retained);
    }
}

#[test]
fn import_requires_the_existing_selected_key_before_payer_or_rpc_access() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("key.json");
    key(&path);
    let mut grant = fixture()["binding"].clone();
    // The odd-Y generator is valid public input, but differs from the fixture key.
    grant["publicKey"] = json!("A2sX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKW");
    let replies = run(
        home.path(),
        &["--key", path.to_str().unwrap()],
        "http://127.0.0.1:1",
        true,
        &[],
        &[call("vega_agent_import", json!({"grant":grant}))],
    );
    assert!(content(&replies[0])["error"]
        .as_str()
        .unwrap()
        .contains("Selected agent key does not match"));
    assert!(!home.path().join("payer.json").exists());
    assert!(!home.path().join("key.json.state.json").exists());
}

#[test]
fn startup_account_origin_is_exact_and_native_grant_stdin_is_bounded_and_exclusive() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("missing-key");
    for origin in [
        "https://account.example.com/",
        "https://account.example.com/path",
        "https://account.example.com?query=1",
        "https://user:secret@account.example.com",
        "http://account.example.com",
        "https://account.example.com#fragment",
    ] {
        let output = Command::new(env!("CARGO_BIN_EXE_vega"))
            .args([
                "mcp",
                "serve",
                "--key",
                path.to_str().unwrap(),
                "--payer",
                "/missing",
                "--rpc",
                "http://127.0.0.1:1",
                "--account-url",
                origin,
            ])
            .output()
            .unwrap();
        assert!(!output.status.success(), "{origin}");
        assert!(output.stdout.is_empty());
    }
    for (extra, input, message) in [
        (
            vec!["--grant-stdin", "--grant", "/missing"],
            vec![],
            "Select exactly one",
        ),
        (vec![], vec![], "Select exactly one"),
        (vec!["--grant-stdin"], vec![b' '; 131073], "exceeds 131072"),
        (
            vec!["--grant-stdin"],
            b"{}".to_vec(),
            "Unexpected or missing JSON fields",
        ),
    ] {
        let mut child = Command::new(env!("CARGO_BIN_EXE_vega"))
            .args(["agent", "import", "--key", path.to_str().unwrap()])
            .args(extra)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let _ = stdin.write_all(&input);
        drop(stdin);
        let output = child.wait_with_output().unwrap();
        assert!(!output.status.success());
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(message),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    assert!(!path.exists());
}
