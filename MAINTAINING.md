# 维护约定

## 发版节奏

**不要每改一次就发版。** 日常改动只 `commit` + `push`；攒到一批（或用户明确说要发版）再打一次 release。

```powershell
git add -A
git commit -F msg.txt          # 多行信息用文件传，见下
git push

# 需要发版时（版本号手动递增）
git archive -o ../mcmod-page-vX.Y.zip --prefix=mcmod-page/ HEAD
gh release create vX.Y ../mcmod-page-vX.Y.zip --title "mcmod-page vX.Y" --notes-file notes.md
```

## 网络：GitHub 直连时通时不通，代理反而稳（2026-12-01 实测）

本机跑着 v2rayN，HTTP 代理在 `127.0.0.1:10808`。实测结论和直觉相反：

```
直连 github.com        有时 200，有时 git push 等到 21 秒后 Failed to connect
走 127.0.0.1:10808     稳定可用
```

`git push` / `gh` 都吃 `HTTPS_PROXY`，所以**默认挂代理**，失败再摘掉试直连：

```powershell
$env:HTTPS_PROXY="http://127.0.0.1:10808"; $env:HTTP_PROXY="http://127.0.0.1:10808"
git push origin main
gh release create vX.Y ../mcmod-page-vX.Y.zip --title "mcmod-page vX.Y" --notes-file notes.md

# 万一代理不通，再退回直连（git 要显式抹掉代理设置，环境变量它不一定听）
git -c http.proxy= -c https.proxy= push origin main
```

判据：`curl -s -o NUL -w "%{http_code}" https://github.com` 返回 200 才算连上；
`Failed to connect … after 21000 ms` 是网络问题，不是仓库配置错，换通道重试即可。

**先确认代理还在监听**——v2rayN 关掉之后 10808 会被拒，报错形如
`Failed to connect to github.com:443 over proxy 127.0.0.1`，很容易被误读成「代理也不通」：

```powershell
Test-NetConnection -ComputerName 127.0.0.1 -Port 10808 -InformationLevel Quiet   # False = 代理没开
Get-Process v2rayN -ErrorAction SilentlyContinue                                 # 空 = 进程没跑
```

端口关了就直接走直连（`-c http.proxy= -c https.proxy=`），别再对着环境变量试。

## 发布正文是公开的：别写交付清单

release 正文对外可见。**不要写 classId、模组名 + 交付行数、哪天写了哪批**——
那是内部工作记录，不是变更说明。写「规则/脚本改了什么、为什么改、升级要注意什么」就够了。

v2.10 初稿曾把「本轮交付」表格（四个 classId 与行数）写进正文，已删除。

## 为什么用 `git archive` 而不是压缩文件夹

- 只打包被跟踪的文件，自动排除 `.git`；
- 遵循 `.gitattributes`：`install.sh` 保持 LF（否则 macOS / Linux 上 `bad interpreter`），`*.ps1` 保持 CRLF；
- 不会把 `__pycache__`、生成的 `*.mcmod.html` 带进包里。

## 提交信息的坑

多行提交信息用 `git commit -F 文件`，不要直接 `-m "..."`。命令行里的引号会截断参数，commit 静默失败，随后的 `git archive HEAD` 就会打到上一个（旧的）提交上，发布包里是旧内容。
