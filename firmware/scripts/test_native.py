"""Compile and execute the portable firmware guards using an installed C++ compiler."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
ROOT=Path(__file__).resolve().parents[2]
compiler=shutil.which("g++") or shutil.which("clang++")
if not compiler:
    raise SystemExit("An existing native C++ compiler is required; no installation attempted")
output=ROOT/".pio/native-tests"
output.mkdir(parents=True,exist_ok=True)
executable=output/("panel-model-test.exe" if sys.platform=="win32" else "panel-model-test")
subprocess.run([compiler,"-std=c++17","-Wall","-Wextra","-Werror","-I",str(ROOT/"firmware/include"),str(ROOT/"firmware/tests/panel_model_test.cpp"),"-o",str(executable)],check=True,cwd=ROOT)
result=subprocess.run([str(executable)],check=True,capture_output=True,text=True,cwd=ROOT)
report={"ok":True,"suite":"portable firmware model","checks":["three-point touch calibration including axis inversion","degenerate calibration rejected","four action hit regions and boundaries","valid profile and action allowlists","stale-source/link/pairing action guards","millisecond timer wraparound","seven-role Prev/Next wraparound and nonoverlapping navigation targets","underlying observation age independent of polling","verified RGB/inversion retained through AUTO on unknown LCD"],"stdout":result.stdout.strip(),"scope":"Native model tests; physical display/touch, Wi-Fi and TLS require real-device acceptance"}
(output/"results.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf-8")
print(result.stdout,end="")
