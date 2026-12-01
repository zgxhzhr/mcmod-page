#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""regen-previews.py —— 交付目录的 preview.html 样式统一检查 / 重生成。

基准样式：`E:\Mod\百科-语料\交付\30281\preview.html`（用户口径 2026-11-27）。
判定方式：取每个 preview.html 的 <style> 块做 sha256 前 8 位，
与基准一致即视为同一模板（卡片式，make-preview.py 生成）。

用法：
    python regen-previews.py                 # 检查（默认交付根目录）
    python regen-previews.py --check 根目录   # 只检查，列出不一致的目录
    python regen-previews.py --fix 根目录     # 备份后用 make-preview.py 重生成
    python regen-previews.py --canon 目录     # 指定基准交付目录（默认 30281）

退出码：0 = 全部一致；1 = 存在不一致（--fix 后重新判定）。
"""
import argparse
import hashlib
import re
import shutil
import subprocess
import sys
from pathlib import Path

DEFAULT_ROOT = Path(r"E:\Mod\百科-语料\交付")
DEFAULT_CANON = DEFAULT_ROOT / "30281"
HERE = Path(__file__).resolve().parent


def style_hash(path: Path) -> str:
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    m = re.search(r"<style>(.*?)</style>", text, re.S)
    return hashlib.sha256((m.group(1) if m else "").encode()).hexdigest()[:8]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("root", nargs="?", default=str(DEFAULT_ROOT))
    ap.add_argument("--check", action="store_true", help="只检查（默认行为）")
    ap.add_argument("--fix", action="store_true", help="备份并重生成不一致的 preview")
    ap.add_argument("--canon", default=str(DEFAULT_CANON), help="基准交付目录")
    ap.add_argument("--backup", default=str(Path.home() / ".mcmod-preview-backup"))
    args = ap.parse_args()

    root = Path(args.root)
    canon_dir = Path(args.canon)
    canon_file = canon_dir / "preview.html"
    if not canon_file.exists():
        print(f"基准 preview 不存在：{canon_file}")
        return 1
    canon = style_hash(canon_file)
    print(f"基准样式：{canon_dir.name} → {canon}")

    stale = []
    missing = []
    for d in sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith(("_", "."))):
        pv = d / "preview.html"
        if not pv.exists():
            has_json = any(d.glob("*.json"))
            if has_json:
                missing.append(d)
            continue
        h = style_hash(pv)
        if h != canon:
            stale.append((d, h))

    if not stale and not missing:
        print("全部 preview 与基准一致。")
        return 0

    if missing:
        print(f"\n缺 preview.html（有 JSON 但没生成）：{len(missing)} 个")
        for d in missing:
            print(f"  {d.name}")

    if stale:
        print(f"\n样式不一致：{len(stale)} 个")
        for d, h in stale:
            print(f"  {d.name:<10}{h} ≠ {canon}")

    if not args.fix:
        if stale or missing:
            print("\n用 --fix 备份并重生成。")
        return 1

    backup = Path(args.backup)
    backup.mkdir(parents=True, exist_ok=True)
    script = HERE / "make-preview.py"
    fixed = 0
    for d, _ in stale:
        shutil.copy2(d / "preview.html", backup / f"{d.name}-preview.html")
        r = subprocess.run([sys.executable, str(script), str(d)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        ok = style_hash(d / "preview.html") == canon
        print(f"  {'✓' if ok else '×'} {d.name}  {(r.stdout or r.stderr).strip()[:60]}")
        fixed += 1 if ok else 0
    for d in missing:
        r = subprocess.run([sys.executable, str(script), str(d)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        ok = (d / "preview.html").exists() and style_hash(d / "preview.html") == canon
        print(f"  {'✓' if ok else '×'} {d.name}  {(r.stdout or r.stderr).strip()[:60]}")
        fixed += 1 if ok else 0

    print(f"\n已统一 {fixed} 个（旧文件备份在 {backup}）")
    remaining = [d.name for d in root.iterdir()
                 if (d / "preview.html").exists() and style_hash(d / "preview.html") != canon]
    print("仍不一致：", ", ".join(remaining) if remaining else "无")
    return 0 if not remaining else 1


if __name__ == "__main__":
    sys.exit(main())
