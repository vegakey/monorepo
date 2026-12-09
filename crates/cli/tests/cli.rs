use serde_json::Value;
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    process::{Command, Output},
};
fn run(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_vega"))
        .args(args)
        .output()
        .unwrap()
}
const AGENT_COMMANDS: &[&str] = &["init", "login", "identity", "import", "activate"];
const WALLET_COMMANDS: &[&str] = &[
    "status",
    "reconcile",
    "wallet",
    "balance",
    "tokens",
    "address-balance",
    "signers",
    "signer",
    "subaccounts",
    "subaccount",
    "transfer",
    "transfer-token",
    "execute",
    "close-token-accounts",
];
#[test]
fn native_login_preserves_private_key_and_public_request() {
    let dir = tempfile::tempdir().unwrap();
    let key = dir.path().join("agent.json");
    let path = key.to_str().unwrap();
    let first = run(&[
        "agent",
        "login",
        "--agent",
        "tact",
        "--key",
        path,
        "--no-open",
        "--no-wait",
    ]);
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let saved = fs::read(&key).unwrap();
    let private: Value = serde_json::from_slice(&saved).unwrap();
    let response: Value = serde_json::from_slice(&first.stdout).unwrap();
    assert_eq!(response["request"]["name"], "Tact");
    assert_eq!(response["request"]["publicKey"], private["publicKey"]);
    assert!(!String::from_utf8_lossy(&first.stdout).contains("PRIVATE KEY"));
    assert_eq!(
        fs::metadata(&key).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let url = url::Url::parse(response["accountUrl"].as_str().unwrap()).unwrap();
    assert_eq!(url.path(), "/agents");
    let encoded = url.fragment().unwrap().strip_prefix("request=").unwrap();
    let decoded = url::form_urlencoded::parse(format!("request={encoded}").as_bytes())
        .next()
        .unwrap()
        .1
        .into_owned();
    assert_eq!(
        serde_json::from_str::<Value>(&decoded).unwrap(),
        response["request"]
    );
    assert!(
        run(&["agent", "login", "--key", path, "--no-open", "--no-wait"])
            .status
            .success()
    );
    assert_eq!(fs::read(&key).unwrap(), saved);
    assert!(!run(&[
        "agent",
        "login",
        "--key",
        path,
        "--no-open",
        "--no-wait",
        "--name",
        "Other"
    ])
    .status
    .success());
    assert_eq!(fs::read(&key).unwrap(), saved);
    fs::set_permissions(&key, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(
        !run(&["agent", "login", "--key", path, "--no-open", "--no-wait"])
            .status
            .success()
    );
    fs::set_permissions(&key, fs::Permissions::from_mode(0o600)).unwrap();
    let link = dir.path().join("link");
    symlink(&key, &link).unwrap();
    assert!(!run(&[
        "agent",
        "login",
        "--key",
        link.to_str().unwrap(),
        "--no-open",
        "--no-wait"
    ])
    .status
    .success());
}
#[test]
fn unsafe_destinations_and_options_fail_before_key_creation() {
    let dir = tempfile::tempdir().unwrap();
    let key = dir.path().join("absent.json");
    for url in [
        "javascript:alert(1)",
        "http://example.com",
        "https://user:pass@example.com",
        "https://example.com/path",
        "https://example.com?x=1",
        "https://example.com/#old",
    ] {
        let result = run(&[
            "agent",
            "login",
            "--key",
            key.to_str().unwrap(),
            "--no-open",
            "--no-wait",
            "--account-url",
            url,
        ]);
        assert!(!result.status.success(), "{url}");
        assert!(!key.exists());
    }
    for options in [
        vec!["--agent", "../escape"],
        vec!["--agent", "claude", "--agent", "codex"],
        vec!["--name"],
        vec!["--unknown", "x"],
        vec!["--no-open", "--no-wait", "x"],
    ] {
        let mut args = vec!["agent", "login", "--key", key.to_str().unwrap()];
        args.extend(options);
        assert!(!run(&args).status.success());
        assert!(!key.exists());
    }
}
#[test]
fn command_suite_is_native_and_never_invents_trading_commands() {
    let result = run(&["--help"]);
    assert!(result.status.success());
    let help = String::from_utf8(result.stdout).unwrap();
    for command in AGENT_COMMANDS {
        assert!(help.contains(&format!("vega agent {command} ")));
        assert!(run(&["agent", command, "--help"]).status.success());
    }
    for command in WALLET_COMMANDS {
        assert!(help.contains(&format!("vega {command} ")));
        assert!(!help.contains(&format!("vega agent {command} ")));
        assert!(run(&[command, "--help"]).status.success());
    }
    assert!(!run(&["agent", "trade"]).status.success());
    assert!(!run(&["trade"]).status.success());
}

#[test]
fn command_namespaces_reject_legacy_and_misplaced_commands_before_wallet_io() {
    let dir = tempfile::tempdir().unwrap();
    let key = dir.path().join("absent.json");
    for command in AGENT_COMMANDS {
        for args in [
            vec![*command, "--key", key.to_str().unwrap()],
            vec![*command, "--help"],
        ] {
            let result = run(&args);
            assert!(!result.status.success(), "{args:?}");
            assert!(String::from_utf8_lossy(&result.stderr).contains("namespace"));
        }
    }
    for command in WALLET_COMMANDS {
        for args in [
            vec!["agent", *command, "--key", key.to_str().unwrap()],
            vec!["agent", *command, "--help"],
        ] {
            let result = run(&args);
            assert!(!result.status.success(), "{args:?}");
            assert!(String::from_utf8_lossy(&result.stderr).contains("namespace"));
        }
    }
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn expanded_agent_picker_ids_work_for_login_and_mcp() {
    let dir = tempfile::tempdir().unwrap();
    let help = String::from_utf8(run(&["--help"]).stdout).unwrap();
    for (agent, name) in [
        ("gemini-cli", "Gemini CLI"),
        ("aider", "Aider"),
        ("continue", "Continue"),
        ("kilo-code", "Kilo Code"),
        ("goose", "Goose"),
        ("qwen-code", "Qwen Code"),
    ] {
        assert!(help.contains(agent));
        let key = dir.path().join(format!("{agent}.json"));
        let login = run(&[
            "agent",
            "login",
            "--agent",
            agent,
            "--key",
            key.to_str().unwrap(),
            "--no-open",
            "--no-wait",
        ]);
        assert!(login.status.success(), "{agent}: {:?}", login);
        let response: Value = serde_json::from_slice(&login.stdout).unwrap();
        assert_eq!(response["request"]["name"], name);

        let mcp = run(&[
            "mcp",
            "serve",
            "--agent",
            agent,
            "--rpc",
            "http://127.0.0.1:1",
            "--payer",
            dir.path().join("absent-payer").to_str().unwrap(),
        ]);
        assert!(mcp.status.success(), "{agent}: {:?}", mcp);
        assert!(mcp.stdout.is_empty());
    }
}
