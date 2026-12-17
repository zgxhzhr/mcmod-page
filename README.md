# mcmod-page

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-lightgrey.svg)](LICENSE)

> **许可：CC BY-NC-SA 4.0**（署名—非商业性使用—相同方式共享 4.0 国际）。
> 可自由使用、修改、再分发，但须署名、不得商用、衍生作品须以同样协议发布。全文见 [LICENSE](LICENSE)。

MC百科（mcmod.cn）的两套配套工具：

1. **页面编写技能** —— 路由页 + 规则块，把模组 jar 变成能直接粘进百科「源代码编辑器」的正文，并按站方审核口径自检
2. **导出流水线** —— 一条命令把模组 jar 跑进游戏、自动导出站方格式的物品/实体数据（JSON + 图标），可直接交给站方

两块共用一套脚本目录，但互相独立：只写页面不需要游戏，只导数据不需要读规则块。

---

## 一、页面编写技能

```
SKILL.md                    路由页（133 行）：任务 → 必读规则块 → 工具速查
rules/                      8 个规则块，按任务分文件；§编号与 SKILL.md 一致
  01-语法与规范.md            正文语法、编辑规范、排版决策链
  02-模组页.md               模组页结构、标题层级、分节、附言、版本信息禁令
  03-语体与去AI味.md          文风标尺、口语对照、对比句式清单、实测案例
  04-资料页与图标.md          资料页正文与字段、排版细则、图标全流程
  05-批量与合并综合.md        通用文本 / 合并 / 综合 / 抽象资料 / 批量新增 / 注入脚本
  06-分类与判定.md            专有名词、命名、食物属性、模组分类、短页面判定
  07-工具与交付.md            渲染转换工具、常见坏表、提交前校验、交付话术
  08-环境与本地模型.md        安装、本机路径、7B 改写模型
```

**为什么拆成路由**：单体曾到 178 KB / 3599 行，模型一次读不完只能跳读，
而规则是「漏一条退一次」的性质 —— 跳读等于没读。
拆成路由后，写模组页只读 02 + 03，写资料页只读 04 + 03。

### 安装

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

装完重启会话，或显式 `skill mcmod-page`。

自检（跑不通就是没装好）：

```powershell
cd "$env:USERPROFILE\.dsh\skills\mcmod-page"
python scripts\check-page-structure.py --help
```

### 交付前必答三问

```
1. 这一页的 h1/h2 各几个？          §6.2.2.34 / §6.2.2.35
2. 画廊在末尾吗？要不要 ban？        §6.2.2.31.1
3. 正文里有没有一句话只讲某一个物品/实体？   红线：模组页只写摘要
```

---

## 二、导出流水线

把模组 jar 变成站方能直接吃的 `json + png`。全程无人值守：隔离环境、自动进世界、
自动触发导出、自动补前置、自动收产物。

### 换一台机器怎么装

先跑能力自检，再按缺口补：

```powershell
cd scripts\mcauto
python doctor.py          # 环境 / 启动器 / 工具 jar / 网络 四类逐项报缺什么
```

路径统一在 `scripts/mcauto/config.json`（或用 `MCAUTO_CONFIG` 指别的文件）。

### 支持矩阵

