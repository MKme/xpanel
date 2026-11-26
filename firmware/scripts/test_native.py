"""Compile portable firmware guards with installed tools into a new task-owned output."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import uuid
ROOT=Path(__file__).resolve().parents[2]
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("--output-dir", default=os.environ.get("XPANEL_NATIVE_TEST_OUTPUT"))
args=parser.parse_args()
compiler=shutil.which("g++") or shutil.which("clang++")
if not compiler:
    raise SystemExit("An existing native C++ compiler is required; no installation attempted")
output=Path(args.output_dir).resolve() if args.output_dir else ROOT/".test-output"/("native-"+uuid.uuid4().hex)
if output.exists() and (not output.is_dir() or any(output.iterdir())):
    raise SystemExit("Native test output must be a new or inspected empty task-owned directory: "+str(output))
output.mkdir(parents=True,exist_ok=True)
(output/"ownership.json").write_text(json.dumps({"owner":"xpanel-native-test","purpose":"Disposable compiled model and compact results","root":str(output)},indent=2)+"\n",encoding="utf-8")
print("XPANEL_NATIVE_TEST_OUTPUT="+str(output),flush=True)
executable=output/("panel-model-test.exe" if sys.platform=="win32" else "panel-model-test")
subprocess.run([compiler,"-std=c++17","-Wall","-Wextra","-Werror","-I",str(ROOT/"firmware/include"),str(ROOT/"firmware/tests/panel_model_test.cpp"),"-o",str(executable)],check=True,cwd=ROOT)
result=subprocess.run([str(executable)],check=True,capture_output=True,text=True,cwd=ROOT)
report={"ok":True,"suite":"portable firmware model","output":str(output),"checks":["three-point touch calibration including axis inversion","degenerate calibration rejected","four action hit regions and boundaries","valid profile and action allowlists","stale-source/link/pairing action guards","millisecond timer wraparound","seven-role Prev/Next and nonoverlapping navigation targets","underlying observation age independent of polling","verified RGB/inversion retained through AUTO on unknown LCD","offline map bounds and last-known/current GPS distinction"],"stdout":result.stdout.strip(),"scope":"Portable guards; physical acceptance remains in the product release"}
(output/"results.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf-8")
print(result.stdout,end="")
