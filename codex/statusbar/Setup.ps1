# Current-user installation. Does not write to the Codex application or change hook trust.
[CmdletBinding()]
param([ValidateSet('Install','Remove','Start','Stop','Status','Test')] [string]$Action='Install', [switch]$NoStartup, [switch]$Startup)
$ErrorActionPreference='Stop'
if($NoStartup -and $Startup){throw '不能同时指定 -NoStartup 和 -Startup'}
$root=Join-Path $env:LOCALAPPDATA 'Hutaodog\CodexContextBar'
$exe=Join-Path $root 'CodexContextBar.exe'
$owner='hutaodog/handoff-native:windows-bar-v1'
$stamp=Join-Path $root '.owner'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$link='Codex 压缩状态条.lnk'
$menu=Join-Path ([Environment]::GetFolderPath('Programs')) $link
$login=Join-Path ([Environment]::GetFolderPath('Startup')) $link
$marker=Join-Path $root $link
$utf8=[Text.UTF8Encoding]::new($false)
$copies=@('plugins\handoff-native\lib\storage.mjs','codex\statusbar\meter-reader.mjs','codex\statusbar\worker.mjs','LICENSE')
$wsh=New-Object -ComObject WScript.Shell
function Test-BarLink([string]$file) {
    if (-not (Test-Path -LiteralPath $file)) { return $false }
    $shortcut=$wsh.CreateShortcut($file)
    if ($shortcut.TargetPath -ne $exe -or $shortcut.Arguments) {throw "保留已有的其他快捷方式 $file"}
    return $true
}
function Get-BarProcess {
    $session=[Diagnostics.Process]::GetCurrentProcess().SessionId
    Get-Process -Name CodexContextBar -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session -and $_.Path -eq $exe }
}
function Test-BarLaunchSupport {
    # Earlier builds start the GUI for unrecognized switches and never return.
    return (Test-Path -LiteralPath $exe) -and [version](Get-Item -LiteralPath $exe).VersionInfo.FileVersion -ge [version]'1.2.0.0'
}
function Stop-BarProcess {
    if(Get-BarProcess){
        & $exe --exit | Out-Null
        for($i=0;$i -lt 24 -and (Get-BarProcess);$i++){ Start-Sleep -Milliseconds 140 }
        if(Get-BarProcess){throw '状态条仍在运行。请先关闭它的设置窗口。'}
    }
}
function Start-BarProcess {
    if(Get-BarProcess){return}
    if(Test-BarLaunchSupport){
        $window=& $exe --has-window | Out-String
        if($LASTEXITCODE -ne 0){throw '无法确认 Codex 窗口状态。'}
        if($window.Trim() -eq 'false'){Write-Output 'Codex 窗口尚未打开，状态条未运行。';return}
    }
    if((Test-BarLaunchSupport) -and (Test-BarAppStartup)){
        $message=& $exe --launch | Out-String
        if($LASTEXITCODE -eq 0){
            for($i=0;$i -lt 40 -and -not (Get-BarProcess);$i++){Start-Sleep -Milliseconds 150}
        }else{Write-Warning "无法通过 Codex 启动任务运行。$message"}
    }
    if(-not (Get-BarProcess)){
        Start-Process -FilePath $exe -WorkingDirectory $root -WindowStyle Hidden
    }
    Start-Sleep -Milliseconds 1600
    if(-not (Get-BarProcess)){throw '状态条启动失败'}
}
function Test-BarAppStartup {
    $state=& $exe --startup-status | Out-String
    if($LASTEXITCODE -ne 0){throw '无法读取 Codex 启动任务状态。'}
    return $state.Trim() -eq 'true'
}
function Set-BarAppStartup([bool]$Enable){
    $expected=$Enable.ToString().ToLowerInvariant()
    $state=& $exe --set-startup $expected | Out-String
    if($LASTEXITCODE -ne 0 -or $state.Trim() -ne $expected){throw "无法更新 Codex 启动任务。$state"}
}
function Assert-BarHome {
    if(-not (Test-Path -LiteralPath $stamp) -or [IO.File]::ReadAllText($stamp) -ne $owner){throw "不是本安装器创建的目录 $root"}
    if((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint){throw '安装目录不可为链接'}
}
function New-BarBinary([string]$out) {
    $csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $src=@('ContextBar.cs','Visuals.cs','Desktop.cs','InlineWindow.cs','Anchor.cs','Checks.cs','PaintCheck.cs','Startup.cs') | ForEach-Object {Join-Path $PSScriptRoot $_}
    $manifest=Join-Path $PSScriptRoot 'app.manifest'
    & $csc /nologo /utf8output /codepage:65001 /target:winexe /platform:x64 /optimize+ /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:Microsoft.CSharp.dll "/win32manifest:$manifest" "/out:$out" $src
    if($LASTEXITCODE -ne 0){throw '编译失败'}
    & $out --test | Out-Host
    if($LASTEXITCODE -ne 0){throw '布局测试失败'}
}
if ($Action -eq 'Test') {
    $check=Join-Path ([IO.Path]::GetTempPath()) ("HandoffBar-"+[guid]::NewGuid().ToString('N')+'.exe')
    try {
        New-BarBinary $check
        & $check --test-ui | Out-Host
        if($LASTEXITCODE -ne 0){throw '子窗口测试失败'}
    }finally{if(Test-Path -LiteralPath $check){Remove-Item -LiteralPath $check}}
    return
}
if($Action -eq 'Install') {
    $codex=if($env:CODEX_HOME){$env:CODEX_HOME}else{Join-Path $HOME '.codex'}
    if(-not (Test-Path -LiteralPath (Join-Path $codex 'plugins\data\handoff-native-hutaodog-local\install.json'))){throw '请先安装 handoff-native 插件'}
    $runtime=$env:CODEX_MCP_NODE_PATH
    if(-not $runtime -or -not (Test-Path -LiteralPath $runtime)){
        $base=(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation)
        if($base){$runtime=Join-Path $base 'app\resources\cua_node\bin\node.exe'}
    }
    if(-not $runtime -or -not (Test-Path -LiteralPath $runtime)){ $runtime=(Get-Command node.exe -CommandType Application).Source }
    & $runtime --disable-warning=ExperimentalWarning -e "require('node:sqlite');if(Number(process.versions.node.split('.')[0])<24)process.exit(1)"
    if($LASTEXITCODE -ne 0){throw '需要 Node 24 或更新版本'}
    $null=Test-BarLink $menu
    $loginExists=Test-BarLink $login
    $fresh=-not (Test-Path -LiteralPath $exe)
    if(-not (Test-Path -LiteralPath $root)){
        $null=[IO.Directory]::CreateDirectory($root)
        [IO.File]::WriteAllText($stamp,$owner,$utf8)
    }
    Assert-BarHome
    $build=Join-Path $root 'new-build.exe'
    New-BarBinary $build
    Stop-BarProcess
    foreach($file in $copies){
        $to=Join-Path $root $file
        $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to))
        [IO.File]::Copy((Join-Path $repo $file),$to,$true)
    }
    [IO.File]::WriteAllText((Join-Path $root 'home.txt'),$codex,$utf8)
    [IO.File]::WriteAllText((Join-Path $root 'runtime.txt'),$runtime,$utf8)
    if(Test-Path -LiteralPath $exe){[IO.File]::Replace($build,$exe,(Join-Path $root 'previous.exe'))}else{[IO.File]::Move($build,$exe)}
    $shortcut=$wsh.CreateShortcut($marker)
    $shortcut.TargetPath=$exe
    $shortcut.WorkingDirectory=$root
    $shortcut.Description='在 Codex 主窗口内显示会话压缩状态'
    $shortcut.Save()
    [IO.File]::Copy($marker,$menu,$true)
    # Migrate the prior login + app setting to an app-only launch trigger.
    $enableApp=if($NoStartup){$false}elseif($Startup -or $fresh -or $loginExists){$true}else{Test-BarAppStartup}
    Set-BarAppStartup $enableApp
    if($loginExists){Remove-Item -LiteralPath $login}
    Start-BarProcess
} elseif($Action -eq 'Remove') {
    if(-not (Test-Path -LiteralPath $root)){return}
    Assert-BarHome
    Stop-BarProcess
    if(Test-BarLaunchSupport){
        Set-BarAppStartup $false
    }elseif((Test-Path -LiteralPath $exe) -and (Get-Item -LiteralPath $exe).VersionInfo.FileMajorPart -ge 1){
        & $exe --remove-startup | Out-Host
        if($LASTEXITCODE -ne 0){throw '无法移除旧版启动任务。'}
    }
    foreach($file in @($login,$menu)){if(Test-BarLink $file){Remove-Item -LiteralPath $file}}
    foreach($file in $copies+@('home.txt','runtime.txt','CodexContextBar.exe','previous.exe','new-build.exe',$link)){
        $target=Join-Path $root $file
        if(Test-Path -LiteralPath $target -PathType Leaf){Remove-Item -LiteralPath $target}
    }
    Write-Output "已移除状态条。保留个人显示偏好和插件数据。"
    return
} else {
    Assert-BarHome
    if($Action -eq 'Stop'){Stop-BarProcess;return}
    if($Action -eq 'Start'){Start-BarProcess}
}
Write-Output ("Running = "+[bool](Get-BarProcess))
& $exe --probe | Out-Host
if($LASTEXITCODE -ne 0){throw '数据源暂不可用'}