导出工具是**自研的 meowarchive（喵呜档案导出机，MPL-2.0）**，发布在
[zgxhzhr/meowarchive](https://github.com/zgxhzhr/meowarchive)。

- 覆盖 Minecraft **1.7.10 到 26.4**；
- 每个 MC 版本可用的加载器与对应 jar，以 meowarchive **最新 release 的资产清单**为准；
- 资产名形如 `meowarchive-<loader>-<MC版本>-<工具版本>.jar`；
- 全版本 release 与单版本 tag（`v<MC版本>-<工具版本>`）并存，旧版本仍按单版本 tag 发布。

> 导出工具只使用 meowarchive；导出前请把对应 MC 版本、加载器的 jar 放进目标实例。

### 一条命令

用技能自带的 `scripts/run-export-job.py`，通过 job 文件启动导出：

```powershell
python scripts/run-export-job.py --version <PCL 版本名> ^
    --jar <meowarchive.jar> --jar <目标模组.jar> --namespace <modid> --loader <fabric|forge|neoforge>
```

它负责写入 job 文件与 `options.txt`、启动客户端、追踪 `events.jsonl` 与心跳、按退出码和 `status.json` 归因，
失败时换输出目录重试。job 契约与字段说明见 meowarchive 仓库的 `EXTERNAL_SUPERVISOR.md`，以及 `rules/07 §5.8`。

目标模组的**硬依赖要一起放进 `mods/`**（缺前置时客户端会直接卡在
「1 error has occurred」的加载错误页，不会进世界）。

批量目前是逐模组跑——meowarchive 一次只导一个命名空间。

### 交付目录结构

```
<game>/meowarchive-export/
├ status.json                                导出状态（DONE / 失败与可疑计数）
├ failures.txt                               失败/无可见模型/可疑明细，无异常时不生成
├ animated-report.txt                        动图判定明细
└ <ns>/
    ├ <ns>_items.json                        JSONL，物品与方块物品
    ├ <ns>_entities.json                     JSONL
    ├ <ns>_effects.json                      JSON 数组（BUFF / DEBUFF）
    ├ <ns>_fluids.json                       JSONL，流体与变体
    ├ <ns>_recipes.json                      JSONL，配方（仅配方导出）
    ├ <ns>_guis.json                         配方 GUI 底图与变体（仅配方导出）
    ├ <ns>_all.json                          可选的合并文件，默认关闭
    ├ preview.html                           单文件预览页，图标内嵌
    ├ <ns>_recipes_preview.html              配方预览页（仅配方导出）
    ├ icons/<path>_32.png、_128.png
    └ guis/…                                 配方底图与动图（仅配方导出）
```

读产物统一走 `scripts/meowarchive_io.py`：它抹平 items `englishName`（小写 e）与
entities `Englishname`（大写 E）的差异；优先读可选的 `_all.json`，没有就回落分文件。

**不做任何格式转换** —— 工具输出什么就交什么，站方直接吃。

### 流水线脚本

| 脚本 | 做什么 |
|---|---|
| `scripts/run-export-job.py` | 用 job 文件跑一次导出，并按 supervisor 契约归因 |
| `scripts/mcauto/supervisor.py` | 启动、心跳、超时与结局归因 |
| `scripts/mcauto/launcher.py` | 读 PCL 的 version json 生成 java 命令行（不启动 PCL） |
| `scripts/mcauto/config.py` / `config.json` | 路径配置 |
| `scripts/mcauto/doctor.py` | 环境、启动器、meowarchive jar 与网络自检 |

---

## 三、脚本总表

### 页面相关

| 脚本 | 用途 |
|---|---|
| `check-page-structure.py` | 结构自检：跨级标题、`<h2>` 误用、不支持的标签、标签闭合 |
| `ai-tell-check.py` | AI 味评分（词表 + 句长分布） |
| `render-mc-model.py` / `batch-render-models.py` | 按 `models/block/*.json` 还原方块外观（带 UV） |
| `render-block-iso.py` | 简单立方块等轴测 |
| `render-item-3d.py` | 物品 3D 预览 |
| `render-spawn-egg.py` | 刷怪蛋图标 |
| `md2mcmod.py` / `md2mcmod-html.py` | Markdown → 百科 HTML |
| `rowspan.py` | 表格首列合并 |
| `gen-items.py` | 批量新增资料 JSON |
| `mcmod-batch.user.js` | 页面内批量面板：新增 / 编辑资料 / 模组介绍再编辑 / 连续执行 |
| `install-extension.py` | 把油猴脚本装成浏览器扩展（MV3，含 `/class/edit/*`） |

### 批量面板支持页面

```
/item/add/*     批量新增资料
/item/list/*    读取列表与编辑链接
/item/edit/*    批量编辑已有资料
/class/edit/*   模组介绍再编辑（v2.40 起）
/verify*        审核列表读取
```

两种装法：油猴直接粘 `scripts/mcmod-batch.user.js`；或跑 `python scripts/install-extension.py`
→ `edge://extensions` → 加载解压缩的扩展 → 选 `%LOCALAPPDATA%\McmodBatchExt`。

---

## 四、环境要求

| 依赖 | 用途 | 说明 |
|---|---|---|
| PCL + 已安装的 MC 版本 | 导出流水线 | 只读它的 `versions/` 和 `libraries/`，不启动 PCL 本体 |
| JDK 17 / 21 | 跑客户端 | 1.20.1 用 17，1.21.1 用 21 |
| Python + Pillow | 全部脚本 | 图标处理要用 |
| 代理（可选） | 下前置 | 直连 Modrinth 约 0.06 MB/s，走代理 1.7 MB/s |

**不可分发的部分**：

- 原版材质（`vanilla-1.20.1` / `1.21.4` 客户端 jar 里的贴图）
- 模组 jar 与解包源码、渲染产物、脱敏前的审核列表快照
- 各脚本里的本机路径（`E:\Mod\...`）换机器要改

---

## 五、维护

### 改完推上去

```powershell
git add -A
git commit -m "..."
git push origin main
```

**如果 push 报 `Failed to connect to github.com:443 over proxy 127.0.0.1`**：
本机 git 配了代理，代理没开时连不上但直连是通的。一次性绕过：

```powershell
git -c http.proxy= -c https.proxy= push origin main
```

### 改完之后

| 改了什么 | 要做什么 |
|---|---|
| `rules/` 或 `SKILL.md` | 跑 `install.ps1` 同步到技能目录 |
| `scripts/mcmod-batch.user.js` | 跑 `install-extension.py`，再去 `edge://extensions` 重新加载 |

## License

- **本仓库（代码 + 文档）：CC BY-NC-SA 4.0**（署名—非商业性使用—相同方式共享 4.0 国际），全文见 [LICENSE](LICENSE)
- **导出器 meowarchive 是自研 MPL-2.0**，发布在[独立仓库](https://github.com/zgxhzhr/meowarchive)，不在本仓库 release；
  meowarchive 采用 MPL-2.0（独立的可分发二进制），本仓库的文档与脚本为 CC BY-NC-SA 4.0
- 本仓库 release 只放本仓库许可下的产物
- `examples/` 中的模组名/图标版权属原作者，不在本仓库许可范围内

完整边界见 [THIRD-PARTY.md](THIRD-PARTY.md)。
