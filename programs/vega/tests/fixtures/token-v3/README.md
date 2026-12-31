# sBPF v3 token fixtures

From the repository root:

```sh
just program-test
```

The test command prepares the fixtures automatically. To build or verify them separately:

```sh
just program-test-tokens-build
python3 programs/vega/scripts/build-test-tokens.py --verify-only
```

The bootstrap downloads integrity-checked upstream source, checks its pinned
dependency locks, and runs cargo-build-sbf 4.5.0 with platform-tools v1.57,
`--arch v3`, and `--locked`. Install that exact cargo-build-sbf version first.
Python 3, curl, Rust/rustup, and network access for uncached inputs are needed.
The repositories' pinned host Rust toolchains may also be downloaded by rustup;
the SBF compiler itself comes from platform-tools v1.57.

Generated files live under ignored `programs/vega/target/test-programs`:

| Fixture | SHA-256 | Bytes |
| --- | --- | ---: |
| spl_token.so | 6d37b3af685d447d39a66625311776fc4b45979de9308a84a9367b83953d544a | 107592 |
| spl_token_2022.so | 2279e2ec39ae978497848dd380ce9c2e2a8de4d53dcc3403f2c06072104f0dca | 459616 |

Existing files are accepted only when their full hashes and ELF metadata match.
`--force` rebuilds them; `--work-dir PATH` retains sources and compiler output.
Without that option, temporary sources live under the ignored output directory and
are removed after building. Files are installed only after verification.
No ELF header is rewritten and no replacement implementation is used.

## Source provenance

The starting points are the actual ELF payloads in crates.io packages
mollusk-svm-programs-token and mollusk-svm-programs-token-2022, both 0.15.1.
Their update scripts dump deployed programs. Their slot comments alone do not
identify source versions reliably.

**Token:** bundled src/elf/token.so has SHA-256
8190d3f7ceb6cb7a7a8d8924bff89f9f611e15ce1f806f2b6237f3311a98f697.
It is byte-for-byte identical to spl_p_token.so in upstream
[p-token@v1.0.0](https://github.com/solana-program/token/releases/tag/p-token%40v1.0.0).
That annotated tag resolves to
[a94dd19750dc3b2409f73e15bb74754935b2a489](https://github.com/solana-program/token/tree/a94dd19750dc3b2409f73e15bb74754935b2a489).
Build pinocchio/program/Cargo.toml with default features. This is the Pinocchio
Token implementation already bundled by Mollusk; the older program/Cargo.toml
in that repository is a different implementation.

**Token-2022:** bundled src/elf/token_2022.so has SHA-256
b2a7ce1ea6dfbcbc5ccb0e7f48f7c61dced1a86582d1c7d2e059ac54ed612da4.
It includes trailing zero account padding. Removing trailing zero bytes from
both payloads gives byte-for-byte equality with spl_token_2022.so in upstream
[program@v10.0.0](https://github.com/solana-program/token-2022/releases/tag/program%40v10.0.0).
Both match the release's published executable hash
1ac923887d41793d89cc1f415dae6764aca5049c7eda6f6ae96ff01edeef4ed7.
The annotated tag resolves to
[3350a3ba856f5997c4ade91fd1e5c8b515e5df33](https://github.com/solana-program/token-2022/tree/3350a3ba856f5997c4ade91fd1e5c8b515e5df33).
Build program/Cargo.toml with `--no-default-features`, matching the release's
published command. Enabling default zk-ops would change the deployed semantics.
The ELF's embedded source_release says token-2022-v7.0.0, but that string is
stale: v7/v8/v9 payloads do not match, while v10 matches exactly without padding.

The source archives and their workspace Cargo.lock files are pinned by
SHA-256 in [manifest.json](manifest.json). The locks come from those verified
archives, and Cargo uses `--locked`. Upstream Rust source is unmodified.

## Validation

Validated on macOS aarch64 on 2026-12-08 with cargo-build-sbf 4.5.0,
platform-tools v1.57, rustc 1.95.0-dev commit
ae660768afd467d131776918a1627e18920b230c, and LLVM 22.1.2. Both programs were
compiled twice in separate source/build directories. Fresh bootstrap builds
reproduced the full ELF hashes above. Both are little-endian ELF64, machine 247
(EM_BPF), and e_flags 3. Verification checks all these properties.

Cached bootstrap and verify-only paths were exercised, and an altered ELF was
rejected. The recipe rejects unexpected cargo-build-sbf versions, changed
archives, changed locks, and changed output. The full output hash also catches
an altered platform-tools installation. No binary patching is involved.

Expected hashes were established on macOS aarch64. Other hosts have not been
independently validated; different output is rejected rather than accepted
silently. Upstream Token-2022 emits six warnings with its deployed feature set;
these do not prevent compilation. Runtime validation belongs to the Vega
Mollusk tests which load these fixtures.
