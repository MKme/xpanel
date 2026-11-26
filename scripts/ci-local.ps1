param(
  [string]$Python='python',
  [string]$OutputDirectory='',
  [string]$XtocRoot='',
  [string]$XcomRoot='',
  [switch]$SkipFirmwareBuild,
  [switch]$KeepWork
)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$runId=[Guid]::NewGuid().ToString('n')
if(-not $OutputDirectory){$OutputDirectory=Join-Path $root ('.local-ci\'+$runId)}
$runRoot=[IO.Path]::GetFullPath($OutputDirectory)
if(Test-Path -LiteralPath $runRoot){throw 'CI output must be new. Existing output is preserved; choose another OutputDirectory.'}
$drive=Get-PSDrive -PSProvider FileSystem | Where-Object { $runRoot.StartsWith($_.Root,[StringComparison]::OrdinalIgnoreCase) } | Sort-Object { $_.Root.Length } -Descending | Select-Object -First 1
if($drive -and $drive.Free -lt 2GB){throw 'At least2 GiB free space is required for local CI.'}
New-Item -ItemType Directory -Path $runRoot | Out-Null
$work=Join-Path $runRoot 'work'
New-Item -ItemType Directory -Path $work | Out-Null
$ownerFile=Join-Path $work 'CI-OWNERSHIP.json'
@{owner='xpanel-local-ci';runId=$runId;path=$work;created=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath $ownerFile
$results=New-Object System.Collections.Generic.List[object]
$priorPythonPath=$env:PYTHONPATH
$priorHostOutput=$env:XPANEL_TEST_OUTPUT
$priorNativeOutput=$env:XPANEL_NATIVE_TEST_OUTPUT
$priorTemp=$env:TEMP
$priorTmp=$env:TMP
$temporary=Join-Path $work 'temp'
New-Item -ItemType Directory -Path $temporary | Out-Null
$env:TEMP=$temporary
$env:TMP=$temporary
$priorBytecode=$env:PYTHONDONTWRITEBYTECODE
$priorBuildDirectory=$env:PLATFORMIO_BUILD_DIR
$priorLibraryDirectory=$env:PLATFORMIO_LIBDEPS_DIR
$env:PYTHONDONTWRITEBYTECODE='1'
$env:PLATFORMIO_BUILD_DIR=Join-Path $work 'firmware-build'
$env:PLATFORMIO_LIBDEPS_DIR=Join-Path $work 'firmware-local-libs'
$env:PYTHONPATH=Join-Path $root 'host'
$env:XPANEL_TEST_OUTPUT=Join-Path $work 'host-identities'
$env:XPANEL_NATIVE_TEST_OUTPUT=Join-Path $work 'native'
function Invoke-CiStep([string]$Name,[string]$Executable,[string[]]$Arguments,[string]$Directory){
  $log=Join-Path $runRoot ($Name+'.log')
  $timer=[Diagnostics.Stopwatch]::StartNew()
  Push-Location $Directory
  try {
    $priorAction=$ErrorActionPreference
    $ErrorActionPreference='Continue'
    try { & $Executable @Arguments 2>&1 | Tee-Object -FilePath $log | Out-Host; $code=$LASTEXITCODE }
    finally { $ErrorActionPreference=$priorAction }
  } finally { Pop-Location; $timer.Stop() }
  $results.Add([pscustomobject]@{name=$Name;exitCode=$code;seconds=[Math]::Round($timer.Elapsed.TotalSeconds,2);log=$log})
  if($code -ne 0){throw "$Name failed. Evidence is preserved in $runRoot"}
}
$success=$false
try {
  if(-not $SkipFirmwareBuild){Invoke-CiStep 'firmware-both-profiles' $Python @('-B','firmware/scripts/build_firmware.py') $root}
  else {$results.Add([pscustomobject]@{name='firmware-both-profiles';state='explicitly skipped; distributed source fingerprint and every binary hash are still mandatory'})}
  Invoke-CiStep 'host-auth-protocol-and-release' $Python @('-B','-m','unittest','discover','-s','tests','-v') $root
  Invoke-CiStep 'native-touch-render-reconnect-guards' $Python @('-B','firmware/scripts/test_native.py') $root
  if($XtocRoot){
    $xtocWeb=Join-Path ([IO.Path]::GetFullPath($XtocRoot)) 'xtoc-web'
    if(-not(Test-Path -LiteralPath (Join-Path $xtocWeb 'node_modules'))){throw 'Use the existing locally installed XTOC dependencies; CI never installs packages.'}
    Invoke-CiStep 'xtoc-panel-model-and-browser' 'npm.cmd' @('run','test:panels') $xtocWeb
    Invoke-CiStep 'xtoc-typescript' 'npx.cmd' @('--no-install','tsc','-p','tsconfig.app.json','--noEmit','--incremental','false') $xtocWeb
  }
  if($XcomRoot){
    $xcomWeb=Join-Path ([IO.Path]::GetFullPath($XcomRoot)) 'xcom'
    if(-not(Test-Path -LiteralPath (Join-Path $xcomWeb 'node_modules'))){throw 'Use the existing locally installed XCOM dependencies; CI never installs packages.'}
    Invoke-CiStep 'xcom-panel-security-model-and-browser' 'npm.cmd' @('run','test:panels') $xcomWeb
  }
  if($XtocRoot -or $XcomRoot){
    $arguments=@('-B','scripts/check_app_integration.py')
    if($XtocRoot){$arguments+=@('--xtoc',$XtocRoot)}
    if($XcomRoot){$arguments+=@('--xcom',$XcomRoot)}
    Invoke-CiStep 'maintained-source-copy-parity' $Python $arguments $root
  }
  $success=$true
} finally {
  $env:PYTHONPATH=$priorPythonPath
  $env:XPANEL_TEST_OUTPUT=$priorHostOutput
  $env:XPANEL_NATIVE_TEST_OUTPUT=$priorNativeOutput
  $env:PYTHONDONTWRITEBYTECODE=$priorBytecode
  $env:TEMP=$priorTemp
  $env:TMP=$priorTmp
  $env:PLATFORMIO_BUILD_DIR=$priorBuildDirectory
  $env:PLATFORMIO_LIBDEPS_DIR=$priorLibraryDirectory
  $manifest=Get-Content -LiteralPath (Join-Path $root 'firmware/releases/manifest.json') -Raw | ConvertFrom-Json
  $report=[ordered]@{schema='xpanel-local-ci.v1';ok=$success;runId=$runId;firmwareBuildId=$manifest.buildId;completedAt=[DateTime]::UtcNow.ToString('o');steps=$results;output=$runRoot;work=$work;workDisposition='retained';appCheckouts=@{xtoc=[bool]$XtocRoot;xcom=[bool]$XcomRoot};actions='local only; no GitHub workflow or dependency download'}
  if($success -and -not $KeepWork){
    # Remove only this run's generated trust identities/native test executable.
    # A supplied output directory is never cleared or reused.
    $resolved=[IO.Path]::GetFullPath((Get-Item -LiteralPath $work).FullName)
    $owned=Get-Content -LiteralPath $ownerFile -Raw | ConvertFrom-Json
    $reparse=@(Get-ChildItem -LiteralPath $work -Recurse -Force | Where-Object {($_.Attributes -band [IO.FileAttributes]::ReparsePoint)-ne 0})
    if($resolved -cne $work -or -not $resolved.StartsWith($runRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or $owned.runId -ne $runId -or $owned.path -cne $work -or $reparse.Count){throw 'CI cleanup ownership check failed; evidence preserved.'}
    Remove-Item -LiteralPath $work -Recurse
    if(Test-Path -LiteralPath $work){throw 'CI generated work cleanup did not complete.'}
    $report.workDisposition='removed after ownership/reparse inspection; absence verified'
  }
  $report | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $runRoot 'results.json')
  Write-Host ('Local CI report: '+(Join-Path $runRoot 'results.json'))
}
if(-not $success){exit 1}
