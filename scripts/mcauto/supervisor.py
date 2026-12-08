# -*- coding: utf-8 -*-
"""supervisor.py — MeowArchive 导出的外部 supervisor 实现。

对应 mod 仓库根目录的 `EXTERNAL_SUPERVISOR.md`：mod 只负责读 job、导、写事件与退出码；
启动、监控、超时、重试、崩溃归因由这里做。

用法（模块）：

    from supervisor import JobSpec, run_job, run_batch
    r = run_job(JobSpec(version="1.21.8-NeoForge_21.8.57", job={...}))

用法（命令行）：见 scripts/run-export-job.py。

判据与 mod 契约一一对应：

| 结局 | 判据 |
|---|---|
| DONE | 进程退出码 0 且 status.json.state == DONE |
| FAILED | 进程退出码非 0，或 status.json.state == FAILED |
| STUCK | 超过 3×heartbeatSeconds 没有新 heartbeat，或 export_done 后长时间没有 exit |
| CRASH | 进程已退出但事件流里没有 exit 事件 |
| NO_JOB | job 文件不可用（预检应报退出码 4） |
"""
from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import launcher  # noqa: E402

DEFAULT_HEARTBEAT = 30
DONE, FAILED, STUCK, CRASH, NO_JOB = "DONE", "FAILED", "STUCK", "CRASH", "NO_JOB"


@dataclass
class JobSpec:
    version: str                       # PCL 中的版本名
    job: dict                          # 与 meowarchive-auto.json 同字段
    game_dir: Path | None = None       # 缺省 E:\AAA\_tmp_export\<version>
    output_dir: str = "meowarchive-export"
    mods: list[Path] = field(default_factory=list)   # 额外要拷进 mods 的 jar
    quickplay: bool = False            # 旧分支（1.21.1 NeoForge）才需要
    username: str = "mcauto"
    java: str | None = None
    launch_timeout: int = 240          # 等出第一个事件的秒数


@dataclass
class JobResult:
    version: str
    state: str
    exit_code: int | None
    reason: str
    output_dir: Path
    game_dir: Path
    duration: float
    status: dict | None = None
    events: dict = field(default_factory=dict)
    crash_report: Path | None = None

    @property
    def ok(self) -> bool:
        return self.state == DONE

    def as_dict(self) -> dict:
        return {
            "version": self.version, "state": self.state, "exit_code": self.exit_code,
            "reason": self.reason, "output_dir": str(self.output_dir),
            "duration_sec": round(self.duration, 1), "status": self.status,
            "events": self.events,
            "crash_report": str(self.crash_report) if self.crash_report else None,
        }


def _find_java(version: str) -> str:
    return launcher.find_java(version)


def _check_exporter_jar(path: Path) -> str | None:
    """确认导出器 jar 是带 job 支持的构建。

    同版本号的两个 jar 可能不是同一次构建：实例 mods 里常常留着旧包，
    症状是「进程起来了、主菜单出来了、但什么都不发生」——没有 config 事件。
    """
    import zipfile
    try:
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist() if n.endswith("AutoExport.class")]
            if not names:
                return f"{path.name} 里找不到 AutoExport.class"
            data = z.read(names[0])
            if b"meowarchive.job" not in data:
                return (f"{path.name} 是旧构建（AutoExport 里没有 meowarchive.job）——"
                        f"用 MeowArchive/<ver>/<loader>/build/libs 下的最新 jar")
    except Exception as e:
        return f"读取 {path.name} 失败：{e}"
    return None


OPTIONS_KEYS = {
    # NeoForge 客户端首次启动会停在无障碍引导页，不写这三行就进不去世界
    "onboardAccessibility": "false",
    "skipMultiplayerWarning": "true",
    "tutorialStep": "none",
}


