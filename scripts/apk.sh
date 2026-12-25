#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${ANDROID_HOME:-}" ] && [ -n "${LOCALAPPDATA:-}" ] && [ -d "$LOCALAPPDATA/Android/Sdk" ]; then
  export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
fi
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ANDROID_SDK_POSIX="$ANDROID_HOME"
if command -v cygpath >/dev/null 2>&1; then ANDROID_SDK_POSIX="$(cygpath -u "$ANDROID_HOME")"; fi
export PATH="$ANDROID_SDK_POSIX/build-tools/37.0.0:$ANDROID_SDK_POSIX/platform-tools:/usr/bin/core_perl:$PATH"
if ! command -v apksigner >/dev/null 2>&1 && [ -f "$ANDROID_HOME/build-tools/37.0.0/lib/apksigner.jar" ]; then
  apksigner() { "${JAVA_HOME:+$JAVA_HOME/bin/}java" -jar "$ANDROID_HOME/build-tools/37.0.0/lib/apksigner.jar" "$@"; }
fi
if ! command -v shasum >/dev/null 2>&1 && command -v sha256sum >/dev/null 2>&1; then
  shasum() { shift 2; sha256sum "$@"; }
fi
export NODE_ENV=production CI=1 EXPO_NO_TELEMETRY=1 KIVIO_BUILD=$(node -p 'require("./app.config").android.versionCode')
if [ -z "${JAVA_HOME:-}" ]; then
  for home in "$HOME"/.local/share/kivio-mobile/zulu21*/Contents/Home; do
    if [ -x "$home/bin/java" ]; then export JAVA_HOME="$home" PATH="$home/bin:$PATH"; fi
  done
fi
export EXPO_PUBLIC_KIVIO_STAGE=$(node -p 'Math.min(4, require("./app.config").android.versionCode)')
if [ "${1:-}" = "init" ]; then node scripts/signing.mjs init; exit; fi
npm run typecheck
if [ "${KIVIO_CLEAN:-0}" = 1 ]; then
  npx expo prebuild --platform android --no-install
else
  npx expo prebuild --platform android --no-install --no-clean
fi
node scripts/lab-android.mjs
if [ -n "${KIVIO_TEST_CERT:-}" ]; then
  default_abis="arm64-v8a,armeabi-v7a,x86_64"
elif [ "${KIVIO_PHONE_BUILD:-0}" = 1 ]; then
  default_abis="arm64-v8a"
else
  default_abis="arm64-v8a,armeabi-v7a"
fi
minify="${MINIFY:-true}"
shrink="${SHRINK:-$minify}"
for attempt in 1 2 3; do
  if ( cd android && ./gradlew --init-script ../scripts/align.gradle help >/dev/null ); then break; fi
  [ "$attempt" -lt 3 ] || exit 1
  sleep 5
done
( cd android && ./gradlew --init-script ../scripts/align.gradle :app:assembleRelease --max-workers="${BUILD_JOBS:-4}" -PreactNativeArchitectures="${ABIS:-$default_abis}" -Pandroid.enableMinifyInReleaseBuilds="$minify" -Pandroid.enableShrinkResourcesInReleaseBuilds="$shrink" )
src=android/app/build/outputs/apk/release/app-release-unsigned.apk
mkdir -p artifacts
name="artifacts/Kivio-$(node -p 'require("./app.config").version')-$KIVIO_BUILD.apk"
pkg=$(node -p 'require("./app.config").android.package')
if [ -n "${KIVIO_TEST_CERT:-}" ]; then
  name="artifacts/lab-only-$KIVIO_BUILD.apk"
  aapt dump badging "$src" | grep -F "package: name='app.kivio.mobile.lab.integration'" >/dev/null || exit 1
else
  aapt dump badging "$src" | grep -F "package: name='$pkg'" >/dev/null
  if unzip -Z1 "$src" | grep 'kivio_lab\|kivio_network'; then exit 1; fi
  if aapt dump xmltree "$src" AndroidManifest.xml | grep -E 'android:(networkSecurityConfig|debuggable).*0x[1-9a-f]'; then exit 1; fi
fi
version=$(node -p 'require("./app.config").version')
aapt dump badging "$src" | grep -F "versionCode='$KIVIO_BUILD' versionName='$version'" >/dev/null
node scripts/signing.mjs "$src" "$name"
apksigner verify "$name"
unzip -l "$name" | grep 'assets/index.android.bundle'
aapt dump badging "$name" | grep -E '^(package:|native-code:|sdkVersion:|targetSdkVersion:)'
shasum -a 256 "$name" | tee "$name.sha256"
