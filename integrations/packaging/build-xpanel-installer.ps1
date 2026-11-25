param(
  [Parameter(Mandatory=$true)][string]$BuildRoot,
  [string]$ToolRoot = '',
  [string]$BuildPython = '',
  [string]$XPanelSourceRoot = ''
)
$ErrorActionPreference='Stop'
$productRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskRoot=[IO.Path]::GetFullPath($BuildRoot)
if(-not $taskRoot.StartsWith($productRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Keep the installer build inside the owning repository.'}
if(-not $ToolRoot){$ToolRoot=Join-Path $env:USERPROFILE '.platformio\packages\tool-esptoolpy'}
if(-not $BuildPython){$BuildPython=Join-Path $productRoot '.venv-helper-build\Scripts\python.exe'}
$toolRootPath=[IO.Path]::GetFullPath($ToolRoot)
$entry=Join-Path $toolRootPath 'esptool.py'
if(-not(Test-Path -LiteralPath $entry) -or -not(Test-Path -LiteralPath $BuildPython)){throw 'The approved local esptool source and existing helper build environment are required. No download or installation is attempted.'}
$stubSource=if($XPanelSourceRoot){Join-Path $XPanelSourceRoot 'third_party\esptool-legacy-flasher-stub\esptool-legacy-flasher-stub-v1.11.1-source.zip'}else{Join-Path $productRoot 'halow-bridge\xpanel-tools\esptool-legacy-flasher-stub-v1.11.1-source.zip'}
if(-not(Test-Path -LiteralPath $stubSource -PathType Leaf)){throw 'The matching approved Espressif v1.11.1 corresponding source must be preserved before packaging. No download is attempted.'}
if((Get-FileHash -LiteralPath $stubSource -Algorithm SHA256).Hash.ToLowerInvariant() -ne '8204880d9ca81967b076c2c536f8ad311305db6adf22ba980227a4ce39cefbdc'){throw 'The matching flasher-stub source archive differs from its approved provenance.'}
$free=(Get-PSDrive -Name ([IO.Path]::GetPathRoot($taskRoot).Substring(0,1))).Free
if($free -lt 1073741824){throw 'At least 1 GiB free space is required for the installer build.'}
$ownerPath=Join-Path $taskRoot 'TASK-OWNERSHIP.json'
if(Test-Path -LiteralPath $taskRoot){
  if(-not(Test-Path -LiteralPath $ownerPath)){throw "Preserving existing directory of unverified ownership: $taskRoot"}
  $owner=Get-Content -LiteralPath $ownerPath -Raw -Encoding UTF8|ConvertFrom-Json
  if($owner.purpose -ne 'xpanel-esptool-installer-build' -or $owner.source -ne $toolRootPath){throw 'Existing installer output belongs to another build.'}
}else{New-Item -ItemType Directory -Path $taskRoot | Out-Null}
@{purpose='xpanel-esptool-installer-build';source=$toolRootPath;paths=@($taskRoot);disposition='Task-owned output: preserve executable/source/notices, then clean this exact directory'}|ConvertTo-Json -Depth 4|Set-Content -LiteralPath $ownerPath -Encoding UTF8
$dist=Join-Path $taskRoot 'dist';$work=Join-Path $taskRoot 'work';$spec=Join-Path $taskRoot 'spec';$cache=Join-Path $taskRoot 'cache'
foreach($directory in @($dist,$work,$spec,$cache)){New-Item -ItemType Directory -Path $directory -Force|Out-Null}
$previousCache=$env:PYINSTALLER_CONFIG_DIR;$env:PYINSTALLER_CONFIG_DIR=$cache
try{
  $stubJson=Join-Path $toolRootPath 'esptool\targets\stub_flasher\1\esp32.json'
  $stubReadme=Join-Path $toolRootPath 'esptool\targets\stub_flasher\1\README.md'
  $pyi=@('--noconfirm','--onefile','--console','--name','esptool','--distpath',$dist,'--workpath',$work,'--specpath',$spec,'--paths',$toolRootPath,'--paths',(Join-Path $toolRootPath '_contrib'),'--collect-submodules','esptool','--add-data',($stubJson+';esptool/targets/stub_flasher/1'),'--add-data',($stubReadme+';esptool/targets/stub_flasher/1'),'--hidden-import','intelhex','--hidden-import','reedsolo',$entry)
  & $BuildPython -B -m PyInstaller @pyi
  if($LASTEXITCODE -ne 0){throw 'Offline PyInstaller esptool build failed.'}
}finally{$env:PYINSTALLER_CONFIG_DIR=$previousCache}
$exe=Join-Path $dist 'esptool.exe'
& $exe version
if($LASTEXITCODE -ne 0){throw 'The separate esptool executable failed its packaged version check.'}
$sourceZip=Join-Path $dist 'esptool-4.11.0-source.zip'
$license=Join-Path $dist 'esptool-LICENSE.txt'
Copy-Item -LiteralPath (Join-Path $toolRootPath 'LICENSE') -Destination $license
Copy-Item -LiteralPath (Join-Path $productRoot 'halow-bridge\pyserial-LICENSE.txt') -Destination (Join-Path $dist 'pyserial-LICENSE.txt')
$archiveCode=@'
import sys,zipfile
from pathlib import Path
root=Path(sys.argv[1]);target=Path(sys.argv[2]);licenses=Path(sys.argv[3])
with zipfile.ZipFile(target,'w',zipfile.ZIP_DEFLATED) as archive:
    for path in sorted(root.rglob('*')):
        relative=path.relative_to(root)
        if not path.is_file() or any(p in ('.git','.github','__pycache__','_contrib') for p in relative.parts) or path.suffix in ('.pyc','.pyo'):
            continue
        if 'stub_flasher' in relative.parts and path.suffix=='.json' and relative.as_posix()!='esptool/targets/stub_flasher/1/esp32.json':
            continue
        archive.write(path,relative.as_posix())
for path in (root/'_contrib').rglob('*'):
    if path.is_file() and ('license' in path.name.lower() or 'license' in str(path.parent).lower() or path.name=='METADATA'):
        output=licenses/path.relative_to(root/'_contrib');output.parent.mkdir(parents=True,exist_ok=True);output.write_bytes(path.read_bytes())
'@
$archiveCode | & $BuildPython -B - $toolRootPath $sourceZip (Join-Path $dist 'licenses')
if($LASTEXITCODE -ne 0){throw 'Preserving installer source and notices failed.'}
Copy-Item -LiteralPath $stubSource -Destination (Join-Path $dist 'esptool-legacy-flasher-stub-v1.11.1-source.zip')
@{product='xpanel-installer';tool='esptool';version='4.11.0';license='GPL-2.0-or-later';separateProcess=$true;executableSha256=(Get-FileHash -LiteralPath $exe).Hash.ToLowerInvariant();sourceSha256=(Get-FileHash -LiteralPath $sourceZip).Hash.ToLowerInvariant();flasherStubSource='https://github.com/espressif/esptool-legacy-flasher-stub/releases/tag/v1.11.1';correspondingStubSourceIncluded=$true;stubScope='ESP32 legacy stub1 only'}|ConvertTo-Json -Depth 4|Set-Content -LiteralPath (Join-Path $dist 'SOURCE_MANIFEST.json') -Encoding UTF8
Write-Output "Separate installer ready: $exe"
Write-Output "Task-owned installer staging retained for coordinating cleanup: $taskRoot"
