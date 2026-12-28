# 把「MC百科 批量新增」装成浏览器扩展（Edge / Chrome 通用）
# 装一次之后：/item/add/ 出现「批量新增」面板；/item/list/ 出现「列表工具」面板（v2.6）。
#
# 用法（在本文件所在目录）：
#   powershell -ExecutionPolicy Bypass -File install-batch-extension.ps1
#   powershell -ExecutionPolicy Bypass -File install-batch-extension.ps1 -Uninstall

param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$here    = Split-Path -Parent $MyInvocation.MyCommand.Path
$src     = Join-Path $here 'mcmod-batch.user.js'
$dest    = Join-Path $env:LOCALAPPDATA 'McmodBatchExt'

if ($Uninstall) {
    if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
    Write-Host "已删除扩展目录：$dest" -ForegroundColor Yellow
    Write-Host "别忘了到 edge://extensions 里把「MC百科 批量新增」移除。" -ForegroundColor Yellow
    return
}

if (-not (Test-Path $src)) { throw "找不到 mcmod-batch.user.js，请把它和本脚本放同一目录。" }

if (-not (Test-Path $dest)) { New-Item -ItemType Directory -Path $dest -Force | Out-Null }
Copy-Item $src (Join-Path $dest 'content.js') -Force
Copy-Item (Join-Path $here 'mcmod-batch-page.js') (Join-Path $dest 'page.js') -Force

$manifest = @'
{
  "manifest_version": 3,
  "name": "MC百科 批量新增",
  "version": "2.65",
  "description": "在 MC百科 新增/编辑资料页、模组新增页与模组介绍编辑页注入批量面板，批量填充并提交。",
  "web_accessible_resources": [
    {
      "resources": ["page.js"],
      "matches": ["https://www.mcmod.cn/*", "https://www1.mcmod.cn/*"]
    }
  ],
  "content_scripts": [
    {
      "matches": [
        "https://www.mcmod.cn/item/add/*",
        "https://www1.mcmod.cn/item/add/*",
        "https://www.mcmod.cn/item/list/*",
        "https://www1.mcmod.cn/item/list/*",
        "https://www.mcmod.cn/item/edit/*",
        "https://www.mcmod.cn/verify*",
        "https://www1.mcmod.cn/item/edit/*",
        "https://www.mcmod.cn/class/add/*",
        "https://www1.mcmod.cn/class/add/*",
        "https://www.mcmod.cn/class/edit/*",
        "https://www1.mcmod.cn/class/edit/*",
        "https://www1.mcmod.cn/verify*"
      ],
      "js": ["content.js"],
      "run_at": "document_idle"
    }
  ]
}
'@
$manifest | Set-Content -Path (Join-Path $dest 'manifest.json') -Encoding UTF8 -NoNewline

Write-Host ''
Write-Host ' 扩展文件已生成：' -ForegroundColor Green
Write-Host "   $dest" -ForegroundColor Cyan
Write-Host ''
Write-Host ' 接下来 3 步（只需一次）：' -ForegroundColor Green
Write-Host '   1) 浏览器打开  edge://extensions  （Chrome 用 chrome://extensions）'
Write-Host '   2) 右上角打开「开发人员模式」'
Write-Host '   3) 点「加载解压缩的扩展」，选择上面那个目录'
Write-Host ''
Write-Host ' 装完后打开 https://www.mcmod.cn/item/add/<classId>/ 或 /item/list/<classId>-1.html ，' -ForegroundColor Green
Write-Host ' 工具栏「读取 (Ctrl+O)」后面会出现「批量新增」按钮。' -ForegroundColor Green
Write-Host ''

try { Start-Process 'msedge.exe' 'edge://extensions' } catch { Write-Host '（无法自动打开浏览器，请手动打开 edge://extensions）' }
