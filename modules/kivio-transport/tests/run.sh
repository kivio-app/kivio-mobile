#!/bin/bash
# From the checkout root, with Android SDK and the pinned Gradle wrapper installed:
# bash modules/kivio-transport/tests/run.sh /absolute/path/to/kivio
set -euo pipefail
umask 077
testdir=$(mktemp -d)
trap 'rm -rf "$testdir"' EXIT
module=modules/kivio-transport
lib=$(echo "${GRADLE_USER_HOME:-$HOME/.gradle}"/wrapper/dists/gradle-9.4.1-bin/*/gradle-9.4.1/lib)
android="$ANDROID_HOME/platforms/android-37.0/android.jar"
test -e "$lib/kotlin-stdlib-2.3.0.jar" && test -e "$android" || { echo 'Install Android 37.0 and Gradle 9.4.1 first'; exit 1; }
while read -r digest artifact; do
  file="$testdir/${artifact##*/}"
  # Android builds usually already have these jars. Check the pinned digest
  # before trusting either the local Gradle cache or a network download.
  group=${artifact%/*/*/*}
  cache="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1/${group//\//.}"
  path=${artifact#"$group/"}
  for jar in "$cache/${path%/*}"/*/"${artifact##*/}"; do
    if [[ -f "$jar" ]] && echo "$digest  $jar" | shasum -a 256 -c - >/dev/null; then
      cp "$jar" "$file"
      break
    fi
  done
  if [[ ! -e "$file" ]]; then
    curl -fsS --max-time 45 --retry 2 -o "$file" "https://maven-central.storage-download.googleapis.com/maven2/$artifact"
  fi
  echo "$digest  $file" | shasum -a 256 -c - >/dev/null
done <<'JARS'
66fdef91e9739348df7a096aa384a5685f4e875584cce89386a7a47251c4d8e9 org/hamcrest/hamcrest-core/1.3/hamcrest-core-1.3.jar
3ea61b2a06e31edf1c91134fe9106b0ebb16628be169f3db75bc7a2b06b45796 org/json/json/20250517/json-20250517.jar
8e495b634469d64fb8acfa3495a065cbacc8a0fff55ce1e31007be4c16dc57d3 junit/junit/4.13.2/junit-4.13.2.jar
b1050081b14bb7a3a7e55a4d3ef01b5dcfabc453b4573a4fc019767191d5f4e0 com/squareup/okhttp3/okhttp/4.12.0/okhttp-4.12.0.jar
969896cca029c2bb436cbdf7dc325de0f27e5629e246f3920c9b6c2f6be63af4 com/squareup/okhttp3/okhttp-tls/4.12.0/okhttp-tls-4.12.0.jar
67543f0736fc422ae927ed0e504b98bc5e269fda0d3500579337cb713da28412 com/squareup/okio/okio-jvm/3.6.0/okio-jvm-3.6.0.jar
JARS
jars=$(printf ':%s' "$testdir"/*.jar)
classpath="${jars#:}:$lib/kotlin-stdlib-2.3.0.jar:$android"
src="$module/android/src/main/java/app/kivio/transport"
java -Xmx768m -cp "$lib/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect \
  -classpath "$classpath" -d "$testdir/compiled" \
  "$src"/{ProofKey,PrivateFiles,Wire,Accounts,Stream,PushCrypto,PushRelay,UnifiedPush,LanAddress,LanPeer,ResumePool}.kt \
  "$module"/android/src/test/java/app/kivio/transport/*Test.kt "$module/tests/Interop.kt" "$module/tests/LinkInterop.kt"
export TEST_CLASSPATH="$testdir/compiled:$classpath"
java -cp "$TEST_CLASSPATH" org.junit.runner.JUnitCore \
  app.kivio.transport.{TransportTest,PushLeaseTest,LanAddressTest,LanPeerTest,ResumePoolTest}
if [[ "$(uname -s)" == Darwin ]]; then
  swiftc -swift-version 5 -parse-as-library "$module"/ios/*.swift "$module/tests/StreamTest.swift" -o "$testdir/stream-test"
  "$testdir/stream-test"
fi
if [[ $# -gt 0 ]]; then
  export KIVIO_TEST_CERT="$testdir/loopback.pem"
  node "$module/tests/live.mjs" "$1"
fi
if [[ $# -gt 1 ]]; then
  node "$module/tests/link.mjs" "$1" "$2"
fi
