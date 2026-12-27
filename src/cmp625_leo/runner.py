"""Experiment orchestrator: dry-run planner, single run, and full Mininet sweeps.

All telemetry logs are written directly to host-mounted files (out-of-band) so
logging never shares the 50 Mbps bottleneck link.
"""

from __future__ import annotations

import csv
import datetime as dt
import json
import os
import platform
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

from .channel import generate_delay_schedule
from .config import (
    CHANNEL_PROFILES,
    DEFAULT_DURATION_S,
    LINK_RATE_MBPS,
    QDISC_SAMPLE_INTERVAL_S,
    TCP_INFO_INTERVAL_S,
    ExperimentSpec,
)
from .tc_commands import (
    build_bottleneck_cmds,
    build_netem_cmd,
    disable_offloads_cmd,
    qdisc_stats_cmd,
    sysctl_ecn_cmd,
)
from .telemetry import parse_ss_tin, parse_tc_qdisc_json
from .topology import (
    HOST_IPS,
    IF_BOTTLENECK_EGRESS,
    IF_FORWARD_H4_NETEM,
    IF_FORWARD_H5_NETEM,
    IF_REVERSE_NETEM,
    apply_queue_and_channel,
    create_dumbbell_network,
    detect_cake_support,
    detect_netem_seed_support,
    update_netem_delay,
)

SRC_DIR = str(Path(__file__).resolve().parents[1])


def _read_cmd_first_line(cmd: List[str]) -> str:
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        text = (res.stdout or res.stderr or "").strip()
        return text.splitlines()[0] if text else ""
    except OSError:
        return "unavailable"