def _write_options(game: Path) -> None:
    """写入/合并 options.txt，避免无障碍引导页挡住 quick play 与自动导出。"""
    path = game / "options.txt"
    lines: list[str] = []
    if path.exists():
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    have = {}
    for i, line in enumerate(lines):
        if ":" in line:
            k, v = line.split(":", 1)
            have[k] = i
    for key, val in OPTIONS_KEYS.items():
        if key in have:
            lines[have[key]] = f"{key}:{val}"
        else:
            lines.append(f"{key}:{val}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _prepare(spec: JobSpec, attempt: int) -> tuple[Path, Path, Path]:
    """准备游戏目录、job 文件与输出目录。返回 (game_dir, job_path, output_dir)。"""
    base = spec.game_dir or Path(r"E:\AAA\_tmp_export") / spec.version
    game = Path(base)
    if attempt == 0 and game.exists():
        shutil.rmtree(game, ignore_errors=True)
    game.mkdir(parents=True, exist_ok=True)
    for sub in ("mods", "config"):
        (game / sub).mkdir(exist_ok=True)
    for jar in spec.mods:
        src = Path(jar)
        if not src.exists():
            raise FileNotFoundError(f"要装的 jar 不存在：{src}")
        if "meowarchive" in src.name.lower():
            problem = _check_exporter_jar(src)
            if problem:
                raise RuntimeError(problem)
        shutil.copy2(src, game / "mods" / src.name)

    out = Path(spec.output_dir)
    if not out.is_absolute():
        out = game / out
    if attempt:
        out = out.with_name(f"{out.name}-retry{attempt}")
    out.mkdir(parents=True, exist_ok=True)

    job = dict(spec.job)
    job.setdefault("outputDir", str(out))
    job.setdefault("exitWhenDone", True)
    job_path = game / "meowarchive-job.json"
    job_path.write_text(json.dumps(job, ensure_ascii=False, indent=2), encoding="utf-8")
    _write_options(game)
    return game, job_path, out


def _read_events(path: Path, offset: int) -> tuple[list[dict], int]:
    if not path.exists():
        return [], offset
    data = path.read_text(encoding="utf-8", errors="replace")
    if len(data) < offset:
        offset = 0
    chunk = data[offset:]
    events = []
    for line in chunk.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            events.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return events, len(data)


def _status(out: Path) -> dict | None:
    p = out / "status.json"
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8", errors="replace"))
    except json.JSONDecodeError:
        return None


def _crash_report(game: Path) -> Path | None:
    d = game / "crash-reports"
    if not d.exists():
        return None
    files = sorted(d.glob("*.txt"), key=lambda p: p.stat().st_mtime, reverse=True)
    return files[0] if files else None


def _kill(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            proc.kill()
        else:
            proc.send_signal(signal.SIGTERM)
    except Exception:
        pass
    try:
        proc.wait(timeout=20)
    except subprocess.TimeoutExpired:
        pass


def run_job(spec: JobSpec, attempt: int = 0, verbose: bool = True) -> JobResult:
    """跑一次导出并归因结局。attempt>0 时输出目录加 -retryN 后缀。"""
    started = time.time()
    game, job_path, out = _prepare(spec, attempt)
    events_path = out / "events.jsonl"

    java = spec.java or _find_java(spec.version)
    extra = [f"-Dmeowarchive.job={job_path}"]
    argv = launcher.build(Path(r"I:\PCL\.minecraft"), spec.version, game, spec.username,
                          java, extra, 854, 480, None, None)
    if spec.quickplay:
        world = (spec.job.get("world") or "").strip()
        if world:
            argv += ["--quickPlaySingleplayer", world]

    if verbose:
        print(f"[supervisor] 启动 {spec.version} → {out}", flush=True)
    log = open(game / "supervisor-managed.log", "wb")
    proc = subprocess.Popen(argv, cwd=str(game), stdout=log, stderr=subprocess.STDOUT)

    hb = int(spec.job.get("heartbeatSeconds", DEFAULT_HEARTBEAT) or DEFAULT_HEARTBEAT)
    stuck_after = max(90, 3 * hb)
    hard_cap = int(spec.job.get("timeoutSeconds", 0) or 0) + 180 if spec.job.get("timeoutSeconds") else 3600

    seen: dict[str, dict] = {}
    counted = {"heartbeat": 0, "target_error": 0}
    offset = 0
    last_event = time.time()
    last_heartbeat = time.time()
    saw_exit: int | None = None
    state: str | None = None
    reason = ""

    while True:
        new, offset = _read_events(events_path, offset)
        for ev in new:
            name = ev.get("event", "?")
            seen[name] = ev
            last_event = time.time()
            if name == "heartbeat":
                counted["heartbeat"] += 1
                last_heartbeat = time.time()
            elif name == "target_error":
                counted["target_error"] += 1
            elif name == "export_done":
                state = ev.get("state") or "DONE"
            elif name in ("export_failed", "preflight_failed", "world_failed"):
                reason = f"{name}: {ev.get('error') or ev.get('problems')}"
            elif name == "timeout":
                reason = f"mod 内硬超时 {ev.get('seconds')}s"
            elif name == "exit":
                saw_exit = ev.get("code")

        rc = proc.poll()
        if rc is not None and saw_exit is None:
            # 进程先走了：再补读一次事件流再定论
            new, offset = _read_events(events_path, offset)
            for ev in new:
                if ev.get("event") == "exit":
                    saw_exit = ev.get("code")
                elif ev.get("event") == "export_done":
                    state = ev.get("state") or "DONE"
            if saw_exit is None:
                break
        if rc is not None and saw_exit is not None:
            break

        elapsed = time.time() - started
        if rc is None:
            if "heartbeat" in seen and time.time() - last_heartbeat > stuck_after:
                _kill(proc)
                state, reason = STUCK, f"{stuck_after}s 没有新 heartbeat"
                break
            if "export_done" in seen and time.time() - last_event > max(120, 3 * hb):
                _kill(proc)
                state, reason = STUCK, "export_done 后长时间没有 exit"
                break
            if elapsed > hard_cap:
                _kill(proc)
                state, reason = STUCK, f"超过 supervisor 硬上限 {hard_cap}s"
                break
            if "config" not in seen and elapsed > spec.launch_timeout:
                _kill(proc)
                state, reason = CRASH, f"{spec.launch_timeout}s 内没有 config 事件（启动即崩）"
                break
        time.sleep(1.0)

    rc = proc.poll()
    log.close()
    duration = time.time() - started
    st = _status(out)

    if state in (STUCK, CRASH):
        pass
    elif saw_exit is None:
        state = CRASH if rc is not None else FAILED
        reason = reason or "进程退出但没有 exit 事件"
    elif saw_exit == 0 and (st is None or st.get("state") == DONE):
        state = DONE
    else:
        state = FAILED
        reason = reason or (f"退出码 {saw_exit}" + (f"，status={st.get('state')}" if st else ""))

    result = JobResult(
        version=spec.version, state=state, exit_code=saw_exit if saw_exit is not None else rc,
        reason=reason, output_dir=out, game_dir=game, duration=duration,
        status=st, crash_report=_crash_report(game),
        events={k: counted[k] for k in counted}
        | {"names": sorted(seen), "last_state": seen.get("export_done", {}).get("state")},
    )
    if verbose:
        flag = "✓" if result.ok else "✗"
        print(f"[supervisor] {flag} {state} exit={result.exit_code} {duration:.0f}s"
              f"{'  ' + reason if reason else ''}", flush=True)
    return result


def run_batch(specs: list[JobSpec], retries: int = 1, verbose: bool = True) -> dict:
    """按版本依次执行；失败按 retries 重试（换新输出目录）。"""
    results = []
    for spec in specs:
        r = run_job(spec, attempt=0, verbose=verbose)
        tries = 0
        while not r.ok and tries < retries:
            tries += 1
            if verbose:
                print(f"[supervisor] 重试 {spec.version}（第 {tries} 次）", flush=True)
            r = run_job(spec, attempt=tries, verbose=verbose)
        results.append(r)
    summary = {
        "ok": all(r.ok for r in results),
        "total": len(results),
        "done": sum(1 for r in results if r.ok),
        "results": [r.as_dict() for r in results],
    }
    if verbose:
        print(f"[supervisor] 汇总 {summary['done']}/{summary['total']} 成功", flush=True)
    return summary
