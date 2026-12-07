#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""资料页 JSON 的交付强自检（SKILL §5.8.3）。

不抽样：把每条资料的全部字段 dump 出来、逐项校验，跑完给 PASS / FAIL 汇总。
阻断项（BLOCK）非零即退出码 1，不允许"带病交付"。

用法：
    python audit-delivery.py 资料页.json
    python audit-delivery.py 资料页.json --intro 介绍页.html --dump
    python audit-delivery.py 资料页.json --json-only        # 只看机器结论

检查项：
    1. 字段：白名单（id/name/ename/regname/category/type/maxstack/damage/html/icon32/icon128/remark，remark 选填）
    2. 附言（**选填**；填了才检查）：结尾「辛苦…机了」、相邻条目不重复、无取证手段词、无括号注释
    3. 正文：非空、<p> 闭合、汉字句长 ≤ 40、无「§」占位符残留
    4. 图标：icon32/icon128 必须是 PNG base64（裸 base64 或带 data: 前缀都接受——rules/04:193 要求裸的）
    5. 断言黑名单（历史上被证伪的说法，只增不减）
    6. 重复度：跨条重复句、8-gram 最高重合，超 30% 提示合并/综合/通用文本
    7. 介绍页（可选）：与资料页同名数值是否一致、残留黑名单
