#!/usr/bin/env python3
"""Build the pinned upstream token programs as genuine sBPF v3 ELFs."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile


VEGA = Path(__file__).resolve().parents[1]
FIXTURES = VEGA / "tests/fixtures/token-v3"
OUTPUT = VEGA / "target/test-programs"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require_hash(path, expected):
    actual = digest(path)
    if actual != expected:
        raise RuntimeError(f"SHA-256 mismatch for {path}: expected {expected}, got {actual}")


def verify_elf(path, program):
    require_hash(path, program["elf_sha256"])
    data = path.read_bytes()
    if len(data) != program["elf_size"] or data[:6] != b"\x7fELF\x02\x01":
        raise RuntimeError(f"Not the expected ELF64 little-endian fixture: {path}")
    if struct.unpack_from("<I", data, 48)[0] != 3:
        raise RuntimeError(f"Fixture is not sBPF v3 (e_flags != 3): {path}")
    # The pinned v3 compiler emits EM_BPF (247).
    if struct.unpack_from("<H", data, 18)[0] != 247:
        raise RuntimeError(f"Unexpected ELF machine: {path}")


def build(program, pins, work):
    name, commit = program["name"], program["commit"]
    archive = work / f"{name}-{commit}.tar.gz"
    if not archive.exists():
        url = f"https://codeload.github.com/solana-program/{name}/tar.gz/{commit}"
        partial = archive.with_suffix(".download")
        subprocess.run(["curl", "--fail", "--location", "--retry", "3", url, "--output", str(partial)], check=True)
        require_hash(partial, program["archive_sha256"])
        partial.replace(archive)
    require_hash(archive, program["archive_sha256"])
    source = work / f"{name}-{commit}"
    # Re-extract verified inputs, even when --work-dir retains a previous build.
    if source.exists():
        shutil.rmtree(source)
    with tarfile.open(archive) as contents:
        contents.extractall(work)
    require_hash(source / "Cargo.lock", program["lock_sha256"])
    out = work / f"out-{name}"
    command = [
        "cargo-build-sbf", "--manifest-path", str(source / program["manifest"]),
        "--arch", pins["arch"], "--tools-version", pins["platform_tools"],
        "--sbf-out-dir", str(out), *program["build_options"], "--", "--locked",
    ]
    # Caller flags/profile overrides must not change the pinned output silently.
    env = os.environ.copy()
    for key in list(env):
        if key in ("RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS", "RUSTC", "RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER", "CARGO_BUILD_RUSTFLAGS") or key.startswith("CARGO_PROFILE_") or key.startswith("CARGO_TARGET_"):
            del env[key]
    env["CARGO_TARGET_DIR"] = str(work / f"target-{name}")
    print("Building", program["release"], "at", commit, flush=True)
    print(" ".join(command), flush=True)
    subprocess.run(command, cwd=source, env=env, check=True)
    artifact = out / program["built_filename"]
    verify_elf(artifact, program)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    partial = OUTPUT / (program["filename"] + ".tmp")
    shutil.copyfile(artifact, partial)
    partial.replace(OUTPUT / program["filename"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true", help="rebuild even if the output hashes match")
    parser.add_argument("--verify-only", action="store_true", help="check existing artifacts without downloading or building")
    parser.add_argument("--work-dir", type=Path, help="retain downloads, sources and compiler output here")
    args = parser.parse_args()
    pins = json.loads((FIXTURES / "manifest.json").read_text())
    pending = []
    for program in pins["programs"]:
        path = OUTPUT / program["filename"]
        try:
            verify_elf(path, program)
        except (OSError, RuntimeError):
            if args.verify_only:
                raise
            pending.append(program)
        else:
            if args.force and not args.verify_only:
                pending.append(program)
    if pending:
        version = subprocess.check_output(["cargo-build-sbf", "--version"], text=True)
        if f"cargo-build-sbf {pins['cargo_build_sbf']}\n" not in version:
            raise RuntimeError(f"Expected cargo-build-sbf {pins['cargo_build_sbf']}, got {version.strip()}")
        if args.work_dir:
            work = args.work_dir.resolve()
            work.mkdir(parents=True, exist_ok=True)
            for program in pending:
                build(program, pins, work)
        else:
            OUTPUT.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix="build-", dir=OUTPUT) as temporary:
                for program in pending:
                    build(program, pins, Path(temporary))
    for program in pins["programs"]:
        path = OUTPUT / program["filename"]
        verify_elf(path, program)
        print(f"Verified sBPF v3: {path} ({program['elf_sha256']})")


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"Token fixture build failed: {error}", file=sys.stderr)
        sys.exit(1)
