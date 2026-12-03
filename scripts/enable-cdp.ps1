param(
    [switch]$Undo
)

$ErrorActionPreference = 'Stop'

$flag = '--remote-debugging-port=0'
$searchRoots = @(
    [Environment]::GetFolderPath('Desktop'),
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
    (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

$shell = New-Object -ComObject WScript.Shell
$matched = 0

foreach ($root in $searchRoots) {
    $links = Get-ChildItem -LiteralPath $root -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue
    foreach ($file in $links) {
        try {
            $sc = $shell.CreateShortcut($file.FullName)
            $target = $sc.TargetPath
            if (-not $target -or ($target -notmatch '(?i)\\Antigravity\.exe$')) {
                continue
            }
            $matched++
            $args = [string]$sc.Arguments
            if ($Undo) {
                $updated = ($args -replace '(?i)(^|\s)--remote-debugging-port=\d+(?=\s|$)', ' ').Trim()
                if ($updated -ne $args.Trim()) {
                    $sc.Arguments = $updated
                    $sc.Save()
                    Write-Host "Reverted: $($file.FullName)"
                } else {
                    Write-Host "Already clean: $($file.FullName)"
                }
            } else {
                if ($args -match '(?i)(^|\s)--remote-debugging-port=\d+(?=\s|$)') {
                    Write-Host "Already configured: $($file.FullName)"
                } else {
                    $sc.Arguments = if ([string]::IsNullOrWhiteSpace($args)) { $flag } else { "$($args.Trim()) $flag" }
                    $sc.Save()
                    Write-Host "Updated: $($file.FullName)"
                }
            }
        } catch {
            Write-Host "Skipped (permission or access error): $($file.FullName)"
        }
    }
}

if ($matched -eq 0) {
    Write-Host "No Antigravity user shortcuts found."
}