"""
import argparse
import json
import re
import sys
from collections import Counter
from itertools import combinations

# ── 交付规范 ────────────────────────────────────────────────────────
# 与 rules/04 §6.5、rules/05 §6.6 和历史交付（857 条）一致：
#   · 没有 kind 字段
#   · remark 选填（用户可能要求不填）
#   · 图标裸 base64（不加 data: 前缀）
FIELD_ORDER = ["id", "name", "ename", "regname", "category", "type",
               "maxstack", "damage", "durability", "html", "icon32", "icon128",
               "deleteSmallIcon", "deleteLargeIcon", "remark"]

# 历史翻车词表，只增不减（每发现一次就加一条，并注明出事的模组 id）
BLACKLIST = [
    ("没有提供任何配方", "27991：实际 data/onatm/recipes 有 9 个配方"),
    ("没有提供合成配方", "27991：TNT Pick 有 tntpickr.json"),
    ("没有任何配方使用它", "27991：Living Metal 是 Experiment 45 的原料"),
    ("只能从创造模式", "27991：可合成，别写只能创造模式拿"),
    ("无限使用", "27991：durability(1) 是一次性"),
    ("不会提示", "25147：checkBlockArray 失败会生成 BLOCK_MARKER 粒子"),
    ("点燃周围方块", "20947：原版 PrimedTnt 的 explode 是 fire=false"),
    ("名称取自 lang", "25147：lang 里没有该键时这句话就是编"),
]

# 附言里不许出现的取证手段词（只写数据来源，不写怎么查到的）
# 「回复/恢复」：只在康复语境判错，答复语境的「回复」放行
# （审核附言 2026-11-16「此外：回复→恢复~」；用户明确要求不要误伤正常用法）
_HF_REPLY = re.compile(r"^\s*(?:消息|玩家|评论|提问|问题|邮件|他人|对方|一下|框|栏|内容|签名)")
_HF_HEAL_NEXT = re.compile(r"^\s*(?:[0-9０-９]|\[icon:|点|格|颗|生命|血量|饥饿|饱食|饱和度|护甲|盔甲|韧性|体力|魔法|耐久|法力)")
_HF_HEAL_PREV = re.compile(r"(?:可|能|会|每秒|每\s*[0-9]+\s*秒|食用后|饮用后|使用后|治疗后|击杀后|杀死后)\s*$")


def huifu_hits(text: str):
    """返回疑似把「恢复」写成「回复」的片段（答复语境不算）。"""
    out = []
    for m in re.finditer("回复", text):
        after = text[m.end():m.end() + 8]
        before = text[max(0, m.start() - 6):m.start()]
        if _HF_REPLY.match(after):
            continue
        if _HF_HEAL_NEXT.match(after) or _HF_HEAL_PREV.search(before):
            out.append(text[max(0, m.start() - 10):m.end() + 10].replace("\n", " "))
    return out


# 状态效果等级必须用罗马数字（审核附言 2026-11-16：状态效果使用罗马数字而非阿拉伯数字）
_EFF = ("速度|缓慢|急迫|挖掘疲劳|力量|瞬间治疗|瞬间伤害|跳跃提升|反胃|生命恢复|抗性提升|失明|夜视|"
        "饥饿|虚弱|中毒|凋零|生命提升|伤害吸收|饱和|发光|漂浮|好运|霉运|不祥之兆|黑暗|渗透|冰冻|缓降")
# 等级 ≤10 用罗马数字；>10 仍用阿拉伯数字（用户口径 2026-11-16）
_EFF_LVL = re.compile(r"(?<![攻击移挖飞弹])(" + _EFF + r")\s*((?:[1-9]|10))(?![\d.])(?!\s*(?:秒|分钟|分|小时|tick|点|格|颗|%))")


def effect_level_hits(text: str):
    """效果名后直接跟阿拉伯数字等级 → 应改罗马数字（持续时间不算）。"""
    return [m.group(0) for m in _EFF_LVL.finditer(text)]


FORBIDDEN_REMARK = ["反编译", "反混淆", "脚本导出", "抓包", "由我"]

END_RE = re.compile(r"辛苦([喵呜娘]+)机了。?$")  # rules/02 §6.2.3 含「喵娘」特例
SENT_SPLIT = re.compile(r"(?<=[。；])")
CJK = re.compile(r"[\u4e00-\u9fa5]")


def plain(html: str) -> str:
    return re.sub(r"<[^>]+>", "", html)


def grams(text: str, n: int = 8):
    t = re.sub(r"[^\u4e00-\u9fa5]", "", text)
    return {t[i:i + n] for i in range(len(t) - n + 1)}


def audit_items(path):
    blocks, warns, infos = [], [], []
    data = json.load(open(path, encoding="utf-8"))
    infos.append(f"条目数 {len(data)}")

    if not isinstance(data, list) or not data:
        blocks.append("JSON 不是非空数组")

    # 刷怪蛋父资料只写一句（用户口径 2026-11-27）
    _egg_children = [it for it in data
                     if isinstance(it, dict) and not (it.get("regname") or "")
                     and (it.get("category") or "") == "刷怪蛋"]
    _parents = [it for it in data
                if isinstance(it, dict) and not (it.get("regname") or "") and (it.get("html") or "")
                and ("刷怪蛋" in ((it.get("name") or "") + (it.get("category") or "")))]
    for _p in _parents:
        _body = _p.get("html") or ""
        _kids = [it for it in data if isinstance(it, dict) and (it.get("category") or "") == "刷怪蛋"
                 and not (it.get("html") or "") and it is not _p]
        if not _kids:
            continue
        _other_kids = [it for it in data if isinstance(it, dict)
                       and not (it.get("html") or "") and (it.get("category") or "") != "刷怪蛋"
                       and it is not _p]
        if _other_kids:
            continue  # 父资料还管着别的类型，按其它类型的要求写
        if "<table" in _body or len(plain(_body)) > 60:
            warns.append(f"[{_p.get('name')}] 刷怪蛋父资料写长了（{len(plain(_body))} 字"
                         f"{'，含表格' if '<table' in _body else ''}）——只有刷怪蛋时一句话即可，"
                         f"不用列表格（rules/05 §刷怪蛋的父资料只写一句话）")

    prev_end = None
    sections = []          # (name, html, remark) 供重复度计算
    for idx, it in enumerate(data, 1):
        name = it.get("name", f"#{idx}")

        # 装饰方块父页命名：抽象父（无注册名）+ 分类含「装饰方块」应是「XX装饰方块 / XX Blocks」
        _cat = str(it.get("category") or "")
        if not (it.get("regname") or "").strip() and "装饰方块" in _cat:
            _n, _e = (it.get("name") or "").strip(), (it.get("ename") or "").strip()
            if not _n.endswith("装饰方块"):
                warns.append(f"[{name}] 装饰方块父页主要名称宜为「XX装饰方块」（当前 {_n}）")
            if not _e.endswith("Blocks"):
                warns.append(f"[{name}] 装饰方块父页次要名称宜为「XX Blocks」（当前 {_e or '空'}）")

        # 综合身份声明必须打头（rules/05：父=「XX抽象父资料：」、子=「XX子资料（父资料：…」）
        _rem = (it.get("remark") or "").strip()
        if _rem and "功能：综合" in _rem:
            _first = _rem.split("：", 1)[0][:40]
            _is_par = not (it.get("regname") or "").strip() and (it.get("html") or "").strip()
            if _is_par and "抽象父资料" not in _first:
                blocks.append(f"[{name}] 父资料 remark 身份声明未置前：首句应为「XX抽象父资料：用于综合…」（当前 {it.get('name')}）")
            if not _is_par and "子资料" not in _first:
                blocks.append(f"[{name}] 子资料 remark 身份声明未置前：首句应为「XX子资料（父资料：…）」（当前 {it.get('name')}）")

        # 设定页含数字断言 → 提醒在 README 证据表登记「类.常量 = 值」
        _h4 = it.get("html") or ""
        if it.get("type") == "游戏设定" and _h4:
            _nums = re.findall(r"\d+(?:\.\d+)?", re.sub(r"<[^>]+>", "", _h4))
            if len(_nums) >= 3:
                warns.append(f"[{name}] 设定页含 {len(_nums)} 处数字断言（{', '.join(_nums[:6])}…）——"
                             f"逐条在 README 证据表登记「类.常量 = 值 」，写不出源码出处的删掉（rules/09）")

        # 阵营断言缺证据（rules/09）：正文称「亡灵大军/军团/不死单位」但注册名无 undead 依据
        _h3 = it.get("html") or ""
        _rg = (it.get("regname") or "").lower()
        if _h3 and re.search(r"亡灵大军|亡灵军团|不死单位|不死军团", _h3):
            if not re.search(r"undead|zombie|skeleton|revenant|wraith|ghost", _rg):
                blocks.append(f"[{name}] 阵营断言缺证据：正文称「亡灵」，注册名 {_rg or '(空)'} 无 undead 类前缀——"
                              f"先确认其所属池/枚举（rules/09 阵营归属判据）")

        # 首段只写名称 = 审核附言「第一行多余，不用重复写一遍物品名称」（2026-11-17 九条退回）
        _h2 = it.get("html") or ""
        if _h2:
            _ps = re.findall(r"<p>(.*?)</p>", _h2)
            if _ps:
                _fp = re.sub(r"<[^>]+>", "", _ps[0]).strip()
                _nm = (it.get("name") or "").strip()
                if _nm and (_fp == _nm or _fp == _nm + "：" or _fp == _nm + ":"):
                    blocks.append(f"[{name}] 首段只有物品名称（「{_fp}」）——审核附言明确「第一行多余，"
                                  f"不用重复写一遍物品名称」，首段直接写功能/形态")

        # 耐久应进 durability 字段，不在正文重复（rules/04 §6.5.1，2026-11-17 9120 实测）
        _h = it.get("html") or ""
        if _h and not it.get("durability"):
            _m = re.search(r"耐久\s*[:：]?\s*\d+", _h)
            if _m:
                blocks.append(f"[{name}] 正文写了耐久数值（{_m.group(0)}）但 durability 字段为空——"
                              f"耐久是站点字段，应填 JSON 的 durability，正文不重复")

        # 资料页不加 [ban:title_menu]（用户口径 2026-11-27）
        _hb = it.get("html") or ""
        if "ban:title_menu" in _hb or "mark:title_menu" in _hb:
            blocks.append(f"[{name}] 资料页出现 title_menu 标记——资料页需要分标题，目录要留着；"
                          f"该标记只用于模组页（rules/04 §资料页不用 ban）")

        # 主次名称相同（2026-11-17 29737 BUFF 事故：ename 误从 zh_cn 查，中文名写进了英文栏）
        _nm = (it.get("name") or "").strip()
        _en = (it.get("ename") or "").strip()
        if _nm and _en and _nm == _en:
            blocks.append(f"[{name}] 次要名称与主要名称相同（{_en}）——ename 应从 en_us 取，"
                          f"或按 rules/04 §6.2.2.4 留空")

        # 单字段落：正文被错误地按字符拆成 <p>（2026-11-17 29737 结构页事故）
        _ps = re.findall(r"<p>(.*?)</p>", it.get("html") or "", re.S)
        _tiny = [p for p in _ps if 0 < len(re.sub(r"<[^>]+>", "", p).strip()) <= 2]
        if len(_tiny) >= 3:
            blocks.append(f"[{name}] 正文被拆成单字段落（{len(_tiny)} 个 ≤2 字符的 <p>）——"
                          f"检查生成脚本是否对字符串做了逐字符迭代")

        # icon 标记空格（2026-11-16 审核附言）：`[icon:key=v, 点]` 逗号后要有空格；
        # `[icon:` 左侧若是可见文字也要有空格。表格单元格（前面是 >）不要求。
        h = it.get("html") or ""
        for m in re.finditer(r"\[icon:[^\]]*\]", h):
            s = m.group(0)
            if re.search(r",\S", s):
                blocks.append(f"[{name}] icon 标记逗号后缺空格：{s} —— 应写成 "
                              f"{re.sub(r',(?=\S)', ', ', s)}")
            i0 = m.start()
            if i0 > 0 and h[i0 - 1] not in " \n>（(" and not s.startswith(" "):
                blocks.append(f"[{name}] icon 标记左侧缺空格：…{h[max(0,i0-6):m.end()]} —— "
                              f"前面应有一个半角空格")


        # 通用文本页的类型必须跟随被引用条目族（rules/05 §6.1.9，2026-12-06 口径）
        if (it.get("type") or "") == "游戏设定" and any(
                isinstance(x, dict) and (x.get("remark") or "").find("通用文本") >= 0
                and x is not it for x in data):
            blocks.append(f"[{name}] 通用文本页的资料类型写成了「游戏设定」——"
                          f"应跟随引用方（实体族用「生物/实体」，物品族用「物品/方块」）（rules/05 §6.1.9）")

        # 母岩资源父资料（rules/05 §6.1.12）：命名与子资料留空
        _nm = (it.get("name") or "").strip()
        if _nm.endswith("母岩资源"):
            if not str(it.get("ename") or "").strip().endswith("Budding Resources"):
                warns.append(f"[{name}] 母岩资源父资料的 ename 应为「<系列> Budding Resources」（rules/05）")
            if (it.get("html") or "").strip() == "":
                blocks.append(f"[{name}] 母岩资源父资料正文为空——父资料要写生长机制与阶段表（rules/05）")

        # 综合页子资料必须留空（rules/05 §6.1.10）：父名去后缀得系列名，同前缀的子资料 html 必须为空
        _pn = (it.get("name") or "").strip()
        for _suf in ("装饰方块", "套具", "套装"):
            if not (it.get("regname") or "").strip() and _pn.endswith(_suf):
                _series = _pn[: -len(_suf)].strip()
                if not _series:
                    break
                for _child in data:
                    if (_child is it) or not (_child.get("regname") or "").strip():
                        continue
                    _cn = _child.get("name") or ""
                    if not _cn.startswith(_series):
                        continue
                    # 只认「同一件东西」的后缀，避免把系列名前缀相同但无关的条目当子资料
                    # （Gronckle 套装 vs Gronckle Furnace 曾是误报）
                    _piece = {"装饰方块": r"(Log|Wood|Planks|Stairs|Slab|Fence|Gate|Button|Pressure|"
                                          r"原木|木板|楼梯|台阶|栅栏|按钮|压力)",
                              "套具": r"(Axe|Hoe|Pickaxe|Shovel|斧|锄|镐|锹)",
                              "套装": r"(Helmet|Helmat|Chestplate|Leggings?|Boots|头盔|胸甲|护腿|靴)"}
                    if not re.search(_piece[_suf], _cn, re.I):
                        continue
                    if (_child.get("html") or "").strip():
                        blocks.append(f"[{name}] 综合的子资料「{_child.get('name')}」正文不为空——"
                                      f"综合要求全文写在父资料、子资料 html 为空串（rules/05 §6.1.10）")
                break

        # 饥饿值 / 饱和度必须带图标（rules/01 §2.3）：一个写了图标另一个没写，审核会退
        _body = it.get("html") or ""
        for _kw, _ic in (("饥饿值", "hunger-level"), ("饱和度", "saturation-level"), ("饱食度", "saturation-level")):
            if _kw in _body and _ic not in _body:
                warns.append(f"[{name}] 正文写了「{_kw}」但没用 [icon:{_ic}=…] 图标——"
                             f"数值型属性一律用图标（rules/01 §2.3）")

        _plain = re.sub(r"<[^>]+>", "", _body)
        # 兜底句（rules/04：换到同类另一件物品上依然通读的句子）
        _FILLER = ("合成用的材料", "合成用的物品", "石质或木质的装饰方块", "石质或木质方块",
                   "本模组添加的物品", "本模组添加的方块", "近战武器。", "护甲部件。", "工具。")
        # 只按段落首句判定，避免表格表头「工具」这类误伤
        for _para in re.findall(r"<p>(.*?)</p>", _body, re.S):
            _p = re.sub(r"<[^>]+>", "", _para).strip()
            for _f in _FILLER:
                if _p.startswith(_f.rstrip("。")):
                    warns.append(f"[{name}] 正文疑似兜底句「{_f}」——查清实际用途后重写（rules/04）")
                    break
            else:
                continue
            break

        # 原版英文名（rules/03：原版对象用官方中文名）
        _VANILLA_EN = {"Evoker": "唤魔者", "Sand": "沙子", "Frog": "青蛙", "Zombie": "僵尸",
                       "Skeleton": "骷髅", "Creeper": "苦力怕", "Spider": "蜘蛛",
                       "Witch": "女巫", "Enderman": "末影人"}
        for _en, _zh in _VANILLA_EN.items():
            if re.search(rf"原版\s*{_en}\b|{_en}\s*掉落", _plain):
                blocks.append(f"[{name}] 正文出现原版英文名「{_en}」，应写「{_zh}」（rules/03）")
                break

        # 英文 goal 类名（rules/04：要映射成行为描述）
        _goal = re.findall(r"\b\w+Goal\b", _plain)
        if _goal:
            blocks.append(f"[{name}] 正文出现 goal 类名「{_goal[0]}」——应映射成行为描述（rules/04）")

        # 实体页缺图标（导出正常时实体都有 32/128）
        if (it.get("type") == "生物/实体" and not (it.get("icon32") or "").strip()
                and not (it.get("icon128") or "").strip()
                and (it.get("regname") or "").strip()):
            warns.append(f"[{name}] 实体页没有图标——确认导出是否漏图，别默认它没有")

        # 堆叠 0 的内部物品不该建页（rules/04）
        if str(it.get("maxstack", "")).strip() == "0":
            blocks.append(f"[{name}] maxstack 为 0——内部图标物品，不建资料页（rules/04）")

        # 自然生成页不应有图标（结构本身没有图标）
        if (it.get("category") or "") == "自然生成" and (it.get("icon32") or "").strip():
            warns.append(f"[{name}] 自然生成条目带了图标——结构没有图标，别拿内部方块冒充（rules/04）")

        # 删除大/小图标布尔（2026-12-05）：抽象资料与维度两个都勾；实体缺小图标不勾删除小图标
        _is_entity = "实体" in (it.get("type") or "") or "生物" in (it.get("type") or "")
        _is_abstract = not str(it.get("regname") or "").strip() and not (it.get("icon32") or "") and not (it.get("icon128") or "")
        _is_dim = any(k in ((it.get("type") or "") + (it.get("category") or "")) for k in ("维度", "自然生成"))
        _has32 = bool((it.get("icon32") or "").strip())
        _has128 = bool((it.get("icon128") or "").strip())
        if _is_abstract or _is_dim:
            if it.get("deleteSmallIcon") is not True or it.get("deleteLargeIcon") is not True:
                blocks.append(f"[{name}] 抽象资料/维度应显式写 deleteSmallIcon=true 与 deleteLargeIcon=true"
                              f"（rules/04：无图标条目两个都勾）")
        _is_abstract_row = not (it.get("regname") or "").strip()
        if (_is_entity and _has32 and not _is_abstract_row):
            warns.append(f"[{name}] 实体页带小图标——新交付按 rules/04 应去掉 icon32 并写 "
                         f"deleteSmallIcon=false（历史交付不回改，此条不阻断）")
        if (_is_entity and not _has32 and not _is_abstract_row
                and "deleteSmallIcon" not in it):
            warns.append(f"[{name}] 实体没有小图标却没写 deleteSmallIcon——"
                         f"按 rules/04 显式写 false（保留未提供状态）或 true（勾删除）")

        # 生命值 / 攻击伤害 / 护甲 必须带图标（rules/01 §2.3）
        for _kw, _ic in (("生命值", "health"), ("攻击伤害", "health"), ("护甲值", "armor")):
            if re.search(rf"{_kw}\s*\d", _plain) and f"[icon:{_ic}=" not in _plain:
                warns.append(f"[{name}] 正文把「{_kw}」写成了裸数字——数值型属性用 "
                             f"[icon:{_ic}=…]（rules/01 §2.3）")
                break

        # 附言里的实现细节（rules/02 §6.2.3：remark 只写数据来源，不写类名/方法名/逻辑）
        _rm = it.get("remark") or ""
        _impl_rm = re.findall(r"(Procedure|createAttributes|strength\(\)|ArmorMaterial|\bTier\b|"
                              r"m_\d+_|shoot\(|注册类|效果类|tick)", _rm)
        if _impl_rm:
            warns.append(f"[{name}] 附言里写了实现细节「{_impl_rm[0]}」——remark 只写数据来源（rules/02 §6.2.3）")

        # 实现层描述提醒（rules/02：渲染/贴图/代码/方法名这类读者用不到）
        _impl = re.findall(r"(渲染|贴图|源码|代码里|class_|field_|method_|Mixin|字节码)", it.get("html") or "")
        if _impl:
            warns.append(f"[{name}] 正文出现实现层用词「{_impl[0]}」——确认这是玩家可见的信息，"
                         f"否则删掉（rules/02「实现层描述不进正文」）")

        # 正文里的泛称与代码参数（2026-12-02 用户纠正）
        _h = it.get("html") or ""
        _vague = re.findall(r"(正确工具|特定工具)", _h)
        if _vague:
            blocks.append(f"[{name}] 正文写「{_vague[0]}」等于没写——要落到具体工具等级，"
                          f"可从 data/**/tags/block/ 的 needs_*_tool 与 mineable/* 读（rules/01 §2.1.1）")
        _param = re.findall(r"(攻速修正|伤害加成|基础伤害加成)", _h)
        if _param:
            blocks.append(f"[{name}] 正文写了构造参数名「{_param[0]}」——读者要的是游戏内数值："
                          f"攻击伤害 = 玩家基础 1 + 构造参数 + 材质加成，攻速 = 4.0 + 构造参数（rules/01）")
        _selfev = re.findall(r"本模组(?:添加|加入|新增|自带的?)", _h)
        if _selfev:
            blocks.append(f"[{name}] 正文写「{_selfev[0]}…」是自明信息——页面归属已说明来自本模组（rules/03）")

        # 正文写提交方式/父子关系（rules/05 §6.1.11.1：综合的父子关系不写正文）
        _meta = re.findall(r"(子资料|父资料|单独成页|不并入|合并到父|见各子资料|本条|语言文件|en_us\.json|lang/)", it.get("html") or "")
        if _meta:
            blocks.append(f"[{name}] 正文出现提交方式或父子关系「{_meta[0]}」——"
                          f"这类说明只进 remark 与交付说明，读者只看内容（rules/05 §6.1.11.1）")

        # 正文复述站点字段（rules/06：分类/资料类型/模组名都是字段，不写正文）
        _redundant_field = re.findall(r"(?:分类为|资料分类[:：]|属于[^。，]{0,6}分类|资料类型[:：])", it.get("html") or "")
        if _redundant_field:
            blocks.append(f"[{name}] 正文复述了站点字段「{_redundant_field[0]}」——"
                          f"分类/资料类型填字段即可，正文只写可观测事实（rules/06）")

        # 附言不写「我们怎么处理素材」（rules/02 §6.2.3 第 2 条硬性排除）
        _empty_talk = re.findall(r"(正文留空|留空（|只填[^。；，]{0,6}|只补[^。；，]{0,6}|正文由父资料)", it.get("remark") or "")
        if _empty_talk:
            blocks.append(f"[{name}] 附言写「{_empty_talk[0]}…」是在讲我们怎么处理素材——"
                          f"附言只写数据从哪来（rules/02 §6.2.3）")

        # remark 里的括号注释（rules/02 §6.2.3 第 1 条硬性排除：不写括号注释）
        _rm = it.get("remark") or ""
        _paren = re.findall(r"（[^）]{0,24}(?:语言文件|按规则|只有 en_|en_US|zh_cn)[^）]{0,24}）", _rm)
        if _paren:
            blocks.append(f"[{name}] 附言里有括号注释 {_paren[0]} —— 名称来源直接写"
                          f"「名称取自 en_us.json」，不要括注语言文件有没有（rules/02 §6.2.3）")

        # 表格里的图标类数值必须用 [icon:]（2026-11-30 用户指出：护甲值写了裸数字）
        _ICON_STAT = re.compile(r"生命|血量|护甲|盔甲|韧性|饥饿|饱食|饱和度")
        for _tbl in re.findall(r"<table.*?</table>", h, re.S):
            _heads = [re.sub(r"<[^>]+>", "", x).strip()
                      for x in re.findall(r"<th[^>]*>(.*?)</th>", _tbl, re.S)]
            if not _heads or not any(_ICON_STAT.search(x) for x in _heads):
                continue
            for _row in re.findall(r"<tr[^>]*>(.*?)</tr>", _tbl, re.S):
                _cells = re.findall(r"<td[^>]*>(.*?)</td>", _row, re.S)
                for _idx, _cell in enumerate(_cells[:len(_heads)]):
                    if not _ICON_STAT.search(_heads[_idx]):
                        continue
                    _txt = re.sub(r"<[^>]+>", "", _cell).strip()
                    if re.fullmatch(r"[\d.]+", _txt) and "[icon:" not in _cell:
                        blocks.append(f"[{name}] 表格「{_heads[_idx]}」列写了裸数字 {_txt}——"
                                      f"数值类属性要用 [icon:] 图标组（rules/01 §2.1.1）")

        # 1) 字段顺序
        keys = list(it.keys())
        # 顺序只在「同时出现了白名单里靠前和靠后的字段」时提示，不阻断
        expect = [k for k in FIELD_ORDER if k in keys]
        if keys[:len(expect)] != expect:
            warns.append(f"[{name}] 字段顺序与惯例不同：{keys}")
        extra = [k for k in keys if k not in FIELD_ORDER]
        if extra:
            blocks.append(f"[{name}] 出现多余字段：{extra}")
        # 抽象资料（综合功能的父资料）：rules/05 §6.1.11 ——
        # 注册名与图标必须留空，正文写整套说明，是合法形态
        is_abstract = (not it.get("regname")) and (not it.get("icon32")) and bool(it.get("html"))
        if is_abstract:
            warns.append(f"[{name}] 按抽象资料处理（无注册名/无图标），确认这是综合用的父资料")
        for k in ("name", "regname", "category", "type", "remark"):
            if not it.get(k) and not is_abstract:
                blocks.append(f"[{name}] 字段 {k} 为空")
        if not it.get("icon32") and it.get("icon128"):
            if it.get("deleteSmallIcon") is not False:
                warns.append(f"[{name}] 只给了大图标（icon32 为空）且未显式写 deleteSmallIcon=false"
                             f"——默认会勾「删除小图标」，确认是有意的")
        # BUFF/DEBUFF 的大小图标都要（2026-11-30 用户指出：效果页只剩一个图标）
        if (it.get("type") or "") in ("BUFF/DEBUFF", "BUFF", "DEBUFF") \
                and it.get("icon128") and not it.get("icon32"):
            blocks.append(f"[{name}] 效果页只有大图标——导出里 effects 的字段是 Icon/IconSmall，"
                          f"不是物品的 largeIcon/smallIcon；小图标应从 IconSmall 取")
        # 抽象资料/通用文本本来就没有图标（rules/04 §唯一例外），不按此判
        # 只有「物品/方块」必须给大图标；实体/设定类允许无图标（导出异常或本就无图）
        if (not it.get("icon32") and not it.get("icon128")
                and it.get("regname") and not is_abstract
                and it.get("type") == "物品/方块"):
            blocks.append(f"[{name}] 大小图标都为空（真实物品/方块应至少给大图标）")

        if "ename" not in keys:
            warns.append(f"[{name}] 缺 ename 键（无中文时规则要求保留该键并留空）")
        # 2026-11-16 审核附言：抽象父资料（无注册名 + 有正文）的次要名称必须写（rules/06 §6.2.4）
        if not (it.get("regname") or "").strip() and (it.get("html") or "").strip():
            if not (it.get("ename") or "").strip():
                warns.append(f"[{name}] 父资料次要名称（ename）为空 —— 审核要求成对写英文名")
        # 耐久度：站上「最大耐久」= data-multi-id="damage"（2026-11-16 实测）；JSON 推荐 durability
        if it.get("durability") not in (None, "") and it.get("damage") not in (None, ""):
            warns.append(f"[{name}] durability 与 damage 同时存在（同一字段的旧别名），建议只留 durability")
        _dur = it.get("durability") if it.get("durability") not in (None, "") else it.get("damage")
        if _dur not in (None, ""):
            try:
                if int(_dur) < 1:
                    raise ValueError
            except Exception:
                blocks.append(f"[{name}] durability 必须是 ≥1 的整数：{_dur!r}")


        # 2) 附言
        remark = it.get("remark", "")
        m = END_RE.search(remark) if remark else None
        if not remark:
            blocks.append(f"[{name}] 字段 remark 为空（附言必填，结尾写「辛苦…机了」）")
        elif not m:
            blocks.append(f"[{name}] 附言结尾不是「辛苦…机了」")
        elif m:
            if m.group(1) == prev_end:
                warns.append(f"[{name}] 附言结尾与上一条重复（{m.group(1)}）")
            prev_end = m.group(1)
        for w in FORBIDDEN_REMARK:
            if w in remark:
                blocks.append(f"[{name}] 附言出现取证手段词「{w}」")
        if remark.count("（") or remark.count("("):
            warns.append(f"[{name}] 附言含括号注释")

        # 3) 正文
        html = it.get("html", "")
        txt = plain(re.sub(r"<table[\s\S]*?</table>", "", html))
        if "§" in txt:
            blocks.append(f"[{name}] 正文残留 § 占位符")
        if not html:
            warns.append(f"[{name}] 正文为空（综合/合并的子资料属正常，见 rules/05 §6.1.10）")
        if html.count("<p>") != html.count("</p>"):
            blocks.append(f"[{name}] <p> 未闭合（{html.count('<p>')} 开 / {html.count('</p>')} 闭）")
        for s in SENT_SPLIT.split(txt):
            n = len(CJK.findall(s))
            if n > 40:
                blocks.append(f"[{name}] 句长 {n} 汉字超 40：{s.strip()[:30]}…")
        _is_parent = not (it.get("regname") or "").strip()
        if txt.strip() and len(CJK.findall(txt)) < 60 and not _is_parent:
            warns.append(f"[{name}] 正文仅 {len(CJK.findall(txt))} 汉字，可能过薄")

        # 4) 图标
        for k in ("icon32", "icon128"):
            v = it.get(k, "")
            if not v:
                continue
            raw = v.split("base64,", 1)[1] if v.startswith("data:") else v
            try:
                import base64 as _b64
                head = _b64.b64decode(raw[:64] + "=" * (-len(raw[:64]) % 4))[:8]
                if head != b"\x89PNG\r\n\x1a\n":
                    blocks.append(f"[{name}] {k} 不是 PNG 数据")
            except Exception:
                blocks.append(f"[{name}] {k} base64 解码失败")

        # 5) 黑名单
        for _bad in effect_level_hits(txt):
            blocks.append(f"[{name}] 状态效果等级要写罗马数字：…{_bad}… → 如「速度 II」「力量 I」")
        for _frag in huifu_hits(txt):
            blocks.append(f"[{name}] 「回复」应为「恢复」（康复语境：…{_frag}…；答复语境的「回复」不拦）")
        for word, why in BLACKLIST:
            if word in txt or word in remark:
                blocks.append(f"[{name}] 命中黑名单「{word}」——{why}")

        sections.append((name, txt, remark))

    # 5.5) 附言结尾变体：同批不能整批用同一个「辛苦 XXX 机了」（rules/02 §6.2.3）
    _tails = []
    for _it in data:
        _m = END_RE.search((_it.get("remark") or "").strip())
        if _m:
            _tails.append(_m.group(0).rstrip("。"))
    if len(_tails) >= 3 and len(set(_tails)) == 1:
        warns.append(f"本批 {len(_tails)} 条附言结尾完全相同（{_tails[0]}）——"
                     "rules/02 §6.2.3 要求同批轮换变体，整批一致像脚本生成")

    # 6) 重复度 → 合并 / 综合 / 通用文本 判定
    sents, per = [], {}
    for name, txt, _ in sections:
        ss = [s.strip() for s in SENT_SPLIT.split(txt) if len(s.strip()) >= 8]
        sents += [(name, s) for s in ss]
        per[name] = grams(txt)
    cnt = Counter(s for _, s in sents)
    dup = {s: k for s, k in cnt.items() if k > 1}
    total = sum(len(s) for _, s in sents) or 1
    dup_len = sum(len(s) * k for s, k in dup.items())
    ratio = dup_len / total * 100

    top, pair = 0.0, None
    for a, b in combinations(per, 2):
        if per[a] and per[b]:
            r = len(per[a] & per[b]) / min(len(per[a]), len(per[b]))
            if r > top:
                top, pair = r, (a, b)

    def _is_textrow(it):
        c = str(it.get("category") or "").strip()
        return c == "{文本}" or (it.get("type") == "游戏设定" and not (it.get("regname") or "").strip())
    has_common_text = any(_is_textrow(it) for it in data)
    if has_common_text:
        # 引用了通用文本时，各条正文本来就只剩「独有数据」，句子框架必然同构。
        # 这是 §6.1.9 的预期形态，不该按整页重复率判。
        verdict = "本批已用通用文本（{文本}）承接共性，各条只留独有数据，重复率指标仅作参考"
        if ratio >= 30 or top >= 30:
            infos.append(f"重复度 {ratio:.1f}% / 8-gram {top*100:.1f}%（通用文本方案下属正常）")
    elif ratio >= 30 or top >= 30:
        verdict = "超门槛：考虑 合并 / 综合 / 引用通用文本（见 §6.1.10）"
        warns.append(f"重复度 {ratio:.1f}% / 8-gram {top*100:.1f}% → {verdict}")
    else:
        verdict = "无需合并 / 综合 / 通用文本"
    infos.append(f"跨条重复句 {len(dup)} 句，可消除重复 {ratio:.1f}%")
    infos.append(f"8-gram 最高重合 {top*100:.1f}%" + (f"（{pair[0]} × {pair[1]}）" if pair else ""))
    infos.append(f"三类功能判定：{verdict}")

    return data, blocks, warns, infos, dup


def audit_intro(path, data):
    blocks, warns, infos = [], [], []
    html = open(path, encoding="utf-8").read()
    txt = plain(html)

    for word, why in BLACKLIST:
        if word in txt:
            blocks.append(f"[介绍页] 命中黑名单「{word}」——{why}")
    for _frag in huifu_hits(txt):
        blocks.append(f"[介绍页] 「回复」应为「恢复」（康复语境：…{_frag}…）")
    for _bad in effect_level_hits(txt):
        blocks.append(f"[介绍页] 状态效果等级要写罗马数字：…{_bad}…")

    h1 = len(re.findall(r"\[h1=", html))
    heads = len(re.findall(r"\[h[12]=", html))
    infos.append(f"介绍页 {len(CJK.findall(txt))} 汉字，标题 {heads} 个（h1 {h1} 个）")
    if h1 != 1:
        warns.append(f"[介绍页] h1 数量为 {h1}，按 §6.2.2.35 只应有 1 个")

    # 数值一致性：资料页里出现的关键数值（威力/耐久/生命），看介绍页是否也提
    nums = set(re.findall(r"\d+\.\d+|\b\d{2,}\b", txt))
    watch = ("10000", "650")
    seen, missing = set(), []
    for it in data:
        for tok in re.findall(r"\d+\.\d+|\b\d{2,}\b", plain(it["html"])):
            if tok in watch and (it["name"], tok) not in seen:
                seen.add((it["name"], tok))
                missing.append((it["name"], tok, tok in nums))
    if missing:
        infos.append("关键数值在介绍页的呈现：" + "；".join(
            f"{n} {t}{'✓' if ok else '（未提，属正常取舍）'}" for n, t, ok in missing))

    return blocks, warns, infos


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("json", help="资料页 JSON")
    ap.add_argument("--intro", help="介绍页 HTML，一并检查")
    ap.add_argument("--dump", action="store_true", help="全字段 dump（逐条人工复核用）")
    ap.add_argument("--json-only", action="store_true", help="只输出结论，不 dump")
    a = ap.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    data, blocks, warns, infos, dup = audit_items(a.json)
    if a.intro:
        b2, w2, i2 = audit_intro(a.intro, data)
        blocks += b2
        warns += w2
        infos += i2

    if a.dump and not a.json_only:
        print("=" * 70)
        print("全字段 dump（逐条核对 regname / category / type / maxstack / damage / 附言来源）")
        for it in data:
            meta = {k: v for k, v in it.items() if k not in ("html", "icon32", "icon128", "remark")}
            print("-" * 70)
            print(meta)
            print(plain(it["html"]).replace("。", "。\n"))
            print("附言:", it["remark"])

    print("\n" + "=" * 70)
    print("强自检结果")
    print("=" * 70)
    for i in infos:
        print("  ·", i)
    if dup:
        print("\n  跨条重复句（可作为通用文本候选）：")
        for s, k in list(dup.items())[:10]:
            print(f"    ×{k} {s}")
    if warns:
        print(f"\n  提醒 {len(warns)} 条：")
        for w in warns:
            print("    !", w)
    if blocks:
        print(f"\n  阻断 {len(blocks)} 条（必须改完再交付）：")
        for x in blocks:
            print("    X", x)
        print("\n结论：FAIL")
        return 1
    print("\n结论：PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
