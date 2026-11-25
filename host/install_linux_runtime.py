"""Prepare XPanel TLS from the existing hashed, offline Linux wheels."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import venv


def inputs(root, architecture=None, tools_root=None):
    architecture = architecture or platform.machine()
    architecture = {"AMD64": "x86_64", "arm64": "aarch64"}.get(architecture, architecture)
    if architecture not in ("x86_64", "aarch64"):
        raise ValueError("This package includes x86_64 and aarch64 Linux panel runtimes.")
    power_root = root.parent / "power-helper"
    folder = power_root / "linux-runtime" / ("linux-" + architecture + "-cp312")
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("python") != "3.12" or manifest.get("architecture") != architecture:
        raise ValueError("The bundled panel runtime does not match this platform.")
    selected = {p["name"].lower(): p for p in manifest["packages"] if p["name"].lower() in {"pip", "cryptography", "cffi", "pycparser"}}
    if set(selected) != {"pip", "cryptography", "cffi", "pycparser"}:
        raise ValueError("The complete offline panel TLS runtime is required.")
    for item in selected.values():
        filename = item["file"]
        if Path(filename).name != filename or "/" in filename or "\\" in filename or not filename.endswith(".whl"):
            raise ValueError("Invalid bundled wheel path.")
        path = folder / filename
        if path.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest() != item["sha256"]:
            raise ValueError("The bundled panel runtime failed verification: " + filename)
    tools = tools_root or root / "xpanel-tools"
    source = json.loads((tools / "SOURCE_MANIFEST.json").read_text(encoding="utf-8-sig"))
    if source.get("product") != "xpanel-portable-installer" or not source.get("correspondingStubSourceIncluded"):
        raise ValueError("The portable panel installer is incomplete.")
    entries = source.get("files")
    required = {"esptool.py", "esptool/__init__.py", "esptool/targets/stub_flasher/1/esp32.json", "_contrib/serial/__init__.py", "_contrib/intelhex/__init__.py", "esptool-legacy-flasher-stub-v1.11.1-source.zip"}
    if not isinstance(entries, list) or not required.issubset({p.get("path") for p in entries if isinstance(p, dict)}):
        raise ValueError("The portable panel installer is incomplete.")
    for entry in entries:
        original = tools / entry["path"]
        path = original.resolve()
        if not path.is_relative_to(tools.resolve()) or original.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest() != entry["sha256"]:
            raise ValueError("The portable panel installer failed verification.")
    return folder, selected


def install(root, destination):
    if sys.platform != "linux" or platform.python_implementation() != "CPython" or sys.version_info[:2] != (3, 12):
        raise ValueError("Use the package's supported CPython 3.12 Linux environment.")
    libc, version = platform.libc_ver()
    if libc != "glibc" or tuple(map(int, version.split(".")[:2])) < (2, 34):
        raise ValueError("The bundled panel TLS wheels require glibc 2.34 or newer.")
    folder, packages = inputs(root)
    if destination.exists() or destination.is_symlink():
        raise ValueError("Preserving an existing panel runtime: " + str(destination))
    venv.EnvBuilder(with_pip=False, symlinks=True).create(destination)
    python = destination / "bin/python"
    lock = destination / "xpanel-runtime.lock"
    lock.write_text("\n".join(f"{p['name']}=={p['version']} --hash=sha256:{p['sha256']}" for name, p in packages.items() if name != "pip") + "\n", encoding="utf-8")
    environment = {k: v for k, v in os.environ.items() if not k.startswith(("PYTHON", "PIP_"))}
    environment["PYTHONDONTWRITEBYTECODE"] = "1"
    bootstrap = 'import runpy,sys;sys.path.insert(0,sys.argv.pop(1));runpy.run_module("pip",run_name="__main__")'
    subprocess.run([str(python), "-I", "-c", bootstrap, str(folder / packages["pip"]["file"]), "--isolated", "install", "--no-index", "--no-deps", "--only-binary=:all:", "--require-hashes", "--find-links", str(folder), "-r", str(lock)], env=environment, check=True)
    subprocess.run([str(python), "-I", "-c", "from cryptography import x509;from cryptography.hazmat.primitives.asymmetric import ec;ec.generate_private_key(ec.SECP256R1());print('XPanel TLS runtime ready')"], env=environment, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--destination", required=True, type=Path)
    parser.add_argument("--config", type=Path)
    parser.add_argument("--install", action="store_true")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    if args.install:
        install(root, args.destination)
    else:
        specification = importlib.util.spec_from_file_location("power_runtime_selection", root.parent / "power-helper/install_linux_runtime.py")
        module = importlib.util.module_from_spec(specification)
        specification.loader.exec_module(module)
        python = module.selected_python(args.config or Path("/etc/xtoc-server/xtoc-server.env"))
        subprocess.run([python, "-I", str(Path(__file__).resolve()), "--install", "--destination", str(args.destination)], check=True)
