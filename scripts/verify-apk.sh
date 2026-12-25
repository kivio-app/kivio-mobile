#!/usr/bin/env bash
# Check the public Release APK, optionally comparing the signer with a previous internal build.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${ANDROID_HOME:-}" ] && [ -n "${LOCALAPPDATA:-}" ] && [ -d "$LOCALAPPDATA/Android/Sdk" ]; then
  export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
fi
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ANDROID_SDK_POSIX="$ANDROID_HOME"
if command -v cygpath >/dev/null 2>&1; then ANDROID_SDK_POSIX="$(cygpath -u "$ANDROID_HOME")"; fi
export PATH="$ANDROID_SDK_POSIX/build-tools/37.0.0:/usr/bin/core_perl:$PATH"
if ! command -v apksigner >/dev/null 2>&1 && [ -f "$ANDROID_HOME/build-tools/37.0.0/lib/apksigner.jar" ]; then
  apksigner() { "${JAVA_HOME:+$JAVA_HOME/bin/}java" -jar "$ANDROID_HOME/build-tools/37.0.0/lib/apksigner.jar" "$@"; }
fi
if ! command -v shasum >/dev/null 2>&1 && command -v sha256sum >/dev/null 2>&1; then
  shasum() { shift 2; sha256sum "$@"; }
fi
build=$(node -p 'require("./app.config").android.versionCode')
version=$(node -p 'require("./app.config").version')
apk="artifacts/Kivio-$version-$build.apk"
shasum -a 256 -c "$apk.sha256"
apksigner verify --verbose "$apk"
fingerprint() {
  apksigner verify --print-certs "$1" | awk '/certificate SHA-256 digest:/{print $NF}'
}
if [ "$#" -gt 0 ]; then
  hash=$(fingerprint "$apk")
  test -n "$hash"
  for old in "$@"; do
    [[ "$(fingerprint "$old")" = "$hash" ]] || { echo "Signing identity changed"; exit 1; }
  done
  echo "Matching verified signer for the current release and $# earlier builds."
fi
pkg=$(node -p 'require("./app.config").android.package')
aapt dump badging "$apk" | grep -E '^(package:|native-code:|sdkVersion:|targetSdkVersion:)'
aapt dump badging "$apk" | grep -F "package: name='$pkg' versionCode='$build' versionName='$version'" > /dev/null
manifest=$(aapt dump xmltree "$apk" AndroidManifest.xml | tr -d '\r')
for flag in allowBackup fullBackupContent usesCleartextTraffic; do
  grep -E "android:$flag\\(.*0x0$" <<< "$manifest"
done
if grep -E 'android:networkSecurityConfig|android:debuggable.*0x[1-9a-f]' <<< "$manifest"; then exit 1; fi
if unzip -Z1 "$apk" | grep -E 'kivio_lab|kivio_network|[.](pem|p12|jks|keystore)$'; then exit 1; fi
aapt dump permissions "$apk"
unzip -l "$apk" | grep 'assets/index.android.bundle'
echo 'Embedded JavaScript bundle SHA-256'
unzip -p "$apk" assets/index.android.bundle | shasum -a 256
shasum -a 256 "$apk"
