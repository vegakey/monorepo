//! Resumable public grant delivery. A device code never authorizes a wallet action.
use crate::{binding, exact, open_browser, storage, string};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{blocking::Client, StatusCode};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

static CANCELED: AtomicBool = AtomicBool::new(false);
extern "C" fn cancel(_: libc::c_int) {
    CANCELED.store(true, Ordering::SeqCst);
}
struct Signals {
    interrupt: libc::sighandler_t,
    terminate: libc::sighandler_t,
}
impl Signals {
    fn install() -> Result<Self> {
        CANCELED.store(false, Ordering::SeqCst);
        // The handler only writes a lock-free atomic. Cleanup stays in normal
        // Rust control flow so cancellation releases the wallet lock.
        unsafe {
            let interrupt = libc::signal(libc::SIGINT, cancel as *const () as libc::sighandler_t);
            ensure!(
                interrupt != libc::SIG_ERR,
                "Cannot install login cancellation."
            );
            let terminate = libc::signal(libc::SIGTERM, cancel as *const () as libc::sighandler_t);
            if terminate == libc::SIG_ERR {
                libc::signal(libc::SIGINT, interrupt);
                bail!("Cannot install login cancellation.");
            }
            Ok(Self {
                interrupt,
                terminate,
            })
        }
    }
}
impl Drop for Signals {
    fn drop(&mut self) {
        unsafe {
            libc::signal(libc::SIGINT, self.interrupt);
            libc::signal(libc::SIGTERM, self.terminate);
        }
    }
}
fn check(deadline: Instant) -> Result<Duration> {
    ensure!(
        !CANCELED.load(Ordering::SeqCst),
        "Login canceled. Run the same login command to resume this request."
    );
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .context("Login timed out. Run the same login command to resume this request.")
}
fn wait(deadline: Instant, seconds: u64) -> Result<()> {
    let until = Instant::now() + Duration::from_secs(seconds);
    while Instant::now() < until {
        let remaining = check(deadline)?;
        std::thread::sleep(
            remaining
                .min(until.saturating_duration_since(Instant::now()))
                .min(Duration::from_millis(100)),
        );
    }
    check(deadline)?;
    Ok(())
}
fn sidecar(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".login.json");
    PathBuf::from(name)
}
fn token(value: &Value, field: &str) -> Result<()> {
    let text = string(value, field)?;
    let valid = match field {
        "challengeId" | "deliveryId" => {
            text.len() == 36
                && text.bytes().enumerate().all(|(index, byte)| {
                    if [8, 13, 18, 23].contains(&index) {
                        byte == b'-'
                    } else if index == 14 {
                        byte == b'4'
                    } else if index == 19 {
                        b"89ab".contains(&byte)
                    } else {
                        byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
                    }
                })
        }
        "deviceCode" => URL_SAFE_NO_PAD
            .decode(text)
            .is_ok_and(|bytes| bytes.len() == 32 && URL_SAFE_NO_PAD.encode(bytes) == text),
        "userCode" => {
            text.len() == 9
                && text.bytes().enumerate().all(|(index, byte)| {
                    if index == 4 {
                        byte == b'-'
                    } else {
                        b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&byte)
                    }
                })
        }
        _ => false,
    };
    ensure!(valid, "Invalid device response token.");
    Ok(())
}
fn interval(value: &Value) -> Result<u64> {
    value["interval"]
        .as_u64()
        .filter(|n| (5..=60).contains(n))
        .context("Invalid device polling interval.")
}
fn expiry(value: &Value) -> Result<()> {
    ensure!(
        value["expiresAt"]
            .as_u64()
            .is_some_and(|n| n > 0 && n <= 9_007_199_254_740_991),
        "Invalid device expiry."
    );
    Ok(())
}
fn challenge(value: &Value, account: &url::Url) -> Result<()> {
    exact(
        value,
        &[
            "challengeId",
            "deviceCode",
            "userCode",
            "verificationUri",
            "verificationUriComplete",
            "expiresAt",
            "interval",
        ],
    )?;
    for name in ["challengeId", "deviceCode", "userCode"] {
        token(value, name)?;
    }
    interval(value)?;
    expiry(value)?;
    for field in ["verificationUri", "verificationUriComplete"] {
        let page =
            url::Url::parse(string(value, field)?).context("Invalid device verification URL.")?;
        ensure!(
            page.origin() == account.origin()
                && page.username().is_empty()
                && page.password().is_none()
                && page.path() == "/agents",
            "Device verification URL must stay on the configured account origin."
        );
        ensure!(
            !page.as_str().contains(string(value, "deviceCode")?),
            "Device secret cannot enter a browser URL."
        );
        let mut expected = account.clone();
        expected.set_path("/agents");
        if field == "verificationUriComplete" {
            expected.set_fragment(Some(&format!("device={}", string(value, "userCode")?)));
        }
        ensure!(
            page == expected,
            "Invalid device verification URL path or code."
        );
    }
    Ok(())
}
enum Reply {
    Json(Value),
    Slow(u64),
}
struct Api {
    client: Client,
    account: url::Url,
}

