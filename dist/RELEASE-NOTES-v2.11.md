# mcmod-page v2.11

> 相对 v2.10 的增量。这一版几乎全部来自一轮真实交付（126 条 + 介绍页）里被用户逐条挑出来的问题：
> 每条都落成了规则判据或脚本检查，而不是改完就算了。

## 一、图标勾选改用显式布尔（v2.56 批量脚本）

导入 JSON 新增两个可选字段，直接控制「删除大图标 / 删除小图标」：

```json
"icon32": "...", "icon128": "...",
"deleteSmallIcon": true, "deleteLargeIcon": true,
"remark": "..."
```

字段顺序：`html, icon32, icon128, deleteSmallIcon, deleteLargeIcon, remark`。

没写布尔时的默认判定：

| 对象 | 删除小图标 | 删除大图标 |
|---|---|---|
| 抽象资料（综合父资料 / 引用文本 / 通用文本） | 勾 | 勾 |
| 维度 / 自然生成 | 勾 | 勾 |
| 实体缺 `icon32` | **不勾** | 按有无大图标判定 |
| 其余 | 无 `icon32` 则勾 | 无 `icon128` 且无 `icon32` 则勾 |

实体那一行是新口径：小图标应当是头像，缺图时先别勾删除，否则「缺图」会变成「永久的没有小图标」。

## 二、新增 `scripts/parse-structure.py`

从 jar 的 `structures/*.nbt` 直接读结构页需要的数据，不用进游戏：

```bash
python scripts/parse-structure.py <jar> [结构名] [--json]
```

输出 `size`、`block_entries`、`palette`（方块与状态数）、`entities`（内嵌实体）、`containers`（箱子战利品表）。

结构 NBT 里可以**直接内嵌实体**（带 UUID 与 `PersistenceRequired` 的完整实体 NBT），
`forge/biome_modifier` 完全覆盖不到这一类——这条已经让一批实体页从「没有刷怪配置」改成
「生成：X 的结构内部，随结构一起放置」。

## 三、取证纪律（rules/09）

- **否定性结论**：写「不会 / 没有 / 不支持」前要过四类入口（物品 `m_7203_`/`m_8064_`/`m_8105_`/`m_6742_`/procedure；
  方块 `m_6227_`/`m_5573_`/`MenuProvider`/`BlockEntity`；实体 goals/attributes/bossInfo/生成来源；
  效果 tick/施加/属性修正），并在证据表写明查了哪几个。只写「已验证」不算取证。
- **材料获取途径反查**：配方 → 战利品表（注意顶层箱子表也会漏） → 实体名换 lang 显示名 →
  模组改写原版掉落要单独说一句。不能用正则扫 loot JSON 全文（字段名会污染结果）。

## 四、物品与实体的判据（rules/04）

- 0 饱食度 + `UseAnim.DRINK` + 返还玻璃瓶 = **药水**，不是食物；
- 带 `UseAnim.BOW` 要看 `m_7203_`：有 `XxxEntity.shoot(...)` 就是**可发射的远程武器**，
  写清初速度与散布；上一版判反过（把会发射的写成「不会自行发射」）；
- 注册名 ≠ 类名（`minion_nightmare` → `NightmareEntity`），不能拿注册名拼类名；
- goal 类名不进正文，映射成行为描述；
- 同名对象加限定（`Nightmare (Minion)`、`Nightmarish Altar (Used)`），不能因重名删页；
- 堆叠上限 0 的内部物品不建页；自然生成条目没有图标（别拿结构内部方块冒充）；
- **兜底句禁令**：换到同类另一件物品上依然读得通的句子必须删，附四条查实际用途的线；
- 实体生成信息：biome modifier / 结构内嵌 / 仪式召唤 / 确实没有，四种写法。

## 五、模组页口径（rules/02、03）

- 模组页**不写装备清单与矿物细节**（细节归资料页；概述一句话就够）；
- 抽象归类句（「分两条线」「走另一条材料链」「围绕 X 展开」「X 才有 Y」）一律改写或删除，
  `ai-tell-check.py` 已内置这四类检测；
- 原版对象用官方中文名（唤魔者 / 沙子 / 青蛙），模组对象保留英文；
- **实现层描述不进正文，也不进附言**：附言只写「名称取自哪里、图标取自哪里」。

## 六、导出器事实（rules/07）

- 自动导出配置全字段（targets/sizes/animatedIcons/autoConfirm/exitWhenDone…）与三种用法；
- **做资料页时 `animatedIcons: false`**：站点允许 GIF，是我们这条上传链路只处理 32/128 PNG；
- 效果（BUFF/DEBUFF）只导出图标、不写 `_effects.json`，是当前分支的正常现象；
- 从 jar 扒数据的四个坑：配方目录单复数、同输出取材料最多的那条、类型按注册类判定、数值按公式算；
- 无人值守启动清单补 Fabric 两条（重复 ASM 导致启动即退且无日志；Fabric 侧要自带 fabric-api）与四行现象速查表；
- 改生成脚本**必须带数量断言**：区间替换吃掉整段在 audit 里是完全静默的。

## 七、脚本改进

| 脚本 | 变化 |
|---|---|
| `audit-delivery.py` | 新增 10+ 类检查：饥饿值/饱和度图标、兜底句（段首判定）、原版英文名、goal 类名、实体缺图、`maxstack=0`、自然生成带图、附言实现细节、附言缺口式说明、图标布尔一致性 |
| `ai-tell-check.py` | 新增抽象归类/口号句检测（分 N 条线、走另一条…链、X 才有 Y、围绕…展开） |
| `preflight.py` | 新增「预览页过期」阻断（`preview.html` 比源文件旧就让改完正文没重跑 `make-preview`） |
| `refresh-skill-shas.py` | 规则改完一键重写所有交付 README 的指纹 |

## 八、删掉安装桌面控制类工具的建议

技能不再建议用户安装 Windows MCP 一类桌面通道：§0.2 整节删除，§0.4 改为「确认交付方式」，
默认由用户自己粘稿子。装不装桌面自动化属于用户自己决定的事。

## 升级说明

- 批量脚本 v2.56：`syncIconDeleteBoxes` 改为接收整行数据，旧行为在不写布尔时保持兼容；
- 已有交付无需回改：不写 `deleteSmallIcon` / `deleteLargeIcon` 时走默认判定；
  但**实体缺小图标**的条目行为会变（不再自动勾删除小图标），这是本次有意调整。
