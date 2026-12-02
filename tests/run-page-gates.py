#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""run-page-gates.py — 页面闸门的回归用例（结构 + AI 味）

三个「必须全部失败」的样本 + 一个「必须通过」的对照组：
  · worst-case          故意把结构阻断项与 AI 味判据各踩一遍，要求 AI 味 = 0 分、结构阻断 ≥ 10 项
  · trap-gallery-after  [h1=画廊] 之后还有正文（与 worst-case 互斥，单文件测不到）
  · trap-headings       HTML <h2> + h1 → h3 跨级 + 带标题又 ban
  · clean-min           对照组：正常写法必须双双通过

添加新判据时先跑这个：新判据若误伤，clean-min 会红。

用法： python tests/run-page-gates.py
"""
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
PAGES = HERE / "fixtures" / "pages"
STRUCT = SKILL / "scripts" / "check-page-structure.py"
AITEL = SKILL / "scripts" / "ai-tell-check.py"


def run(script, path, flag):
    p = subprocess.run([sys.executable, str(script), str(path), flag, "page"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    return p.returncode, p.stdout + p.stderr


def score_of(out):
    m = re.search(r"AI 味评分：(\d+)/100", out)
    return int(m.group(1)) if m else None


CASE = [
    {
        "file": "worst-case.html",
        # 结构：这些短语必须出现（每一条都是不同的阻断项）
        "blocks": ["百科不支持的标签：<code>", "百科不支持的标签：<blockquote>",
                   "百科不支持的标签：<hr>", "标签不平衡", "列表末项应以「。」结尾",
                   "长页没有标题", "成组图片", "缺少属性", "空列表项"],
        # AI 味：类别与总分
        "kinds": ["套话连接词", "排比/对称", "对比句式", "空洞形容词", "过度口语",
                  "补齐型对仗", "对比变体", "越…越…", "最高级", "列表同构", "括注过度"],
        "max_score": 0,
    },
    {
        "file": "trap-gallery-after.html",
        "blocks": ["[h1=画廊] 之后还有正文段落"],
        "kinds": [],
        "max_score": 100,
    },
    {
        "file": "trap-headings.html",
        "blocks": ["HTML 标题", "跨级标题"],
        "kinds": [],
        "max_score": 100,
    },
    {
        "file": "clean-min.html",
        "blocks": [],
        "kinds": [],
        "max_score": 100,
        "min_score": 85,
        "want_structure_pass": True,
    },
]


def main():
    fails = []
    for c in CASE:
        path = PAGES / c["file"]
        rc, out = run(STRUCT, path, "--kind")
        rc2, out2 = run(AITEL, path, "--page-type")
        sc = score_of(out2)
        print(f"=== {c['file']}")
        print(f"    结构 exit={rc}  AI 味={sc} 分")

        if c.get("want_structure_pass"):
            if rc != 0:
                fails.append(f"{c['file']}：结构检查应通过，实际 exit={rc}")
        else:
            if rc == 0:
                fails.append(f"{c['file']}：结构检查应阻断，实际通过")
        for b in c["blocks"]:
            if b not in out:
                fails.append(f"{c['file']}：缺少预期阻断项「{b}」")
        for k in c["kinds"]:
            if k not in out2:
                fails.append(f"{c['file']}：缺少预期 AI 味类别「{k}」")

        if sc is None:
            fails.append(f"{c['file']}：没解析出分数")
        else:
            if c.get("max_score") is not None and sc > c["max_score"]:
                fails.append(f"{c['file']}：AI 味 {sc} 分，应 ≤ {c['max_score']}")
            if c.get("min_score") is not None and sc < c["min_score"]:
                fails.append(f"{c['file']}：AI 味 {sc} 分，应 ≥ {c['min_score']}")

    print()
    if fails:
        print(f"✗ {len(fails)} 项不符合预期：")
        for f in fails:
            print("  -", f)
        return 1
    print(f"✓ {len(CASE)} 个用例全部符合预期")
    return 0


if __name__ == "__main__":
    sys.exit(main())
