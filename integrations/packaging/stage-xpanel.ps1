param(
  [Parameter(Mandatory=$true)][string]$Destination,
  [string]$XPanelSourceRoot = '',
  [string]$PortableToolsDestination = '',
  [string]$ToolRoot = '',
  [string]$SerialSourceRoot = ''
)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
$productRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$target=[IO.Path]::GetFullPath($(if([IO.Path]::IsPathRooted($Destination)){$Destination}else{Join-Path $productRoot $Destination}))
if(-not $target.StartsWith($productRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Keep XPanel staging inside the owning product repository.'}
if($XPanelSourceRoot){
  $source=[IO.Path]::GetFullPath((Join-Path $XPanelSourceRoot 'firmware\releases'))
}else{
  $source=Join-Path $productRoot 'halow-bridge\xpanel-firmware'
  if(-not(Test-Path -LiteralPath (Join-Path $source 'manifest.json'))){$source=Join-Path $productRoot 'helper-bins\halow-bridge\xpanel-firmware'}
}
$manifestPath=Join-Path $source 'manifest.json'
if(-not(Test-Path -LiteralPath $manifestPath -PathType Leaf)){throw 'Provide -XPanelSourceRoot pointing to the maintained local xpanel repository or include the already bundled XPanel resources. No download is attempted.'}
$manifest=Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if($manifest.product -ne 'xpanel' -or $manifest.buildId -notmatch '^[a-f0-9]{24}$' -or -not $manifest.boards){throw 'Invalid XPanel firmware identity.'}
$relativeFiles=@('manifest.json')
foreach($board in $manifest.boards){
  if($board.id -notin @('cyd-ili9341','cyd-st7789') -or $board.buildId -ne $manifest.buildId -or -not $board.segments){throw 'Unsupported or mismatched XPanel board firmware.'}
  $ranges=@()
  foreach($segment in $board.segments){
    $relative=[string]$segment.path
    $file=[IO.Path]::GetFullPath((Join-Path $source $relative))
    if(-not $file.StartsWith($source+'\',[StringComparison]::OrdinalIgnoreCase) -or -not(Test-Path -LiteralPath $file -PathType Leaf)){throw 'Missing or unsafe XPanel firmware path.'}
    $item=Get-Item -LiteralPath $file
    if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'XPanel firmware inputs must be regular files.'}
    $start=[long]$segment.offset;$end=$start+$item.Length
    if($start -lt 0 -or $end -gt 4194304 -or ($start -lt 57344 -and $end -gt 36864)){throw 'XPanel firmware segment would overwrite saved settings or exceed flash.'}
    foreach($range in $ranges){if($start -lt $range.end -and $end -gt $range.start){throw 'XPanel firmware segments overlap.'}}
    $ranges+=@{start=$start;end=$end}
    if($item.Length -ne $segment.size -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $segment.sha256){throw 'XPanel firmware integrity verification failed.'}
    $relativeFiles+=$relative
  }
  if($board.merged){
    $relative=[string]$board.merged.path;$file=[IO.Path]::GetFullPath((Join-Path $source $relative))
    if(-not $file.StartsWith($source+'\',[StringComparison]::OrdinalIgnoreCase) -or -not(Test-Path -LiteralPath $file -PathType Leaf)){throw 'Missing merged XPanel first-install image.'}
    if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $board.merged.sha256){throw 'Merged XPanel image failed integrity verification.'}
    $relativeFiles+=$relative
  }
}
foreach($notice in $manifest.licenses){
  $relative=[string]$notice.path;$file=[IO.Path]::GetFullPath((Join-Path $source $relative))
  if(-not $file.StartsWith($source+'\',[StringComparison]::OrdinalIgnoreCase) -or -not(Test-Path -LiteralPath $file -PathType Leaf)){throw 'Missing XPanel third-party notice.'}
  if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $notice.sha256){throw 'XPanel third-party notice failed integrity verification.'}
  $relativeFiles+=$relative
}
foreach($relative in ($relativeFiles | Select-Object -Unique)){
  $inputFile=Join-Path $source $relative;$outputFile=Join-Path $target $relative
  if((Test-Path -LiteralPath $outputFile) -and (Get-FileHash -LiteralPath $inputFile).Hash -ne (Get-FileHash -LiteralPath $outputFile).Hash){throw "Preserving different existing XPanel resources: $outputFile. Choose a new task-owned staging destination."}
  if(-not(Test-Path -LiteralPath $outputFile)){New-Item -ItemType Directory -Path (Split-Path $outputFile -Parent) -Force | Out-Null;Copy-Item -LiteralPath $inputFile -Destination $outputFile}
}
Write-Output "Staged XPanel $($manifest.version) build $($manifest.buildId): $target"
if($PortableToolsDestination){
  $toolsTarget=[IO.Path]::GetFullPath($PortableToolsDestination)
  if(-not $toolsTarget.StartsWith($productRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Keep portable installer staging inside the owning repository.'}
  if(-not $ToolRoot){$ToolRoot=Join-Path $env:USERPROFILE '.platformio\packages\tool-esptoolpy'}
  if(-not $SerialSourceRoot){$SerialSourceRoot=Join-Path $productRoot '.venv-helper-build\Lib\site-packages\serial'}
  $stubArchive=if($XPanelSourceRoot){Join-Path $XPanelSourceRoot 'third_party\esptool-legacy-flasher-stub\esptool-legacy-flasher-stub-v1.11.1-source.zip'}else{Join-Path $productRoot 'halow-bridge\xpanel-tools\esptool-legacy-flasher-stub-v1.11.1-source.zip'}
  if(-not(Test-Path -LiteralPath $stubArchive) -or (Get-FileHash -LiteralPath $stubArchive).Hash.ToLowerInvariant() -ne '8204880d9ca81967b076c2c536f8ad311305db6adf22ba980227a4ce39cefbdc'){throw 'The matching approved flasher-stub source is required for portable packaging.'}
  $toolInputs=@()
  foreach($name in @('esptool.py','LICENSE')){$toolInputs+=@{source=(Join-Path $ToolRoot $name);relative=$name}}
  foreach($item in Get-ChildItem -LiteralPath (Join-Path $ToolRoot 'esptool') -Recurse -File){
    $relative=$item.FullName.Substring(([IO.Path]::GetFullPath($ToolRoot)).Length+1).Replace('\','/')
    if($relative -match '/__pycache__/|/\.github/' -or $item.Extension -in @('.pyc','.pyo')){continue}
    if($item.Extension -eq '.py' -or $relative -eq 'esptool/targets/stub_flasher/1/esp32.json' -or $relative -eq 'esptool/targets/stub_flasher/1/README.md'){$toolInputs+=@{source=$item.FullName;relative=$relative}}
  }
  foreach($dependency in @(@{source=(Join-Path $ToolRoot '_contrib\intelhex');target='_contrib/intelhex'},@{source=$SerialSourceRoot;target='_contrib/serial'})){
    if(-not(Test-Path -LiteralPath $dependency.source -PathType Container)){throw 'An established portable installer dependency is missing. No download is attempted.'}
    foreach($item in Get-ChildItem -LiteralPath $dependency.source -Recurse -File -Filter '*.py'){
      if($item.FullName -match '[\\/]__pycache__[\\/]'){continue}
      $relative=$item.FullName.Substring(([IO.Path]::GetFullPath($dependency.source)).Length+1).Replace('\','/')
      $toolInputs+=@{source=$item.FullName;relative=($dependency.target+'/'+$relative)}
    }
  }
  $serialLicense=Join-Path (Split-Path $SerialSourceRoot -Parent) 'pyserial-3.5.dist-info\LICENSE.txt'
  if(-not(Test-Path -LiteralPath $serialLicense)){$serialLicense=Join-Path $productRoot 'halow-bridge\pyserial-LICENSE.txt'}
  if(-not(Test-Path -LiteralPath $serialLicense)){throw 'The established pyserial license is required.'}
  $toolInputs+=@{source=$serialLicense;relative='_contrib/pyserial-LICENSE.txt'}
  $toolInputs+=@{source=$stubArchive;relative='esptool-legacy-flasher-stub-v1.11.1-source.zip'}
  $toolFiles=@()
  foreach($inputEntry in $toolInputs){
    $item=Get-Item -LiteralPath $inputEntry.source
    if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Portable installer inputs must be regular files.'}
    $outputFile=Join-Path $toolsTarget $inputEntry.relative
    $hash=(Get-FileHash -LiteralPath $item.FullName).Hash.ToLowerInvariant()
    if((Test-Path -LiteralPath $outputFile) -and (Get-FileHash -LiteralPath $outputFile).Hash.ToLowerInvariant() -ne $hash){throw "Preserving different portable installer input: $outputFile"}
    if(-not(Test-Path -LiteralPath $outputFile)){New-Item -ItemType Directory -Path (Split-Path $outputFile -Parent) -Force|Out-Null;Copy-Item -LiteralPath $item.FullName -Destination $outputFile}
    $toolFiles+=@{path=$inputEntry.relative;sha256=$hash;size=$item.Length}
  }
  @{product='xpanel-portable-installer';tool='esptool';version='4.11.0';license='GPL-2.0-or-later';stubScope='ESP32 legacy stub1 only';correspondingStubSourceIncluded=$true;nativeModulesIncluded=$false;files=$toolFiles}|ConvertTo-Json -Depth 6|Set-Content -LiteralPath (Join-Path $toolsTarget 'SOURCE_MANIFEST.json') -Encoding UTF8
  Write-Output "Staged portable XPanel installer with $($toolFiles.Count) verified files: $toolsTarget"
}
