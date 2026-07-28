# PowerShell setup helper for the AWS UG Madurai sprint

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$tracks = @(
    'level-1-bookmarks',
    'level-2-polls',
    'level-3-helpdesk',
    'open-project'
)

foreach ($track in $tracks) {
    if (-not (Test-Path $track)) {
        New-Item -ItemType Directory -Path $track -Force | Out-Null
    }
}

Write-Host 'Sprint folders are ready.'
Write-Host 'Use the following commands in PowerShell when you are ready to begin a track:'
Write-Host '  cd .\level-1-bookmarks'
Write-Host '  npm install'
