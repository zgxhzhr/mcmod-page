#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""download_mod.py —— 带分片多线程 / 断点重试的模组 jar 下载器（仅标准库）。

用法：
  # 直接给地址
  python download_mod.py "<url>" -o "E:\\Mod\\tmp\\downloads\\xxx.jar"
  # 走 Modrinth API 自动选文件
  python download_mod.py --modrinth badlandsbiomesdimension --loader neoforge --mcver 1.21.1 --out-dir "E:\\Mod\\tmp\\downloads"
  python download_mod.py --modrinth dimensionlink --loader forge --mcver 1.20.1 --out-dir "E:\\Mod\\tmp\\downloads"

为什么不直接用 curl/Invoke-WebRequest：
  本机到 cdn.modrinth.com 的连接容易在 15~60s 超时，单连接基本下不完；
  PCL 能下完是因为它带重试。这个脚本再进一步：按 Range 分片、并发下载、
  每片独立重试，对几百 KB 的小 jar 也能在几秒内下完。
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/140.0 Safari/537.36")
MIN_CHUNK = 64 * 1024

# 国内可用的 Modrinth CDN 反代（换掉 cdn.modrinth.com 的 host 即可）
MODRINTH_CDN_MIRRORS = [
    ("qlm", "https://mc.qlm.org.cn/modrinth-cdn"),
    ("mcim", "https://mod.mcimirror.top"),
]


def candidate_urls(url: str, mirror: str = "auto"):
    """返回 [(url, mirror_name)]。只对 cdn.modrinth.com 做镜像替换。"""
    parsed = urllib.parse.urlparse(url)
    cands = []
    if parsed.netloc == "cdn.modrinth.com":
        for name, base in MODRINTH_CDN_MIRRORS:
            cands.append((base + parsed.path + (("?" + parsed.query) if parsed.query else ""), name))
        cands.append((url, "official"))
    else:
        cands.append((url, "official"))
    if mirror and mirror != "auto":
        cands = [c for c in cands if c[1] == mirror] or cands
    return cands


def check_candidate(url: str, timeout: int):
    """GET Range 0-0，返回 (ok, size, supports_range, cost_seconds)。"""
    t0 = time.time()
    try:
        req = urllib.request.Request(url, headers={
            "User-Agent": UA, "Accept-Encoding": "identity", "Range": "bytes=0-0",
        })
        with urllib.request.urlopen(req, timeout=timeout) as r:
            cr = r.headers.get("Content-Range") or ""
            if r.status == 206 and "/" in cr:
                return True, int(cr.rsplit("/", 1)[-1]), True, time.time() - t0
            n = r.headers.get("Content-Length")
            return True, (int(n) if n and n.isdigit() else 0), False, time.time() - t0
    except Exception:
        return False, 0, False, time.time() - t0


def human(n: float) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} GB"


def api_get(url: str, timeout: int = 30):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def pick_modrinth_file(slug: str, loader: str, mcver: str, version: str | None):
    versions = api_get(f"https://api.modrinth.com/v2/project/{urllib.parse.quote(slug)}/version")
    cand = []
    for v in versions:
        if loader and loader not in (v.get("loaders") or []):
            continue
        if mcver and mcver not in (v.get("game_versions") or []):
            continue
        if version and version not in (v.get("name"), v.get("version_number"), v.get("id")):
            continue
        cand.append(v)
    if not cand:
        raise SystemExit(f"✗ Modrinth 上找不到匹配：slug={slug} loader={loader} mcver={mcver} version={version}")
    cand.sort(key=lambda v: v.get("date_published", ""), reverse=True)
    v = cand[0]
    files = v.get("files") or []
    f = next((x for x in files if x.get("primary")), files[0] if files else None)
    if not f:
        raise SystemExit("✗ 该版本没有文件")
    name = f.get("filename") or f["url"].rsplit("/", 1)[-1]
    return f["url"], name, v.get("name") or v.get("version_number") or version or "?"


