//! Real native device login against a local account service fixture.
//! These tests check the CLI handoff and durable files, not browser approval.
use base64::{engine::general_purpose::STANDARD, Engine};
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
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const START: &str = "/api/v1/account/wallet/device/start";
const POLL: &str = "/api/v1/account/wallet/device/poll";
const ACK: &str = "/api/v1/account/wallet/device/ack";
const CHALLENGE: &str = "11111111-1111-4111-8111-111111111111";
const DELIVERY: &str = "22222222-2222-4222-8222-222222222222";
const DEVICE_SECRET: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const USER_CODE: &str = "ABCD-EFGH";

fn private(path: &Path, value: &Value) {
    fs::write(path, serde_json::to_vec(value).unwrap()).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
}

fn read_json(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

struct Fixture {
    binding: Value,
    request: Value,
    confirmed: bool,
    pending_polls: usize,
    lose_ack: bool,
    redirect: bool,
    start_error: Option<(u16, Value)>,
    poll_error: Option<(u16, Value)>,
    throttle_polls: usize,
    verification_uri: Option<String>,
    verification_uri_complete: Option<String>,
    expires_at: u64,
    calls: Vec<(String, Value)>,
    errors: Vec<String>,
    ack_states: Vec<Value>,
}

struct Server {
    url: String,
    fixture: Arc<Mutex<Fixture>>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Server {
    fn new(state: PathBuf, sidecar: PathBuf, request: Value) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let fixture = Arc::new(Mutex::new(Fixture {
            binding: serde_json::from_str::<Value>(include_str!("../test/fixtures/chain.json"))
                .unwrap()["binding"]
                .clone(),
            request,
            confirmed: true,
            pending_polls: 0,
            lose_ack: false,
            redirect: false,
            start_error: None,
            poll_error: None,
            throttle_polls: 0,
            verification_uri: None,
            verification_uri_complete: None,
            expires_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64
                + 900_000,
            calls: vec![],
            errors: vec![],
            ack_states: vec![],
        }));
        let stop = Arc::new(AtomicBool::new(false));
        let shared = fixture.clone();
        let stopped = stop.clone();
        let origin = url.clone();
        let worker = thread::spawn(move || {
            while !stopped.load(Ordering::SeqCst) {
                let mut stream = match listener.accept() {
                    Ok((stream, _)) => stream,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(e) => {
                        shared.lock().unwrap().errors.push(e.to_string());
                        break;
                    }
                };
                // A malformed or abandoned connection cannot strand shutdown.
                // Accepted sockets may inherit the listener's nonblocking mode.
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                stream
                    .set_write_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                if let Err(error) = serve(&mut stream, &shared, &origin, &state, &sidecar) {
                    shared.lock().unwrap().errors.push(error);
                }
            }
        });
        Self {
            url,
            fixture,
            stop,
            worker: Some(worker),
        }
    }

    fn count(&self, path: &str) -> usize {
        self.fixture
            .lock()
            .unwrap()
            .calls
            .iter()
            .filter(|(p, _)| p == path)
            .count()
    }

    fn clean(&self) {
        let fixture = self.fixture.lock().unwrap();
        assert!(
            fixture.errors.is_empty(),
            "fixture errors: {:?}",
            fixture.errors
        );
        assert!(
            fixture
                .calls
                .iter()
                .all(|(path, _)| [START, POLL, ACK].contains(&path.as_str())),
            "login made an unexpected request: {:?}",
            fixture.calls
        );
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.worker.take().unwrap().join().unwrap();
    }
}

fn serve(
    stream: &mut TcpStream,
    shared: &Mutex<Fixture>,
    origin: &str,
    state: &Path,
    sidecar: &Path,
) -> Result<(), String> {
    let mut reader = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
    let mut line = String::new();
    reader.read_line(&mut line).map_err(|e| e.to_string())?;
    let parts: Vec<_> = line.split_whitespace().collect();
    if parts.len() != 3 || parts[0] != "POST" {
        return Err(format!("expected POST, got {line:?}"));
    }
    let path = parts[1].to_owned();
    let mut length = 0;
    let mut forbidden_header = false;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).map_err(|e| e.to_string())? == 0 {
            return Err("request ended in headers".into());
        }
        if header == "\r\n" {
            break;
        }
        let lower = header.to_ascii_lowercase();
        if let Some(value) = lower.strip_prefix("content-length:") {
            length = value.trim().parse::<usize>().map_err(|e| e.to_string())?;
        }
        forbidden_header |= lower.starts_with("cookie:") || lower.starts_with("authorization:");
    }
    if length > 131_072 {
        return Err("oversized request".into());
    }
    let mut bytes = vec![0; length];
    reader.read_exact(&mut bytes).map_err(|e| e.to_string())?;
    let body: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let mut f = shared.lock().unwrap();
    f.calls.push((path.clone(), body.clone()));
    if forbidden_header {
        f.errors
            .push("device request sent cookies or authorization".into());
    }
    let mut headers = String::new();
    let (status, response) = match path.as_str() {
        START => {
            if body != json!({"request": f.request}) {
                f.errors.push(format!("unexpected start request: {body}"));
            }
            if f.redirect {
                headers = format!("Location: {origin}/redirect-target\r\n");
                (307, json!({}))
            } else if let Some((status, error)) = f.start_error.clone() {
                if status == 429 {
                    headers = "Retry-After: 1\r\n".into();
                }
                (status, error)
            } else {
                // Cookie handling must stay disabled even when a service sends one.
                headers = "Set-Cookie: account=PRIVATE_COOKIE_SENTINEL; Path=/\r\n".into();
                (
                    201,
                    json!({
                        "challengeId": CHALLENGE, "deviceCode": DEVICE_SECRET,
                        "userCode": USER_CODE,
                        "verificationUri": f.verification_uri.clone().unwrap_or(format!("{origin}/agents")),
                        "verificationUriComplete": f.verification_uri_complete.clone().unwrap_or(format!("{origin}/agents#device={USER_CODE}")),
                        "expiresAt": f.expires_at, "interval": 5
                    }),
                )
            }
        }
        POLL => {
            if body != json!({"challengeId": CHALLENGE, "deviceCode": DEVICE_SECRET}) {
                f.errors.push(format!("unexpected poll request: {body}"));
            }
            if !sidecar.exists() {
                f.errors.push("poll preceded durable sidecar".into());
            }
            if let Some((status, error)) = f.poll_error.clone() {
                (status, error)
            } else if f.throttle_polls > 0 {
                f.throttle_polls -= 1;
                headers = "Retry-After: 1\r\n".into();
                (
                    429,
                    json!({"error":{"code":"rate_limited", "message":DEVICE_SECRET}}),
                )
            } else if !f.confirmed || f.pending_polls > 0 {
                f.pending_polls = f.pending_polls.saturating_sub(1);
                (
                    200,
                    json!({"status":"pending", "interval":5, "expiresAt":f.expires_at}),
                )
            } else {
                let mut delivered = f.binding.clone();
                delivered["wallet"]["accountId"] = json!("fixture-account");
                (
                    200,
                    json!({"status":"confirmed", "deliveryId":DELIVERY, "result":delivered}),
                )
            }
        }
        ACK => {
            if body
                != json!({"challengeId": CHALLENGE, "deviceCode": DEVICE_SECRET, "deliveryId": DELIVERY})
            {
                f.errors.push(format!("unexpected ack request: {body}"));
            }
            match fs::read(state)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            {
                Some(saved) if saved["binding"] == f.binding => f.ack_states.push(saved),
                _ => f.errors.push("ack preceded the exact saved binding".into()),
            }
            if !sidecar.exists() {
                f.errors.push("sidecar removed before ack".into());
            }
            if f.lose_ack {
                return Ok(());
            }
            (200, json!({"status":"acknowledged"}))
        }
        _ => {
            f.errors.push(format!("unexpected endpoint: {path}"));
            (
                404,
                json!({"error":{"code":"not_found","message":"Unexpected endpoint"}}),
            )
        }
    };
    drop(f);
    let bytes = serde_json::to_vec(&response).unwrap();
    write!(stream, "HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).map_err(|e| e.to_string())?;
    stream.write_all(&bytes).map_err(|e| e.to_string())
}

