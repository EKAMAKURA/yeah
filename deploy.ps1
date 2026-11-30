# GitHub Pages へ公開（verify.ps1 が通ったときだけ public/index.html を送る）
# 使い方: powershell -ExecutionPolicy Bypass -File .\deploy.ps1 "変更の説明"
param([string]$Message = '更新')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$site = Join-Path $PSScriptRoot '.site'
if (-not (Test-Path (Join-Path $site '.git'))) { throw '.site がありません（初回は docs/02_setup.md の手順で作る）' }
& powershell -NoProfile -ExecutionPolicy Bypass -File .\verify.ps1
if ($LASTEXITCODE -ne 0) { Write-Host 'verify が通らないので公開しません' -ForegroundColor Red; exit 1 }
if (git status --porcelain) { throw '未コミットの変更があります。コミットしてから公開してください' }
git -C $site pull --ff-only origin main
if ($LASTEXITCODE -ne 0) { throw 'GitHub 側に別の変更があります。確認してください' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'public\index.html') -Destination (Join-Path $site 'index.html') -Force
git -C $site add index.html
git -C $site diff --cached --quiet
if ($LASTEXITCODE -eq 0) { Write-Host '公開中の版と同じなので、送るものはありません' -ForegroundColor Yellow; exit 0 }
$src = (git rev-parse --short HEAD)
git -C $site commit -q -m "$Message (source $src)"
git -C $site push origin site:main
if ($LASTEXITCODE -ne 0) { throw 'GitHub への送信に失敗しました' }
Write-Host '公開しました: https://ekamakura.github.io/yeah/ （反映まで1〜2分）' -ForegroundColor Green
