#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

for tool in just bun cargo cargo-build-sbf solana-keygen surfpool; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing $tool. Install Just, Bun, Rust, Solana CLI with cargo-build-sbf and Surfpool, then retry." >&2
    exit 1
  fi
done

# Build first so Surfpool always loads the current program and its generated ID.
just program-build

# Keep local signing separate from the developer's configured Solana identity.
umask 077
mkdir -p .surfpool
if [[ ! -f .surfpool/payer.json ]]; then
  solana-keygen new --no-bip39-passphrase --silent --outfile .surfpool/payer.json
fi

echo "Local program ID: $(solana-keygen pubkey target/deploy/vegakey_passkey_wallet-keypair.json)"
echo "Local RPC: http://127.0.0.1:8899"

exec just program-localnet-ledger "$@"
