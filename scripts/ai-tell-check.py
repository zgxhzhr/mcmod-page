#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AI 味检测器：给一段百科正文打分，并列出具体问题。

用途
----
1. 写完页面后自查，代替“凭感觉觉得像 AI”；
2. 训练前后对比（AI 味注入器生成的数据也要用它验证）；
3. 批量检查已有稿子。

用法
----
    python ai-tell-check.py 文件.html
    python ai-tell-check.py 文件.md --json
    type 文件.txt | python ai-tell-check.py -

评分
----
100 分起扣，扣分项全部可解释（每条都给出命中的原文片段）。
    ≥85  合格，像人写的
    70-84 轻微 AI 味
    50-69 明显 AI 味，建议改写
    <50  严重，基本是机器腔

检测维度
--------
套话连接词 / 三连排比 / 升华收尾 / 空洞形容词 / 模板结尾 /
句长均匀度（CV）/ 超长句占比 / 名词化抽象词 / 感叹与反问 /
过度口语 / 格式问题（hN 层级、表格无 th、markdown 残留）
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

# ---------------------------------------------------------------- 词表

# 套话：出现即扣分
CLICHES = [
    "值得注意的是", "值得一提的是", "从某种角度", "从某种意义上", "作为一款", "作为一个",
    "可以说", "不难发现", "众所周知", "总而言之", "综上", "总的来看", "总的来说",
    "方面有着", "发挥着", "起到了", "与此同时", "除此之外", "更进一步", "更好地",
    "这就是所谓的", "这正是", "换句话说", "也就是说", "在此基础上", "区别于",
]

# 对仗/对称结构（AI 最爱）：短句成对、编号对称
SYMMETRY = [
    re.compile(r"半[\u4e00-\u9fa5]{1,4}\s*[，,]\s*半[\u4e00-\u9fa5]{1,4}"),
    re.compile(r"其一[^。]{2,30}其二"),
    re.compile(r"首先[^。]{2,40}其次[^。]{2,40}(最后|再次)"),
    re.compile(r"(教学|游戏|玩法|内容|功能)的那一半"),
    re.compile(r"既[^。]{2,20}又[^。]{2,20}"),
]
# 口语化总结/定性句
SUMMARY_VERBS = [
    # 只保留真正的升华句式。对比句式（「而不是 X」）单独在 CONTRAST 里算，
    # 因为它是结构性 AI 味（§10.2.1）：单处可能是正常表达，成片出现才算。
    re.compile(r"(这就是|这便是)[^。]{2,30}(教学过程|意义|价值|灵魂|精髓)"),
    re.compile(r"(这不仅是|不仅仅是)[^。]{2,30}(更是|还是)[^。]{2,30}"),
]
# 对比句式（rules/03 §10.2.1）：制造读者没在想过的对立面。
# 单处容忍（「耐久 260，铁为 250」这种正常对比），**同页 ≥2 处**才算结构性 AI 味。
CONTRAST = [
    re.compile(r"而不是[^，。；]{1,24}"),
    re.compile(r"而非[^，。；]{1,20}"),
    re.compile(r"并非[^，。；]{1,30}"),
    re.compile(r"不是[^，。；]{1,20}[，,]\s*而是[^，。；]{1,24}"),
    re.compile(r"不再(?:只是|是)[^，。；]{1,20}[，,]\s*而是[^，。；]{1,24}"),
    re.compile(r"不是(?:简单的|单纯的|普通的)[^，。；]{1,20}"),
    re.compile(r"不再(?:只|仅)[^，。；]{0,18}[，,]?\s*(?:还|也)"),
    re.compile(r"不只(?:是)?[^，。；]{1,14}[，,]?\s*(?:还|也)"),
]
# 三连排比 / 递进堆叠
PARALLEL = [
    re.compile(r"不仅[^。]{2,30}?而且[^。]{2,30}?更"),
    re.compile(r"不仅[^。]{2,30}?还[^。]{2,30}?更"),
    re.compile(r"既[^。]{2,20}?又[^。]{2,20}?还"),
    re.compile(r"无论是[^。]{2,30}?还是[^。]{2,60}?都"),
]
# 升华收尾：段末出现
SUBLIME = [
    re.compile(r"(体现了|彰显了|展现了|诠释了|堪称|可以说是)[^。]{0,40}。?\s*$"),
    re.compile(r"(这不仅是|不仅仅是)[^。]{2,40}(更是|还是)[^。]{2,40}"),
]
# 空洞形容词
HOLLOW_ADJ = [
    "丰富的", "流畅的", "完善的", "精美的", "强大的", "优秀的", "显著的", "极大的",
    "全面的", "独特的", "出色的", "卓越的", "多样的", "便捷的", "高效的", "灵活的",
    "完整的", "一整套", "良好的", "丰富的玩法",
    "创新的", "细腻的", "贴心的", "完善的",
]
# 模板结尾
TEMPLATE_END = [
    re.compile(r"以上(内容|介绍|信息)?(基于|根据)[^。]{0,20}版本"),
    re.compile(r"希望(能)?(对你|对大家|帮助)"),
    re.compile(r"欢迎(大家)?(在)?评论区"),
]
# 名词化抽象词（提示「不像人写」）
NOMINALIZATION = ["方面", "程度", "过程", "情况", "相关", "进行", "实现", "具有一定",
                  "具备", "拥有", "存在", "使得", "通过对于"]
