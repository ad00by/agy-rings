param(
    [string]$PluginsDirectory = (Join-Path $env:USERPROFILE '.gemini\config\plugins')
)

$ErrorActionPreference = 'Stop'

$source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\agy-rings')).Path
if (-not (Test-Path -LiteralPath (Join-Path $source 'plugin.json'))) {
    throw "Missing plugin.json in $source"
}

$pluginRoot = [IO.Path]::GetFullPath($PluginsDirectory).TrimEnd('\', '/')
$destination = [IO.Path]::GetFullPath((Join-Path $pluginRoot 'agy-rings'))

if ((Split-Path -Parent $destination) -ne $pluginRoot -or (Split-Path -Leaf $destination) -ne 'agy-rings') {
    throw "Invalid target directory: $destination"
}

New-Item -ItemType Directory -Path $destination -Force | Out-Null
& robocopy.exe $source $destination /MIR /XJ /NFL /NDL /NJH /NJS /NP /R:2 /W:1 | Out-Null
if ($LASTEXITCODE -ge 8) {
    throw "Plugin copy failed (robocopy exit code $LASTEXITCODE)."
}

Write-Host "Installed agy-rings to $destination"
Write-Host "Enable 'Antigravity Rings' in Antigravity Plugins / Customizations."
