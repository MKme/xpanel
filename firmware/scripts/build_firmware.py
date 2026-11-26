"""Build using installed ESP32 tools only; package firmware without accessing a device."""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
VERSION = "0.1.0"
BOARDS = {"cyd-ili9341": "CYD 2.8 inch ILI9341", "cyd-st7789": "CYD 2.8 inch ST7789 revision"}
HOME = Path(os.environ.get("PLATFORMIO_CORE_DIR", str(Path.home() / ".platformio")))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def local_tools():
    required = [HOME / "platforms/espressif32@6.9.0/platform.json",
                HOME / "packages/framework-arduinoespressif32/package.json",
                HOME / "packages/toolchain-xtensa-esp32/package.json",
                HOME / "packages/tool-esptoolpy@1.40501.0/esptool.py"]
    missing = [str(p) for p in required if not p.is_file()]
    if missing:
        raise SystemExit("Offline ESP32 toolchain is incomplete; no download attempted: " + ", ".join(missing))
    pio = HOME / "penv/Scripts/pio.exe"
    python = HOME / "penv/Scripts/python.exe"
    if not pio.is_file():
        found = shutil.which("pio")
        if not found:
            raise SystemExit("Installed PlatformIO executable not found; no installation attempted")
        pio = Path(found)
    if not python.is_file():
        python = Path(sys.executable)
    return pio, python, required[-1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", action="store_true")
    parser.add_argument("--package-only", action="store_true")
    parser.add_argument("--board", choices=list(BOARDS), action="append")
    parser.add_argument("--build-dir", type=Path, help="Owned local build output; defaults to PLATFORMIO_BUILD_DIR or .pio/build")
    args = parser.parse_args()
    boards = args.board or list(BOARDS)
    pio, python, esptool = local_tools()
    free = shutil.disk_usage(ROOT).free
    if free < 1024 * 1024 * 1024:
        raise SystemExit("At least 1 GiB free space is required for the task-owned build")
    build_root = (args.build_dir or Path(os.environ.get("PLATFORMIO_BUILD_DIR", str(ROOT / ".pio/build")))).resolve()
    env = dict(os.environ, PLATFORMIO_SETTING_ENABLE_TELEMETRY="no", PLATFORMIO_SETTING_CHECK_PLATFORMIO_INTERVAL="0")
    env["PLATFORMIO_BUILD_DIR"] = str(build_root)
    if not args.package_only:
        command = [str(pio), "run"]
        for board in boards:
            command += ["-e", board]
        subprocess.run(command, cwd=ROOT, env=env, check=True)
    if not (args.package or args.package_only):
        return
    release_root = ROOT / "firmware/releases"
    release_root.mkdir(parents=True, exist_ok=True)
    identity_header=(ROOT / "firmware/include/build_identity.h").read_text()
    build_id=re.search(r'XPANEL_BUILD_ID "([a-f0-9]{24})"',identity_header).group(1)
    manifest = {"product": "xpanel", "version": VERSION, "buildId": build_id, "chip": "esp32", "flashSize": 4194304,
                "configurationRange": {"offset": 0x9000, "size": 0x5000, "preserve": True},
                "defaultFlashMode": "segments", "boards": [], "licenses": []}
    license_dir=release_root / "licenses"
    license_dir.mkdir(exist_ok=True)
    for name, source in [("TFT_eSPI-LICENSE.txt", ROOT / "firmware/lib/TFT_eSPI/license.txt"), ("TFT_eSPI-PROVENANCE.json", ROOT / "firmware/lib/TFT_eSPI/PROVENANCE.json")]:
        destination=license_dir/name
        shutil.copyfile(source,destination)
        manifest["licenses"].append({"path":destination.relative_to(release_root).as_posix(),"sha256":digest(destination),"size":destination.stat().st_size})
    for board in boards:
        build = build_root / board
        output = release_root / VERSION / board
        output.mkdir(parents=True, exist_ok=True)
        sources = [(0x1000, build / "bootloader.bin"), (0x8000, build / "partitions.bin"),
                   (0xE000, HOME / "packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin"),
                   (0x10000, build / "firmware.bin")]
        segments = []
        for offset, source in sources:
            if not source.is_file():
                raise SystemExit("Missing compiled firmware input: " + str(source))
            destination = output / source.name
            shutil.copyfile(source, destination)
            segments.append({"offset": offset, "path": destination.relative_to(release_root).as_posix(),
                             "size": destination.stat().st_size, "sha256": digest(destination)})
        merged = release_root / VERSION / ("xpanel-" + board + ".bin")
        command = [str(python), str(esptool), "--chip", "esp32", "merge_bin", "--flash_mode", "dio", "--flash_freq", "40m", "--flash_size", "4MB", "-o", str(merged)]
        for segment in segments:
            command += [hex(segment["offset"]), str(release_root / segment["path"])]
        subprocess.run(command, cwd=ROOT, env=env, check=True)
        manifest["boards"].append({"id": board, "name": BOARDS[board], "buildId": build_id, "segments": segments,
                                   "merged": {"path": merged.relative_to(release_root).as_posix(), "offset": 0,
                                              "firstInstallOnly": True, "size": merged.stat().st_size, "sha256": digest(merged)}})
    path = release_root / "manifest.json"
    path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"ok": True, "manifest": str(path), "boards": boards, "noDeviceAccess": True}))


if __name__ == "__main__":
    main()
