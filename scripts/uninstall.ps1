param(
    [string]$PluginsDirectory = (Join-Path $env:USERPROFILE '.gemini\config\plugins'),
    [switch]$UndoCdp
)

$ErrorActionPreference = 'Stop'

$pluginRoot = [IO.Path]::GetFullPath($PluginsDirectory).TrimEnd('\', '/')
$destination = [IO.Path]::GetFullPath((Join-Path $pluginRoot 'agy-rings'))

if ((Split-Path -Parent $destination) -ne $pluginRoot -or (Split-Path -Leaf $destination) -ne 'agy-rings') {
    throw "Invalid target directory: $destination"
}

if (Test-Path -LiteralPath $destination) {
    Remove-Item -LiteralPath $destination -Recurse -Force
    Write-Host "Removed plugin directory: $destination"
} else {
    Write-Host "Plugin directory not found: $destination"
}

$sidecarData = Join-Path $env:USERPROFILE '.gemini\antigravity\sidecar_data\agy-rings'
if (Test-Path -LiteralPath $sidecarData) {
    Remove-Item -LiteralPath $sidecarData -Recurse -Force
    Write-Host "Removed sidecar data: $sidecarData"
}

$configDir = Join-Path $env:USERPROFILE '.gemini\config\agy-rings'
if (Test-Path -LiteralPath $configDir) {
    Remove-Item -LiteralPath $configDir -Recurse -Force
    Write-Host "Removed settings directory: $configDir"
}

if ($UndoCdp) {
    $cdpScript = Join-Path $PSScriptRoot 'enable-cdp.ps1'
    if (Test-Path -LiteralPath $cdpScript) {
        & $cdpScript -Undo
    }
}

Write-Host "Uninstall complete. Restart Antigravity to clear any active UI."
