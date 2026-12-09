//! Private, durable wallet files compatible with the SDK's agent-wallet JSON.
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use p256::{
    ecdsa::SigningKey,
    elliptic_curve::sec1::ToEncodedPoint,
    pkcs8::{DecodePrivateKey, EncodePrivateKey, LineEnding},
    SecretKey,
};
use rand_core::{OsRng, RngCore};
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

pub const MAX_JSON_BYTES: u64 = 131_072;

/// Open the final component without following links and bound the actual read,
/// including when another process grows the file after the metadata check.
pub fn read_json(path: &Path, private: bool) -> Result<Value> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .with_context(|| format!("Cannot open {}", path.display()))?;
    let info = file.metadata()?;
    ensure!(
        info.is_file() && info.len() <= MAX_JSON_BYTES,
        "Expected a bounded regular JSON file"
    );
    ensure!(
        !private || info.permissions().mode() & 0o777 == 0o600,
        "Expected a private file with mode 600"
    );
    let mut bytes = Vec::new();
    file.take(MAX_JSON_BYTES + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= MAX_JSON_BYTES,
        "JSON file exceeds 131072 bytes"
    );
    serde_json::from_slice(&bytes).context("Invalid JSON file")
}

/// Bound stdin just like a JSON file before parsing it. No caller path is used.
pub fn read_json_stream(input: &mut dyn Read) -> Result<Value> {
    let mut bytes = Vec::new();
    input.take(MAX_JSON_BYTES + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= MAX_JSON_BYTES,
        "JSON input exceeds 131072 bytes"
    );
    serde_json::from_slice(&bytes).context("Invalid JSON input")
}

