//! Exercise the real native stdio process, not just advertised schemas.
use serde_json::{json, Value};
use std::{
    io::Write,
    process::{Command, Stdio},
};

fn initialize() -> Value {
    json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}})
}
fn ready() -> Value {
    json!({"jsonrpc":"2.0","method":"notifications/initialized"})
}
fn request(id: u64, method: &str, params: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
}
fn call(id: u64, name: &str, args: Value) -> Value {
    request(id, "tools/call", json!({"name":name,"arguments":args}))
}
fn script(bytes: &[u8], write: bool) -> (Vec<Value>, String) {
    let dir = tempfile::tempdir().unwrap();
    let key = dir.path().join("absent-key");
    let payer = dir.path().join("absent-payer");
    let mut command = Command::new(env!("CARGO_BIN_EXE_vega"));
    command.args([
        "mcp",
        "serve",
        "--key",
        key.to_str().unwrap(),
        "--payer",
        payer.to_str().unwrap(),
        "--rpc",
        "http://127.0.0.1:1",
    ]);
    if write {
        command.arg("--allow-write");
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(bytes).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(!key.exists());
    assert!(!payer.exists());
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(stdout.is_empty() || stdout.ends_with('\n'));
    let replies = stdout
        .lines()
        .map(|line| serde_json::from_str(line).expect("compact JSON stdout only"))
        .collect();
    (replies, String::from_utf8(output.stderr).unwrap())
}
fn frames(values: &[Value]) -> Vec<u8> {
    values
        .iter()
        .map(|v| format!("{v}\n"))
        .collect::<String>()
        .into_bytes()
}
#[test]
fn handshake_gates_tools_and_notifications_never_reply_or_invoke_tools() {
    assert!(script(b"", false).0.is_empty()); // No unsolicited startup output.
    let values = [
        request(0, "tools/list", json!({})),
        initialize(),
        request(2, "tools/list", json!({})),
        json!({"jsonrpc":"2.0","method":"tools/call","params":{"name":"vega_transfer","arguments":{"recipient":"x","amount":"1"}}}),
        ready(),
        request(3, "tools/list", json!({})),
        request(4, "ping", json!({})),
        request(5, "unsupported", json!({})),
        initialize(),
    ];
    let (replies, stderr) = script(&frames(&values), true);
    assert_eq!(replies.len(), 7);
    assert_eq!(replies[0]["error"]["code"], -32002);
    assert_eq!(replies[1]["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(replies[2]["error"]["code"], -32002);
    assert_eq!(replies[3]["result"]["tools"].as_array().unwrap().len(), 19);
    assert_eq!(replies[4]["result"], json!({}));
    assert_eq!(replies[5]["error"]["code"], -32601);
    assert_eq!(replies[6]["error"]["code"], -32600);
    assert!(stderr.is_empty());
}
#[test]
fn defaults_hide_and_reject_all_write_tools_and_unknown_tools() {
    let mut values = vec![initialize(), ready(), request(2, "tools/list", json!({}))];
    for (index, name) in [
        "vega_agent_activate",
        "vega_transfer",
        "vega_transfer_token",
        "vega_execute",
        "vega_agent_init",
        "vega_agent_login",
        "vega_agent_import",
        "vega_close_token_accounts",
        "shell",
    ]
    .iter()
    .enumerate()
    {
        values.push(call(index as u64 + 3, name, json!({})));
    }
    let (replies, _) = script(&frames(&values), false);
    let listed = replies[1]["result"]["tools"].as_array().unwrap();
    assert_eq!(listed.len(), 11);
    assert_eq!(listed[0]["name"], "vega_status");
    assert_eq!(listed[1]["name"], "vega_reconcile");
    assert_eq!(listed[1]["annotations"]["readOnlyHint"], false);
    for (tool, name) in listed[2..]
        .iter()
        .zip(["vega_wallet", "vega_balance", "vega_tokens"])
    {
        assert_eq!(tool["name"], name);
        assert_eq!(tool["annotations"]["readOnlyHint"], true);
        assert_eq!(tool["annotations"]["destructiveHint"], false);
    }
    for reply in &replies[2..] {
        assert_eq!(reply["error"]["code"], -32602);
    }
}

#[test]
fn tool_namespaces_are_exact_and_wrong_names_are_rejected_even_with_writes_enabled() {
    let agent_commands = ["init", "login", "identity", "import", "activate"];
    let wallet_commands = [
        "status",
        "reconcile",
        "wallet",
        "balance",
        "tokens",
        "address_balance",
        "signers",
        "signer",
        "subaccounts",
        "subaccount",
        "transfer",
        "transfer_token",
        "execute",
        "close_token_accounts",
    ];
    for write in [false, true] {
        let mut values = vec![initialize(), ready(), request(2, "tools/list", json!({}))];
        let wrong_names = agent_commands
            .iter()
            .map(|command| format!("vega_{command}"))
            .chain(
                wallet_commands
                    .iter()
                    .map(|command| format!("vega_agent_{command}")),
            );
        for (index, name) in wrong_names.enumerate() {
            values.push(call(index as u64 + 3, &name, json!({})));
        }
        let (replies, stderr) = script(&frames(&values), write);
        assert_eq!(replies.len(), values.len() - 1);
        assert!(stderr.is_empty());
        for reply in &replies[2..] {
            assert_eq!(reply["error"]["code"], -32602, "{reply}");
        }
        if write {
            let listed = replies[1]["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["name"].as_str().unwrap().to_owned())
                .collect::<std::collections::BTreeSet<_>>();
            let expected = agent_commands
                .iter()
                .map(|command| format!("vega_agent_{command}"))
                .chain(
                    wallet_commands
                        .iter()
                        .map(|command| format!("vega_{command}")),
                )
                .collect::<std::collections::BTreeSet<_>>();
            assert_eq!(listed, expected);
        }
    }
}
#[test]
fn exact_arguments_reject_paths_rpc_options_and_nested_unknown_properties() {
    let mut values = vec![initialize(), ready()];
    let attacks = [
        ("vega_status", json!({"key":"/etc/passwd"})),
        ("vega_reconcile", json!({"rpc":"http://evil.example"})),
        (
            "vega_agent_activate",
            json!({"origin":"https://evil.example"}),
        ),
        ("vega_transfer", json!({"recipient":"--help","amount":"1"})),
        (
            "vega_transfer",
            json!({"recipient":"11111111111111111111111111111111","amount":"--key"}),
        ),
        (
            "vega_transfer",
            json!({"recipient":"$(touch /tmp/mcp-injection)","amount":"1"}),
        ),
        (
            "vega_transfer",
            json!({"recipient":"11111111111111111111111111111111","amount":"1","payer":"/etc/passwd"}),
        ),
        (
            "vega_transfer",
            json!({"recipient":"11111111111111111111111111111111","amount":1}),
        ),
        ("vega_execute", json!({"instructions":"/etc/passwd"})),
        (
            "vega_execute",
            json!({"instructions":[],"instructionsPath":"/etc/passwd"}),
        ),
        (
            "vega_execute",
            json!({"instructions":[{"programId":"11111111111111111111111111111111","keys":[],"dataBase64":"","filename":"/etc/passwd"}]}),
        ),
        (
            "vega_execute",
            json!({"instructions":[{"programId":"11111111111111111111111111111111","keys":[{"pubkey":"11111111111111111111111111111111","isSigner":false,"isWritable":false,"rpc":"evil"}],"dataBase64":""}]}),
        ),
        (
            "vega_execute",
            json!({"instructions":[{"programId":"11111111111111111111111111111111","keys":[],"dataBase64":"!"}]}),
        ),
        ("vega_status", json!([])),
        ("vega_address_balance", json!({"address":"--key"})),
        (
            "vega_address_balance",
            json!({"address":"11111111111111111111111111111111","rpc":"http://evil.example"}),
        ),
        (
            "vega_signers",
            json!({"walletAddress":"11111111111111111111111111111111"}),
        ),
        ("vega_signer", json!({"signerAddress":"/etc/passwd"})),
        ("vega_subaccount", json!({"subaccountAddress":"--help"})),
        (
            "vega_close_token_accounts",
            json!({"accounts":["--key"],"destination":"11111111111111111111111111111111","tokenProgram":"spl-token"}),
        ),
        ("vega_wallet", json!({"key":"/etc/passwd"})),
        (
            "vega_balance",
            json!({"address":"11111111111111111111111111111111"}),
        ),
        ("vega_tokens", json!({})),
        ("vega_tokens", json!({"tokenProgram":"--help"})),
        (
            "vega_tokens",
            json!({"tokenProgram":"spl-token","rpc":"http://evil.example"}),
        ),
    ];
    for (index, (name, args)) in attacks.into_iter().enumerate() {
        values.push(call(index as u64 + 2, name, args));
    }
    let (replies, _) = script(&frames(&values), true);
    assert_eq!(replies.len(), values.len() - 1);
    for reply in &replies[1..] {
        assert_eq!(reply["error"]["code"], -32602, "{reply}");
    }
}
#[test]
fn token_transfer_rejects_invalid_units_and_parameters_before_wallet_io() {
    let valid = json!({"source":bs58::encode([10;32]).into_string(),"destination":bs58::encode([11;32]).into_string(),"mint":bs58::encode([7;32]).into_string(),"amount":"1","decimals":9,"tokenProgram":"spl-token"});
    let mut values = vec![initialize(), ready()];
    for (field, bad) in [
        ("amount", json!("0")),
        ("amount", json!("01")),
        ("amount", json!("1.0")),
        ("amount", json!("-1")),
        ("amount", json!("18446744073709551616")),
        ("amount", json!(1)),
        ("decimals", json!(-1)),
        ("decimals", json!(256)),
        ("decimals", json!(1.5)),
        ("decimals", json!("9")),
        ("source", json!("--help")),
        ("destination", json!("/etc/passwd")),
        ("tokenProgram", json!("11111111111111111111111111111111")),
        ("payer", json!("/etc/passwd")),
        ("destination", valid["source"].clone()),
    ] {
        let mut args = valid.clone();
        args[field] = bad;
        values.push(call(values.len() as u64, "vega_transfer_token", args));
    }
    let mut missing = valid.clone();
    missing.as_object_mut().unwrap().remove("mint");
    values.push(call(30, "vega_transfer_token", missing));
    // A valid request reaches the native wallet path (which is absent here).
    values.push(call(31, "vega_transfer_token", valid));
    let (replies, _) = script(&frames(&values), true);
    for reply in &replies[1..replies.len() - 1] {
        assert_eq!(reply["error"]["code"], -32602, "{reply}");
    }
    assert_eq!(replies.last().unwrap()["result"]["isError"], true);
    assert!(
        replies.last().unwrap()["result"]["structuredContent"]["error"]
            .as_str()
            .unwrap()
            .contains("configured wallet file")
    );
}

#[test]
fn malformed_frames_return_protocol_errors_and_bounded_input_closes_cleanly() {
    let mut bytes = b"not json\n[]\n{\"jsonrpc\":\"1.0\",\"id\":1,\"method\":\"ping\"}\n".to_vec();
    bytes.extend(frames(&[
        initialize(),
        ready(),
        request(2, "ping", json!({})),
    ]));
    let (replies, _) = script(&bytes, false);
    assert_eq!(replies.len(), 5);
    assert_eq!(replies[0]["error"]["code"], -32700);
    assert_eq!(replies[1]["error"]["code"], -32600);
    assert_eq!(replies[2]["error"]["code"], -32600);
    assert_eq!(replies[4]["result"], json!({}));
    let (replies, _) = script(b"{}", false);
    assert_eq!(replies[0]["error"]["code"], -32700);
    let (replies, _) = script(&vec![b' '; 131073], false);
    assert_eq!(replies.len(), 1);
    assert_eq!(replies[0]["error"]["code"], -32700);
}
#[test]
fn documented_tool_inputs_and_annotations_match_the_native_server() {
    let docs: Value =
        serde_json::from_str(include_str!("../../../apps/docs/mcp-tools.json")).unwrap();
    let (replies, _) = script(
        &frames(&[initialize(), ready(), request(2, "tools/list", json!({}))]),
        true,
    );
    let listed = replies[1]["result"]["tools"].as_array().unwrap();
    let documented = docs["tools"].as_array().unwrap();
    assert_eq!(listed.len(), documented.len());
    for tool in listed {
        let doc = documented
            .iter()
            .find(|doc| doc["name"] == tool["name"])
            .expect("tool documentation");
        let mut documented_input = doc["inputSchema"].clone();
        // Documentation request examples do not change the validation contract.
        documented_input.as_object_mut().unwrap().remove("examples");
        assert_eq!(tool["inputSchema"], documented_input, "{}", tool["name"]);
        assert_eq!(tool["annotations"], doc["annotations"], "{}", tool["name"]);
    }
}

#[test]
fn native_execution_errors_are_tool_results_and_do_not_disclose_startup_paths() {
    let (replies, stderr) = script(
        &frames(&[initialize(), ready(), call(2, "vega_status", json!({}))]),
        false,
    );
    let result = &replies[1]["result"];
    assert_eq!(result["isError"], true);
    assert!(result["structuredContent"]["error"]
        .as_str()
        .unwrap()
        .contains("configured wallet file"));
    assert_eq!(
        serde_json::from_str::<Value>(result["content"][0]["text"].as_str().unwrap()).unwrap(),
        result["structuredContent"]
    );
    assert!(!result.to_string().contains("absent-key"));
    assert!(stderr.is_empty());
}
