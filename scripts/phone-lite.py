"""Split a legacy-compressed unsigned build before zipalign and signing.

Keep one ABI per APK. The Linux disk and offline weights are optional, pinned
by LocalAssets; all the runtimes and code remain part of the signed APK.
"""
import argparse
import gzip
import hashlib
import pathlib
import shutil
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument("unsigned", type=pathlib.Path)
parser.add_argument("out", type=pathlib.Path)
parser.add_argument("--abi", choices=["arm64-v8a", "x86_64"], required=True)
parser.add_argument("--linux-pack", type=pathlib.Path)
parser.add_argument("--mmap-bundle", action="store_true",
                    help="Keep the Hermes bundle uncompressed for direct memory mapping")
parser.add_argument("--cache", type=pathlib.Path, default=pathlib.Path(".build/offline"))
args = parser.parse_args()
disk_gz = pathlib.Path(__file__).resolve().parents[1] / "modules/kivio-agent/android/build-linux/assets/kivio-linux/alpine.gz"
paths = [p.resolve() for p in (args.unsigned, args.out, args.linux_pack, disk_gz) if p]
if len(set(paths)) != len(paths):
    raise SystemExit("Choose separate paths for the input, APK and optional Linux pack")
notice = (args.cache / "llama.cpp-b6500" / "LICENSE").read_bytes()
disk = "assets/kivio-linux/alpine"
with zipfile.ZipFile(args.unsigned) as src:
    libs = [i for i in src.infolist() if i.filename.startswith("lib/" + args.abi + "/")]
    if not libs or any(i.compress_type != zipfile.ZIP_DEFLATED for i in libs):
        raise SystemExit("Build with -Pexpo.useLegacyPackaging=true first")
    if args.linux_pack:
        def open_disk():
            # A lite Gradle build keeps only the runtime in the APK.
            if disk in src.namelist():
                return src.open(disk)
            if not disk_gz.is_file():
                raise SystemExit("Run scripts/phone-linux.mjs before exporting the Linux pack")
            return gzip.open(disk_gz, "rb")

        with open_disk() as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != "72ed0737bf6b7631782564585f1f7ba11b5d3c931bb7d278dc03b18db301158b":
                raise SystemExit("Update the pinned Alpine digest after reviewing the new image")
        with zipfile.ZipFile(args.linux_pack, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            with open_disk() as f, archive.open(disk, "w") as out:
                shutil.copyfileobj(f, out, 1024 * 256)
    with zipfile.ZipFile(args.out, "w") as dest:
        if "assets/notices/llama.cpp-LICENSE" not in src.namelist():
            dest.writestr("assets/notices/llama.cpp-LICENSE", notice)
        for member in src.infolist():
            name = member.filename
            if name in {disk, "assets/kivio-qwen.gguf"}:
                continue
            if name.startswith("lib/") and member not in libs:
                continue
            # React Native supports a deflated Hermes bundle. Keep the
            # original storage of resources.arsc and mmap-only ML assets.
            # Recompression happens before zipalign and APK signing.
            info = zipfile.ZipInfo(name, member.date_time)
            info.compress_type = member.compress_type
            info.external_attr = member.external_attr
            if name == "assets/index.android.bundle":
                info.compress_type = zipfile.ZIP_STORED if args.mmap_bundle else zipfile.ZIP_DEFLATED
            if (info.compress_type == zipfile.ZIP_DEFLATED and member.file_size <= 32 * 1024 * 1024
                    and name.endswith((".bundle", ".dex", ".so"))):
                dest.writestr(info, src.read(member), compresslevel=9)
                continue
            with src.open(member) as f, dest.open(info, "w") as out:
                shutil.copyfileobj(f, out, 1024 * 256)
print(args.abi, args.out.stat().st_size)
