<#
.SYNOPSIS
  Bezpečný organizér filmov a seriálov podľa odporúčaného Plex pomenovania.

.DESCRIPTION
  - Predvolene iba vytvorí náhľad (dry-run); nič nemení.
  - Reálny presun vyžaduje parameter -Apply.
  - Filmy rozpoznáva konzervatívne podľa roku v názve alebo nadradenom priečinku.
  - Seriály rozpoznáva podľa S01E02, S01E02E03, S01E02-E03 alebo 1x02.
  - Presúva a premenuje zodpovedajúce externé titulky a presne pomenované sidecary.
  - Nikdy neprepisuje existujúci cieľový súbor.
  - Každý beh zapisuje do CSV logu; undo-from-log.ps1 vie aplikované presuny vrátiť.

  Odporúčanie: najprv spusti preview.cmd, skontroluj CSV v logs a až potom apply.cmd.
#>

[CmdletBinding()]
param(
    [string]$ConfigPath = (Join-Path $PSScriptRoot 'organizer.config.json'),
    [switch]$Apply
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$VideoExtensions = @(
    '.mkv', '.mp4', '.m4v', '.avi', '.mov', '.wmv', '.ts', '.m2ts',
    '.mpg', '.mpeg', '.webm', '.flv', '.vob'
)
$SubtitleExtensions = @('.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx', '.smi')
$ExactSidecarExtensions = @('.nfo', '.xml', '.jpg', '.jpeg', '.png')
$InvalidFileChars = [System.IO.Path]::GetInvalidFileNameChars()
$RunStarted = Get-Date
$RunId = $RunStarted.ToString('yyyyMMdd-HHmmss')
$ModeLabel = if ($Apply) { 'Apply' } else { 'Preview' }

function Write-Info([string]$Message) {
    Write-Host "[INFO] $Message" -ForegroundColor Cyan
}

function Write-Warn([string]$Message) {
    Write-Host "[WARN] $Message" -ForegroundColor Yellow
}

function Write-Fail([string]$Message) {
    Write-Host "[ERROR] $Message" -ForegroundColor Red
}

function Get-PropertyValue {
    param(
        [Parameter(Mandatory = $true)]$Object,
        [Parameter(Mandatory = $true)][string]$Name,
        $Default = $null
    )

    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property -or $null -eq $property.Value -or "$($property.Value)" -eq '') {
        return $Default
    }
    return $property.Value
}

function Resolve-ConfiguredPath {
    param(
        [Parameter(Mandatory = $true)][string]$PathValue,
        [Parameter(Mandatory = $true)][string]$BaseDirectory
    )

    $expanded = [Environment]::ExpandEnvironmentVariables($PathValue.Trim())
    if ($expanded -match 'CHANGE_ME') {
        throw "V konfigurácii zostal zástupný text CHANGE_ME: $PathValue"
    }

    if ([System.IO.Path]::IsPathRooted($expanded)) {
        return [System.IO.Path]::GetFullPath($expanded)
    }

    return [System.IO.Path]::GetFullPath((Join-Path $BaseDirectory $expanded))
}