// Always kill and reap a child on test failure. Reader threads drain both pipes
// so a failed CLI cannot block on output or leave the fixture waiting forever.
struct Running {
    child: Option<Child>,
    lines: Receiver<String>,
    stdout: Option<thread::JoinHandle<Vec<u8>>>,
    stderr: Option<thread::JoinHandle<Vec<u8>>>,
}

impl Running {
    fn new(mut command: Command) -> Self {
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();
        let (send, lines) = mpsc::channel();
        Self {
            child: Some(child),
            lines,
            stdout: Some(thread::spawn(move || {
                let mut output = Vec::new();
                for line in BufReader::new(stdout).split(b'\n') {
                    let line = line.unwrap();
                    output.extend_from_slice(&line);
                    output.push(b'\n');
                    let _ = send.send(String::from_utf8(line).unwrap());
                }
                output
            })),
            stderr: Some(thread::spawn(move || {
                let mut output = vec![];
                stderr.read_to_end(&mut output).unwrap();
                output
            })),
        }
    }

    fn approval(&self) -> Value {
        let line = self
            .lines
            .recv_timeout(Duration::from_secs(8))
            .expect("approval NDJSON was not flushed");
        let value: Value =
            serde_json::from_str(&line).expect("each stdout line must be one JSON object");
        assert_eq!(value["status"], "approval-required", "{value}");
        value
    }