#[cfg(test)]
mod transport_tests {
    use super::*;

    // An invalid start body exercises HTTPS without creating a device request.
    #[test]
    #[ignore = "requires a running HTTPS account service trusted by the operating system"]
    fn local_https_account_uses_system_certificate_trust() {
        let configured = std::env::var("VEGA_CLI_TEST_ACCOUNT_URL")
            .expect("Set VEGA_CLI_TEST_ACCOUNT_URL to the local HTTPS account origin");
        let account = crate::origin(&configured).unwrap();
        assert_eq!(account.scheme(), "https");
        let api = Api::new(account).unwrap();
        let reply = api
            .post(
                "start",
                &json!({}),
                Instant::now() + Duration::from_secs(5),
                StatusCode::BAD_REQUEST,
            )
            .expect("The CLI must reach the account service over verified HTTPS");
        match reply {
            Reply::Json(value) => assert_eq!(value["error"]["code"], "invalid_device_request"),
            Reply::Slow(_) => panic!("Unexpected rate limit for invalid request"),
        }
    }
}
impl Api {
    fn new(account: url::Url) -> Result<Self> {
        Ok(Self {
            client: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            account,
        })
    }
    fn post(
        &self,
        route: &str,
        body: &Value,
        deadline: Instant,
        expected: StatusCode,
    ) -> Result<Reply> {
        let remaining = check(deadline)?;
        let url = self
            .account
            .join(&format!("/api/v1/account/wallet/device/{route}"))?;
        // Secrets are POST bodies only. Never include upstream bodies or errors
        // in diagnostics, since they may echo the device credential.
        let response = self.client.post(url).timeout(remaining.min(Duration::from_secs(5)))
            .header("accept", "application/json").json(body).send()
            .map_err(|_| anyhow::anyhow!("Device request failed. Run the same login command to resume any saved request."))?;
        check(deadline)?;
        let status = response.status();
        ensure!(
            !status.is_redirection(),
            "Device endpoint redirects are not allowed."
        );
        if status == StatusCode::TOO_MANY_REQUESTS {
            let seconds = response
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
                .filter(|n| (1..=900).contains(n))
                .context("Invalid device Retry-After.")?;
            return Ok(Reply::Slow(seconds));
        }
        let mut bytes = Vec::new();
        response
            .take(storage::MAX_JSON_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| {
                anyhow::anyhow!("Device response could not be read. Resume the saved request.")
            })?;
        ensure!(
            bytes.len() as u64 <= storage::MAX_JSON_BYTES,
            "Device response exceeds 131072 bytes."
        );
        let value: Value =
            serde_json::from_slice(&bytes).context("Invalid device JSON response.")?;
        if status != expected {
            let code = value["error"]["code"].as_str().unwrap_or("");
            let message = match code {
                "invalid_device_request" => "Device request was rejected (invalid_device_request).",
                "invalid_device_code" => "Saved device credentials were rejected (invalid_device_code).",
                "device_expired" => "Device request expired (device_expired). The saved request remains for recovery.",
                "device_canceled" => "Device request was canceled (device_canceled). The saved request remains for recovery.",
                "device_consumed" => "Device delivery was consumed (device_consumed). The saved request remains for recovery.",
                "device_denied" => "Device request was denied (device_denied). The saved request remains for recovery.",
                "device_delivery_mismatch" => "Device delivery does not match (device_delivery_mismatch).",
                "device_request_conflict" => "Device request conflicts with retained approval (device_request_conflict).",
                "device_approval_committed" => "Device approval is already committed (device_approval_committed).",
                "wallet_fresh_approval_required" => "The wallet requires fresh root approval (wallet_fresh_approval_required).",
                "wallet_unavailable" => "The account wallet is unavailable (wallet_unavailable). Resume the saved request later.",
                _ => "Device endpoint returned an unexpected HTTP response.",
            };
            bail!("{message}");
        }
        Ok(Reply::Json(value))
    }
}
fn event(out: &mut dyn Write, value: &Value) -> Result<()> {
    writeln!(out, "{}", serde_json::to_string(value)?)?;
    out.flush()?;
    Ok(())
}