# 过度口语（另一个极端，资料页不可有）
COLLOQUIAL = ["嘛", "呗", "说白了", "反正", "贼", "挺", "超级", "哈", "啊", "呀",
              "其实吧", "老实说", "照常", "偶尔会", "单独列出", "有点", "稍微",
              "都能", "都可以", "否则", "同一套", "也在其中", "在其中", "这一部分", "这一节", "心情好时"]
# 表格/格式检查
RE_H = re.compile(r"<h([1-6])[^>]*>(.*?)</h\1>", re.S | re.I)
RE_TABLE = re.compile(r"<table[^>]*>(.*?)</table>", re.S | re.I)
RE_TH = re.compile(r"<th[\s>]", re.I)
RE_TR = re.compile(r"<tr[\s>]", re.I)
RE_MD_RESIDUE = [
    re.compile(r"(?m)^\s{0,3}#{1,6}\s"),          # markdown 标题残留
    re.compile(r"(?m)^\s*[-*+]\s"),               # markdown 列表残留
    re.compile(r"(?m)^\s*\|.*\|\s*$"),            # markdown 表格残留
    re.compile(r"\*\*[^*\n]+\*\*"),               # **加粗** 残留
    re.compile(r"\[[^\]]{1,20}\]\([^)]+\)"),      # [text](url) 残留
]
SENT_SPLIT = re.compile(r"(?<=[。！？；])")


# ---------------------------------------------------------------- 处理

def strip_markers(text: str) -> str:
    """去掉百科的方括号标记，避免把它们算成正文（[h1=概述] 不是 6 个字的内容）。"""
    text = re.sub(r"\[h\d=[^\]]*\]", "", text)
    text = re.sub(r"\[(?:ban|mark):[^\]]*\]", "", text)
    return text


def strip_html(text: str) -> tuple[str, str]:
    """返回 (纯文本, 原 HTML)；纯文本保留段落换行。"""
    is_html = "<" in text and ">" in text
    if not is_html:
        return text, text
    t = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", "", text)
    # 表格内容单独剔除：单元格里的短句会把句长分布和段尾判断拉歪
    t = re.sub(r"(?is)<table[^>]*>.*?</table>", "\n", t)
    t = re.sub(r"(?i)<br\s*/?>", "\n", t)
    t = re.sub(r"(?i)</(p|div|li|tr|h[1-6]|table)>", "\n", t)
    t = re.sub(r"<[^>]+>", "", t)
    t = re.sub(r"&nbsp;", " ", t)
    t = re.sub(r"&amp;", "&", t)
    t = re.sub(r"&lt;", "<", t)
    t = re.sub(r"&gt;", ">", t)
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r"\n{2,}", "\n", t)
    return t.strip(), text


def sentences(text: str) -> list[str]:
    out = []
    for s in SENT_SPLIT.split(text.replace("\n", "")):
        s = s.strip()
        if len(s) >= 4:
            out.append(s)
    return out


def paragraphs(text: str) -> list[str]:
    return [p.strip() for p in text.split("\n") if p.strip()]


def cv(values: list[float]) -> float:
    """变异系数：标准差 / 均值。人写通常 0.35+，AI 常 <0.25。"""
    if len(values) < 3:
        return 1.0
    mean = sum(values) / len(values)
    if mean <= 0:
        return 0.0
    var = sum((v - mean) ** 2 for v in values) / len(values)
    return (var ** 0.5) / mean