def probe(url: str, timeout: int):
    """返回 (size, accepts_range)。"""
    headers = {"User-Agent": UA, "Accept-Encoding": "identity"}
    try:
        req = urllib.request.Request(url, method="HEAD", headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            n = r.headers.get("Content-Length")
            ar = (r.headers.get("Accept-Ranges") or "").lower()
            if n:
                return int(n), ar == "bytes"
    except Exception:
        pass
    # 退化：GET Range 0-0
    req = urllib.request.Request(url, headers={**headers, "Range": "bytes=0-0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        cr = r.headers.get("Content-Range") or ""
        if r.status == 206 and "/" in cr:
            return int(cr.rsplit("/", 1)[-1]), True
        n = r.headers.get("Content-Length")
        return (int(n) if n and n.isdigit() else 0), False


def fetch_range(url: str, start: int, end: int, timeout: int, retries: int):
    last = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA,
                "Accept-Encoding": "identity",
                "Range": f"bytes={start}-{end}",
            })
            with urllib.request.urlopen(req, timeout=timeout) as r:
                if r.status != 206:
                    raise RuntimeError(f"服务器未按 Range 返回（status={r.status}）")
                data = r.read()
            if len(data) != end - start + 1:
                raise RuntimeError(f"分片长度不符：{len(data)} != {end - start + 1}")
            return data
        except Exception as e:
            last = e
            time.sleep(min(2 * attempt, 6))
    raise RuntimeError(f"分片 {start}-{end} 重试 {retries} 次仍失败：{last}")


def download_parallel(url: str, out: str, size: int, threads: int, timeout: int, retries: int):
    total = size
    if total <= 0:
        raise RuntimeError("未知文件大小")
    threads = max(1, min(threads, math.ceil(total / MIN_CHUNK)))
    chunk = math.ceil(total / threads)
    ranges = [(i, i * chunk, min(total - 1, (i + 1) * chunk - 1)) for i in range(threads)]
    ranges = [r for r in ranges if r[1] <= r[2]]

    with open(out, "wb") as f:
        f.truncate(total)

    done = 0
    lock = threading.Lock()
    t0 = time.time()

    def work(idx, start, end):
        data = fetch_range(url, start, end, timeout, retries)
        with open(out, "r+b") as f:
            f.seek(start)
            f.write(data)
        return idx, len(data)

    with ThreadPoolExecutor(max_workers=threads) as ex:
        futs = [ex.submit(work, *r) for r in ranges]
        for fut in as_completed(futs):
            idx, n = fut.result()
            with lock:
                done += n
                pct = done * 100 / total
                elapsed = max(time.time() - t0, 0.001)
                print(f"\r  {pct:5.1f}%  {human(done)}/{human(total)}  {human(done/elapsed)}/s", end="", flush=True)
    print()


def download_single(url: str, out: str, timeout: int, retries: int):
    last = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
            with urllib.request.urlopen(req, timeout=timeout) as r, open(out, "wb") as f:
                while True:
                    buf = r.read(256 * 1024)
                    if not buf:
                        break
                    f.write(buf)
            return
        except Exception as e:
            last = e
            time.sleep(min(2 * attempt, 8))
    raise RuntimeError(f"下载重试 {retries} 次仍失败：{last}")


def main() -> int:
    ap = argparse.ArgumentParser(description="带分片多线程 / 重试的模组 jar 下载器")
    ap.add_argument("url", nargs="?", help="直接下载地址")
    ap.add_argument("--modrinth", help="Modrinth 项目 slug")
    ap.add_argument("--loader", default="", help="Modrinth 加载器：forge/fabric/neoforge")
    ap.add_argument("--mcver", default="", help="Modrinth 的 Minecraft 版本，如 1.21.1")
    ap.add_argument("--version", default=None, help="指定版本名/版本号（可选）")
    ap.add_argument("-o", "--output", help="输出文件路径（直接给 URL 时）")
    ap.add_argument("--out-dir", default=".", help="输出目录")
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--timeout", type=int, default=25)
    ap.add_argument("--retries", type=int, default=6)
    ap.add_argument("--mirror", default="auto", help="auto / qlm / mcim / official")
    a = ap.parse_args()

    if a.modrinth:
        url, name, ver = pick_modrinth_file(a.modrinth, a.loader, a.mcver, a.version)
        print(f"[Modrinth] {a.modrinth} {ver} -> {name}")
    elif a.url:
        url = a.url
        name = urllib.parse.unquote(url.split("?", 1)[0].rsplit("/", 1)[-1]) or "download.bin"
    else:
        ap.print_help()
        return 2

    out = a.output or os.path.join(a.out_dir, name)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)

    print(f"下载 {url}")
    print(f"保存到 {out}")
    t0 = time.time()
    try:
        # 依次探测候选源，取第一个响应快且支持分片的；否则退回官方
        chosen = None
        for cand, name in candidate_urls(url, a.mirror):
            ok, size, can_range, cost = check_candidate(cand, min(a.timeout, 15))
            if ok:
                print(f"源 {name} 可用（{cost*1000:.0f}ms，大小 {human(size) if size else '未知'}）")
                chosen = (cand, name, size, can_range)
                if can_range and size > 0:
                    break
        if not chosen:
            ok, size, can_range, cost = probe(url, a.timeout)
            chosen = (url, "official", size, can_range)
        url, src_name, size, can_range = chosen
        print(f"实际下载源：{src_name} | 大小 {human(size) if size else '未知'}{'，支持分片' if can_range else '，不支持分片（单连接）'}")
        if can_range and size > 0:
            download_parallel(url, out, size, a.threads, a.timeout, a.retries)
        else:
            download_single(url, out, a.timeout, a.retries)
    except Exception as e:
        print(f"✗ 失败：{e}")
        return 1

    got = os.path.getsize(out) if os.path.exists(out) else 0
    dt = time.time() - t0
    print(f"✓ 完成 {human(got)}，用时 {dt:.1f}s（{human(got/dt)}/s）")
    if size and got != size:
        print(f"✗ 大小不符：期望 {size}，实际 {got}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
