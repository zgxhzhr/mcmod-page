#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""run-export-job.py — 用 job 文件跑一次 MeowArchive 导出，并按 supervisor 契约归因。

典型用法：

    python scripts/run-export-job.py --version 1.21.8-NeoForge_21.8.57 \
        --jar "C:\\...\\mod.jar" --namespace mymod

    # 直接给完整 job
    python scripts/run-export-job.py --version 1.20.1-Forge_47.4.29 \
        --job-json '{"namespace":"mymod","world":"mcauto","loader":"forge","requiredMods":["geckolib"]}'

    # 干跑：只打印将要写入的 job 和启动参数
    python scripts/run-export-job.py ... --dry-run

结局与退出码（本脚本自己的）：
    0  全部 DONE
    1  有 FAILED
    2  有 CRASH
    3  有 STUCK
    4  job 文件不可用 / 参数错误
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "mcauto"))

import supervisor  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="跑一次 MeowArchive 导出（supervisor 实现）")
    ap.add_argument("--version", required=True, help="PCL 里的版本名，如 1.21.8-NeoForge_21.8.57")
    ap.add_argument("--jar", action="append", default=[], help="要装进 mods 的 jar，可重复")
    ap.add_argument("--namespace", default="", help="导出的命名空间")
    ap.add_argument("--world", default="mcauto", help="要进入的存档名（不存在会新建超平坦）")
    ap.add_argument("--job-json", default="", help="完整 job JSON（覆盖上面的简写参数）")
    ap.add_argument("--job-file", default="", help="直接指定 job 文件路径")
    ap.add_argument("--game-dir", default="", help="游戏目录，缺省 E:\\AAA\\_tmp_export\\<version>")
    ap.add_argument("--output-dir", default="meowarchive-export", help="导出目录（相对游戏目录或绝对）")
    ap.add_argument("--loader", default="", help="期望加载器 fabric/forge/neoforge")
    ap.add_argument("--required-mods", default="", help="必需前置，逗号分隔")
    ap.add_argument("--quickplay", action="store_true", help="旧分支（1.21.1 NeoForge）需要")
    ap.add_argument("--retries", type=int, default=1, help="失败重试次数，默认 1")
    ap.add_argument("--dry-run", action="store_true", help="只打印 job 与启动参数")
    args = ap.parse_args(argv)

    if args.job_file:
        p = Path(args.job_file)
        if not p.exists():
            print(f"[job] 找不到 job 文件：{p}", file=sys.stderr)
            return 4
        job = json.loads(p.read_text(encoding="utf-8"))
    elif args.job_json:
        try:
            job = json.loads(args.job_json)
        except json.JSONDecodeError as e:
            print(f"[job] job JSON 解析失败：{e}", file=sys.stderr)
            return 4
    else:
        if not args.namespace:
            print("[job] 需要 --namespace 或 --job-json/--job-file", file=sys.stderr)
            return 4
        job = {
            "namespace": args.namespace,
            "world": args.world,
            "targets": ["items", "entities"],
            "sizes": [32, 128],
            "animatedIcons": False,
            "exitWhenDone": True,
        }
    if args.loader:
        job["loader"] = args.loader
    if args.required_mods:
        job["requiredMods"] = [m.strip() for m in args.required_mods.split(",") if m.strip()]

    spec = supervisor.JobSpec(
        version=args.version,
        job=job,
        game_dir=Path(args.game_dir) if args.game_dir else None,
        output_dir=args.output_dir,
        mods=[Path(j) for j in args.jar],
        quickplay=args.quickplay,
    )

    if args.dry_run:
        print(json.dumps({"version": spec.version, "job": job,
                          "game_dir": str(spec.game_dir or f"E:/AAA/_tmp_export/{spec.version}"),
                          "output_dir": spec.output_dir,
                          "mods": [str(m) for m in spec.mods],
                          "quickplay": spec.quickplay}, ensure_ascii=False, indent=2))
        return 0

    summary = supervisor.run_batch([spec], retries=args.retries)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    states = {r["state"] for r in summary["results"]}
    if summary["ok"]:
        return 0
    if "STUCK" in states:
        return 3
    if "CRASH" in states:
        return 2
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
