# PlatformIO pre-build hook: identify the exact local firmware source bundle.
Import("env")
from pathlib import Path
import hashlib
root=Path(env["PROJECT_DIR"])
inputs=[root/"platformio.ini",root/"firmware/partitions.csv",root/"firmware/scripts/build_identity.py"]
for folder in ("firmware/src","firmware/include","firmware/lib"):
    inputs.extend(p for p in (root/folder).rglob("*") if p.is_file() and p.name!="build_identity.h")
hash_value=hashlib.sha256()
for path in sorted(inputs,key=lambda p:p.relative_to(root).as_posix()):
    hash_value.update(path.relative_to(root).as_posix().encode()+b"\0"+path.read_bytes()+b"\0")
identity=hash_value.hexdigest()[:24]
header=root/"firmware/include/build_identity.h"
content='#pragma once\n#define XPANEL_BUILD_ID "'+identity+'"\n'
if not header.is_file() or header.read_text()!=content:
    header.write_text(content)
