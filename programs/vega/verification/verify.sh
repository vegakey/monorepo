#!/usr/bin/env bash
set -euo pipefail

main() {
verification_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$verification_dir/../../.." && pwd)"
memory_mb="${VEGA_VERIFY_MEMORY_MB:-3072}"
cpus="${VEGA_VERIFY_CPUS:-2}"

case "${1:-all}" in
    all) targets=(root-nonce policy-checks transfer-grant-checks grant-budget grant-byte-equality auth-binding) ;;
    root-nonce|policy-checks|transfer-grant-checks|grant-budget|grant-byte-equality|auth-binding) targets=("$1") ;;
    *) printf 'Usage: %s [all|root-nonce|policy-checks|transfer-grant-checks|grant-budget|grant-byte-equality|auth-binding]\n' "$0" >&2; exit 2 ;;
esac

for value in "$memory_mb" "$cpus"; do
    if [[ ! "$value" =~ ^[1-9][0-9]*$ ]] || (( ${#value} > 7 )); then
        printf '%s\n' 'VEGA_VERIFY_MEMORY_MB and VEGA_VERIFY_CPUS must be positive integers (at most seven digits).' >&2
        exit 2
    fi
done

case "$(docker info --format '{{.Architecture}}')" in
    amd64|x86_64)
        platform=linux/amd64
        ;;
    arm64|aarch64)
        platform=linux/arm64
        ;;
    *)
        printf '%s\n' \
            'Vega verification supports x86-64 and ARM64 Linux Docker engines.' \
            'See programs/vega/verification/README.md.' >&2
        exit 2
        ;;
esac
container_memory_mb="$((memory_mb + 1024))"
image="flora-anneal:alpha.16-emulated"

docker build --target emulated --platform "$platform" --tag "$image" \
    --file "$verification_dir/Dockerfile" "$verification_dir"

for proof_target in "${targets[@]}"; do
    evidence_dir="$repo_root/programs/vega/target/verification/$proof_target"
    mkdir -p "$evidence_dir"
    rm -f "$evidence_dir/receipt.json"

    docker run --rm --platform "$platform" --memory="${container_memory_mb}m" --network=none \
        --env "VEGA_VERIFY_MEMORY_MB=$memory_mb" \
        --env "VEGA_VERIFY_CPUS=$cpus" \
        --env "VEGA_VERIFY_TARGET=$proof_target" \
        --mount "type=bind,source=$repo_root,target=/work,readonly" \
        --mount "type=bind,source=$evidence_dir,target=/evidence" \
        --mount type=volume,source=flora-anneal-alpha16-cache,target=/root/.cache \
        "$image" \
        --request "/work/programs/vega/verification/$proof_target/request.json" \
        --receipt-out /evidence/receipt.json \
        --artifacts /evidence/artifacts --overwrite-artifacts

    just --justfile "$repo_root/justfile" program-verify-receipt "$evidence_dir/receipt.json"
done
}

main "$@"
