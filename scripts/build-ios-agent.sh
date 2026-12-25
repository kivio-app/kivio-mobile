#!/usr/bin/env bash
# Run before pod install. The two simulator architectures share one XCFramework slice.
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${KIVIO_IOS_AGENT:-auto}
case "$mode" in auto|required|off) ;; *) echo 'KIVIO_IOS_AGENT must be auto, required or off' >&2; exit 2 ;; esac
if [[ $mode == off ]]; then exit 0; fi
device_only=${KIVIO_IOS_DEVICE_ONLY:-0}
simulator_only=${KIVIO_IOS_SIMULATOR_ONLY:-0}
if [[ $device_only == 1 ]]; then
  targets=(aarch64-apple-ios)
  need_msg="Kivio iOS agent needs Rust target. Run rustup target add aarch64-apple-ios"
elif [[ $simulator_only == 1 ]]; then
  if [[ $(uname -m) == arm64 ]]; then
    sim_target=aarch64-apple-ios-sim
  else
    sim_target=x86_64-apple-ios
  fi
  targets=("$sim_target")
  need_msg="Kivio iOS agent needs Rust simulator target. Run rustup target add $sim_target"
else
  targets=(aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios)
  need_msg="Kivio iOS agent needs Rust targets. Run rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios"
fi
missing() {
  echo "$need_msg" >&2
  if [[ $mode == required ]]; then exit 1; fi
  echo "Using the available Apple features or a previously built XCFramework." >&2
  exit 0
}
command -v cargo >/dev/null && command -v rustup >/dev/null || missing
installed=$(rustup target list --installed)
for target in "${targets[@]}"; do
  grep -qx "$target" <<<"$installed" || missing
done
if [[ $simulator_only != 1 ]]; then
  xcrun --sdk iphoneos --show-sdk-path >/dev/null
fi
if [[ $device_only != 1 ]]; then
  xcrun --sdk iphonesimulator --show-sdk-path >/dev/null
fi
export IPHONEOS_DEPLOYMENT_TARGET=16.4
export CARGO_TARGET_DIR="$PWD/modules/kivio-agent/rust/target/apple"
out="$PWD/modules/kivio-system/ios/Generated"
headers="$PWD/platform/apple/agent"
mkdir -p "$out"
stage=$(mktemp -d "$out/.stage.XXXXXXXX")
for target in "${targets[@]}"; do
  cargo rustc --manifest-path modules/kivio-agent/rust/Cargo.toml --locked --release \
    --target "$target" --lib --crate-type staticlib
done
library() { echo "$CARGO_TARGET_DIR/$1/release/libkivio_phone.a"; }
# Check each slice before packaging. Pass --no-llvm-bc so Apple's llvm-nm reads
# Mach-O symbol tables rather than newer Rust LLVM bitcode sections in libstd.
for target in "${targets[@]}"; do
  file=$(library "$target")
  test -s "$file"
  xcrun nm --no-llvm-bc -gU "$file" > "$stage/$target.exports"
  for method in reserve request cancel free; do
    grep -Eq "[[:space:]]_kivio_apple_${method}$" "$stage/$target.exports" || {
      echo "Missing kivio_apple_${method} on $target" >&2
      exit 1
    }
  done
done
if [[ $device_only == 1 ]]; then
  xcodebuild -create-xcframework \
    -library "$(library aarch64-apple-ios)" -headers "$headers" \
    -output "$stage/KivioPhoneAgent.xcframework"
elif [[ $simulator_only == 1 ]]; then
  xcodebuild -create-xcframework \
    -library "$(library "$sim_target")" -headers "$headers" \
    -output "$stage/KivioPhoneAgent.xcframework"
else
  xcrun lipo -create "$(library aarch64-apple-ios-sim)" "$(library x86_64-apple-ios)" -output "$stage/libkivio_phone.a"
  xcodebuild -create-xcframework \
    -library "$(library aarch64-apple-ios)" -headers "$headers" \
    -library "$stage/libkivio_phone.a" -headers "$headers" \
    -output "$stage/KivioPhoneAgent.xcframework"
fi
# Replace only this generated archive. A failed build leaves the previous one intact.
node - "$stage" "$out" <<'NODE'
const fs = require('node:fs'), path = require('node:path')
const [stage,out] = process.argv.slice(2)
const name = 'KivioPhoneAgent.xcframework'
if (path.dirname(stage) !== out || !path.basename(stage).startsWith('.stage.')) throw Error('Invalid agent output')
const source = path.join(stage,name)
if (!fs.existsSync(path.join(source,'Info.plist'))) throw Error('Missing XCFramework')
const dest = path.join(out,name)
if (fs.existsSync(dest)) fs.renameSync(dest,path.join(stage,'previous.xcframework'))
fs.renameSync(source,dest)
fs.rmSync(stage,{recursive:true})
NODE
