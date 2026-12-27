"""Publication-ready figures for the CMP625 final report.

Requires matplotlib (listed in requirements.txt). Imported gracefully so the
core Mininet harness and unit tests run with Python's standard library alone.
"""

from __future__ import annotations

import csv
import json
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Tuple

from .config import CHANNEL_PROFILES, QUEUE_POLICIES
from .metrics import compute_delta_rtts, load_delay_schedule_csv, load_probe_csv
from .telemetry import parse_iperf3_json


def _require_matplotlib():
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError as exc:
        raise RuntimeError(
            "matplotlib is required for plotting. Install via: pip install -r requirements.txt"
        ) from exc
    return plt


def plot_delay_schedules(schedules_dir: Path, out_path: Path) -> Path:
    """Plot deterministic LEO delay schedule (sine drift + 15 s handover steps)."""
    plt = _require_matplotlib()
    fig, ax = plt.subplots(figsize=(7.5, 3.6))

    for name in ("static_clean", "delay_only"):
        path = schedules_dir / f"{name}.csv"
        if not path.exists():
            continue
        rows = load_delay_schedule_csv(path)
        if name == "static_clean" and len(rows) == 1:
            ax.plot([0, 60], [rows[0][1], rows[0][1]], "--", label="Static 35 ms baseline", linewidth=1.6)
        else:
            ts = [r[0] for r in rows]
            rtts = [r[1] for r in rows]
            ax.step(ts, rtts, where="post", label="Dynamic LEO (drift + 15 s steps)", linewidth=1.8)

    ax.set_xlabel("Time (s)")
    ax.set_ylabel("Scheduled RTT (ms)")
    ax.set_title("Deterministic LEO Propagation Delay Schedule (Zero Per-Packet Reordering)")
    ax.grid(True, alpha=0.3)
    ax.legend()
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=200)
    plt.close(fig)
    return out_path


def plot_fairness_heatmap(summary_csv: Path, out_path: Path) -> Path:
    """Heatmap of mean Jain's Fairness Index (J) for heterogeneous CUBIC+BBRv1 runs."""
    plt = _require_matplotlib()
    buckets: Dict[Tuple[str, str], List[float]] = defaultdict(list)
    with summary_csv.open("r", encoding="utf-8") as fh:
        for rec in csv.DictReader(fh):
            if rec.get("suite") != "primary" or rec.get("traffic") != "cubic_bbr":
                continue
            val = rec.get("jains_j", "")
            if val and val.lower() != "nan":
                buckets[(rec["channel"], rec["queue"])].append(float(val))

    channels = list(CHANNEL_PROFILES.keys())
    queues = list(QUEUE_POLICIES.keys())
    grid = []
    for ch in channels:
        row = []
        for q in queues:
            vals = buckets.get((ch, q), [])
            row.append(sum(vals) / len(vals) if vals else float("nan"))
        grid.append(row)

    fig, ax = plt.subplots(figsize=(8.0, 4.4))
    im = ax.imshow(grid, vmin=0.5, vmax=1.0, cmap="RdYlGn", aspect="auto")
    ax.set_xticks(range(len(queues)))
    ax.set_xticklabels(queues, rotation=20, ha="right")
    ax.set_yticks(range(len(channels)))
    ax.set_yticklabels(channels)
    for i, ch in enumerate(channels):
        for j, q in enumerate(queues):
            val = grid[i][j]
            label = f"{val:.2f}" if val == val else "n/a"
            ax.text(j, i, label, ha="center", va="center", color="black", fontsize=9, fontweight="bold")
    cbar = fig.colorbar(im, ax=ax)
    cbar.set_label("Mean Jain's Fairness Index (J)")
    ax.set_title("CUBIC + BBRv1 Fairness Across Channel Profiles and Queue Policies")
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=200)
    plt.close(fig)
    return out_path


