#!/bin/bash
set -euo pipefail

proof_target="${VEGA_VERIFY_TARGET:-root-nonce}"
case "$proof_target" in
    ''|*[!a-z0-9-]*) printf '%s\n' 'Invalid verification target.' >&2; exit 2 ;;
esac
rm -f /evidence/.guest-exit-status
qemu-system-x86_64 \
    -machine q35,accel=tcg -cpu max \
    -smp "${VEGA_VERIFY_CPUS:-2}" -m "${VEGA_VERIFY_MEMORY_MB:-3072}" \
    -nographic -no-reboot -nic none \
    -kernel /vm/vmlinuz -initrd /vm/initrd \
    -append "console=ttyS0 root=/dev/vda rootfstype=squashfs ro init=/usr/local/bin/verify-guest noresume panic=5 quiet vega_verify_target=$proof_target" \
    -drive file=/vm/root.squashfs,format=raw,if=virtio,readonly=on,cache=none \
    -device virtio-balloon,free-page-reporting=on \
    -virtfs local,path=/work,mount_tag=work,security_model=none,readonly=on \
    -virtfs local,path=/evidence,mount_tag=evidence,security_model=none \
    -virtfs local,path=/root/.cache,mount_tag=cache,security_model=none

if [[ ! -f /evidence/.guest-exit-status ]]; then
    printf '%s\n' 'The verification guest stopped without reporting a result.' >&2
    exit 1
fi
status="$(cat /evidence/.guest-exit-status)"
rm /evidence/.guest-exit-status
case "$status" in
    ''|*[!0-9]*) exit 1 ;;
    *) exit "$status" ;;
esac
