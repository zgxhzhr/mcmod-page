# 第三方组件与许可边界

本仓库（`mcmod-page`）是 **CC BY-NC-SA 4.0**。配套的导出端 meowarchive 是独立仓库，许可不同；
这份文件把边界写清楚。

## 一、本仓库自己的东西（CC BY-NC-SA 4.0）

| 内容 | 说明 |
|---|---|
| `scripts/` 下的写作、校验与批量脚本 | 页面检查、AI 味检查、交付校验、预览生成、批量面板等 |
| `scripts/mcauto/` 的启动与 supervisor 封装 | `run-export-job.py` 的底层实现 |
| `rules/`、`SKILL.md`、`README.md` | 写作规则与说明 |
| `examples/` 中的代码与文字 | 见下方「例外」 |

许可全文见 `LICENSE`。

## 二、配套导出端 meowarchive（独立仓库，MPL-2.0）

| 项 | 内容 |
|---|---|
| 仓库 | [zgxhzhr/meowarchive](https://github.com/zgxhzhr/meowarchive) |
| 许可 | **Mozilla Public License 2.0（MPL-2.0）**，许可全文随 meowarchive 仓库与 jar 内 `META-INF/licenses/MPL-2.0.txt` 分发 |
| 产物 | `meowarchive-<loader>-<MC版本>-<版本>.jar`，发布在 meowarchive 仓库的 release 里，**不随本仓库分发** |

本仓库的导出流程只使用 meowarchive；不再内置或依赖其他历史导出工具。

## 三、运行环境依赖（不随本仓库分发）

| 组件 | 许可 | 说明 |
|---|---|---|
| Minecraft / Forge / Fabric / NeoForge | Mojang / 各自上游 | 用户自行安装 |
| Fabric API | Apache-2.0 | 导出时作为运行前置，由用户自行安装 |

## 四、例外：`examples/` 里的第三方内容

`examples/` 提供的是**写好的示例页面**。其中出现的：

- 模组名、物品名、生物名
- 模组图标、物品贴图

**版权归对应模组作者**，不在本仓库许可的授权范围内。示例仅用于说明
页面结构与写法，复制使用时请替换为你自己的内容，或遵守原模组的授权条款。

## 五、给使用者的提醒

1. 本仓库内容（CC BY-NC-SA 4.0）**不允许商用**；衍生作品须以同样协议发布。
2. meowarchive 按 **MPL-2.0** 分发，使用时请遵守其仓库中的许可要求。
3. 导出时请从 meowarchive 的 release 下载与目标 MC 版本、加载器对应的 jar。