def collect_env_manifest(out_dir: Path) -> Dict[str, Any]:
    """Capture host/container metadata for reproducibility."""
    available_cc = ""
    cc_path = Path("/proc/sys/net/ipv4/tcp_available_congestion_control")
    if cc_path.exists():
        available_cc = cc_path.read_text(encoding="utf-8").strip()

    ecn_val = ""
    ecn_path = Path("/proc/sys/net/ipv4/tcp_ecn")
    if ecn_path.exists():
        ecn_val = ecn_path.read_text(encoding="utf-8").strip()

    manifest: Dict[str, Any] = {
        "timestamp_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "platform": platform.platform(),
        "uname_r": _read_cmd_first_line(["uname", "-r"]),
        "python": sys.version.split()[0],
        "tc_version": _read_cmd_first_line(["tc", "-V"]),
        "iperf3_version": _read_cmd_first_line(["iperf3", "--version"]),
        "tcp_available_congestion_control": available_cc or "unknown",
        "tcp_ecn": ecn_val or "unknown",
        "netem_seed_support": detect_netem_seed_support(),
        "cake_support": detect_cake_support(),
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "env_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def run_dry_run(specs: List[ExperimentSpec], out_dir: Path) -> Dict[str, Any]:
    """Write schedules, exact `tc` command plans, and manifest without Mininet."""
    out_dir.mkdir(parents=True, exist_ok=True)
    sched_dir = out_dir / "delay_schedules"
    plan_dir = out_dir / "tc_plans"
    sched_dir.mkdir(exist_ok=True)
    plan_dir.mkdir(exist_ok=True)

    # 1. Write deterministic delay schedules for each unique channel profile
    seen_channels = {}
    for spec in specs:
        ch = spec.channel
        if ch.name not in seen_channels:
            pts = generate_delay_schedule(ch, spec.duration_s)
            seen_channels[ch.name] = len(pts)
            csv_path = sched_dir / f"{ch.name}.csv"
            with csv_path.open("w", newline="", encoding="utf-8") as fh:
                w = csv.writer(fh)
                w.writerow(["t_s", "one_way_ms", "rtt_ms", "handover_step_ms"])
                for p in pts:
                    w.writerow([p.t_s, p.one_way_ms, p.rtt_ms, p.handover_step_ms])

    # 2. Write exact tc/ethtool/sysctl command plans per (channel, queue)
    seen_pairs = set()
    for spec in specs:
        key = (spec.channel.name, spec.queue.name)
        if key in seen_pairs:
            continue
        seen_pairs.add(key)
        lines: List[str] = [
            f"# Plan: channel={spec.channel.name}, queue={spec.queue.name}",
            f"# {spec.channel.description} | {spec.queue.description}",
            "",
            "# --- Offloads & ECN ---",
            " ".join(disable_offloads_cmd("h1-eth0")),
            " ".join(disable_offloads_cmd(IF_BOTTLENECK_EGRESS)),
            " ".join(sysctl_ecn_cmd()),
            "",
            "# --- Toll Booth (S1 -> S2 egress) ---",
        ]
        for cmd in build_bottleneck_cmds(IF_BOTTLENECK_EGRESS, spec.queue, rate_mbps=spec.rate_mbps):
            lines.append(" ".join(cmd))
        init_owd = generate_delay_schedule(spec.channel, spec.duration_s)[0].one_way_ms
        lines.extend([
            "",
            "# --- Reverse Highway (S2 -> S1 egress, symmetric delay, 0% loss) ---",
            " ".join(build_netem_cmd(IF_REVERSE_NETEM, init_owd, loss_pct=0.0, action="add", seed=spec.seed + 1)),
            "",
            "# --- Forward Highway (S2 -> H4 & H5 egress, delay + loss) ---",
            " ".join(build_netem_cmd(IF_FORWARD_H4_NETEM, init_owd, loss_pct=spec.channel.loss_pct, action="add", seed=spec.seed + 10)),
            " ".join(build_netem_cmd(IF_FORWARD_H5_NETEM, init_owd, loss_pct=spec.channel.loss_pct, action="add", seed=spec.seed + 11)),
        ])
        (plan_dir / f"{spec.channel.name}__{spec.queue.name}.sh").write_text(
            "\n".join(lines) + "\n", encoding="utf-8"
        )

    # 3. Write full run manifest
    est_seconds = sum(s.duration_s + 4 for s in specs)
    manifest = {
        "total_runs": len(specs),
        "estimated_wall_hours": round(est_seconds / 3600.0, 2),
        "channels": sorted(seen_channels.keys()),
        "tc_plan_files": len(seen_pairs),
        "specs": [s.to_dict() for s in specs],
    }
    (out_dir / "dry_run_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    collect_env_manifest(out_dir)
    return manifest


def _delay_scheduler_worker(
    channel_points,
    loss_pct: float,
    start_mono: float,
    stop_event: threading.Event,
) -> None:
    """Apply scheduled `tc qdisc change` delay updates at monotonic timestamps."""
    for pt in channel_points[1:]:
        if stop_event.is_set():
            break
        wait_s = (start_mono + pt.t_s) - time.monotonic()
        if wait_s > 0:
            if stop_event.wait(timeout=wait_s):
                break
        update_netem_delay(pt.one_way_ms, loss_pct=loss_pct)


def _telemetry_sampler_worker(
    net,
    has_traffic: bool,
    start_mono: float,
    stop_event: threading.Event,
    tcp_info_csv: Path,
    qdisc_csv: Path,
    sample_interval_s: float = TCP_INFO_INTERVAL_S,
) -> None:
    """Poll `ss -tin` on H1/H2 and `tc -s -j qdisc` on S1 out-of-band."""
    tcp_fields = [
        "t_s", "host", "src", "dst", "cc", "cwnd", "rtt_ms", "rttvar_ms",
        "minrtt_ms", "retrans_cur", "retrans_total", "data_segs_out",
        "dsack_dups", "reord_seen", "pacing_mbps", "delivery_mbps",
    ]
    qdisc_fields = [
        "t_s", "kind", "backlog_bytes", "backlog_pkts",
        "sent_pkts", "drops", "overlimits", "requeues", "qlen",
    ]

    with tcp_info_csv.open("w", newline="", encoding="utf-8") as tfh, \
            qdisc_csv.open("w", newline="", encoding="utf-8") as qfh:
        tw = csv.DictWriter(tfh, fieldnames=tcp_fields)
        qw = csv.DictWriter(qfh, fieldnames=qdisc_fields)
        tw.writeheader()
        qw.writeheader()

        tick = 0
        while not stop_event.is_set():
            t_s = time.monotonic() - start_mono
            if has_traffic:
                for host_name in ("h1", "h2"):
                    try:
                        out = net.get(host_name).cmd("ss -tin state established")
                        for rec in parse_ss_tin(out, t_s=t_s):
                            rec["host"] = host_name
                            tw.writerow({k: rec.get(k, "") for k in tcp_fields})
                    except Exception:
                        pass

            try:
                res = subprocess.run(
                    qdisc_stats_cmd(IF_BOTTLENECK_EGRESS),
                    capture_output=True,
                    text=True,
                    check=False,
                )
                if res.returncode == 0 and res.stdout.strip():
                    qrec = parse_tc_qdisc_json(res.stdout, t_s=t_s)
                    qw.writerow({k: qrec.get(k, "") for k in qdisc_fields})
            except Exception:
                pass

            tick += 1
            next_t = start_mono + tick * sample_interval_s
            sleep_s = next_t - time.monotonic()
            if sleep_s > 0:
                stop_event.wait(timeout=sleep_s)


def run_single_experiment(
    net,
    spec: ExperimentSpec,
    out_dir: Path,
    use_netem_seed: bool,
    resume: bool = True,
) -> Optional[Path]:
    """Execute one complete Mininet experiment and save raw logs to out_dir/<exp_id>."""
    run_dir = out_dir / spec.exp_id
    meta_path = run_dir / "meta.json"
    if resume and meta_path.exists():
        print(f"[SKIP] {spec.exp_id} (already completed)")
        return run_dir

    run_dir.mkdir(parents=True, exist_ok=True)
    print(f"[RUN ] {spec.exp_id}")

    points = generate_delay_schedule(spec.channel, spec.duration_s)
    apply_queue_and_channel(
        queue=spec.queue,
        channel=spec.channel,
        initial_one_way_ms=points[0].one_way_ms,
        seed=spec.seed,
        use_netem_seed=use_netem_seed,
        rate_mbps=spec.rate_mbps,
    )

    # Save exact delay schedule alongside raw logs for dRTT alignment
    sched_csv = run_dir / "delay_schedule.csv"
    with sched_csv.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["t_s", "one_way_ms", "rtt_ms", "handover_step_ms"])
        for pt in points:
            w.writerow([pt.t_s, pt.one_way_ms, pt.rtt_ms, pt.handover_step_ms])

    env = os.environ.copy()
    existing_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{SRC_DIR}:{existing_pp}" if existing_pp else SRC_DIR

    h1, h2, h3, h4, h5 = (net.get(n) for n in ("h1", "h2", "h3", "h4", "h5"))
    py = sys.executable or "python3"

    # Start UDP echo server on H5 and iperf3 servers on H4
    echo_proc = h5.popen([py, "-m", "cmp625_leo.telemetry", "echo", "--port", "9999"], env=env)
    srv1_proc = None
    srv2_proc = None
    if spec.traffic is not None:
        srv1_proc = h4.popen(["iperf3", "-s", "-p", "5201", "-1"])
        srv2_proc = h4.popen(["iperf3", "-s", "-p", "5202", "-1"])
    time.sleep(0.4)  # brief settle so listening sockets are ready

    stop_event = threading.Event()
    start_mono = time.monotonic()

    delay_thread: Optional[threading.Thread] = None
    if spec.channel.dynamic_delay:
        delay_thread = threading.Thread(
            target=_delay_scheduler_worker,
            args=(points, spec.channel.loss_pct, start_mono, stop_event),
            daemon=True,
        )
        delay_thread.start()

    sampler_thread = threading.Thread(
        target=_telemetry_sampler_worker,
        args=(
            net,
            spec.traffic is not None,
            start_mono,
            stop_event,
            run_dir / "tcp_info.csv",
            run_dir / "qdisc_stats.csv",
            min(TCP_INFO_INTERVAL_S, QDISC_SAMPLE_INTERVAL_S),
        ),
        daemon=True,
    )
    sampler_thread.start()

    probe_csv = run_dir / "probe.csv"
    probe_proc = h3.popen(
        [
            py, "-m", "cmp625_leo.telemetry", "probe",
            "--host", HOST_IPS["h5"], "--port", "9999",
            "--hz", str(spec.probe_hz),
            "--duration", str(spec.duration_s),
            "--out", str(probe_csv),
        ],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    f1_proc = None
    f2_proc = None
    f1_fh = None
    f2_fh = None
    f1_json_path = run_dir / "iperf3_flow1.json"
    f2_json_path = run_dir / "iperf3_flow2.json"

    try:
        if spec.traffic is not None:
            f1_fh = f1_json_path.open("w", encoding="utf-8")
            f1_proc = h1.popen(
                [
                    "iperf3", "-c", HOST_IPS["h4"], "-p", "5201",
                    "-C", spec.traffic.cc_flow1,
                    "-t", str(spec.duration_s), "-i", "0.5", "-J",
                ],
                stdout=f1_fh,
                stderr=subprocess.PIPE,
            )
            if spec.stagger_s > 0:
                time.sleep(spec.stagger_s)
            f2_dur = max(1, int(round(spec.duration_s - spec.stagger_s)))
            f2_fh = f2_json_path.open("w", encoding="utf-8")
            f2_proc = h2.popen(
                [
                    "iperf3", "-c", HOST_IPS["h4"], "-p", "5202",
                    "-C", spec.traffic.cc_flow2,
                    "-t", str(f2_dur), "-i", "0.5", "-J",
                ],
                stdout=f2_fh,
                stderr=subprocess.PIPE,
            )

        # Wait for flows + probe to complete cleanly
        if f1_proc is not None:
            f1_proc.wait()
        if f2_proc is not None:
            f2_proc.wait()
        probe_out, probe_err = probe_proc.communicate(timeout=spec.duration_s + 15)
    finally:
        for fh in (f1_fh, f2_fh):
            if fh is not None:
                fh.close()

    stop_event.set()
    if delay_thread is not None:
        delay_thread.join(timeout=2.0)
    sampler_thread.join(timeout=2.0)

    for proc in (echo_proc, srv1_proc, srv2_proc):
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                proc.kill()

    meta = spec.to_dict()
    meta["completed_utc"] = dt.datetime.now(dt.timezone.utc).isoformat()
    meta["probe_summary"] = probe_out.decode("utf-8", errors="replace").strip() if probe_out else ""
    if probe_err:
        meta["probe_stderr"] = probe_err.decode("utf-8", errors="replace").strip()
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return run_dir


def run_suite_mininet(
    specs: Iterable[ExperimentSpec],
    out_dir: Path,
    resume: bool = True,
) -> None:
    """Create one Mininet topology, execute all specs, and tear down cleanly."""
    specs_list = list(specs)
    out_dir.mkdir(parents=True, exist_ok=True)
    env_manifest = collect_env_manifest(out_dir)
    use_seed = bool(env_manifest.get("netem_seed_support", False))
    has_cake = bool(env_manifest.get("cake_support", False))
    if not use_seed:
        print("[WARN] Kernel/iproute2 does not support `netem seed`; loss draws will use kernel PRNG.")
    if not has_cake and any(s.queue.kind == "cake" for s in specs_list):
        print("[WARN] Kernel does not include `sch_cake` (common on stock WSL2); skipping CAKE configs.")
        specs_list = [s for s in specs_list if s.queue.kind != "cake"]
        if not specs_list:
            print("[INFO] Nothing left to run after skipping unavailable CAKE configs.")
            return

    net = create_dumbbell_network()
    try:
        for spec in specs_list:
            run_single_experiment(net, spec, out_dir=out_dir, use_netem_seed=use_seed, resume=resume)
    finally:
        net.stop()
