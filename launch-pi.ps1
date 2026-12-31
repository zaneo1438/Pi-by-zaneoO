$ErrorActionPreference = "SilentlyContinue"

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$url = "http://127.0.0.1:3001/"
$health = "http://127.0.0.1:3001/api/health"

function Test-PiUp {
    try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri $health -TimeoutSec 1
        return ($resp.StatusCode -eq 200)
    } catch {
        return $false
    }
}

if (-not (Test-PiUp)) {
    Set-Location $dir
    if (-not (Test-Path (Join-Path $dir "dist\index.html")) -or -not (Test-Path (Join-Path $dir "dist-server\index.js"))) {
        Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run build" -WorkingDirectory $dir -WindowStyle Hidden -Wait
    }
    Start-Process -FilePath "node" -ArgumentList "dist-server/index.js" -WorkingDirectory $dir -WindowStyle Hidden
    for ($i = 0; $i -lt 80; $i++) {
        if (Test-PiUp) { break }
        Start-Sleep -Milliseconds 250
    }
}

$chromeCandidates = @(
    (Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Google\Chrome\Application\chrome.exe"),
    (Join-Path $env:LocalAppData "Google\Chrome\Application\chrome.exe")
)
$chrome = $chromeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if ($chrome) {
    Start-Process -FilePath $chrome -ArgumentList ("--app=" + $url)
} else {
    Start-Process $url
}
