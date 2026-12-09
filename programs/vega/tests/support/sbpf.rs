//! Load every test ELF explicitly and require sBPF v3 before Mollusk caches it.
use mollusk_svm::{program, Mollusk};
use solana_account::Account;
use solana_address::Address;
use std::{path::Path, sync::OnceLock};

const TOKEN: Address = Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022: Address = Address::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

fn check_v3(elf: &[u8]) -> Result<(), &'static str> {
    if elf.len() < 64 || &elf[..6] != b"\x7fELF\x02\x01" {
        return Err("expected a little-endian ELF64 program");
    }
    if u16::from_le_bytes(elf[18..20].try_into().unwrap()) != 247 {
        return Err("expected an sBPF ELF machine type");
    }
    if u32::from_le_bytes(elf[48..52].try_into().unwrap()) != 3 {
        return Err("expected sBPF v3 (ELF e_flags = 3)");
    }
    Ok(())
}

fn read_v3(path: &Path, build: &str) -> Vec<u8> {
    let elf = std::fs::read(path)
        .unwrap_or_else(|error| panic!("Cannot read {}: {error}. Run `{build}`.", path.display()));
    check_v3(&elf).unwrap_or_else(|error| panic!("{}: {error}. Run `{build}`.", path.display()));
    elf
}

pub fn add_wallet(svm: &mut Mollusk, id: &Address) {
    let directory = std::env::var_os("SBF_OUT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("target/deploy"));
    let elf = read_v3(
        &directory.join("vegakey_passkey_wallet.so"),
        "just program-build",
    );
    svm.add_program_with_loader_and_elf(id, &program::loader_keys::LOADER_V3, &elf);
}

pub fn add_token(svm: &mut Mollusk, token_2022: bool) -> (Address, Account) {
    static TOKEN_ELF: OnceLock<Vec<u8>> = OnceLock::new();
    static TOKEN_2022_ELF: OnceLock<Vec<u8>> = OnceLock::new();
    let (id, cache, name, loader) = if token_2022 {
        (
            TOKEN_2022,
            &TOKEN_2022_ELF,
            "spl_token_2022.so",
            program::loader_keys::LOADER_V3,
        )
    } else {
        (
            TOKEN,
            &TOKEN_ELF,
            "spl_token.so",
            program::loader_keys::LOADER_V2,
        )
    };
    let elf = cache.get_or_init(|| {
        read_v3(
            &Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("target/test-programs")
                .join(name),
            "just program-test-tokens-build",
        )
    });
    // Loader versions describe account storage, independently of sBPF bytecode.
    svm.add_program_with_loader_and_elf(&id, &loader, elf);
    let account = if token_2022 {
        program::create_program_account_loader_v3(&id)
    } else {
        program::create_program_account_loader_v2(elf)
    };
    (id, account)
}

#[test]
fn requires_v3_bytecode_instead_of_loader_version() {
    let mut elf = [0; 64];
    elf[..6].copy_from_slice(b"\x7fELF\x02\x01");
    elf[18..20].copy_from_slice(&247u16.to_le_bytes());
    for version in [0u32, 1, 2, 4] {
        elf[48..52].copy_from_slice(&version.to_le_bytes());
        assert!(check_v3(&elf).is_err(), "accepted sBPF v{version}");
    }
    elf[48..52].copy_from_slice(&3u32.to_le_bytes());
    assert!(check_v3(&elf).is_ok());
    assert!(check_v3(&elf[..51]).is_err());
    elf[0] = 0;
    assert!(check_v3(&elf).is_err());
}
