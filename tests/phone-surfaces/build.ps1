param(
  [string]$Sdk = $env:ANDROID_HOME,
  [string]$Output = (Join-Path $PSScriptRoot '../../.expo/phone-surfaces')
)
$ErrorActionPreference = 'Stop'
if (!$Sdk) { throw 'Set ANDROID_HOME or pass -Sdk' }
$platform = Get-ChildItem -LiteralPath "$Sdk/platforms" -Directory |
  Where-Object { $_.Name -match '^android-\d+(?:\.\d+)?$' } |
  Sort-Object { [version](($_.Name.Substring(8) -replace '^(\d+)$','$1.0')) } -Descending | Select-Object -First 1
$tools = Get-ChildItem -LiteralPath "$Sdk/build-tools" -Directory |
  Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
$android = Join-Path $platform.FullName 'android.jar'
$bin = $tools.FullName
$out = (New-Item -ItemType Directory -Force -Path $Output).FullName
$work = (New-Item -ItemType Directory -Path (Join-Path $out ([guid]::NewGuid().ToString('N')))).FullName
$classes = (New-Item -ItemType Directory -Path "$work/classes").FullName
function Invoke-BuildTool([string]$program) {
  & $program @args
  if ($LASTEXITCODE) { throw "$program failed ($LASTEXITCODE)" }
}
$src = (Get-ChildItem "$PSScriptRoot/src" -Filter '*.java' -Recurse -File).FullName
Invoke-BuildTool javac.exe -encoding UTF-8 --release 11 -classpath $android -d $classes @src
Invoke-BuildTool jar.exe cf "$work/app.jar" -C $classes .
Invoke-BuildTool "$bin/d8.bat" --min-api 28 --lib $android --output $work "$work/app.jar"
Invoke-BuildTool "$bin/aapt2.exe" link -I $android --manifest "$PSScriptRoot/AndroidManifest.xml" -o "$work/base.apk"
Invoke-BuildTool jar.exe uf "$work/base.apk" -C $work classes.dex
Invoke-BuildTool "$bin/zipalign.exe" -f 4 "$work/base.apk" "$work/aligned.apk"
# Local, isolated test key. Never use a release keystore for sample apps.
$key = "$out/fixtures.p12"
if (!(Test-Path -LiteralPath $key)) {
  Invoke-BuildTool keytool.exe -genkeypair -keystore $key -storepass android -alias fixture -keyalg RSA -keysize 2048 -validity 3650 -dname 'CN=Offline Fixtures'
}
$apk = "$out/Kivio-Fixtures.apk"
Invoke-BuildTool "$bin/apksigner.bat" sign --ks $key --ks-pass pass:android --out $apk "$work/aligned.apk"
Invoke-BuildTool "$bin/apksigner.bat" verify $apk
Get-Item -LiteralPath $apk | Select-Object FullName,Length
