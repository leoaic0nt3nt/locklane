#requires -Version 7.0
[CmdletBinding()]
param([string]$Destination)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (!$Destination) { $Destination = Join-Path $root 'dist/cage-windows-amd64' }
$output = Join-Path ([IO.Path]::GetFullPath($Destination)) 'Cage'
$builder = Join-Path $root 'third_party/claude-cage/scripts/build-windows.ps1'
& $builder -OutputDirectory $output
[IO.File]::WriteAllText((Join-Path $output 'resources/locklane-companion'), "LOCKLANE Cage")