fn delivered_binding(result: &Value) -> Result<Value> {
    // The device envelope adds approving account metadata. The retained native
    // binding stays byte-for-byte compatible with manual imports and journals.
    let account_id = string(&result["wallet"], "accountId")?;
    ensure!(
        account_id.len() <= 256 && !account_id.chars().any(char::is_control),
        "Invalid approving account ID."
    );
    let mut grant = result.clone();
    grant["wallet"]
        .as_object_mut()
        .context("Invalid delivered wallet.")?
        .remove("accountId");
    binding(&grant)?;
    Ok(grant)
}

pub fn existing(lock: &storage::Lock, saved: &Value) -> Result<Option<Value>> {
    let state = crate::read_state(&lock.state)?;
    if let Some(state) = &state {
        ensure!(
            state["binding"]["publicKey"] == saved["publicKey"]
                && state["binding"]["name"] == saved["name"],
            "Existing grant does not match this agent key and name."
        );
        ensure!(
            state.get("journal").is_none(),
            "An unresolved signed journal blocks login. Run vega reconcile first."
        );
    }
    Ok(state)
}
pub fn manual(lock: &storage::Lock, saved: &Value) -> Result<bool> {
    let state = existing(lock, saved)?;
    let pending = match std::fs::symlink_metadata(sidecar(&lock.key)) {
        Ok(_) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(error.into()),
    };
    ensure!(
        !pending,
        "A saved device request exists. Run login without --no-wait to resume it."
    );
    Ok(state.is_some())
}

