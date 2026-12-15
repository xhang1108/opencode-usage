param(
  [string]$OutFile = (Join-Path $PSScriptRoot "alldiffs.txt"),
  [string[]]$Shas,
  # Manual cutoff. If omitted, the script reads the newest cursor date from
  # the top of $OutFile (alldiffs.txt) so it only fetches commits after the
  # last crawl, avoiding duplicates.
  [string]$Since
)

# Format any author-date value (DateTime from ConvertFrom-Json, or an ISO
# string) as invariant UTC ISO. This is the ONLY header date format written
# now (MEC-F01): the old culture-formatted interpolation ("01/01/2026
# 9:00:00 AM") dropped the zone and AM/PM, so downstream 24h parsing and
# the cursor both drifted by hours.
function Format-IsoUtc {
  param($Value)
  $inv = [System.Globalization.CultureInfo]::InvariantCulture
  if ($Value -is [datetime]) {
    $dt = $Value
  } else {
    $dt = [datetime]::Parse([string]$Value, $inv, [System.Globalization.DateTimeStyles]::AdjustToUniversal)
  }
  return $dt.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ", $inv)
}

# Resolve the cursor date: explicit -Since wins, else parse the first
# "=== <sha> <date> ..." header in $OutFile (date at index 2 after split).
function GetCursor {
  param([string]$Path)
  if ($Since) { return $Since }
  if (Test-Path $Path) {
    # Use the LATEST header date as the cursor (not the first line), because
    # commits may be appended at the end or the file may start with blank lines.
    $latest = $null
    foreach ($h in (Select-String -Path $Path -Pattern '^=== ')) {
      $dt = $null
      if ($h.Line -match '^\s*===\s+(\S+)\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)') {
        # Current format: invariant UTC ISO (MEC-F01).
        $dt = [datetime]::ParseExact($Matches[2], "yyyy-MM-ddTHH:mm:ssZ", [System.Globalization.CultureInfo]::InvariantCulture)
      } elseif ($h.Line -match '^\s*===\s+(\S+)\s+(\d{1,2}/\d{1,2}/\d{4})\s+(\d{1,2}:\d{2}:\d{2})') {
        # Legacy format: local wall time with no zone (kept readable so old
        # alldiffs.txt history still yields a cursor; new headers are ISO).
        $dt = [datetime]::ParseExact("$($Matches[2]) $($Matches[3])", "MM/dd/yyyy HH:mm:ss", $null)
      }
      if ($null -ne $dt) {
        $utc = if ($dt.Kind -eq [DateTimeKind]::Utc) { $dt } else { $dt.ToUniversalTime() }
        if ($null -eq $latest -or $utc -gt $latest) { $latest = $utc }
      }
    }
    if ($latest) {
      # +1s so the last-fetched commit is not re-fetched.
      return $latest.AddSeconds(1).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    }
  }
  return $null
}

# Collect SHAs to fetch.
$targets = @()
if ($Shas -and $Shas.Count -gt 0) {
  $targets = $Shas
} else {
  $cursor = GetCursor $OutFile
  if (-not $cursor) {
    Write-Error "No -Since and no cursor found in $OutFile; cannot auto-fetch. Pass -Shas or seed $OutFile."
    exit 1
  }
  Write-Host "Fetching go.mdx commits since $cursor"
  $targets = @()
  $page = 1
  do {
    $resp = gh api "repos/anomalyco/opencode/commits?path=packages/web/src/content/docs/go.mdx&since=$cursor&per_page=100&page=$page" --jq '.[] | "\(.sha)"' 2>&1
    if ($LASTEXITCODE -ne 0) { Write-Error "gh api failed: $resp"; exit 1 }
    $shas = $resp | Where-Object { $_ }
    $targets += $shas
    $page++
  } while ($shas.Count -eq 100)
  # gh lists commits newest-first. Process OLDEST-first so that stopping at
  # the first failure (MEC-F03) leaves the cursor behind the failed SHA
  # instead of stranding it (and everything older) behind newer successes.
  $reversed = @()
  for ($i = $targets.Count - 1; $i -ge 0; $i--) { $reversed += $targets[$i] }
  $targets = $reversed
}

# Manual mode overwrites; auto mode appends (preserves existing history).
if ($Shas -and $Shas.Count -gt 0) {
  "" | Set-Content $OutFile
}

# Existing SHAs already recorded, to skip duplicates on append.
$seen = @{}
if (Test-Path $OutFile) {
  foreach ($h in (Select-String -Path $OutFile -Pattern '^=== ')) {
    if ($h.Line -match '^\s*===\s+(\S+)') { $seen[$Matches[1]] = $true }
  }
}

$failedSha = $null
foreach ($s in $targets) {
  if ($seen.ContainsKey($s)) { continue }
  $raw = gh api "repos/anomalyco/opencode/commits/$s" 2>&1
  if ($LASTEXITCODE -ne 0) {
    Add-Content $OutFile "ERROR $s : $raw"
    # MEC-F03: stop at the first failure. Continuing would append newer
    # successes whose header dates move the cursor past this SHA forever.
    $failedSha = $s
    break
  }
  try {
    $c = $raw | ConvertFrom-Json
  } catch {
    Add-Content $OutFile "ERROR $s : parse fail"
    $failedSha = $s
    break
  }
  $files = $c.files | Where-Object { $_.filename -like "*go.mdx" }
  if ($files) {
    # Normalize SHA to 7 chars to match existing alldiffs.txt header format.
    $short = $s.Substring(0, [Math]::Min(7, $s.Length))
    $isoDate = Format-IsoUtc $c.commit.author.date
    Add-Content $OutFile "=== $short  $isoDate  $($c.commit.message.Split([Environment]::NewLine)[0]) ==="
    foreach ($f in $files) {
      $lines = $f.patch -split "`n"
      $kept = $lines | Where-Object { $_ -match "^=== " -or ($_ -match "\$" -and $_ -match "^[+-]") } | ForEach-Object { ($_ -replace '\s+',' ').Trim() } | Sort-Object -Unique
      Add-Content $OutFile $kept
    }
    Add-Content $OutFile ""
  }
}
if ($failedSha) {
  Write-Error "fetch_diffs: failed to fetch commit $failedSha (see ERROR line in $OutFile). Stopping here so the cursor does not advance past it; fix the cause and re-run."
  exit 1
}
"DONE" | Add-Content $OutFile
