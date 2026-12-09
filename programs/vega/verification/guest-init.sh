#!/bin/bash
# PID 1 inside the x86 guest; the root filesystem and toolchain are read-only.
set -euo pipefail

mountpoint -q /proc || mount -t proc proc /proc
mountpoint -q /sys || mount -t sysfs sysfs /sys
mount -t tmpfs tmpfs /tmp
mount -t tmpfs tmpfs /run
mount -t 9p -o trans=virtio,version=9p2000.L,ro work /work
mount -t 9p -o trans=virtio,version=9p2000.L evidence /evidence

finish() {
    status=$?
    printf '%s\n' "$status" > /evidence/.guest-exit-status
    sync
    /bin/busybox poweroff -f
}
trap finish EXIT

mount -t 9p -o trans=virtio,version=9p2000.L cache /root/.cache
modprobe virtio_balloon
export PATH="/opt/anneal/rust/bin:$PATH"
export HOME=/root
cd /work
proof_target=root-nonce
for argument in $(cat /proc/cmdline); do
    case "$argument" in
        vega_verify_target=*) proof_target="${argument#*=}" ;;
    esac
done
case "$proof_target" in
    ''|*[!a-z0-9-]*) exit 2 ;;
esac
cargo-anneal verify \
    --capture /opt/anneal/bin/anneal-rustc-capture \
    --sysroot /opt/anneal/rust \
    --lean /opt/anneal/lean/bin/lean \
    --prebuilt-dir /opt/anneal/share/anneal/prebuilt \
    --child-timeout-secs 3600 \
    --request "/work/programs/vega/verification/$proof_target/request.json" \
    --receipt-out /evidence/receipt.json \
    --artifacts /evidence/artifacts --overwrite-artifacts
