param([string]$Launcher)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -LiteralPath $Launcher)
function Install-Dependency($id) {
    & winget.exe install --exact --id $id --source winget
    if ($LASTEXITCODE) { throw "Установка $id не завершилась. Если Windows запросила перезагрузку, повтори установку после входа." }
}
$docker = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
if (!(Test-Path $docker)) { Install-Dependency 'Docker.DockerDesktop' }
if (!(Get-Command git.exe -ErrorAction SilentlyContinue) -and !(Test-Path "$env:ProgramFiles\Git\cmd\git.exe")) { Install-Dependency 'Git.Git' }
$proc = Start-Process $Launcher -Verb RunAs -Wait -PassThru -ArgumentList '--install-host-guard'
if ($proc.ExitCode -ne 0) { throw 'Для завершения установки нужна подтверждённая блокировка обычного Claude.' }
& $Launcher --check-host-guard
if ($LASTEXITCODE) { throw 'Проверка правил в пользовательском сеансе не прошла.' }
$dest = Join-Path $env:LOCALAPPDATA 'Locklane Managed\bin'
New-Item -ItemType Directory -Force $dest | Out-Null
$bin = Join-Path $dest 'Locklane Managed.exe'
Copy-Item -LiteralPath $Launcher -Destination $bin -Force
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (!(Test-Path $run)) { New-Item -Path $run | Out-Null }
New-ItemProperty $run -Name 'LocklaneManaged' -Value ('"' + $bin + '" --background') -PropertyType String -Force | Out-Null
$menu = [Environment]::GetFolderPath('Programs')
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $menu 'Locklane Managed.lnk'))
$shortcut.TargetPath = $bin; $shortcut.Save()
Start-Process $docker
Start-Process $bin