    fn wait(mut self) -> Output {
        let deadline = Instant::now() + Duration::from_secs(20);
        let status = loop {
            if let Some(status) = self.child.as_mut().unwrap().try_wait().unwrap() {
                break status;
            }
            assert!(
                Instant::now() < deadline,
                "device login did not exit within 20 seconds"
            );
            thread::sleep(Duration::from_millis(10));
        };
        self.child.take();
        Output {
            status,
            stdout: self.stdout.take().unwrap().join().unwrap(),
            stderr: self.stderr.take().unwrap().join().unwrap(),
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(reader) = self.stdout.take() {
            let _ = reader.join();
        }
        if let Some(reader) = self.stderr.take() {
            let _ = reader.join();
        }
    }
}

struct Setup {
    _dir: tempfile::TempDir,
    key: PathBuf,
    state: PathBuf,
    sidecar: PathBuf,
    lock: PathBuf,
    original_key: Vec<u8>,
    server: Server,
}

impl Setup {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let key = dir.path().join("agent.json");
        let state = dir.path().join("agent.json.state.json");
        let sidecar = dir.path().join("agent.json.login.json");
        let lock = dir.path().join("agent.json.lock");
        let binding = serde_json::from_str::<Value>(include_str!("../test/fixtures/chain.json"))
            .unwrap()["binding"]
            .clone();
        // The same even-Y generator key as tests/recovery.rs: order minus one.
        let scalar_hex = "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632550";
        let scalar: Vec<u8> = (0..64)
            .step_by(2)
            .map(|i| u8::from_str_radix(&scalar_hex[i..i + 2], 16).unwrap())
            .collect();
        let secret = SecretKey::from_slice(&scalar).unwrap();
        private(
            &key,
            &json!({"version":1,"name":"Agent","publicKey":binding["publicKey"],"privateKey":secret.to_pkcs8_pem(LineEnding::LF).unwrap().as_str()}),
        );
        let original_key = fs::read(&key).unwrap();
        let request = json!({"version":1,"name":"Agent","publicKey":binding["publicKey"]});
        let server = Server::new(state.clone(), sidecar.clone(), request);
        Self {
            _dir: dir,
            key,
            state,
            sidecar,
            lock,
            original_key,
            server,
        }
    }

    fn command(&self, timeout: &str) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_vega"));
        command.args([
            "agent",
            "login",
            "--key",
            self.key.to_str().unwrap(),
            "--account-url",
            &self.server.url,
            "--no-open",
            "--timeout",
            timeout,
        ]);
        command
    }

    fn run(&self, timeout: &str) -> Output {
        Running::new(self.command(timeout)).wait()
    }

    fn binding(&self) -> Value {
        self.server.fixture.lock().unwrap().binding.clone()
    }

    fn retained(&self, output: &Output) -> Vec<u8> {
        let bytes = fs::read(&self.sidecar).unwrap_or_else(|error| {
            panic!(
                "login sidecar must survive interrupted delivery: {error}; status: {}; stderr: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr)
            )
        });
        assert_eq!(
            fs::metadata(&self.sidecar).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(String::from_utf8_lossy(&bytes).contains(DEVICE_SECRET));
        assert!(!self.lock.exists(), "login did not release its lock");
        assert_eq!(fs::read(&self.key).unwrap(), self.original_key);
        bytes
    }

    fn establish_pending(&self) -> Vec<u8> {
        self.server.fixture.lock().unwrap().confirmed = false;
        let child = Running::new(self.command("30"));
        child.approval();
        // Approval is emitted only after the actual start response is saved.
        // Interrupt that established request before testing short resume budgets.
        assert_eq!(
            unsafe { libc::kill(child.child.as_ref().unwrap().id() as i32, libc::SIGINT) },
            0
        );
        let output = child.wait();
        assert!(!output.status.success());
        self.secret_free(&output);
        self.retained(&output)
    }

    fn secret_free(&self, output: &Output) {
        let key = read_json(&self.key);
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        for secret in [
            DEVICE_SECRET,
            "PRIVATE_COOKIE_SENTINEL",
            key["privateKey"].as_str().unwrap(),
        ] {
            assert!(!text.contains(secret), "CLI output exposed a secret");
        }
        assert!(!text.contains("\"deviceCode\""));
    }
}

