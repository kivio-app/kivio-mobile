#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export CI=1 EXPO_NO_TELEMETRY=1
KIVIO_BUILD=$(node -p 'require("./app.config").android.versionCode')
EXPO_PUBLIC_KIVIO_STAGE=$(node -p 'Math.min(4, require("./app.config").android.versionCode)')
export KIVIO_BUILD EXPO_PUBLIC_KIVIO_STAGE
mode=${1:-simulator}
case "$mode" in simulator|simulator-build|archive|unsigned-ipa|check) ;; *) echo 'Use simulator, simulator-build, archive, unsigned-ipa or check'; exit 2 ;; esac
npm run typecheck
npm run ios:generate
for file in ios/Kivio{,Widgets}/*.plist ios/Kivio{,Widgets}/*.entitlements ios/Kivio.xcodeproj/project.pbxproj; do
  plutil -lint "$file"
done
swiftc -frontend -parse modules/kivio-system/ios/*.swift
swiftc -frontend -parse modules/kivio-transport/ios/*.swift
swiftc -frontend -parse ios/KivioWidgets/*.swift
swiftc -frontend -parse ios/Kivio/KivioIntents.swift
node scripts/check-ios.mjs
if [ "$mode" = check ]; then exit; fi
xcodebuild -version
xcrun --sdk iphonesimulator --show-sdk-version
if [ "$mode" = archive ] || [ "$mode" = unsigned-ipa ]; then
  KIVIO_IOS_DEVICE_ONLY=1 bash scripts/build-ios-agent.sh
else
  bash scripts/build-ios-agent.sh
fi
(cd ios && pod install)
if [[ ${KIVIO_IOS_AGENT:-auto} == required ]]; then
  config='ios/Pods/Target Support Files/KivioSystem/KivioSystem.release.xcconfig'
  if ! grep -q 'KIVIO_REQUIRE_APPLE_AGENT' "$config"; then
    echo 'The KivioSystem release target has no required-agent flag. Run pod install with KIVIO_IOS_AGENT=required.' >&2
    exit 1
  fi
fi
base=(-workspace ios/Kivio.xcworkspace -scheme Kivio -configuration Release -derivedDataPath "$PWD/artifacts/DerivedData")
if [ "$mode" = archive ]; then
  : "${KIVIO_TEAM_ID:?Set a team with local profiles for both the app and widget}"
  xcodebuild "${base[@]}" -destination 'generic/platform=iOS' DEVELOPMENT_TEAM="$KIVIO_TEAM_ID" -archivePath "$PWD/artifacts/Kivio.xcarchive" archive
  if [ -n "${KIVIO_EXPORT_OPTIONS:-}" ]; then
    test "$(plutil -extract destination raw "$KIVIO_EXPORT_OPTIONS")" = export
    xcodebuild -exportArchive -archivePath "$PWD/artifacts/Kivio.xcarchive" -exportPath "$PWD/artifacts/ios-device" -exportOptionsPlist "$KIVIO_EXPORT_OPTIONS"
    shasum -a 256 artifacts/ios-device/*.ipa
  fi
  exit
fi
if [ "$mode" = unsigned-ipa ]; then
  xcodebuild -quiet "${base[@]}" -sdk iphoneos -destination 'generic/platform=iOS' \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" build
  app="$PWD/artifacts/DerivedData/Build/Products/Release-iphoneos/Kivio.app"
  test -s "$app/main.jsbundle"
  stage_dir="$PWD/artifacts/ipa-stage"
  rm -rf "$stage_dir"
  mkdir -p "$stage_dir/Payload"
  cp -R "$app" "$stage_dir/Payload/Kivio.app"
  # Strip WidgetKit extension so free Apple ID sideloaders (Sideloadly / AltStore) sign cleanly.
  rm -rf "$stage_dir/Payload/Kivio.app/PlugIns" "$stage_dir/Payload/Kivio.app/_CodeSignature"
  ver=$(node -p 'require("./app.config").version')
  ipa="$PWD/artifacts/Kivio-${ver}-${KIVIO_BUILD}-unsigned-sideload.ipa"
  rm -f "$ipa"
  (cd "$stage_dir" && zip -qry "$ipa" Payload)
  rm -rf "$stage_dir"
  shasum -a 256 "$ipa"
  ls -lh "$ipa"
  exit
fi
if [[ ${KIVIO_IOS_SIMULATOR_ONLY:-0} == 1 ]]; then
  xcodebuild -quiet "${base[@]}" -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
    ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO build
else
  xcodebuild -quiet "${base[@]}" -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
fi
app="$PWD/artifacts/DerivedData/Build/Products/Release-iphonesimulator/Kivio.app"
test -d "$app/PlugIns/KivioWidgets.appex"
test -s "$app/main.jsbundle"
if [ "$mode" = simulator-build ]; then exit; fi
for family in iPhone iPad; do
  bash scripts/ios-smoke.sh "$family"
done
