#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""parse-structure.py —— 从模组 jar 里读结构数据，输出写资料页要用的东西。

结构页（分类「自然生成」）需要的三样东西都在 jar 里，不用进游戏：

    python parse-structure.py <jar>                 # 列出所有结构
    python parse-structure.py <jar> cursed_tower     # 只解析一个
    python parse-structure.py <jar> --json           # 输出 JSON 便于脚本消费

输出字段：
    size         结构尺寸 [x, y, z]，取自 .nbt 的 size 标签
    palette      调色板里的方块 id（去重，附「不同状态的个数」）
    containers   NBT 里出现的方块实体类型（chest 之类）与其战利品表
    blocks       方块条目总数

用法限制：只做「读」，不做生成条件的推断——生成条件在 world/features/*.java 与
forge/biome_modifier/*.json 里，需要另查（rules/04「实体生成信息怎么查、怎么写」同源）。
"""
from __future__ import annotations

import argparse
import gzip
import json
import re
import struct
import zipfile
from pathlib import Path

ID_RE = re.compile(rb"(?:minecraft|va|[a-z0-9_]+):[a-z0-9_/]+")


def _decompress(raw: bytes) -> bytes:
    return gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw


def parse_size(data: bytes) -> list[int] | None:
    i = data.find(b"size")
    if i < 0:
        return None
    p = i + len(b"size")
    # TAG_List(0x09) 后面跟着元素类型，再是长度
    if p < len(data) and data[p] == 0x03:
        p += 1
    if p + 4 > len(data):
        return None
    n = struct.unpack(">i", data[p:p + 4])[0]
    if not 1 <= n <= 3:
        return None
    vals = []
    p += 4
    for _ in range(n):
        vals.append(struct.unpack(">i", data[p:p + 4])[0])
        p += 4
    return vals


def parse_palette(data: bytes) -> list[str]:
    """调色板区段里的方块 id（保留重复，调用方去重并计数）。"""
    i = data.find(b"palette")
    j = data.find(b"blocks")
    seg = data[i:j] if i >= 0 and j > i else data[i:] if i >= 0 else b""
    return [m.decode() for m in ID_RE.findall(seg)]


def parse_entities(data: bytes, palette: set[str]) -> list[str]:
    """结构 NBT 里可以直接内嵌实体：找 id 字符串，排除调色板方块与战利品表。"""
    ids = set()
    for m in re.finditer(rb"id", data):
        p = m.end()
        if p + 2 > len(data):
            continue
        n = struct.unpack(">H", data[p:p + 2])[0]
        if not 3 <= n <= 60:
            continue
        s = data[p + 2:p + 2 + n]
        if not re.fullmatch(rb"[a-z0-9_]+:[a-z0-9_/]+", s):
            continue
        sid = s.decode()
        # 只留模组自己的实体：排除调色板方块、战利品表，以及物品（手里拿的、箱里的）
        if sid in palette or "chests/" in sid:
            continue
        if sid.startswith("minecraft:"):
            continue
        # 只排除物品/方块类后缀；_rune 与 _spawner 本身是实体，保留
        if sid.endswith(("_loot", "_blade", "_heart", "_caller", "_icon", "_ingot",
                          "_scales", "_tooth", "_feather", "_fur", "_crystal", "_ball",
                          "_spike", "_weapon", "_altar", "_log", "_tiles", "_ore",
                          "_block", "_ashes", "_shard", "_eye", "_ribs", "_meat",
                          "_mix", "_totem", "_elixir")):
            continue
        ids.add(sid)
    return sorted(ids)


def parse_containers(data: bytes) -> list[dict]:
    """方块实体里的 LootTable：NBT 字符串是「2 字节长度 + 内容」。"""
    out = set()
    for m in re.finditer(rb"LootTable", data):
        p = m.end()                          # 名字在前，紧跟的是值的长度前缀
        if p >= len(data):
            continue
        n = struct.unpack(">H", data[p:p + 2])[0]
        s = data[p + 2:p + 2 + n].decode("utf-8", "replace")
        if ":" in s:
            out.add(s)
    return [{"loot_table": s} for s in sorted(out)]


def parse_blocks_count(data: bytes) -> int:
    """blocks 是 TAG_List：名字后面跟元素类型字节，再是 4 字节长度。"""
    m = re.search(rb"blocks", data)
    if not m:
        return 0
    p = m.end()
    if p + 5 > len(data):
        return 0
    if data[p] in (0x09, 0x0A):              # TAG_List / TAG_Compound
        p += 1
    return struct.unpack(">i", data[p:p + 4])[0]


def inspect(jar: Path, name: str) -> dict:
    with zipfile.ZipFile(jar) as z:
        entry = f"data/{'va'}/{name}"  # 仅用于错误提示
        cand = [n for n in z.namelist() if n.endswith(f"/structures/{name}.nbt")]
        if not cand:
            raise SystemExit(f"jar 里没有 structures/{name}.nbt（示例：{entry}）")
        data = _decompress(z.read(cand[0]))
    pal = parse_palette(data)
    counts: dict[str, int] = {}
    for b in pal:
        counts[b] = counts.get(b, 0) + 1
    return {
        "name": name,
        "file": cand[0],
        "size": parse_size(data),
        "block_entries": parse_blocks_count(data),
        "palette": [{"id": k, "states": v} for k, v in sorted(counts.items(), key=lambda kv: -kv[1])],
        "containers": parse_containers(data),
        "entities": parse_entities(data, set(counts)),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("jar")
    ap.add_argument("names", nargs="*")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    a = ap.parse_args()

    jar = Path(a.jar)
    if not jar.exists():
        raise SystemExit(f"jar 不存在：{jar}")

    with zipfile.ZipFile(jar) as z:
        all_names = sorted({Path(n).stem for n in z.namelist() if "/structures/" in n and n.endswith(".nbt")})
    names = a.names or all_names
    if not names:
        raise SystemExit("jar 里没有 structures/*.nbt")

    results = [inspect(jar, n) for n in names]
    if a.json:
        print(json.dumps(results, ensure_ascii=False, indent=1))
        return 0

    for r in results:
        size = r["size"] or []
        dim = "×".join(str(x) for x in size) if size else "?"
        print(f"== {r['name']}  {dim}  方块条目 {r['block_entries']}")
        for p in r["palette"][:10]:
            print(f"   {p['id']:<34}状态 {p['states']}")
        for e in r["entities"]:
            print(f"   内嵌实体：{e}")
        for c in r["containers"]:
            print(f"   箱子战利品表：{c['loot_table']}")
        print()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