fn events(output: &Output) -> Vec<Value> {
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_str(line).expect("stdout must be NDJSON"))
        .collect()
}

fn success(output: &Output) {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn login_saves_before_printing_and_acknowledges_only_after_binding_is_saved() {
    let s = Setup::new();
    s.server.fixture.lock().unwrap().confirmed = false;
    let child = Running::new(s.command("30"));
    let approval = child.approval();
    assert!(
        s.sidecar.exists(),
        "approval was printed before its resume file existed"
    );
    assert_eq!(
        fs::metadata(&s.sidecar).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(approval["userCode"], USER_CODE);
    assert!(approval
        .to_string()
        .contains(&format!("{}/agents#device={USER_CODE}", s.server.url)));
    assert!(!s.state.exists());
    s.server.fixture.lock().unwrap().confirmed = true;
    let output = child.wait();
    success(&output);
    let output_events = events(&output);
    assert_eq!(
        output_events
            .iter()
            .map(|event| event["status"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["approval-required", "imported"]
    );
    assert_eq!(read_json(&s.state)["binding"], s.binding());
    assert_eq!(
        fs::metadata(&s.state).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(!s.sidecar.exists());
    assert!(!s.lock.exists());
    assert_eq!(fs::read(&s.key).unwrap(), s.original_key);
    assert_eq!(s.server.count(START), 1);
    assert_eq!(s.server.count(ACK), 1);
    assert_eq!(s.server.fixture.lock().unwrap().ack_states.len(), 1);
    s.secret_free(&output);
    s.server.clean();
}

#[test]
fn lost_ack_resumes_the_same_challenge_and_exact_delivery_without_starting_again() {
    let s = Setup::new();
    s.server.fixture.lock().unwrap().lose_ack = true;
    let first = s.run("10");
    success(&first);
    assert_eq!(events(&first).last().unwrap()["status"], "imported");
    assert_eq!(events(&first).last().unwrap()["acknowledged"], false);
    let sidecar = s.retained(&first);
    let delivery = read_json(&s.sidecar)["delivery"].clone();
    assert_eq!(delivery["deliveryId"], DELIVERY);
    assert_eq!(delivery["result"]["wallet"]["accountId"], "fixture-account");
    let mut delivered_binding = delivery["result"].clone();
    delivered_binding["wallet"]
        .as_object_mut()
        .unwrap()
        .remove("accountId");
    assert_eq!(delivered_binding, s.binding());
    let saved = fs::read(&s.state).unwrap();
    assert_eq!(s.server.count(START), 1);
    assert_eq!(s.server.count(ACK), 1);
    let polls = s.server.count(POLL);
    {
        let mut fixture = s.server.fixture.lock().unwrap();
        fixture.lose_ack = false;
        fixture.confirmed = false; // Recovery must use the retained exact delivery.
    }
    let second = s.run("10");
    success(&second);
    assert_eq!(s.server.count(START), 1);
    assert_eq!(s.server.count(POLL), polls);
    assert_eq!(s.server.count(ACK), 2);
    assert_eq!(fs::read(&s.state).unwrap(), saved);
    assert!(!s.sidecar.exists());
    assert!(!s.lock.exists());
    assert!(String::from_utf8_lossy(&sidecar).contains(CHALLENGE));
    assert_eq!(events(&second).last().unwrap()["status"], "imported");
    s.secret_free(&first);
    s.secret_free(&second);
    s.server.clean();
}

#[test]
fn timeout_preserves_the_resume_file_and_releases_the_lock() {
    let s = Setup::new();
    let sidecar = s.establish_pending();
    let output = s.run("1");
    assert!(!output.status.success());
    assert_eq!(events(&output)[0]["status"], "approval-required");
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("Login timed out"),
        "status: {}; stderr: {}",
        output.status,
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(s.retained(&output), sidecar);
    assert_eq!(s.server.count(START), 1);
    assert!(!s.state.exists());
    s.server.fixture.lock().unwrap().confirmed = true;
    let resumed = s.run("10");
    success(&resumed);
    assert_eq!(s.server.count(START), 1);
    assert!(String::from_utf8_lossy(&sidecar).contains(CHALLENGE));
    assert!(!s.sidecar.exists());
    s.secret_free(&output);
    s.secret_free(&resumed);
    s.server.clean();
}

#[test]
fn sigint_preserves_the_resume_file_and_releases_the_lock() {
    let s = Setup::new();
    s.server.fixture.lock().unwrap().confirmed = false;
    let child = Running::new(s.command("30"));
    child.approval();
    assert_eq!(
        unsafe { libc::kill(child.child.as_ref().unwrap().id() as i32, libc::SIGINT) },
        0
    );
    let output = child.wait();
    assert!(!output.status.success());
    s.retained(&output);
    assert!(!s.state.exists());
    s.server.fixture.lock().unwrap().confirmed = true;
    success(&s.run("10"));
    assert_eq!(s.server.count(START), 1);
    assert!(!s.sidecar.exists());
    s.secret_free(&output);
    s.server.clean();
}

#[test]
fn changed_delivered_key_name_policy_or_root_never_creates_binding_state() {
    for field in ["key", "name", "policy", "root", "extra-wallet-field"] {
        let s = Setup::new();
        {
            let mut f = s.server.fixture.lock().unwrap();
            match field {
                "key" => {
                    let mut key = STANDARD
                        .decode(f.binding["publicKey"].as_str().unwrap())
                        .unwrap();
                    key[0] ^= 1; // Another valid P-256 point, not the selected key.
                    f.binding["publicKey"] = json!(STANDARD.encode(key));
                }
                "name" => f.binding["name"] = json!("Another agent"),
                "policy" => f.binding["policyHash"] = json!("00".repeat(32)),
                "root" => f.binding["wallet"]["publicKey"] = json!(STANDARD.encode([0; 33])),
                "extra-wallet-field" => f.binding["wallet"]["unrecognized"] = json!(true),
                _ => unreachable!(),
            }
        }
        let output = s.run("10");
        assert!(!output.status.success(), "accepted changed {field}");
        assert!(!s.state.exists(), "saved changed {field}");
        s.retained(&output);
        assert_eq!(s.server.count(ACK), 0);
        s.secret_free(&output);
        s.server.clean();
    }
}

#[test]
fn redirects_are_not_followed_and_browser_urls_must_be_safe_and_same_origin() {
    for case in [
        "redirect",
        "cross-origin",
        "cross-origin-complete",
        "javascript",
        "credentials",
        "fragment",
    ] {
        let s = Setup::new();
        {
            let mut f = s.server.fixture.lock().unwrap();
            match case {
                "redirect" => f.redirect = true,
                "cross-origin" => {
                    f.verification_uri = Some("https://elsewhere.example/agents".into())
                }
                "cross-origin-complete" => {
                    f.verification_uri_complete = Some(format!(
                        "https://elsewhere.example/agents#device={USER_CODE}"
                    ))
                }
                "javascript" => f.verification_uri_complete = Some("javascript:alert(1)".into()),
                "credentials" => {
                    f.verification_uri_complete = Some(
                        s.server.url.replacen("http://", "http://user:password@", 1)
                            + "/agents#device=ABCD-EFGH",
                    )
                }
                "fragment" => {
                    f.verification_uri_complete =
                        Some(format!("{}/agents#device={USER_CODE}#secret", s.server.url))
                }
                _ => unreachable!(),
            }
        }
        let output = s.run("10");
        assert!(!output.status.success(), "accepted {case}");
        assert!(!s.state.exists());
        assert!(!s.lock.exists());
        assert_eq!(s.server.count(START), 1);
        assert_eq!(s.server.count(POLL), 0);
        assert_eq!(s.server.count(ACK), 0);
        assert!(
            events(&output).is_empty(),
            "printed an unsafe approval URL for {case}"
        );
        s.secret_free(&output);
        s.server.clean();
    }
}

#[test]
fn existing_binding_without_resume_file_returns_already_imported_without_network() {
    let s = Setup::new();
    private(&s.state, &json!({"version":1,"binding":s.binding()}));
    let saved = fs::read(&s.state).unwrap();
    let output = s.run("10");
    success(&output);
    assert_eq!(events(&output)[0]["status"], "already-imported");
    assert_eq!(fs::read(&s.state).unwrap(), saved);
    assert!(!s.sidecar.exists());
    assert!(!s.lock.exists());
    assert!(s.server.fixture.lock().unwrap().calls.is_empty());
    s.secret_free(&output);
    s.server.clean();
}

#[test]
fn existing_different_binding_and_unresolved_journal_are_never_replaced() {
    for journal in [false, true] {
        let s = Setup::new();
        let sidecar = s.establish_pending();
        let mut state = json!({"version":1,"binding":s.binding()});
        if journal {
            // Even an unreadable unresolved journal must block before networking.
            state["journal"] = json!({"kind":"execute", "signature":"unresolved"});
        } else {
            state["binding"]["name"] = json!("Existing binding");
        }
        private(&s.state, &state);
        let saved = fs::read(&s.state).unwrap();
        let before = s.server.fixture.lock().unwrap().calls.len();
        s.server.fixture.lock().unwrap().confirmed = true;
        let output = s.run("10");
        assert!(!output.status.success());
        assert_eq!(fs::read(&s.state).unwrap(), saved);
        assert_eq!(s.retained(&output), sidecar);
        assert_eq!(s.server.count(START), 1);
        assert_eq!(s.server.count(ACK), 0);
        if journal {
            assert_eq!(s.server.fixture.lock().unwrap().calls.len(), before);
        }
        s.secret_free(&output);
        s.server.clean();
    }
}

#[test]
fn timeout_bounds_are_checked_before_network() {
    for timeout in ["0", "901", "-1", "abc"] {
        let s = Setup::new();
        let output = s.run(timeout);
        assert!(!output.status.success(), "accepted timeout {timeout}");
        assert!(s.server.fixture.lock().unwrap().calls.is_empty());
        assert!(!s.sidecar.exists());
        assert!(!s.lock.exists());
    }
}

#[test]
fn poll_errors_keep_the_resume_file_and_do_not_echo_service_messages() {
    let s = Setup::new();
    s.server.fixture.lock().unwrap().poll_error = Some((
        410,
        json!({"error":{"code":"device_expired", "message":DEVICE_SECRET}}),
    ));
    let output = s.run("10");
    assert!(!output.status.success());
    s.retained(&output);
    assert!(!s.state.exists());
    assert_eq!(s.server.count(START), 1);
    assert_eq!(s.server.count(POLL), 1);
    assert_eq!(s.server.count(ACK), 0);
    s.secret_free(&output);
    s.server.clean();
}

#[test]
fn poll_rate_limit_obeys_retry_after_without_restarting_the_challenge() {
    let s = Setup::new();
    s.server.fixture.lock().unwrap().throttle_polls = 1;
    let started = Instant::now();
    let output = s.run("10");
    success(&output);
    assert!(started.elapsed() >= Duration::from_secs(1));
    assert_eq!(s.server.count(START), 1);
    assert_eq!(s.server.count(POLL), 2);
    assert_eq!(s.server.count(ACK), 1);
    assert!(!s.sidecar.exists());
    s.secret_free(&output);
    s.server.clean();
}

#[test]
fn rate_limited_start_never_creates_a_resume_file_or_retries_implicitly() {
    let s = Setup::new();
    s.server.fixture.lock().unwrap().start_error = Some((
        429,
        json!({"error":{"code":"rate_limited", "message":DEVICE_SECRET}}),
    ));
    let output = s.run("10");
    assert!(!output.status.success());
    assert_eq!(s.server.count(START), 1);
    assert!(!s.sidecar.exists());
    assert!(!s.state.exists());
    assert!(!s.lock.exists());
    s.secret_free(&output);
    s.server.clean();
}

#[test]
fn no_wait_keeps_the_offline_manual_login_path() {
    let s = Setup::new();
    let mut command = Command::new(env!("CARGO_BIN_EXE_vega"));
    command.args([
        "agent",
        "login",
        "--key",
        s.key.to_str().unwrap(),
        "--account-url",
        &s.server.url,
        "--no-open",
        "--no-wait",
    ]);
    let output = Running::new(command).wait();
    success(&output);
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["status"], "approval-required");
    assert!(value["accountUrl"]
        .as_str()
        .unwrap()
        .contains("/agents#request="));
    assert!(s.server.fixture.lock().unwrap().calls.is_empty());
    assert!(!s.sidecar.exists());
    assert!(!s.state.exists());
    assert_eq!(fs::read(&s.key).unwrap(), s.original_key);
    s.secret_free(&output);
}