def plot_drtt_cdfs(results_dir: Path, channel_name: str, out_path: Path) -> Path:
    """Plot CDFs of excess queuing delay (dRTT) across queue policies for one channel."""
    plt = _require_matplotlib()
    run_dirs = sorted(p.parent for p in results_dir.rglob("meta.json"))
    baselines: Dict[int, List[Tuple[float, float | None]]] = {}
    samples: Dict[str, List[float]] = defaultdict(list)

    for rd in run_dirs:
        meta = json.loads((rd / "meta.json").read_text(encoding="utf-8"))
        if meta["channel"]["name"] != channel_name:
            continue
        if meta["suite"] == "baseline":
            baselines[int(meta["seed"])] = load_probe_csv(rd / "probe.csv")

    for rd in run_dirs:
        meta = json.loads((rd / "meta.json").read_text(encoding="utf-8"))
        if meta["suite"] != "primary" or meta["channel"]["name"] != channel_name:
            continue
        if meta["traffic"] and meta["traffic"]["name"] == "cubic_bbr":
            probe_rows = load_probe_csv(rd / "probe.csv")
            sched_rows = load_delay_schedule_csv(rd / "delay_schedule.csv")
            drtts = compute_delta_rtts(
                probe_rows,
                baseline_probe_rows=baselines.get(int(meta["seed"])),
                schedule_rows=sched_rows,
            )
            samples[meta["queue"]["name"]].extend(drtts)

    fig, ax = plt.subplots(figsize=(7.5, 4.2))
    plotted = False
    for q_name in QUEUE_POLICIES.keys():
        vals = sorted(samples.get(q_name, []))
        if not vals:
            continue
        plotted = True
        n = len(vals)
        ys = [(i + 1) / n for i in range(n)]
        ax.plot(vals, ys, label=q_name, linewidth=1.8)

    ax.set_xlabel("Excess Queuing Delay ΔRTT (ms)")
    ax.set_ylabel("CDF")
    ax.set_title(f"Interactive Probe ΔRTT CDF — CUBIC+BBRv1 ({channel_name})")
    ax.grid(True, alpha=0.3)
    if plotted:
        ax.legend()
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=200)
    plt.close(fig)
    return out_path


def plot_throughput_timeseries(run_dir: Path, out_path: Path) -> Path:
    """Plot goodput over time for Flow 1 and Flow 2 in a single run directory."""
    plt = _require_matplotlib()
    meta = json.loads((run_dir / "meta.json").read_text(encoding="utf-8"))
    traffic = meta["traffic"]
    stagger_s = float(meta.get("stagger_s", 0.0))

    f1 = parse_iperf3_json(json.loads((run_dir / "iperf3_flow1.json").read_text(encoding="utf-8")), "Flow 1", traffic["cc_flow1"], 0.0)
    f2 = parse_iperf3_json(json.loads((run_dir / "iperf3_flow2.json").read_text(encoding="utf-8")), "Flow 2", traffic["cc_flow2"], stagger_s)

    fig, ax = plt.subplots(figsize=(8.0, 3.8))
    ax.plot([x["t_s"] for x in f1["intervals"]], [x["goodput_mbps"] for x in f1["intervals"]], label=f"Flow 1 ({traffic['cc_flow1']})", linewidth=1.6)
    ax.plot([x["t_s"] for x in f2["intervals"]], [x["goodput_mbps"] for x in f2["intervals"]], label=f"Flow 2 ({traffic['cc_flow2']})", linewidth=1.6)
    ax.axhline(25.0, color="gray", linestyle="--", linewidth=1.0, label="25 Mbps fair share")
    ax.set_xlabel("Time (s)")
    ax.set_ylabel("Goodput (Mbps)")
    ax.set_title(f"{meta['channel']['name']} | {meta['queue']['name']} | {traffic['name']}")
    ax.grid(True, alpha=0.3)
    ax.legend()
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=200)
    plt.close(fig)
    return out_path


def generate_all_plots(results_dir: Path, out_dir: Path) -> List[Path]:
    """Generate all available report figures from `results_dir`."""
    outputs: List[Path] = []
    sched_dir = results_dir / "dry_run" / "delay_schedules"
    if sched_dir.exists():
        outputs.append(plot_delay_schedules(sched_dir, out_dir / "delay_schedule.png"))

    summary_csv = results_dir / "summary" / "summary_metrics.csv"
    if summary_csv.exists():
        outputs.append(plot_fairness_heatmap(summary_csv, out_dir / "fairness_heatmap.png"))

    if any(results_dir.rglob("meta.json")):
        for ch in CHANNEL_PROFILES.keys():
            outputs.append(plot_drtt_cdfs(results_dir, ch, out_dir / f"drtt_cdf_{ch}.png"))
    return outputs
