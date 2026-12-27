# Windows PowerShell 7, current user only. Test never changes the user environment.
[CmdletBinding()]
param([ValidateSet('Install','Remove','Test','Status')][string]$Action='Status')
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$root=Join-Path $env:LOCALAPPDATA 'Hutaodog\CodexDesktopGuard'
$receipt=Join-Path $root 'install.json'
$owner='hutaodog/handoff-native:desktop-1'
$homeDir=if($env:CODEX_HOME){$env:CODEX_HOME}else{Join-Path $HOME '.codex'}
$dataDir=Join-Path $homeDir 'plugins\data\handoff-native-hutaodog-local'
$files=@('codex\desktop\server.mjs','codex\desktop\guard.mjs','codex\desktop\checkpoint.mjs','codex\statusbar\meter-reader.mjs',
    'plugins\handoff-native\lib\storage.mjs','plugins\handoff-native\lib\thresholds.mjs','LICENSE')
$localFiles=$files+@('HandoffCodex.exe','resources.txt','enabled','.owner')
$variable='CODEX_CLI_PATH'
function Get-UserCli { [Environment]::GetEnvironmentVariable($variable,'User') }
function Set-UserCli([string]$value){
    if($value){[Environment]::SetEnvironmentVariable($variable,$value,'User')}
    else{[Environment]::SetEnvironmentVariable($variable,$null,'User')}
    if((Get-UserCli) -ne $value -and ($value -or (Get-UserCli))){throw '未能核对 Windows 用户启动路径。'}
}
function Assert-Directory([string]$path){
    if((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw "保留已有的目录链接 $path"}
}
function Get-GuardRecord {
    if(-not (Test-Path -LiteralPath $root)){return}
    Assert-Directory $root
    if(-not (Test-Path -LiteralPath $receipt)){return}
    $record=Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json
    if($record.owner -ne $owner -or $record.build -notmatch '^build-[0-9a-f]{32}$'){throw '安装记录无效，已保留原设置。'}
    return $record
}
function Remove-GuardFiles([string]$path){
    Assert-Directory $path
    if([IO.File]::ReadAllText((Join-Path $path '.owner')) -ne $owner){throw '保留非本插件目录。'}
    $exe=Join-Path $path 'HandoffCodex.exe'
    [IO.File]::Delete((Join-Path $path 'enabled'))
    if(Get-Process -Name HandoffCodex -ErrorAction SilentlyContinue | Where-Object Path -eq $exe){
        Write-Output '已停用，保留当前进程正在使用的文件。完全退出 Codex 后再次运行 Remove 可清理。';return
    }
    foreach($folder in @('codex','codex\desktop','codex\statusbar','plugins','plugins\handoff-native','plugins\handoff-native\lib')){
        $sub=Join-Path $path $folder
        if(Test-Path -LiteralPath $sub){Assert-Directory $sub}
    }
    foreach($file in $localFiles){[IO.File]::Delete((Join-Path $path $file))}
    foreach($folder in @('codex\desktop','codex\statusbar','codex','plugins\handoff-native\lib','plugins\handoff-native','plugins','.')){
        $sub=[IO.Path]::GetFullPath((Join-Path $path $folder))
        if([IO.Directory]::Exists($sub) -and -not [IO.Directory]::GetFileSystemEntries($sub).Length){[IO.Directory]::Delete($sub)}
    }
}
function Show-GuardStatus {
    $record=Get-GuardRecord
    $exe=if($record){Join-Path $root ($record.build+'\HandoffCodex.exe')}
    $active=@(Get-Process -Name HandoffCodex -ErrorAction SilentlyContinue | Where-Object {$exe -and $_.Path -eq $exe})
    $connected=$false
    try{
        $beat=Get-Content -Raw -LiteralPath (Join-Path $dataDir 'desktop\service.json') | ConvertFrom-Json
        $age=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$beat.time
        $connected=($active.Count -gt 0 -and $age -ge 0 -and $age -le 12000 -and
            (Get-Process -Id $beat.pid -ErrorAction SilentlyContinue).ProcessName -eq 'node')
    }catch{}
    [pscustomobject]@{Configured=[bool]($exe -and (Get-UserCli) -eq $exe -and [IO.File]::Exists($exe));Connected=$connected;Launcher=$exe}
}
if($Action -eq 'Status'){Show-GuardStatus;return}
$old=Get-GuardRecord
$before=Get-UserCli
$previousExe=if($old){Join-Path $root ($old.build+'\HandoffCodex.exe')}
if($Action -eq 'Remove'){
    if($old -and $before -eq $previousExe){Set-UserCli $old.previous}
    if($old){[IO.File]::Delete($receipt)}
    if(Test-Path -LiteralPath $root){
        foreach($d in (Get-ChildItem -LiteralPath $root -Filter 'build-*' -Directory)){
            if($d.Name -match '^build-[0-9a-f]{32}$' -and [IO.File]::Exists((Join-Path $d.FullName '.owner'))){Remove-GuardFiles $d.FullName}
        }
    }
    Show-GuardStatus;return
}
$pkg=Get-AppxPackage -Name OpenAI.Codex | Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' | Select-Object -First 1
if(-not $pkg){throw '需要本机安装的 Windows Codex 应用。'}
$res=Join-Path $pkg.InstallLocation 'app\resources'
$node=Join-Path $res 'cua_node\bin\node.exe'
$native=Join-Path $res 'codex.exe'
if(-not ([IO.File]::Exists($node) -and [IO.File]::Exists($native))){throw '找不到 Codex 随附的 Node 和 CLI。'}
if($Action -eq 'Install'){
    if(-not [IO.File]::Exists((Join-Path $dataDir 'install.json'))){throw '请先安装 handoff-native 插件。'}
    if(($before -and $before -ne $previousExe) -or (-not $before -and [Environment]::GetEnvironmentVariable($variable,'Machine'))){throw '已保留其他程序设置的 CODEX_CLI_PATH。'}
    $null=[IO.Directory]::CreateDirectory($root);Assert-Directory $root
}
$build='build-'+[guid]::NewGuid().ToString('N')
$target=if($Action -eq 'Test'){Join-Path ([IO.Path]::GetTempPath()) $build}else{Join-Path $root $build}
$null=[IO.Directory]::CreateDirectory($target)
$exe=Join-Path $target 'HandoffCodex.exe'
[IO.File]::WriteAllText((Join-Path $target '.owner'),$owner)
$keep=$false
try{
    foreach($file in $files){
        $to=Join-Path $target $file
        $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to))
        [IO.File]::Copy((Join-Path $repo $file),$to)
    }
    [IO.File]::WriteAllText((Join-Path $target 'resources.txt'),$res)
    [IO.File]::WriteAllText((Join-Path $target 'enabled'),'1')
    $csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $csc /nologo /codepage:65001 /target:exe /platform:x64 /optimize+ "/out:$exe" (Join-Path $PSScriptRoot 'Launcher.cs')
    if($LASTEXITCODE -ne 0){throw '启动器编译失败。'}
    & $node (Join-Path $PSScriptRoot 'check.mjs') $exe $native
    if($LASTEXITCODE -ne 0){throw '启动器检查未通过，已保留原启动路径。'}
    if($Action -eq 'Test'){return}
    if((Get-UserCli) -ne $before){throw '启动路径已被修改，停止安装。'}
    $temp=Join-Path $root ($build+'.json')
    [IO.File]::WriteAllText($temp,(@{owner=$owner;build=$build;previous=$old.previous} | ConvertTo-Json))
    try{
        Set-UserCli $exe
        [IO.File]::Move($temp,$receipt,$true);$keep=$true
    }catch{
        if((Get-UserCli) -eq $exe){Set-UserCli $before}
        [IO.File]::Delete($temp);throw
    }
    # The running app server keeps its old, already loaded guard until normal
    # shutdown. An upgrade must not disable it in the middle of a user's task.
    if($old -and -not (Get-Process -Name HandoffCodex -ErrorAction SilentlyContinue | Where-Object Path -eq $previousExe)){
        Remove-GuardFiles (Join-Path $root $old.build)
    }
    Show-GuardStatus
}finally{if(-not $keep){Remove-GuardFiles $target}}