fn parent(path: &Path) -> &Path {
    path.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

fn sync_directory(path: &Path) -> Result<()> {
    File::open(parent(path))?
        .sync_all()
        .context("Cannot sync wallet directory")
}

/// Remove a completed device-delivery record durably after server acknowledgement.
pub fn remove_json(path: &Path) -> Result<()> {
    read_json(path, true)?;
    fs::remove_file(path)?;
    sync_directory(path)
}

fn new_private_file(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

/// Exclusive creation never overwrites a file. Replacement uses a private
/// sibling followed by rename, so readers see either complete JSON version.
pub fn write_json(path: &Path, value: &Value, exclusive: bool) -> Result<()> {
    let mut bytes = serde_json::to_vec_pretty(value)?;
    bytes.push(b'\n');
    ensure!(
        bytes.len() as u64 <= MAX_JSON_BYTES,
        "JSON file exceeds 131072 bytes"
    );
    let (target, mut file) = if exclusive {
        (path.to_path_buf(), new_private_file(path)?)
    } else {
        let mut attempts = 0;
        loop {
            let mut nonce = [0u8; 16];
            OsRng.fill_bytes(&mut nonce);
            let suffix: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
            let mut name = path
                .file_name()
                .context("Expected a file path")?
                .to_os_string();
            name.push(format!(".{}.{}.tmp", std::process::id(), suffix));
            let target = parent(path).join(name);
            match new_private_file(&target) {
                Ok(file) => break (target, file),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && attempts < 8 => {
                    attempts += 1
                }
                Err(e) => return Err(e.into()),
            }
        }
    };
    let result = (|| -> Result<()> {
        // Set exactly 600 even under an unusually restrictive process umask.
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        if !exclusive {
            fs::rename(&target, path)?;
        }
        sync_directory(path)
    })();
    if result.is_err() {
        // Once renamed, target no longer exists. Never remove the destination
        // after a failed directory sync: it may already hold durable state.
        if !exclusive {
            let _ = fs::remove_file(&target);
        }
    }
    result
}

fn valid_name(name: &str) -> Result<()> {
    ensure!(
        !name.trim().is_empty()
            && name.encode_utf16().count() <= 80
            && !name.chars().any(|c| c < '\u{20}' || c == '\u{7f}'),
        "Invalid v1 agent name"
    );
    Ok(())
}

/// Accept the v1 SDK format: a PKCS8 PEM private key and canonical base64
/// compressed SEC1 public key. Neither extra fields nor mismatched keys pass.
pub fn key(value: &Value) -> Result<SigningKey> {
    let object = value.as_object().context("Expected an agent key object")?;
    ensure!(
        object.len() == 4
            && ["version", "name", "publicKey", "privateKey"]
                .iter()
                .all(|field| object.contains_key(*field)),
        "Unexpected or missing key fields"
    );
    ensure!(value["version"] == json!(1), "Expected a v1 agent key");
    valid_name(value["name"].as_str().context("Invalid agent name")?)?;
    let public = value["publicKey"].as_str().context("Invalid public key")?;
    ensure!(public.len() == 44, "Expected a compressed P-256 public key");
    let bytes = STANDARD
        .decode(public)
        .context("Invalid public key base64")?;
    ensure!(
        bytes.len() == 33 && matches!(bytes[0], 2 | 3) && STANDARD.encode(&bytes) == public,
        "Invalid canonical compressed public key"
    );
    let pem = value["privateKey"]
        .as_str()
        .context("Invalid private key")?;
    ensure!(
        !pem.is_empty() && pem.len() <= 8192,
        "Invalid private key text"
    );
    let secret =
        SecretKey::from_pkcs8_pem(pem).context("Expected a PKCS8 PEM P-256 private key")?;
    ensure!(
        secret.public_key().to_encoded_point(true).as_bytes() == bytes.as_slice(),
        "Private key does not match the selected agent public key"
    );
    Ok(SigningKey::from(secret))
}

pub fn create_key(name: &str) -> Result<Value> {
    valid_name(name)?;
    let secret = SecretKey::random(&mut OsRng);
    let value = json!({
        "version": 1,
        "name": name,
        "publicKey": STANDARD.encode(secret.public_key().to_encoded_point(true).as_bytes()),
        "privateKey": secret.to_pkcs8_pem(LineEnding::LF)?.as_str(),
    });
    key(&value)?;
    Ok(value)
}

/// A stale lock fails closed. Only an operator may remove a crashed owner's
/// lock; acquiring a lock never attempts PID-based stale-lock recovery.
pub struct Lock {
    pub key: PathBuf,
    pub state: PathBuf,
    path: PathBuf,
    identity: (u64, u64),
    _file: File,
}

impl Lock {
    pub fn acquire(path: &Path) -> Result<Self> {
        // Resolve directory aliases but never resolve a final key symlink.
        let key =
            fs::canonicalize(parent(path))?.join(path.file_name().context("Expected a key path")?);
        read_json(&key, true)?;
        let mut lock_name = key.as_os_str().to_os_string();
        lock_name.push(".lock");
        let lock_path = PathBuf::from(lock_name);
        let file = new_private_file(&lock_path).with_context(|| {
            format!(
                "Agent wallet is locked. Check the owner before removing {}",
                lock_path.display()
            )
        })?;
        let info = file.metadata()?;
        let mut state_name = key.as_os_str().to_os_string();
        state_name.push(".state.json");
        let mut lock = Self {
            key,
            state: PathBuf::from(state_name),
            path: lock_path,
            identity: (info.dev(), info.ino()),
            _file: file,
        };
        lock._file
            .set_permissions(fs::Permissions::from_mode(0o600))?;
        serde_json::to_writer(&mut lock._file, &json!({ "pid": std::process::id() }))?;
        lock._file.sync_all()?;
        sync_directory(&lock.path)?;
        Ok(lock)
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        // Do not unlink a replacement lock if an operator removed ours.
        if let Ok(info) = fs::symlink_metadata(&self.path) {
            if info.is_file() && (info.dev(), info.ino()) == self.identity {
                let _ = fs::remove_file(&self.path);
                let _ = sync_directory(&self.path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let mut bytes = [0u8; 16];
            OsRng.fill_bytes(&mut bytes);
            let suffix: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            let path = std::env::temp_dir().join(format!("vega-storage-{suffix}"));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn file(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn private_bounded_nofollow_reads() {
        let dir = Temp::new();
        let path = dir.file("key.json");
        write_json(&path, &json!({"ok": true}), true).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(read_json(&path, true).unwrap(), json!({"ok": true}));
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read_json(&path, true).is_err());
        assert!(read_json(&path, false).is_ok());
        let link = dir.file("link");
        symlink(&path, &link).unwrap();
        assert!(read_json(&link, false).is_err());
        assert!(read_json(&dir.0, false).is_err());
        fs::write(&path, vec![b' '; MAX_JSON_BYTES as usize + 1]).unwrap();
        assert!(read_json(&path, false).is_err());
    }

    #[test]
    fn writes_are_exclusive_and_replace_with_private_files() {
        let dir = Temp::new();
        let path = dir.file("state.json");
        write_json(&path, &json!(1), true).unwrap();
        assert!(write_json(&path, &json!(2), true).is_err());
        assert_eq!(read_json(&path, true).unwrap(), json!(1));
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        write_json(&path, &json!(3), false).unwrap();
        assert_eq!(read_json(&path, true).unwrap(), json!(3));
        let link = dir.file("link");
        symlink(&path, &link).unwrap();
        assert!(write_json(&link, &json!(4), true).is_err());
        write_json(&link, &json!(5), false).unwrap();
        assert_eq!(read_json(&path, true).unwrap(), json!(3));
        assert_eq!(read_json(&link, true).unwrap(), json!(5));
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 2);
    }

    #[test]
    fn lock_is_canonical_exclusive_and_removed_on_drop() {
        let dir = Temp::new();
        let path = dir.file("key.json");
        write_json(&path, &json!({}), true).unwrap();
        let alias = dir.file("alias");
        symlink(&dir.0, &alias).unwrap();
        let lock = Lock::acquire(&path).unwrap();
        assert_eq!(lock.key, fs::canonicalize(&path).unwrap());
        assert_eq!(
            lock.state,
            fs::canonicalize(&dir.0)
                .unwrap()
                .join("key.json.state.json")
        );
        assert_eq!(
            read_json(&dir.file("key.json.lock"), true).unwrap()["pid"],
            std::process::id()
        );
        assert!(Lock::acquire(&alias.join("key.json")).is_err());
        drop(lock);
        assert!(!dir.file("key.json.lock").exists());
        drop(Lock::acquire(&path).unwrap());
        symlink(&path, dir.file("key-link")).unwrap();
        assert!(Lock::acquire(&dir.file("key-link")).is_err());
    }

    #[test]
    fn stale_and_replacement_locks_are_preserved() {
        let dir = Temp::new();
        let path = dir.file("key.json");
        let lock_path = dir.file("key.json.lock");
        write_json(&path, &json!({}), true).unwrap();
        write_json(&lock_path, &json!({"pid": 0}), true).unwrap();
        assert!(Lock::acquire(&path).is_err());
        assert_eq!(read_json(&lock_path, true).unwrap(), json!({"pid": 0}));
        fs::remove_file(&lock_path).unwrap();
        let lock = Lock::acquire(&path).unwrap();
        fs::remove_file(&lock_path).unwrap();
        write_json(&lock_path, &json!({"pid": 123}), true).unwrap();
        drop(lock);
        assert_eq!(read_json(&lock_path, true).unwrap(), json!({"pid": 123}));
    }

    #[test]
    fn sdk_pkcs8_key_format_and_validation() {
        // Scalar 1 is a fixed interoperability fixture, never a production key.
        // Exported by node:crypto createPrivateKey(...).export({type: "pkcs8", format: "pem"}).
        let pem = "-----BEGIN PRIVATE KEY-----\n\
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgAAAAAAAAAAAAAAAA\n\
AAAAAAAAAAAAAAAAAAAAAAAAAAGhRANCAARrF9Hy4SxCR/i85uVjpEDydwN9gS3r\n\
M6D0oTlF2JjClk/jQuL+Gn+bjufrSnwPnhYrzjNXazFezsu2QGg3v1H1\n\
-----END PRIVATE KEY-----\n";
        let fixture = json!({"version":1,"name":"SDK agent",
            "publicKey":"A2sX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKW",
            "privateKey":pem});
        assert!(key(&fixture).is_ok());
        let created = create_key("Rust agent").unwrap();
        assert!(key(&created).is_ok());
        let mut invalid = fixture.clone();
        invalid["privateKey"] = created["privateKey"].clone();
        assert!(key(&invalid).is_err());
        invalid = fixture.clone();
        invalid["extra"] = json!(true);
        assert!(key(&invalid).is_err());
        invalid = fixture.clone();
        invalid["version"] = json!(2);
        assert!(key(&invalid).is_err());
        invalid = fixture.clone();
        invalid["publicKey"] = json!(format!("{}=", fixture["publicKey"].as_str().unwrap()));
        assert!(key(&invalid).is_err());
        assert!(create_key(&"😀".repeat(40)).is_ok());
        for name in [
            "".to_string(),
            " ".to_string(),
            "a\n".to_string(),
            "a\u{7f}".to_string(),
            "😀".repeat(41),
        ] {
            assert!(create_key(&name).is_err());
        }
    }
}
