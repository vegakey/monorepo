#!/bin/bash
set -euo pipefail
IOS_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NATIVE="$IOS_ROOT/native"
export PATH="$HOME/.cargo/bin:$PATH"

# Same static Rust cross-compilation pattern as Shapes build-ios-core.sh.
# Xcode's SDKROOT/ARCHS/CC/CFLAGS must not contaminate host build scripts.
run_cargo() {
  env -i HOME="$HOME" USER="${USER:-}" \
    PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    IPHONEOS_DEPLOYMENT_TARGET=16.0 MACOSX_DEPLOYMENT_TARGET=13.0 \
    CARGO_TARGET_DIR="$NATIVE/target" cargo "$@"
}
build_target() {
  local target="$1"
  rustup target add "$target"
  run_cargo build --manifest-path "$NATIVE/Cargo.toml" --locked --lib --release --target "$target"
  mkdir -p "$NATIVE/lib/$target"
  cp "$NATIVE/target/$target/release/libvega_native.a" "$NATIVE/lib/$target/libvega_native.a"
}

case "${1:-${PLATFORM_NAME:-all}}" in
  host|macosx)
    build_target "$(rustc -vV | sed -n 's/^host: //p')"
    ;;
  iphoneos) build_target aarch64-apple-ios ;;
  iphonesimulator)
    case "${NATIVE_SIM_ARCH:-arm64}" in
      arm64) build_target aarch64-apple-ios-sim ;;
      x86_64) build_target x86_64-apple-ios ;;
      *) echo "NATIVE_SIM_ARCH must be arm64 or x86_64" >&2; exit 1 ;;
    esac
    ;;
  all|xcframework)
    for target in aarch64-apple-darwin x86_64-apple-darwin aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
      build_target "$target"
    done
    mkdir -p "$NATIVE/lib/macos" "$NATIVE/lib/simulator"
    xcrun lipo -create "$NATIVE/lib/aarch64-apple-darwin/libvega_native.a" \
      "$NATIVE/lib/x86_64-apple-darwin/libvega_native.a" -output "$NATIVE/lib/macos/libvega_native.a"
    xcrun lipo -create "$NATIVE/lib/aarch64-apple-ios-sim/libvega_native.a" \
      "$NATIVE/lib/x86_64-apple-ios/libvega_native.a" -output "$NATIVE/lib/simulator/libvega_native.a"
    # xcodebuild refuses an existing output. Only replace this generated artifact.
    if [[ -d "$NATIVE/VegakeyNative.xcframework" ]]; then rm -rf "$NATIVE/VegakeyNative.xcframework"; fi
    xcodebuild -create-xcframework \
      -library "$NATIVE/lib/macos/libvega_native.a" -headers "$NATIVE/include" \
      -library "$NATIVE/lib/aarch64-apple-ios/libvega_native.a" -headers "$NATIVE/include" \
      -library "$NATIVE/lib/simulator/libvega_native.a" -headers "$NATIVE/include" \
      -output "$NATIVE/VegakeyNative.xcframework"
    ;;
  *) echo "Usage: $0 [all|host|iphoneos|iphonesimulator]" >&2; exit 1 ;;
esac
