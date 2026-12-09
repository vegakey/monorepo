#!/bin/sh
set -eu
cd "$(dirname "$0")"
host=$(rustc -vV | sed -n 's/^host: //p')
test -n "$host"
cargo build --release --locked --target "$host" --target-dir target
mkdir -p dist
cp "target/$host/release/vega" dist/vega
chmod 755 dist/vega
