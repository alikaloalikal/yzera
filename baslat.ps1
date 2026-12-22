$ErrorActionPreference = 'SilentlyContinue'
$dizin = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $dizin
$port = 7391
if ($env:YZERA_PORT -as [int]) { $port = [int]$env:YZERA_PORT }
$adres = "http://127.0.0.1:$port/api/durum"

function SunucuAyakta {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri $adres -TimeoutSec 1
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

# Arayüzdeki "aç" düğmesi için yzera:// bağlantısını tanıt (yalnızca bu kullanıcı, yönetici gerekmez).
$node = (Get-Command node).Source
if ($node) {
  $kok = 'HKCU:\Software\Classes\yzera'
  New-Item -Path "$kok\shell\open\command" -Force | Out-Null
  Set-ItemProperty -Path $kok -Name '(default)' -Value 'URL:YZERA'
  Set-ItemProperty -Path $kok -Name 'URL Protocol' -Value ''
  $komut = 'conhost.exe --headless "{0}" "{1}"' -f $node, (Join-Path $dizin 'sunucu.js')
  Set-ItemProperty -Path "$kok\shell\open\command" -Name '(default)' -Value $komut
}

if (-not (SunucuAyakta)) {
  Start-Process -FilePath 'node' -ArgumentList 'sunucu.js' -WorkingDirectory $dizin -WindowStyle Hidden
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 150
    if (SunucuAyakta) { break }
  }
}

$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path $edge)) { $edge = Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe' }
if (-not (Test-Path $edge)) { $edge = 'msedge.exe' }

# Ayrı profil: kapatma betiği yalnızca YZERA penceresini hedefleyebilsin, tarayıcıya dokunmasın.
$profil = Join-Path $dizin 'profil'

$giris = (Get-Content (Join-Path $env:USERPROFILE '.yzera-giris') -Raw).Trim()

Start-Process -FilePath $edge -ArgumentList @(
  "--app=http://127.0.0.1:$port/?g=$giris",
  "--user-data-dir=$profil",
  '--window-size=1280,880',
  '--no-first-run',
  '--no-default-browser-check'
)
