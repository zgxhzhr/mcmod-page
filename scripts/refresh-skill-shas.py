#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""refresh-skill-shas.py — 按当前规则文件重写交付 README 里的指纹声明

规则一改，指纹就变，交付 README 里的「规则块阅读声明」会全部失效。
这个脚本按文件名对号入座，把 `rules/XX-….md … [xxxxxxxx]` 里的 8 位指纹换成当前值，
只动指纹，不动条款号与顺序。

用法：
    python scripts/refresh-skill-shas.py            # 默认扫 E:\\Mod\\百科-语料\\交付
    python scripts/refresh-skill-shas.py <交付根目录> [--dry-run]
"""
from __future__ import annotations

import argparse
import hashlib
import re
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
RULES = SKILL / "rules"
DEFAULT_ROOT = Path(r"E:\Mod\百科-语料\交付")


def sha8(p: Path) -> str:
    """与 preflight.py 保持同一口径：换行归一成 LF 再算。"""
    return hashlib.sha256(p.read_bytes().replace(b"\r\n", b"\n")).hexdigest()[:8]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("root", nargs="?", default=str(DEFAULT_ROOT))
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    current = {p.name: sha8(p) for p in RULES.glob("*.md")}
    root = Path(args.root)
    if not root.exists():
        print(f"目录不存在：{root}")
        return 1

    # `rules/03-语体与去AI味.md §10.2.5 [a9c69e9d]`
    pat = re.compile(r"(rules/([0-9]{2}-[^\s\]]+?\.md)[^\n\[]*?\[)([0-9a-f]{8})(\])")

    changed = files = 0
    for readme in sorted(root.glob("*/README.md")):
        text = readme.read_text(encoding="utf-8", errors="replace")
        hits = []

        def repl(m):
            name, old = m.group(2), m.group(3)
            new = current.get(name)
            if not new or new == old:
                return m.group(0)
            hits.append(f"{name} {old}→{new}")
            return f"{m.group(1)}{new}{m.group(4)}"

        new_text = pat.sub(repl, text)
        if hits:
            files += 1
            changed += len(hits)
            print(f"{readme.parent.name:<8} {'；'.join(hits)}")
            if not args.dry_run:
                readme.write_text(new_text, encoding="utf-8")

    verb = "将修改" if args.dry_run else "已修改"
    print(f"\n{verb} {files} 个 README，共 {changed} 处指纹")
    return 0


if __name__ == "__main__":
    sys.exit(main())
