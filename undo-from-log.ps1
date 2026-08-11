<#
.SYNOPSIS
  Vráti presuny z CSV logu vytvoreného plex-media-organizer.ps1.

.DESCRIPTION
  Predvolene iba ukáže, čo by vrátil. Reálny návrat vyžaduje -Apply.
  Operácie vykonáva v opačnom poradí a nikdy neprepisuje existujúci pôvodný súbor.
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$LogPath,
    [switch]$Apply
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $LogPath -PathType Leaf)) {
    throw "Log neexistuje: $LogPath"
}

$rows = @(Import-Csv -LiteralPath $LogPath |
    Where-Object { $_.Status -eq 'Moved' -and $_.Action -in @('Move', 'MoveSidecar', 'MoveUnmatched') })

[array]::Reverse($rows)

if ($rows.Count -eq 0) {
    Write-Host 'V logu nie sú žiadne aplikované presuny.' -ForegroundColor Yellow
    exit 0
}

foreach ($row in $rows) {
    $current = $row.Destination
    $original = $row.Source

    if (-not (Test-Path -LiteralPath $current -PathType Leaf)) {
        Write-Host "[SKIP] Cieľ už neexistuje: $current" -ForegroundColor Yellow
        continue
    }

    if (Test-Path -LiteralPath $original) {
        Write-Host "[CONFLICT] Pôvodná cesta už existuje: $original" -ForegroundColor Red
        continue
    }

    Write-Host "$current"
    Write-Host "  -> $original"

    if ($Apply) {
        $parent = Split-Path -Parent $original
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
        Move-Item -LiteralPath $current -Destination $original
    }
}

if (-not $Apply) {
    Write-Host ''
    Write-Host 'Toto bol iba náhľad. Pre reálny návrat pridaj parameter -Apply.' -ForegroundColor Yellow
}