pub fn login(
    path: &Path,
    saved: &Value,
    account: url::Url,
    timeout: u64,
    no_open: bool,
    out: &mut dyn Write,
) -> Result<()> {
    let _signals = Signals::install()?;
    let deadline = Instant::now() + Duration::from_secs(timeout);
    let lock = storage::Lock::acquire(path)?;
    ensure!(
        storage::read_json(&lock.key, true)? == *saved,
        "Agent key changed before login."
    );
    let state = existing(&lock, saved)?;
    let pending_path = sidecar(&lock.key);
    let request = json!({"version":1,"name":saved["name"],"publicKey":saved["publicKey"]});
    let api = Api::new(account.clone())?;
    let retained = match storage::read_json(&pending_path, true) {
        Ok(retained) => {
            let mut fields = vec!["version", "accountOrigin", "request", "challenge"];
            if retained.get("delivery").is_some() {
                fields.push("delivery");
            }
            exact(&retained, &fields)?;
            ensure!(retained["version"] == 1 && retained["accountOrigin"] == account.origin().ascii_serialization() && retained["request"] == request, "Saved device request does not match this account origin and agent key. Keep it for recovery.");
            challenge(&retained["challenge"], &account)?;
            retained
        }
        Err(error)
            if error
                .downcast_ref::<std::io::Error>()
                .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
        {
            if let Some(state) = state {
                return event(
                    out,
                    &json!({"status":"already-imported","signerAddress":state["binding"]["signerAddress"],"next":"Use status to inspect this grant. Activation remains an explicit command."}),
                );
            }
            let Reply::Json(value) = api.post(
                "start",
                &json!({"request":request}),
                deadline,
                StatusCode::CREATED,
            )?
            else {
                bail!("Device start was throttled. Try login again later.")
            };
            challenge(&value, &account)?;
            let retained = json!({"version":1,"accountOrigin":account.origin().ascii_serialization(),"request":request,"challenge":value});
            storage::write_json(&pending_path, &retained, true)?;
            retained
        }
        Err(error) => return Err(error),
    };
    let challenge = &retained["challenge"];
    let credentials =
        json!({"challengeId":challenge["challengeId"],"deviceCode":challenge["deviceCode"]});
    let finish = |result: &Value, out: &mut dyn Write| -> Result<()> {
        exact(result, &["status", "deliveryId", "result"])?;
        token(result, "deliveryId")?;
        ensure!(
            result["status"] == "confirmed",
            "Invalid retained device delivery."
        );
        let grant = delivered_binding(&result["result"])?;
        ensure!(
            grant["publicKey"] == saved["publicKey"] && grant["name"] == saved["name"],
            "Delivered grant does not match the exact requested agent key and name."
        );
        check(deadline)?;
        ensure!(
            storage::read_json(&lock.key, true)? == *saved,
            "Agent key changed during login."
        );
        let current = existing(&lock, saved)?;
        if let Some(current) = current {
            ensure!(current["binding"] == grant, "This key already has a different imported binding. Use a separate agent key for another grant.");
        } else {
            storage::write_json(&lock.state, &json!({"version":1,"binding":grant}), false)?;
        }
        let mut delivered = retained.clone();
        delivered["delivery"] = result.clone();
        storage::write_json(&pending_path, &delivered, false)?;
        let mut ack = credentials.clone();
        ack["deliveryId"] = result["deliveryId"].clone();
        // The durable imported binding is authoritative even if ack is
        // lost. Retain the exact challenge so a later login can ack it.
        let acknowledged = match api.post("ack", &ack, deadline, StatusCode::OK) {
            Ok(Reply::Json(value)) => {
                exact(&value, &["status"]).is_ok() && value["status"] == "acknowledged"
            }
            _ => false,
        };
        if acknowledged {
            storage::remove_json(&pending_path)?;
        }
        event(
            out,
            &json!({"status":"imported","signerAddress":grant["signerAddress"],"acknowledged":acknowledged,"next":if acknowledged { "Use status to inspect the grant. Run activate explicitly to prove key possession; login does not activate or spend." } else { "Grant saved. Run the same login command to finish delivery acknowledgement. Activation remains explicit." }}),
        )
    };
    if let Some(delivery) = retained.get("delivery") {
        return finish(delivery, out);
    }
    event(
        out,
        &json!({"status":"approval-required","keyPath":lock.key,"request":request,"userCode":challenge["userCode"],"verificationUri":challenge["verificationUri"],"verificationUriComplete":challenge["verificationUriComplete"],"expiresAt":challenge["expiresAt"],"next":"Review permissions in your account and approve with your main passkey. Keep this command running. Activation remains an explicit command."}),
    )?;
    if !no_open {
        open_browser(challenge["verificationUriComplete"].as_str().unwrap());
    }
    let mut seconds = interval(challenge)?;
    loop {
        let result = match api.post("poll", &credentials, deadline, StatusCode::OK)? {
            Reply::Slow(retry_after) => {
                seconds = seconds.max(retry_after);
                wait(deadline, seconds)?;
                continue;
            }
            Reply::Json(result) => result,
        };
        match result["status"].as_str() {
            Some("pending") => {
                exact(&result, &["status", "interval", "expiresAt"])?;
                expiry(&result)?;
                seconds = seconds.max(interval(&result)?);
                wait(deadline, seconds)?;
            }
            Some("confirmed") => {
                return finish(&result, out);
            }
            _ => bail!("Invalid device delivery status."),
        }
    }
}
