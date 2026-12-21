param(
    [string]$BaseUrl = "http://127.0.0.1:8081",
    [string]$Token = "dev-internal-token-cambiar-en-produccion",
    [string]$CertPemPath = ""
)

Write-Host "1. Probando GET $BaseUrl/health ..." -ForegroundColor Cyan
$health = Invoke-RestMethod -Method Get -Uri "$BaseUrl/health"
$health | ConvertTo-Json -Depth 4

if (-not $health.extensions.soap -or -not $health.extensions.zip) {
    Write-Warning "Habilita extension=soap y extension=zip en C:\PHP\php.ini antes de emitir a SUNAT."
    exit 1
}

if ($CertPemPath -eq "" -or -not (Test-Path $CertPemPath)) {
    Write-Host "`nPara probar POST /emitir contra SUNAT Beta, pasa la ruta de tu certificado PEM de prueba:" -ForegroundColor Yellow
    Write-Host "  .\examples\test_emitir.ps1 -CertPemPath 'C:\ruta\certificate.pem'"
    exit 0
}

$payload = Get-Content -Path "$PSScriptRoot\emitir_factura_beta.json" -Raw | ConvertFrom-Json
$certBytes = [System.IO.File]::ReadAllBytes($CertPemPath)
$payload.empresa.certificado.contenido_base64 = [Convert]::ToBase64String($certBytes)

$body = $payload | ConvertTo-Json -Depth 10
$headers = @{
    "Content-Type"     = "application/json; charset=utf-8"
    "X-Internal-Token" = $Token
}

Write-Host "`n2. Probando POST $BaseUrl/emitir (SUNAT Beta) ..." -ForegroundColor Cyan
$response = Invoke-RestMethod -Method Post -Uri "$BaseUrl/emitir" -Headers $headers -Body $body
$response | Select-Object ok, estado_sunat, nombre_archivo, hash_cpe, qr_cadena, sunat, error | ConvertTo-Json -Depth 6
