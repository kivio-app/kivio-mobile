#!/bin/bash
# No global certificates, permissions or network settings changed. Test APKs are short-lived.
set -euo pipefail
umask 077
[[ "$KIVIO_ANDROID_LAB" =~ ^emulator-[0-9]+$ ]] || { echo "Select the disposable emulator explicitly"; exit 1; }
adbLab() { adb -s "$KIVIO_ANDROID_LAB" "$@"; }
module=modules/kivio-transport
here="$module/tests/android"
lab=app.kivio.transport.lab
distributor=app.kivio.transport.distributor
sdk="$ANDROID_HOME/platforms/android-37.0/android.jar"
tools="$ANDROID_HOME/build-tools/37.0.0"
lib=$(echo "${GRADLE_USER_HOME:-$HOME/.gradle}"/wrapper/dists/gradle-9.4.1-bin/*/gradle-9.4.1/lib)
deps=${KIVIO_LAB_JARS:-$(dirname "$KIVIO_TEST_CERT")}
classes="$lib/kotlin-stdlib-2.3.0.jar:$deps/okhttp-4.12.0.jar:$deps/okio-jvm-3.6.0.jar"
sandbox=$(mktemp -d)
installed=()
cleanupLab() {
  for package in "${installed[@]:-}"; do
    [[ -z "$package" ]] || adbLab uninstall "$package" >/dev/null || true
  done
  rm -rf "$sandbox"
}
trap cleanupLab EXIT
cat > "$sandbox/input"
test -s "$sandbox/input"
test "$(adbLab shell getprop ro.kernel.qemu | tr -d '\r')" = '1'
for package in "$lab" "$distributor"; do
  if adbLab shell pm path "$package" | grep -q '^package:'; then echo "Test package already installed, skipping"; exit 1; fi
done
export LAB_PASS=$(openssl rand -hex 24)
keytool -genkeypair -alias fixture -dname CN=Fixture -validity 1 -keyalg RSA -keysize 2048 \
  -storepass:env LAB_PASS -keypass:env LAB_PASS -keystore "$sandbox/fixture.p12" >/dev/null 2>&1
mkdir -p "$sandbox/res/raw" "$sandbox/res/xml" "$sandbox/dex"
cp "$KIVIO_TEST_CERT" "$sandbox/res/raw/fixture.pem"
cat > "$sandbox/res/xml/trust.xml" <<'XML'
<network-security-config><base-config cleartextTrafficPermitted="false"><trust-anchors><certificates src="@raw/fixture" /></trust-anchors></base-config></network-security-config>
XML
"$tools/aapt2" compile --dir "$sandbox/res" -o "$sandbox/res.zip"
src="$module/android/src/main/java/app/kivio/transport"
java -Xmx640m -cp "$lib/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -classpath "$sdk:$classes" \
  -d "$sandbox/fixture.jar" "$src"/{ProofKey,PrivateFiles,Wire,Accounts,Stream,PushCrypto,PushRelay,UnifiedPush,LanAddress,LanPeer,ResumePool}.kt "$here"/Fixture.kt
"$tools/d8" --min-api 26 --lib "$sdk" --output "$sandbox/dex" "$sandbox/fixture.jar" \
  "$lib/kotlin-stdlib-2.3.0.jar" "$deps/okhttp-4.12.0.jar" "$deps/okio-jvm-3.6.0.jar"
installLab() {
  local package=$1
  local apk="$sandbox/$package"
  "$tools/aapt2" link --manifest "$sandbox/$package/AndroidManifest.xml" -I "$sdk" \
    --min-sdk-version 26 --target-sdk-version 36 -o "$apk.zip" "$sandbox/res.zip"
  zip -q -j "$apk.zip" "$sandbox/dex/classes.dex"
  "$tools/zipalign" -f 4 "$apk.zip" "$apk.apk"
  "$tools/apksigner" sign --ks "$sandbox/fixture.p12" --ks-pass env:LAB_PASS "$apk.apk"
  adbLab install -t "$apk.apk" >/dev/null
  installed+=("$package")
}
mkdir "$sandbox/$lab" "$sandbox/$distributor"
sed -e 's|<manifest |<manifest package="app.kivio.transport.lab" |' \
  -e 's|<application>|<uses-permission android:name="android.permission.INTERNET"/><application android:debuggable="true" android:allowBackup="false" android:networkSecurityConfig="@xml/trust" android:testOnly="true">|' \
  -e 's|</application>|<activity android:name="app.kivio.transport.LabActivity" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity><receiver android:name="app.kivio.transport.TestAck" android:exported="true"/></application><instrumentation android:name="app.kivio.transport.Fixture" android:targetPackage="app.kivio.transport.lab"/>|' \
  "$module/android/src/main/AndroidManifest.xml" > "$sandbox/$lab/AndroidManifest.xml"
cat > "$sandbox/$distributor/AndroidManifest.xml" <<'XML'
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="app.kivio.transport.distributor">
 <application android:allowBackup="false" android:testOnly="true">
  <receiver android:name="app.kivio.transport.TestDistributor" android:exported="true">
   <intent-filter>
    <action android:name="org.unifiedpush.android.distributor.REGISTER" />
    <action android:name="org.unifiedpush.android.distributor.UNREGISTER" />
    <action android:name="org.unifiedpush.android.distributor.MESSAGE_ACK" />
   </intent-filter>
  </receiver>
 </application>
 <instrumentation android:name="app.kivio.transport.Fixture" android:targetPackage="app.kivio.transport.distributor" />
</manifest>
XML
installLab "$lab"
installLab "$distributor"
adbLab shell am instrument -w -e phase activate "$distributor/app.kivio.transport.Fixture" >/dev/null
adbLab shell -T "run-as $lab sh -c 'umask 077; mkdir -p no_backup; cat > no_backup/input'" < "$sandbox/input"
test "$(adbLab shell "run-as $lab wc -c no_backup/input" | awk '{print $1}')" = "$(wc -c < "$sandbox/input" | awk '{print $1}')"
rm "$sandbox/input"
runScenario() {
  local output
  output=$(adbLab shell am instrument -w -e phase "$1" "$lab/app.kivio.transport.Fixture")
  echo "$output" | grep 'INSTRUMENTATION_RESULT: result=' || true
  echo "$output" | grep -q 'result=PASS'
}
runScenario denied
adbLab shell pm grant "$lab" android.permission.POST_NOTIFICATIONS
runScenario granted
