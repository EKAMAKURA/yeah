# 面白い事をyeah 合格判定（仕様 docs/01_spec.md §6）。試験を足したら Invoke-Step を足す
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$results = @()
function Invoke-Step($name, [scriptblock]$block) {
  Write-Host "== $name" -ForegroundColor Cyan
  & $block
  $ok = ($LASTEXITCODE -eq 0)
  $script:results += [pscustomobject]@{ 項目 = $name; 判定 = $(if ($ok) { 'pass' } else { 'FAIL' }) }
}
Invoke-Step 'ビルド' { node build.cjs }
Invoke-Step 'HTML 検査（外部参照なし・構文・🏠）' { node tests/check_html.cjs }
Invoke-Step 'お題データとくじ' { node --test tests/odai.test.cjs }
Invoke-Step '進行の再生（回答・投票・座布団・途中参加・殿堂）' { node --test tests/engine.test.cjs }
Invoke-Step 'ルール（模擬RTDB・全ゲーム分）' { node --experimental-eventsource --test tests/rules.test.cjs }
Invoke-Step '統合（模擬RTDB・2ラウンド通し・取り合い・殿堂）' { node --experimental-eventsource --test tests/integration.test.cjs }
Invoke-Step '画面の通し試験（DOM代役・3人）' { node --experimental-eventsource --test tests/ui_smoke.test.cjs }
$results | Format-Table -AutoSize
if ($results.判定 -contains 'FAIL') { Write-Host 'verify: FAIL' -ForegroundColor Red; exit 1 }
Write-Host 'verify: PASS' -ForegroundColor Green
exit 0