def snippets(text: str, pattern: str, limit: int = 3) -> list[str]:
    out = []
    for m in re.finditer(pattern, text):
        s = max(0, m.start() - 12)
        out.append(text[s:m.end() + 12].replace("\n", " "))
        if len(out) >= limit:
            break
    return out


# ---------------------------------------------------------------- 主检测

def check(raw: str, page_type: str = "page") -> dict:
    plain, original = strip_html(strip_markers(raw))
    sents = sentences(plain)
    paras = paragraphs(plain)
    total_chars = len(re.sub(r"\s", "", plain))

    issues: list[dict] = []

    notes: list[str] = []

    def add(kind: str, penalty: int, detail: str, samples: list[str] | None = None):
        issues.append({"kind": kind, "penalty": penalty, "detail": detail,
                       "samples": samples or []})

    # 1. 套话连接词
    hit = []
    for w in CLICHES:
        if "..." in w:
            continue
        n = plain.count(w)
        if n:
            hit.append((w, n))
    if hit:
        cnt = sum(n for _, n in hit)
        add("套话连接词", min(20, 4 * cnt),
            f"命中 {cnt} 处：" + "、".join(f"{w}×{n}" for w, n in hit),
            [w for w, _ in hit[:3]])

    # 2. 三连排比 / 对称结构（同一区间只算一次）
    spans = []
    for pat in PARALLEL + SYMMETRY + SUMMARY_VERBS:
        for m in pat.finditer(plain):
            spans.append((m.start(), m.end(), m.group(0)))
    spans.sort()
    merged = []
    for s, e, g in spans:
        if merged and s <= merged[-1][1]:
            if e > merged[-1][1]:
                merged[-1] = (merged[-1][0], e, merged[-1][2])
        else:
            merged.append((s, e, g))
    if len(merged) >= 2:
        add("排比/对称/定性句式", min(16, 4 * len(merged)),
            f"命中 {len(merged)} 处",
            [g.replace("\n", " ")[:50] for _, _, g in merged[:3]])

    # 2.5 对比句式（结构性 AI 味）：同页 ≥2 处才计分，单处放过
    cspans = []
    for pat in CONTRAST:
        for m in pat.finditer(plain):
            cspans.append((m.start(), m.end(), m.group(0)))
    cspans.sort()
    cmerged = []
    for s, e, g in cspans:
        if cmerged and s < cmerged[-1][1]:      # 真重叠才合并（「不是X而是Y」会同时命中两条）
            if e > cmerged[-1][1]:
                cmerged[-1] = (cmerged[-1][0], e, cmerged[-1][2])
        else:
            cmerged.append((s, e, g))
    if len(cmerged) >= 2:
        add("对比句式", min(16, 4 * len(cmerged)),
            f"命中 {len(cmerged)} 处「不是/而不是/并非 X」结构——制造读者没在想过的对立面",
            [g.replace("\n", " ")[:46] for _, _, g in cmerged[:4]])

    # 3. 升华收尾（按段尾判断）
    sublime_hits = []
    for p in paras:
        for pat in SUBLIME:
            if pat.search(p):
                sublime_hits.append(p[-40:])
                break
    if sublime_hits:
        add("升华/总结式收尾", min(20, 5 * len(sublime_hits)),
            f"{len(sublime_hits)} 个段落以升华句结尾", sublime_hits[:3])

    # 4. 空洞形容词密度
    hollow = [(w, plain.count(w)) for w in set(HOLLOW_ADJ) if plain.count(w)]
    if hollow:
        cnt = sum(n for _, n in hollow)
        per_k = cnt / max(total_chars, 1) * 1000
        # 单个「强大的战利品」这类正常用法不算问题：要求密度够高且词种够多
        if per_k >= 12.0 and len(hollow) >= 3:
            add("空洞形容词", min(15, int(per_k * 2)),
                f"{cnt} 处（每千字 {per_k:.1f} 个）：" +
                "、".join(f"{w}×{n}" for w, n in sorted(hollow, key=lambda x: -x[1])[:5]),
                [w for w, _ in hollow[:3]])

    # 5. 模板结尾
    tail = plain[-200:]
    for pat in TEMPLATE_END:
        m = pat.search(tail)
        if m:
            add("模板化结尾", 10, "文末出现模板化收尾句", [m.group(0)])

    # 6. 句长均匀度
    lens = [len(s) for s in sents]
    # 短文本里句长方差不具统计意义，容易把正常短文判成 AI
    if len(lens) >= 8 and total_chars >= 400:
        c = cv(lens)
        if c < 0.18:
            add("句长过于均匀", 12,
                f"句长变异系数 {c:.2f}（{len(lens)} 句，人写通常 ≥0.30）")
        elif c < 0.24:
            add("句长偏均匀", 6, f"句长变异系数 {c:.2f}（{len(lens)} 句）")

    # 6.5 段落长度均匀度
    p_lens = [len(p) for p in paras if len(p) >= 10]
    if len(p_lens) >= 6 and total_chars >= 600:
        pc = cv(p_lens)
        if pc < 0.22:
            add("段落长度过于均匀", 6, f"段落变异系数 {pc:.2f}（{len(p_lens)} 段）")

    # 7. 超长句
    if lens and total_chars >= 400:
        long_n = sum(1 for L in lens if L > 60)
        ratio = long_n / len(lens)
        if ratio > 0.25:
            # 长句不是 AI 味（rules/03 §五之二）：条件链/例外/并列修饰写进一句是正确写法。
            # 只提示、不扣分——避免为了"像人"把句子硬拆成水文。
            notes.append(f"{long_n}/{len(lens)} 句超过 60 字（{ratio*100:.0f}%），"
                         f"长句本身不扣分；仅当拆开不损指代与限定关系时才考虑拆")

    # 8. 名词化抽象词
    nom = [(w, plain.count(w)) for w in NOMINALIZATION if plain.count(w)]
    if nom:
        cnt = sum(n for _, n in nom)
        per_k = cnt / max(total_chars, 1) * 1000
        if per_k >= 15.0:
            add("名词化抽象表达", min(12, int(per_k)),
                f"{cnt} 处（每千字 {per_k:.1f}）：" +
                "、".join(f"{w}×{n}" for w, n in sorted(nom, key=lambda x: -x[1])[:4]))

    # 9. 感叹与反问
    # 感叹/反问：中文百科里玩家常用，只在资料页且数量明显偏多时才提示
    exclam = plain.count("！") + plain.count("!")
    question = len(re.findall(r"[^。]{2,}？", plain))
    limit = 2 if page_type == "item" else 6
    if exclam + question > limit:
        add("感叹/反问过多", min(6, (exclam + question - limit)),
            f"感叹 {exclam} 处、反问 {question} 处（阈值 {limit}）")

    # 10. 过度口语（仅资料页严格要求）
    col = [(w, plain.count(w)) for w in COLLOQUIAL if plain.count(w)]
    if col:
        cnt = sum(n for _, n in col)
        limit = 0 if page_type == "item" else 2
        if cnt > limit:
            add("过度口语", min(16, 4 * (cnt - limit)),
                f"{cnt} 处口语词（本页类型允许 ≤{limit}）：" +
                "、".join(f"{w}×{n}" for w, n in sorted(col, key=lambda x: -x[1])[:5]))

    # 11. 格式检查（真有 HTML 时才做）
    if "<" in original:
        heads = RE_H.findall(original)
        levels = [int(h[0]) for h in heads]
        if levels:
            if levels[0] != 1:
                add("标题起始级别", 8, f"首个标题是 h{levels[0]}，应从 h1 开始")
            for a, b in zip(levels, levels[1:]):
                if b - a > 1:
                    add("标题跨级", 6, f"出现 h{a} → h{b} 的跨级")
                    break
        for tbl in RE_TABLE.findall(original):
            if not RE_TR.search(tbl):
                continue
            # 画廊表格（单元格以图片为主）不需要 th，豁免
            n_img = len(re.findall(r"<img", tbl, re.I))
            n_td = len(re.findall(r"<td", tbl, re.I))
            if n_img and n_img * 2 >= max(n_td, 1):
                continue
            if not RE_TH.search(tbl):
                add("表格缺表头", 6, "存在没有 <th> 的数据表格")
                break
    for pat in RE_MD_RESIDUE:
        m = pat.search(original)
        if m:
            add("markdown 残留", 6, "正文里残留 markdown 语法", [m.group(0)[:40]])
            break

    # 12. 空转开头（rules/03 §二：随着…的发展 / 在这个模组中）
    hollow_open = re.findall(r"(?:^|\n)\s*随着[^，。\n]{0,20}[，,]", plain)
    hollow_open += re.findall(r"(?:^|\n)\s*在这个模组中", plain)
    if hollow_open:
        add("空转开头", min(8, 4 * len(hollow_open)),
            f"命中 {len(hollow_open)} 处「随着…」「在这个模组中」式开头",
            [x.strip()[:30] for x in hollow_open[:3]])

    # 13. 段末抒情/比喻收尾（rules/03 §二「升华收尾」、§10.2.3 ⑤）
    LYRIC = [re.compile(r"(就像|仿佛|宛如|好像)[^。]{2,30}。?\s*$"),
             re.compile(r"展现出[^。]{0,20}(一面|样子|模样)。?\s*$"),
             re.compile(r"那是[^。]{0,24}的地方。?\s*$"),
             re.compile(r"让[^。]{0,12}(停下脚步|心动|停不下来)。?\s*$")]
    lyric_hits = []
    for para in paras:
        for pat in LYRIC:
            m = pat.search(para)
            if m:
                lyric_hits.append(m.group(0)[:40])
                break
    if lyric_hits:
        add("抒情/比喻收尾", min(15, 5 * len(lyric_hits)),
            f"{len(lyric_hits)} 个段落以抒情或比喻句结尾", lyric_hits[:3])

    # 14. 标题式反问（首段就是问句）
    if paras and paras[0].strip().endswith(("？", "?")):
        add("标题式反问", 5, "首段用问句开头，像宣传语而不是词条", [paras[0].strip()[:30]])

    # 15. 列表同构（rules/10.2.3 ①：一段内 ≥5 项同一句式）
    for ul in re.findall(r"<ul[^>]*>(.*?)</ul>|<ol[^>]*>(.*?)</ol>", original, re.S):
        chunk = ul[0] or ul[1]
        items = [re.sub(r"<[^>]+>", "", x).strip()
                 for x in re.findall(r"<li[^>]*>(.*?)</li>", chunk, re.S)]
        items = [x for x in items if x]
        if len(items) >= 5:
            prefixes = {x.split("：")[0][:6] for x in items if "：" in x}
            if len(prefixes) >= 5:
                add("列表同构", min(10, len(items)),
                    f"{len(items)} 个列表项共用「名词：说明」同一模板（{len(prefixes)} 个不同名词）",
                    items[:2])

    # 15b. 抽象归类与口号句式（rules/03 §句式层，2026-12-04 实测）
    _ABSTRACT = [
        (r"分[两三四几]条线", "分N条线"),
        (r"走另一条[^，。]{0,6}链", "走另一条…链"),
        (r"[^，。]{0,10}才有[^，。]{0,8}[。！]?", "X才有Y 口号句"),
        (r"围绕「?[^」]{2,12}」?展开", "围绕X展开"),
    ]
    for _pat, _label in _ABSTRACT:
        for para in paras:
            m2 = re.search(_pat, para)
            if m2:
                add("抽象归类/口号句", 6, f"「{m2.group(0).strip()}」是抽象概括（{_label}），改写成具体事实",
                    [para[:40]])
                break

    # 16. 括注过度（rules/03 §三：一段里两个以上「（…）」）
    for para in paras:
        if len(re.findall(r"（[^）]{1,30}）", para)) >= 2:
            add("括注过度", 4, "同一段落里出现 2 个以上括号插入语", [para[:40]])
            break

    # 17. 字数超基线（rules/03 §五：模组介绍 400–1200 字）
    if page_type == "page" and total_chars > 1200:
        _pen = min(10, (total_chars - 1200) // 200)
        if _pen:
            add("字数超基线", _pen, f"{total_chars} 字，超出模组介绍基线 400–1200 字")
        else:
            notes.append(f"{total_chars} 字，略超模组介绍基线 1200 字，未扣分")

    # 17b. 补齐型对仗与空转补充（rules/10.2.3 ②③）
    COMPLEMENT = [
        (re.compile(r"(这|那)?也是一?条[^。]{0,20}(路线|途径|方式)"), "「这是一条…路线」式补齐"),
        (re.compile(r"也是[^。]{0,20}之一"), "「也是…之一」式并列补充"),
        (re.compile(r"既是[^。]{0,15}[，,]?\s*也是[^。]{0,15}"), "「既是…也是…」对仗"),
        (re.compile(r"补上了[^。]{0,12}"), "「补上了…」空转"),
        (re.compile(r"补充了[^。]{0,16}"), "「补充了…」空转"),
        (re.compile(r"围绕[^。]{0,12}增加(?:了|一条)[^。]{0,16}"), "「围绕…增加了…」空转"),
        (re.compile(r"同时加入[^。]{0,16}"), "「同时加入…」补齐"),
        (re.compile(r"同时(?:也)?(?:为|让)[^。]{0,20}"), "「同时也…」递进垫背"),
    ]
    comp_hits = []
    for pat, label in COMPLEMENT:
        for m in pat.finditer(plain):
            comp_hits.append((label, m.group(0)[:40]))
    if comp_hits:
        add("补齐型对仗", min(12, 4 * len(comp_hits)),
            f"命中 {len(comp_hits)} 处补齐/递进句式",
            [f"{l}：{s}" for l, s in comp_hits[:3]])

    # 17b2. 口语化句式（2026-12-01 用户点名：都能进入 / 照常可以打开 / 偶尔会出售 / 否则她不会）
    SPOKEN_PAT = [
        (re.compile(r"都能[^。]{0,6}(进入|使用|打开|看到|获得)"), "「都能…」口语"),
        (re.compile(r"都可以[^。]{0,6}(进入|使用|打开|看到|获得)"), "「都可以…」口语"),
        (re.compile(r"照常[^。]{0,8}"), "「照常…」口语"),
        (re.compile(r"否则[^。]{0,12}(不会|无法|不能)"), "「否则…不会」口语推论"),
        (re.compile(r"偶尔会[^。]{0,10}"), "「偶尔会…」口语"),
        (re.compile(r"偶尔[^。]{0,6}(出售|出现|生成)"), "「偶尔…」口语"),
        (re.compile(r"单独列出[^。]{0,10}"), "「单独列出…」口语"),
    ]
    spoken_hits = []
    for pat, label in SPOKEN_PAT:
        for m in pat.finditer(plain):
            spoken_hits.append((label, m.group(0)[:34]))
    if spoken_hits:
        add("口语化句式", min(12, 4 * len(spoken_hits)),
            f"命中 {len(spoken_hits)} 处口语化句式",
            [f"{l}：{s}" for l, s in spoken_hits[:3]])

    # 17b5. 强对比变体（2026-12-01：不再只…还… / 不只…还…，单处即算）
    STRICT_CONTRAST = [
        re.compile(r"不再(?:只|仅)[^。，；]{0,20}[，,]?\s*(?:还|也)[^。，；]{0,20}"),
        re.compile(r"不只(?:是)?[^。，；]{0,18}[，,]?\s*(?:还|也)[^。，；]{0,20}"),
        re.compile(r"不只是[^。，；]{0,20}[，,]?\s*(?:更|还)[^。，；]{0,20}"),
    ]
    strict_hits = []
    for pat in STRICT_CONTRAST:
        strict_hits += [m.group(0)[:44] for m in pat.finditer(plain)]
    if strict_hits:
        add("对比变体", min(12, 4 * len(strict_hits)),
            f"命中 {len(strict_hits)} 处「不再只…还…／不只…还…」对比变体",
            strict_hits[:3])

    # 17b4. 「越…越…」递进模板（2026-12-01：好感度越高，解锁的…越多）
    more_hits = re.findall(r"越[^。，]{1,12}[，,]?[^。]{0,28}越(?:多|强|好|高|大|快)", plain)
    if more_hits:
        add("「越…越…」递进", min(8, 4 * len(more_hits)),
            f"命中 {len(more_hits)} 处「越…越…」递进模板", more_hits[:3])

    # 17b3. 「…起来」式口语收尾（2026-12-01：储存起来 / 收起来）
    up_hits = re.findall(r"[\u4e00-\u9fa5]{1,4}起来[。；，]", plain)
    if up_hits:
        add("「…起来」口语", min(8, 4 * len(up_hits)),
            f"命中 {len(up_hits)} 处「…起来」收尾", up_hits[:3])

    # 17b6. 最高级评价句（2026-12-01：「是前往它们最短的路线」）
    SUPERLATIVE = re.compile(
        r"(?:是|作为)[^。，]{0,12}(?:最短|最长|最快|最强|最好|最全|唯一)[^。，]{0,10}(?:路线|途径|方式|选择|办法)?"
        r"|永远(?:不会|不能|无法)[^。]{0,12}"
        r"|不限于[^。，]{0,12}")
    sup_hits = [m.group(0)[:40] for m in SUPERLATIVE.finditer(plain)]
    if sup_hits:
        add("最高级/评价句", min(12, 4 * len(sup_hits)),
            f"命中 {len(sup_hits)} 处最高级或否定垫背表述", sup_hits[:3])

    # 17c. 口语指代与模糊评价（rules/03 §三）
    VAGUE = re.compile(r"就是它们|就是它|这就是那个|保持原样|照旧如初")
    vague_hits = VAGUE.findall(plain)
    if vague_hits:
        add("口语指代/模糊评价", min(8, 4 * len(vague_hits)),
            f"命中 {len(vague_hits)} 处指代含糊或评价含糊的说法",
            vague_hits[:3])

    # 17d. 对玩家的评价式收尾（抒情收尾的变体）
    EVAL_END = re.compile(r"对[^。]{0,12}来说[^。]{0,30}(通常是|是|算是)[^。]{0,20}(地方|首选|第一)")
    ev_hits = [p2 for p2 in paras if EVAL_END.search(p2)]
    if ev_hits:
        add("评价式收尾", min(10, 5 * len(ev_hits)),
            f"{len(ev_hits)} 个段落以「对…来说…是…的地方」收尾", [x[-40:] for x in ev_hits[:2]])

    # 18. 40 字以上长句（rules/03 §四；只列清单，按 §五之二 不扣分）
    if lens and total_chars >= 400:
        over40 = [s for s in sents if len(s) > 40]
        over50 = [s for s in sents if len(s) > 50]
        if len(over50) >= 3 and len(over50) / len(sents) >= 0.3:
            add("兜圈子长句", 6,
                f"{len(over50)}/{len(sents)} 句超过 50 字（{len(over50)/len(sents)*100:.0f}%），"
                "多数是并列补充凑出来的长句")
        if over40:
            notes.append(f"{len(over40)} 句超过 40 字（最长 {max(len(s) for s in over40)} 字）——"
                         f"按 §四 逐句看能否拆，例：{over40[0][:40]}…")

    penalty = sum(i["penalty"] for i in issues)
    score = max(0, 100 - penalty)

    if score >= 85:
        level = "合格（像人写的）"
    elif score >= 70:
        level = "轻微 AI 味"
    elif score >= 50:
        level = "明显 AI 味，建议改写"
    else:
        level = "严重，基本是机器腔"

    return {
        "notes": notes,
        "score": score,
        "level": level,
        "chars": total_chars,
        "sentences": len(sents),
        "paragraphs": len(paras),
        "sent_len_median": sorted(lens)[len(lens) // 2] if lens else 0,
        "sent_len_cv": round(cv(lens), 3) if len(lens) >= 3 else None,
        "issues": issues,
    }


def render(r: dict) -> str:
    lines = [
        f"AI 味评分：{r['score']}/100  —  {r['level']}",
        f"  字数 {r['chars']} · 句子 {r['sentences']} · 段落 {r['paragraphs']} · "
        f"句长中位 {r['sent_len_median']} · 变异系数 {r['sent_len_cv']}",
    ]
    if not r["issues"]:
        lines.append("  未发现明显问题。")
    else:
        lines.append(f"\n发现 {len(r['issues'])} 类问题（共扣 {100 - r['score']} 分）：")
        for i, it in enumerate(r["issues"], 1):
            lines.append(f"  {i}. [{it['kind']}] -{it['penalty']}分：{it['detail']}")
            for s in it["samples"]:
                lines.append(f"       · {s}")
    for n in r.get("notes") or []:
        lines.append(f"  提示：{n}")
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser(description="AI 味检测器")
    ap.add_argument("path", help="文件路径，或 - 表示从标准输入读")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--page-type", default="page",
                    choices=["page", "item", "tutorial"],
                    help="资料页(item) 对口语零容忍；page=介绍页；tutorial=教程")
    args = ap.parse_args()

    if args.path == "-":
        raw = sys.stdin.read()
    else:
        raw = Path(args.path).read_text(encoding="utf-8-sig", errors="replace")

    r = check(raw, args.page_type)
    if args.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
    else:
        print(render(r))
    return 0 if r["score"] >= 70 else 1


if __name__ == "__main__":
    raise SystemExit(main())