function Test-IsUnderPath {
    param(
        [Parameter(Mandatory = $true)][string]$Candidate,
        [Parameter(Mandatory = $true)][string]$Root
    )

    $candidateFull = [System.IO.Path]::GetFullPath($Candidate).TrimEnd('\', '/')
    $rootFull = [System.IO.Path]::GetFullPath($Root).TrimEnd('\', '/')
    if ($candidateFull.Equals($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }

    return $candidateFull.StartsWith(
        $rootFull + [System.IO.Path]::DirectorySeparatorChar,
        [System.StringComparison]::OrdinalIgnoreCase
    )
}

function Remove-InvalidNameCharacters {
    param([Parameter(Mandatory = $true)][string]$Text)

    $result = $Text
    foreach ($char in $InvalidFileChars) {
        $result = $result.Replace([string]$char, ' ')
    }

    # Windows nepovoľuje názov končiaci bodkou alebo medzerou.
    $result = ($result -replace '\s+', ' ').Trim(' ', '.')
    if ([string]::IsNullOrWhiteSpace($result)) {
        return 'Unknown'
    }
    return $result
}

function Remove-ReleaseGroupPrefix {
    param([string]$Text)

    if ([string]::IsNullOrWhiteSpace($Text)) {
        return $Text
    }

    # Odstráni typický prefix [ReleaseGroup], ale nenechá zmiznúť viac skupín naslepo.
    return ($Text -replace '^\s*\[[^\]]{1,40}\][\s._-]*', '')
}

function Remove-ReleaseNoise {
    param([string]$Text)

    if ([string]::IsNullOrWhiteSpace($Text)) {
        return ''
    }

    $clean = Remove-ReleaseGroupPrefix $Text

    # Odstráni zvyšok názvu od prvého typického technického release tokenu.
    $noisePattern = '(?ix)
        [\s._-]+
        (?:
            2160p|1080p|1080i|720p|576p|480p|
            uhd|bluray|blu-ray|bdrip|brrip|
            web[\s._-]?dl|webrip|web|
            hdtv|dvdrip|remux|
            x264|x265|h[\s._-]?264|h[\s._-]?265|hevc|av1|
            hdr10\+?|hdr|dolby[\s._-]?vision|dovi|
            proper|repack|internal|limited|
            aac(?:2\.0|5\.1|7\.1)?|dts(?:-hd)?|truehd|atmos|ddp?[\s._-]?\d(?:\.\d)?
        )
        (?:[\s._-].*)?
        $'
    $clean = [regex]::Replace($clean, $noisePattern, '')

    # Odstráni typický release group na úplnom konci: -GROUP
    $clean = $clean -replace '[\s._]+-[A-Za-z0-9]{2,20}$', ''
    $clean = $clean -replace '[._]+', ' '
    $clean = $clean -replace '\s*-\s*$', ''
    return (Remove-InvalidNameCharacters $clean)
}

function Normalize-Title {
    param([string]$Text)

    if ([string]::IsNullOrWhiteSpace($Text)) {
        return 'Unknown'
    }

    $clean = Remove-ReleaseGroupPrefix $Text
    $clean = $clean -replace '[._]+', ' '
    $clean = $clean -replace '\s+', ' '
    $clean = $clean.Trim(' ', '-', '.')
    return (Remove-InvalidNameCharacters $clean)
}

function Get-YearMatch {
    param([string]$Text)

    if ([string]::IsNullOrWhiteSpace($Text)) {
        return $null
    }

    $matches = [regex]::Matches($Text, '(?<!\d)(?<year>19\d{2}|20\d{2})(?!\d)')
    if ($matches.Count -eq 0) {
        return $null
    }

    return $matches[$matches.Count - 1]
}

function Get-YearFromAncestors {
    param(
        [Parameter(Mandatory = $true)][System.IO.FileInfo]$File,
        [Parameter(Mandatory = $true)][string]$SourceRoot
    )

    $directory = $File.Directory
    while ($null -ne $directory -and (Test-IsUnderPath -Candidate $directory.FullName -Root $SourceRoot)) {
        $match = Get-YearMatch $directory.Name
        if ($null -ne $match) {
            return [int]$match.Groups['year'].Value
        }

        if ($directory.FullName.TrimEnd('\', '/').Equals(
            $SourceRoot.TrimEnd('\', '/'),
            [System.StringComparison]::OrdinalIgnoreCase
        )) {
            break
        }
        $directory = $directory.Parent
    }

    return $null
}

function Get-SeriesNameFromParents {
    param(
        [Parameter(Mandatory = $true)][System.IO.FileInfo]$File,
        [Parameter(Mandatory = $true)][string]$SourceRoot
    )

    $directory = $File.Directory
    if ($directory.Name -match '^(?i:Season|Series)\s*\d{1,3}$' -and $null -ne $directory.Parent) {
        $directory = $directory.Parent
    }

    if ($directory.FullName.TrimEnd('\', '/').Equals(
        $SourceRoot.TrimEnd('\', '/'),
        [System.StringComparison]::OrdinalIgnoreCase
    )) {
        return ''
    }

    return $directory.Name
}

function Get-QualityTag {
    param(
        [string]$Text,
        [bool]$Enabled
    )

    if (-not $Enabled -or [string]::IsNullOrWhiteSpace($Text)) {
        return ''
    }

    $tags = New-Object System.Collections.Generic.List[string]

    $rules = @(
        @{ Pattern = '(?i)(?<!\d)2160p(?!\d)|\bUHD\b'; Value = '2160p' },
        @{ Pattern = '(?i)(?<!\d)1080p(?!\d)'; Value = '1080p' },
        @{ Pattern = '(?i)(?<!\d)1080i(?!\d)'; Value = '1080i' },
        @{ Pattern = '(?i)(?<!\d)720p(?!\d)'; Value = '720p' },
        @{ Pattern = '(?i)\bBlu[\s._-]?Ray\b|\bBDRip\b|\bBRRip\b'; Value = 'BluRay' },
        @{ Pattern = '(?i)\bWEB[\s._-]?DL\b'; Value = 'WEB-DL' },
        @{ Pattern = '(?i)\bWEBRip\b'; Value = 'WEBRip' },
        @{ Pattern = '(?i)\bHDTV\b'; Value = 'HDTV' },
        @{ Pattern = '(?i)\bREMUX\b'; Value = 'Remux' },
        @{ Pattern = '(?i)\b(?:x265|H[\s._-]?265|HEVC)\b'; Value = 'x265' },
        @{ Pattern = '(?i)\b(?:x264|H[\s._-]?264)\b'; Value = 'x264' },
        @{ Pattern = '(?i)\bAV1\b'; Value = 'AV1' },
        @{ Pattern = '(?i)\b(?:Dolby[\s._-]?Vision|DoVi|DV)\b'; Value = 'Dolby Vision' },
        @{ Pattern = '(?i)\bHDR10\+\b'; Value = 'HDR10+' },
        @{ Pattern = '(?i)\bHDR10\b|\bHDR\b'; Value = 'HDR' },
        @{ Pattern = '(?i)\bAtmos\b'; Value = 'Atmos' }
    )

    foreach ($rule in $rules) {
        if ($Text -match $rule.Pattern -and -not $tags.Contains($rule.Value)) {
            $tags.Add($rule.Value)
        }
    }

    if ($tags.Count -eq 0) {
        return ''
    }
    return ' [' + ($tags -join ' ') + ']'
}

function Get-PlexTags {
    param([string]$Text)

    if ([string]::IsNullOrWhiteSpace($Text)) {
        return ''
    }

    $found = New-Object System.Collections.Generic.List[string]
    $matches = [regex]::Matches(
        $Text,
        '(?i)\{(?:tmdb-\d+|tvdb-\d+|imdb-tt\d+|edition-[^{}]+)\}'
    )
    foreach ($match in $matches) {
        if (-not $found.Contains($match.Value)) {
            $found.Add($match.Value)
        }
    }

    if ($found.Count -eq 0) {
        return ''
    }
    return ' ' + ($found -join ' ')
}

function Parse-TvEpisode {
    param(
        [Parameter(Mandatory = $true)][System.IO.FileInfo]$File,
        [Parameter(Mandatory = $true)][string]$SourceRoot,
        [bool]$KeepQualityTags
    )

    $stem = $File.BaseName
    $match = [regex]::Match(
        $stem,
        '(?ix)^(?<show>.*?)(?:[\s._-]+)?S(?<season>\d{1,2})[\s._-]*E(?<ep1>\d{1,3})(?:[\s._-]*(?:-?E)(?<ep2>\d{1,3}))?(?<after>.*)$'
    )

    if (-not $match.Success) {
        $match = [regex]::Match(
            $stem,
            '(?ix)^(?<show>.*?)(?:[\s._-]+)?(?<season>\d{1,2})x(?<ep1>\d{1,3})(?:-(?<ep2>\d{1,3}))?(?<after>.*)$'
        )
    }

    if (-not $match.Success) {
        return $null
    }

    $showRaw = $match.Groups['show'].Value
    if ([string]::IsNullOrWhiteSpace(($showRaw -replace '[\s._-]', ''))) {
        $showRaw = Get-SeriesNameFromParents -File $File -SourceRoot $SourceRoot
    }

    $showYearMatch = Get-YearMatch $showRaw
    $year = $null
    if ($null -ne $showYearMatch) {
        $year = [int]$showYearMatch.Groups['year'].Value
        $showRaw = $showRaw.Substring(0, $showYearMatch.Index)
    }
    if ($null -eq $year) {
        $year = Get-YearFromAncestors -File $File -SourceRoot $SourceRoot
    }

    $showTitle = Normalize-Title $showRaw
    if ($showTitle -eq 'Unknown') {
        return $null
    }

    $season = [int]$match.Groups['season'].Value
    $episodeStart = [int]$match.Groups['ep1'].Value
    $episodeEnd = $null
    if ($match.Groups['ep2'].Success) {
        $episodeEnd = [int]$match.Groups['ep2'].Value
    }

    $episodeTitle = Remove-ReleaseNoise $match.Groups['after'].Value.Trim(' ', '.', '_', '-')
    if ($episodeTitle -eq 'Unknown') {
        $episodeTitle = ''
    }

    $folderTitle = $showTitle
    if ($null -ne $year) {
        $folderTitle += " ($year)"
    }
    $folderTitle += Get-PlexTags ($File.DirectoryName + ' ' + $stem)

    $episodeCode = 'S{0:D2}E{1:D2}' -f $season, $episodeStart
    if ($null -ne $episodeEnd) {
        $episodeCode += '-E{0:D2}' -f $episodeEnd
    }

    $fileTitle = "$folderTitle - $episodeCode"
    if (-not [string]::IsNullOrWhiteSpace($episodeTitle)) {
        $fileTitle += " - $episodeTitle"
    }
    $fileTitle += Get-QualityTag -Text $stem -Enabled $KeepQualityTags

    return [pscustomobject]@{
        MediaType = 'TV'
        Title = $showTitle
        Year = $year
        Season = $season
        Episode = $episodeStart
        EpisodeEnd = $episodeEnd
        FolderName = Remove-InvalidNameCharacters $folderTitle
        SeasonFolder = ('Season {0:D2}' -f $season)
        TargetBaseName = Remove-InvalidNameCharacters $fileTitle
        Confidence = if ($null -ne $year) { 'High' } else { 'Medium' }
        Warning = if ($null -eq $year) { 'Rok seriálu sa nenašiel; Plex ho odporúča uviesť.' } else { '' }
    }
}

function Parse-Movie {
    param(
        [Parameter(Mandatory = $true)][System.IO.FileInfo]$File,
        [Parameter(Mandatory = $true)][string]$SourceRoot,
        [bool]$KeepQualityTags
    )

    $stem = $File.BaseName
    $yearMatch = Get-YearMatch $stem
    $titleRaw = ''
    $year = $null
    $afterYear = ''

    if ($null -ne $yearMatch) {
        $year = [int]$yearMatch.Groups['year'].Value
        $titleRaw = $stem.Substring(0, $yearMatch.Index)
        $afterYear = $stem.Substring($yearMatch.Index + $yearMatch.Length)
    }
    else {
        $parentYearMatch = Get-YearMatch $File.Directory.Name
        if ($null -ne $parentYearMatch) {
            $year = [int]$parentYearMatch.Groups['year'].Value
            $titleRaw = $File.Directory.Name.Substring(0, $parentYearMatch.Index)
            $afterYear = $stem
        }
    }

    if ($null -eq $year) {
        return $null
    }

    $title = Normalize-Title $titleRaw
    if ($title -eq 'Unknown') {
        return $null
    }

    $plexTags = Get-PlexTags ($File.DirectoryName + ' ' + $stem)
    $folderName = "$title ($year)$plexTags"

    # Zachovanie Plex inline extra suffixov.
    $extraType = ''
    $extraMatch = [regex]::Match(
        $stem,
        '(?i)-(?<type>behindthescenes|deleted|featurette|interview|scene|short|trailer|other)$'
    )
    if ($extraMatch.Success) {
        $extraType = '-' + $extraMatch.Groups['type'].Value.ToLowerInvariant()
    }

    if ($extraType -ne '') {
        $description = Remove-ReleaseNoise $afterYear.Trim(' ', '.', '_', '-')
        if ([string]::IsNullOrWhiteSpace($description) -or $description -eq 'Unknown') {
            $description = "$title Extra"
        }
        $targetBase = (Remove-InvalidNameCharacters $description) + $extraType
    }
    else {
        $targetBase = $folderName + (Get-QualityTag -Text $stem -Enabled $KeepQualityTags)
    }

    return [pscustomobject]@{
        MediaType = if ($extraType -ne '') { 'MovieExtra' } else { 'Movie' }
        Title = $title
        Year = $year
        Season = $null
        Episode = $null
        EpisodeEnd = $null
        FolderName = Remove-InvalidNameCharacters $folderName
        SeasonFolder = ''
        TargetBaseName = Remove-InvalidNameCharacters $targetBase
        Confidence = 'High'
        Warning = ''
    }
}

function New-PlanRow {
    param(
        [string]$Action,
        [string]$MediaType,
        [string]$Source,
        [string]$Destination,
        [string]$Status,
        [string]$Reason,
        [string]$Confidence
    )

    return [pscustomobject]@{
        RunId = $RunId
        Timestamp = (Get-Date).ToString('s')
        Mode = $ModeLabel
        Action = $Action
        MediaType = $MediaType
        Source = $Source
        Destination = $Destination
        Status = $Status
        Confidence = $Confidence
        Reason = $Reason
    }
}

if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    throw "Konfiguračný súbor neexistuje: $ConfigPath"
}

$configFullPath = (Resolve-Path -LiteralPath $ConfigPath).Path
$configDirectory = Split-Path -Parent $configFullPath
$config = Get-Content -LiteralPath $configFullPath -Raw -Encoding UTF8 | ConvertFrom-Json

$sourcePath = Resolve-ConfiguredPath -PathValue (Get-PropertyValue $config 'sourcePath') -BaseDirectory $configDirectory
$moviesPath = Resolve-ConfiguredPath -PathValue (Get-PropertyValue $config 'moviesPath') -BaseDirectory $configDirectory
$tvShowsPath = Resolve-ConfiguredPath -PathValue (Get-PropertyValue $config 'tvShowsPath') -BaseDirectory $configDirectory
$logsPath = Resolve-ConfiguredPath -PathValue (Get-PropertyValue $config 'logsPath' '.\logs') -BaseDirectory $configDirectory

$unmatchedConfigured = Get-PropertyValue $config 'unmatchedPath' ''
$unmatchedPath = ''
if (-not [string]::IsNullOrWhiteSpace("$unmatchedConfigured")) {
    $unmatchedPath = Resolve-ConfiguredPath -PathValue "$unmatchedConfigured" -BaseDirectory $configDirectory
}

$contentType = "$((Get-PropertyValue $config 'contentType' 'Auto'))"
if (@('Auto', 'Movies', 'TV') -notcontains $contentType) {
    throw "contentType musí byť Auto, Movies alebo TV."
}

$includeSidecars = [bool](Get-PropertyValue $config 'includeSidecars' $true)
$includeExactArtworkSidecars = [bool](Get-PropertyValue $config 'includeExactArtworkSidecars' $true)
$keepQualityTags = [bool](Get-PropertyValue $config 'keepQualityTags' $true)
$skipSamples = [bool](Get-PropertyValue $config 'skipSamples' $true)
$minimumVideoSizeMB = [double](Get-PropertyValue $config 'minimumVideoSizeMB' 20)
$moveUnmatched = [bool](Get-PropertyValue $config 'moveUnmatched' $false)
$removeEmptyFolders = [bool](Get-PropertyValue $config 'removeEmptyFolders' $false)

if (-not (Test-Path -LiteralPath $sourcePath -PathType Container)) {
    throw "Zdrojový priečinok neexistuje: $sourcePath"
}

if ($moveUnmatched -and [string]::IsNullOrWhiteSpace($unmatchedPath)) {
    throw "moveUnmatched=true vyžaduje nastavený unmatchedPath."
}

New-Item -ItemType Directory -Path $logsPath -Force | Out-Null
$logPath = Join-Path $logsPath "plex-organizer-$RunId-$($ModeLabel.ToLowerInvariant()).csv"

Write-Info "Režim: $ModeLabel"
Write-Info "Zdroj: $sourcePath"
Write-Info "Filmy: $moviesPath"
Write-Info "Seriály: $tvShowsPath"
Write-Info "Log: $logPath"

$excludedRoots = @($moviesPath, $tvShowsPath)
if (-not [string]::IsNullOrWhiteSpace($unmatchedPath)) {
    $excludedRoots += $unmatchedPath
}

$allVideoFiles = Get-ChildItem -LiteralPath $sourcePath -Recurse -File -Force |
    Where-Object {
        $extensionMatches = $VideoExtensions -contains $_.Extension.ToLowerInvariant()
        if (-not $extensionMatches) { return $false }

        foreach ($root in $excludedRoots) {
            # Ak je cieľový root totožný so zdrojom, ide o podporovaný in-place režim.
            # Cieľový podpriečinok sa však vylúči, aby sa už usporiadané knižnice
            # pri ďalšom behu zbytočne neprechádzali.
            $rootIsSource = $root.TrimEnd('\', '/').Equals(
                $sourcePath.TrimEnd('\', '/'),
                [System.StringComparison]::OrdinalIgnoreCase
            )
            if (-not $rootIsSource -and (Test-IsUnderPath -Candidate $_.FullName -Root $root)) {
                return $false
            }
        }
        return $true
    }

$plan = New-Object System.Collections.Generic.List[object]
$mapping = @{}
$plannedTargets = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)

foreach ($file in $allVideoFiles) {
    $sizeMB = $file.Length / 1MB
    if ($skipSamples -and $file.BaseName -match '(?i)(^|[\s._-])sample($|[\s._-])' -and $sizeMB -lt $minimumVideoSizeMB) {
        $plan.Add((New-PlanRow -Action 'Skip' -MediaType 'Unknown' -Source $file.FullName -Destination '' -Status 'Skipped' -Reason "Sample pod $minimumVideoSizeMB MB" -Confidence 'High'))
        continue
    }

    $parsed = $null
    if ($contentType -eq 'TV' -or $contentType -eq 'Auto') {
        $parsed = Parse-TvEpisode -File $file -SourceRoot $sourcePath -KeepQualityTags $keepQualityTags
    }
    if ($null -eq $parsed -and ($contentType -eq 'Movies' -or $contentType -eq 'Auto')) {
        $parsed = Parse-Movie -File $file -SourceRoot $sourcePath -KeepQualityTags $keepQualityTags
    }

    if ($null -eq $parsed) {
        $destination = ''
        $status = 'NeedsReview'
        $reason = 'Nenašiel sa bezpečný vzor: film potrebuje rok; seriál potrebuje SxxEyy alebo 1x02.'

        if ($moveUnmatched) {
            $relativeBucket = Join-Path $unmatchedPath 'Unmatched'
            $destination = Join-Path $relativeBucket $file.Name
            $status = 'Planned'
            $reason += ' Súbor bude presunutý do Unmatched.'
        }

        $plan.Add((New-PlanRow -Action $(if ($moveUnmatched) { 'MoveUnmatched' } else { 'Review' }) -MediaType 'Unknown' -Source $file.FullName -Destination $destination -Status $status -Reason $reason -Confidence 'Low'))
        continue
    }

    if ($parsed.MediaType -eq 'TV') {
        $targetDirectory = Join-Path (Join-Path $tvShowsPath $parsed.FolderName) $parsed.SeasonFolder
    }
    else {
        $targetDirectory = Join-Path $moviesPath $parsed.FolderName
    }

    $targetPath = Join-Path $targetDirectory ($parsed.TargetBaseName + $file.Extension.ToLowerInvariant())
    $samePath = $file.FullName.Equals($targetPath, [System.StringComparison]::OrdinalIgnoreCase)

    if ($samePath) {
        $plan.Add((New-PlanRow -Action 'None' -MediaType $parsed.MediaType -Source $file.FullName -Destination $targetPath -Status 'AlreadyCorrect' -Reason $parsed.Warning -Confidence $parsed.Confidence))
        # Aj pri už správne pomenovanom videu môžu byť zle pomenované titulky.
        $mapKey = ($file.DirectoryName + '|' + $file.BaseName).ToLowerInvariant()
        $mapping[$mapKey] = [pscustomobject]@{
            Original = $file
            TargetPath = $targetPath
            TargetDirectory = $targetDirectory
            TargetBaseName = [System.IO.Path]::GetFileNameWithoutExtension($targetPath)
            MediaType = $parsed.MediaType
            Confidence = $parsed.Confidence
        }
        continue
    }

    if ((Test-Path -LiteralPath $targetPath) -or -not $plannedTargets.Add($targetPath)) {
        $plan.Add((New-PlanRow -Action 'Move' -MediaType $parsed.MediaType -Source $file.FullName -Destination $targetPath -Status 'Conflict' -Reason 'Cieľ už existuje alebo ho plánuje iný súbor; nič sa neprepíše.' -Confidence $parsed.Confidence))
        continue
    }

    $plan.Add((New-PlanRow -Action 'Move' -MediaType $parsed.MediaType -Source $file.FullName -Destination $targetPath -Status 'Planned' -Reason $parsed.Warning -Confidence $parsed.Confidence))
    $mapKey = ($file.DirectoryName + '|' + $file.BaseName).ToLowerInvariant()
    $mapping[$mapKey] = [pscustomobject]@{
        Original = $file
        TargetPath = $targetPath
        TargetDirectory = $targetDirectory
        TargetBaseName = [System.IO.Path]::GetFileNameWithoutExtension($targetPath)
        MediaType = $parsed.MediaType
        Confidence = $parsed.Confidence
    }
}

if ($includeSidecars) {
    foreach ($entry in $mapping.GetEnumerator()) {
        $media = $entry.Value
        $sourceFile = $media.Original
        $siblings = Get-ChildItem -LiteralPath $sourceFile.DirectoryName -File -Force

        foreach ($sidecar in $siblings) {
            if ($sidecar.FullName.Equals($sourceFile.FullName, [System.StringComparison]::OrdinalIgnoreCase)) {
                continue
            }

            $ext = $sidecar.Extension.ToLowerInvariant()
            $isSubtitle = $SubtitleExtensions -contains $ext
            $isExactSidecar = $includeExactArtworkSidecars -and ($ExactSidecarExtensions -contains $ext) -and
                $sidecar.BaseName.Equals($sourceFile.BaseName, [System.StringComparison]::OrdinalIgnoreCase)

            if (-not $isSubtitle -and -not $isExactSidecar) {
                continue
            }

            if ($isSubtitle -and -not $sidecar.BaseName.StartsWith(
                $sourceFile.BaseName,
                [System.StringComparison]::OrdinalIgnoreCase
            )) {
                continue
            }

            $suffix = ''
            if ($isSubtitle -and $sidecar.BaseName.Length -gt $sourceFile.BaseName.Length) {
                $suffix = $sidecar.BaseName.Substring($sourceFile.BaseName.Length)
                if ($suffix -notmatch '^[._-]') {
                    $suffix = '.' + $suffix
                }
            }

            $sidecarTarget = Join-Path $media.TargetDirectory ($media.TargetBaseName + $suffix + $ext)
            if ($sidecar.FullName.Equals($sidecarTarget, [System.StringComparison]::OrdinalIgnoreCase)) {
                continue
            }

            if ((Test-Path -LiteralPath $sidecarTarget) -or -not $plannedTargets.Add($sidecarTarget)) {
                $plan.Add((New-PlanRow -Action 'MoveSidecar' -MediaType 'Sidecar' -Source $sidecar.FullName -Destination $sidecarTarget -Status 'Conflict' -Reason 'Cieľový sidecar už existuje; nič sa neprepíše.' -Confidence $media.Confidence))
                continue
            }

            $plan.Add((New-PlanRow -Action 'MoveSidecar' -MediaType 'Sidecar' -Source $sidecar.FullName -Destination $sidecarTarget -Status 'Planned' -Reason "Sidecar pre $($sourceFile.Name)" -Confidence $media.Confidence))
        }
    }
}

if ($Apply) {
    foreach ($item in $plan) {
        if ($item.Status -ne 'Planned') {
            continue
        }

        try {
            if (-not (Test-Path -LiteralPath $item.Source -PathType Leaf)) {
                $item.Status = 'Failed'
                $item.Reason = 'Zdroj už neexistuje.'
                continue
            }

            if (Test-Path -LiteralPath $item.Destination) {
                $item.Status = 'Conflict'
                $item.Reason = 'Cieľ vznikol počas behu; nič sa neprepísalo.'
                continue
            }

            $destinationDirectory = Split-Path -Parent $item.Destination
            New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
            Move-Item -LiteralPath $item.Source -Destination $item.Destination
            $item.Status = 'Moved'
        }
        catch {
            $item.Status = 'Failed'
            $item.Reason = $_.Exception.Message
        }
    }

    if ($removeEmptyFolders) {
        $directories = Get-ChildItem -LiteralPath $sourcePath -Recurse -Directory -Force |
            Sort-Object { $_.FullName.Length } -Descending

        foreach ($directory in $directories) {
            $containsAnything = Get-ChildItem -LiteralPath $directory.FullName -Force | Select-Object -First 1
            if ($null -eq $containsAnything) {
                try {
                    Remove-Item -LiteralPath $directory.FullName -Force
                    $plan.Add((New-PlanRow -Action 'RemoveDirectory' -MediaType 'Directory' -Source $directory.FullName -Destination '' -Status 'Removed' -Reason 'Prázdny priečinok.' -Confidence 'High'))
                }
                catch {
                    $plan.Add((New-PlanRow -Action 'RemoveDirectory' -MediaType 'Directory' -Source $directory.FullName -Destination '' -Status 'Failed' -Reason $_.Exception.Message -Confidence 'High'))
                }
            }
        }
    }
}

$plan | Export-Csv -LiteralPath $logPath -NoTypeInformation -Encoding UTF8

$summary = $plan | Group-Object Status | Sort-Object Name
Write-Host ''
Write-Host 'Výsledok:' -ForegroundColor Green
foreach ($group in $summary) {
    Write-Host ('  {0,-16} {1,6}' -f $group.Name, $group.Count)
}
Write-Host ''
Write-Info "CSV report: $logPath"

if (-not $Apply) {
    Write-Warn 'Toto bol iba náhľad. Skontroluj CSV report a na reálny presun použi apply.cmd.'
}
else {
    Write-Warn 'Po presune spusti v Plexe Scan Library Files. Ak výsledok nesedí, použi undo-from-log.ps1 s týmto CSV logom.'
}

$failedCount = @($plan | Where-Object { $_.Status -eq 'Failed' }).Count
if ($failedCount -gt 0) {
    exit 2
}
exit 0
