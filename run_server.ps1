$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $root "server.log"
Set-Location -LiteralPath $root

"[$(Get-Date -Format o)] starting server" | Out-File -FilePath $log -Encoding utf8 -Append
& "C:\Python314\python.exe" -B (Join-Path $root "server.py") 1>> $log 2>> $log
"[$(Get-Date -Format o)] server stopped with exit code $LASTEXITCODE" | Out-File -FilePath $log -Encoding utf8 -Append
