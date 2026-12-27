"""Pure-Python evaluation metrics matching Section 4 of the proposal.

Metrics implemented:
  1. Jain's Fairness Index (J) + per-flow throughput share (%)
  2. Convergence time (staggered-start runs: rolling 2 s J within 0.05 of steady state)
  3. Excess queuing delay (dRTT: mean, p95, p99 relative to unloaded baseline)
  4. Bulk-flow RTT (TCP_INFO) & router backlog (tc -s qdisc)
  5. Link utilization (vs 50 Mbps, noting ~95.6% header ceiling) & retransmission/DSACK rates
"""

from __future__ import annotations

import bisect
import csv
import json
import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .config import LINK_RATE_MBPS, MSS_WITH_TS_BYTES, THEORETICAL_GOODPUT_RATIO
from .telemetry import parse_iperf3_json


def jains_fairness_index(throughputs: Sequence[float]) -> float:
    """Compute Jain's Fairness Index J in [1/n, 1.0]."""
    vals = [max(0.0, float(x)) for x in throughputs]
    n = len(vals)
    if n == 0:
        return 0.0
    total = sum(vals)
    sq_sum = sum(x * x for x in vals)
    if sq_sum == 0.0:
        return 0.0
    return (total * total) / (n * sq_sum)


def flow_shares_pct(throughputs: Sequence[float]) -> List[float]:
    """Return each flow's percentage share of aggregate throughput."""
    total = sum(max(0.0, float(x)) for x in throughputs)
    if total <= 0.0:
        return [0.0 for _ in throughputs]
    return [round((max(0.0, float(x)) / total) * 100.0, 2) for x in throughputs]


def percentile(values: Sequence[float], p: float) -> float:
    """Linear-interpolated percentile (p in [0, 100])."""
    if not values:
        return float("nan")
    s = sorted(values)
    if len(s) == 1:
        return float(s[0])
    k = (p / 100.0) * (len(s) - 1)
    lo = int(math.floor(k))
    hi = int(math.ceil(k))
    if lo == hi:
        return float(s[lo])
    return float(s[lo] + (s[hi] - s[lo]) * (k - lo))


def compute_convergence_time_s(
    f1_intervals: List[Dict[str, Any]],
    f2_intervals: List[Dict[str, Any]],
    join_s: float,
    window_s: float = 2.0,
    tolerance: float = 0.05,
    steady_tail_s: float = 15.0,
) -> Optional[float]:
    """Elapsed time after `join_s` until rolling `window_s` J stays within `tolerance`."""
    if not f1_intervals or not f2_intervals:
        return None

    t_end = min(f1_intervals[-1]["t_s"], f2_intervals[-1]["t_s"])
    if t_end <= join_s + window_s:
        return None

    # Steady-state target J over the final `steady_tail_s` seconds
    steady_start = max(join_s, t_end - steady_tail_s)
    s1 = [x["goodput_mbps"] for x in f1_intervals if x["t_s"] >= steady_start]
    s2 = [x["goodput_mbps"] for x in f2_intervals if x["t_s"] >= steady_start]
    if not s1 or not s2:
        return None
    j_steady = jains_fairness_index([sum(s1) / len(s1), sum(s2) / len(s2)])

    # Evaluate rolling window anchored on Flow 2 timestamps after join_s
    eval_times = [x["t_s"] for x in f2_intervals if x["t_s"] >= join_s + window_s]
    if not eval_times:
        return None

    j_series: List[Tuple[float, float]] = []
    for t in eval_times:
        lo = t - window_s
        w1 = [x["goodput_mbps"] for x in f1_intervals if lo < x["t_s"] <= t]
        w2 = [x["goodput_mbps"] for x in f2_intervals if lo < x["t_s"] <= t]
        if w1 and w2:
            j_val = jains_fairness_index([sum(w1) / len(w1), sum(w2) / len(w2)])
            j_series.append((t, j_val))

    if not j_series:
        return None

    # Walk backwards to find the earliest time from which J stays within tolerance
    converged_t: Optional[float] = None
    for t, j_val in reversed(j_series):
        if abs(j_val - j_steady) <= tolerance:
            converged_t = t
        else:
            break

    if converged_t is None:
        return None
    return round(max(0.0, converged_t - join_s), 3)


def load_probe_csv(probe_csv: Path) -> List[Tuple[float, Optional[float]]]:
    """Return list of (t_s, rtt_ms_or_None) from probe.csv."""
    rows: List[Tuple[float, Optional[float]]] = []
    if not probe_csv.exists():
        return rows
    with probe_csv.open("r", encoding="utf-8") as fh:
        for rec in csv.DictReader(fh):
            t_s = float(rec["t_s"])
            lost = int(rec.get("lost", 0))
            rtt_str = (rec.get("rtt_ms") or "").strip()
            rtt = None if (lost or not rtt_str) else float(rtt_str)
            rows.append((t_s, rtt))
    return rows


def load_delay_schedule_csv(sched_csv: Path) -> List[Tuple[float, float]]:
    """Return sorted (t_s, expected_rtt_ms) pairs from delay_schedule.csv."""
    rows: List[Tuple[float, float]] = []
    if not sched_csv.exists():
        return rows
    with sched_csv.open("r", encoding="utf-8") as fh:
        for rec in csv.DictReader(fh):
            rows.append((float(rec["t_s"]), float(rec["rtt_ms"])))
    rows.sort(key=lambda pair: pair[0])
    return rows


def _step_lookup(sorted_points: List[Tuple[float, float]], t_s: float) -> float:
    """Right-continuous step lookup for the scheduled RTT at time t_s."""
    times = [p[0] for p in sorted_points]
    idx = bisect.bisect_right(times, t_s) - 1
    idx = max(0, min(idx, len(sorted_points) - 1))
    return sorted_points[idx][1]


def compute_delta_rtts(
    probe_rows: List[Tuple[float, Optional[float]]],
    baseline_probe_rows: Optional[List[Tuple[float, Optional[float]]]] = None,
    schedule_rows: Optional[List[Tuple[float, float]]] = None,
) -> List[float]:
    """Compute excess queuing delay dRTT (ms) for each received probe packet.

    Prefers matching against the measured unloaded baseline probe trace at the
    nearest timestamp; falls back to the deterministic delay schedule if no
    baseline run is present yet.
    """
    valid_baseline: List[Tuple[float, float]] = []
    if baseline_probe_rows:
        valid_baseline = sorted((t, r) for t, r in baseline_probe_rows if r is not None)

    drtts: List[float] = []
    base_times = [p[0] for p in valid_baseline]

    for t_s, rtt_ms in probe_rows:
        if rtt_ms is None:
            continue
        if valid_baseline:
            pos = bisect.bisect_left(base_times, t_s)
            if pos == 0:
                ref_rtt = valid_baseline[0][1]
            elif pos >= len(valid_baseline):
                ref_rtt = valid_baseline[-1][1]
            else:
                before = valid_baseline[pos - 1]
                after = valid_baseline[pos]
                ref_rtt = before[1] if abs(t_s - before[0]) <= abs(after[0] - t_s) else after[1]
        elif schedule_rows:
            ref_rtt = _step_lookup(schedule_rows, t_s)
        else:
            ref_rtt = 0.0
        drtts.append(rtt_ms - ref_rtt)
    return drtts


def _summarize_tcp_info(tcp_csv: Path) -> Dict[str, Any]:
    """Summarize final per-host counters and bulk-flow RTT from tcp_info.csv."""
    result: Dict[str, Any] = {
        "bulk_rtt_mean_ms": float("nan"),
        "bulk_rtt_p95_ms": float("nan"),
        "dsack_dups_total": 0,
        "reord_seen_total": 0,
        "data_segs_out_total": 0,
        "retrans_total_ss": 0,
    }
    if not tcp_csv.exists():
        return result

    rtts: List[float] = []
    # Track max cumulative counter per (host, src, dst) socket
    per_socket: Dict[Tuple[str, str, str], Dict[str, int]] = {}
    with tcp_csv.open("r", encoding="utf-8") as fh:
        for rec in csv.DictReader(fh):
            rtt_str = (rec.get("rtt_ms") or "").strip()
            if rtt_str:
                rtts.append(float(rtt_str))
            key = (rec.get("host", ""), rec.get("src", ""), rec.get("dst", ""))
            st = per_socket.setdefault(
                key,
                {"dsack": 0, "reord": 0, "segs": 0, "retrans": 0},
            )
            st["dsack"] = max(st["dsack"], int(rec.get("dsack_dups") or 0))
            st["reord"] = max(st["reord"], int(rec.get("reord_seen") or 0))
            st["segs"] = max(st["segs"], int(rec.get("data_segs_out") or 0))
            st["retrans"] = max(st["retrans"], int(rec.get("retrans_total") or 0))

    if rtts:
        result["bulk_rtt_mean_ms"] = round(sum(rtts) / len(rtts), 3)
        result["bulk_rtt_p95_ms"] = round(percentile(rtts, 95), 3)
    result["dsack_dups_total"] = sum(v["dsack"] for v in per_socket.values())
    result["reord_seen_total"] = sum(v["reord"] for v in per_socket.values())
    result["data_segs_out_total"] = sum(v["segs"] for v in per_socket.values())
    result["retrans_total_ss"] = sum(v["retrans"] for v in per_socket.values())
    return result


def _summarize_qdisc(qdisc_csv: Path) -> Dict[str, Any]:
    """Summarize router backlog and drops from qdisc_stats.csv."""
    result = {
        "qdisc_backlog_mean_bytes": 0.0,
        "qdisc_backlog_max_bytes": 0,
        "qdisc_drops_total": 0,
    }
    if not qdisc_csv.exists():
        return result

    backlogs: List[int] = []
    max_drops = 0
    with qdisc_csv.open("r", encoding="utf-8") as fh:
        for rec in csv.DictReader(fh):
            backlogs.append(int(rec.get("backlog_bytes") or 0))
            max_drops = max(max_drops, int(rec.get("drops") or 0))
    if backlogs:
        result["qdisc_backlog_mean_bytes"] = round(sum(backlogs) / len(backlogs), 1)
        result["qdisc_backlog_max_bytes"] = max(backlogs)
    result["qdisc_drops_total"] = max_drops
    return result


def summarize_single_run(
    run_dir: Path,
    baseline_probes: Optional[Dict[Tuple[str, int], List[Tuple[float, Optional[float]]]]] = None,
) -> Dict[str, Any]:
    """Compute all summary metrics for one completed experiment directory."""
    meta = json.loads((run_dir / "meta.json").read_text(encoding="utf-8"))
    ch_name = meta["channel"]["name"]
    q_name = meta["queue"]["name"]
    seed = int(meta["seed"])
    duration_s = float(meta["duration_s"])
    stagger_s = float(meta.get("stagger_s", 0.0))
    rate_mbps = float(meta.get("rate_mbps", LINK_RATE_MBPS))
    traffic = meta.get("traffic")
    tr_name = "probe_only" if traffic is None else traffic["name"]

    probe_rows = load_probe_csv(run_dir / "probe.csv")
    sched_rows = load_delay_schedule_csv(run_dir / "delay_schedule.csv")
    base_rows = baseline_probes.get((ch_name, seed)) if baseline_probes else None
    drtts = compute_delta_rtts(probe_rows, baseline_probe_rows=base_rows, schedule_rows=sched_rows)
    probe_lost = sum(1 for _, r in probe_rows if r is None)
    probe_loss_pct = (probe_lost / len(probe_rows) * 100.0) if probe_rows else float("nan")

    row: Dict[str, Any] = {
        "exp_id": meta["exp_id"],
        "suite": meta["suite"],
        "channel": ch_name,
        "queue": q_name,
        "traffic": tr_name,
        "seed": seed,
        "duration_s": duration_s,
        "stagger_s": stagger_s,
        "flow1_cc": traffic["cc_flow1"] if traffic else "",
        "flow2_cc": traffic["cc_flow2"] if traffic else "",
        "flow1_mbps": 0.0,
        "flow2_mbps": 0.0,
        "flow1_share_pct": 0.0,
        "flow2_share_pct": 0.0,
        "jains_j": float("nan"),
        "utilization_pct": 0.0,
        "theoretical_ceiling_pct": round(THEORETICAL_GOODPUT_RATIO * 100.0, 2),
        "convergence_s": "",
        "retrans_total": 0,
        "retrans_rate_pct": 0.0,
        "probe_loss_pct": round(probe_loss_pct, 3) if not math.isnan(probe_loss_pct) else "",
        "drtt_mean_ms": round(sum(drtts) / len(drtts), 3) if drtts else "",
        "drtt_p95_ms": round(percentile(drtts, 95), 3) if drtts else "",
        "drtt_p99_ms": round(percentile(drtts, 99), 3) if drtts else "",
    }

    if traffic is not None:
        f1_path = run_dir / "iperf3_flow1.json"
        f2_path = run_dir / "iperf3_flow2.json"
        if f1_path.exists() and f2_path.exists():
            f1 = parse_iperf3_json(json.loads(f1_path.read_text(encoding="utf-8")), "flow1", traffic["cc_flow1"], offset_s=0.0)
            f2 = parse_iperf3_json(json.loads(f2_path.read_text(encoding="utf-8")), "flow2", traffic["cc_flow2"], offset_s=stagger_s)

            # Use steady-state overlap window (skip initial 10 s warmup for non-staggered runs)
            steady_lo = stagger_s + 5.0 if stagger_s > 0 else min(10.0, duration_s * 0.2)
            s1 = [x["goodput_mbps"] for x in f1["intervals"] if x["t_s"] >= steady_lo]
            s2 = [x["goodput_mbps"] for x in f2["intervals"] if x["t_s"] >= steady_lo]
            g1 = sum(s1) / len(s1) if s1 else f1["mean_goodput_mbps"]
            g2 = sum(s2) / len(s2) if s2 else f2["mean_goodput_mbps"]

            shares = flow_shares_pct([g1, g2])
            row["flow1_mbps"] = round(g1, 3)
            row["flow2_mbps"] = round(g2, 3)
            row["flow1_share_pct"] = shares[0]
            row["flow2_share_pct"] = shares[1]
            row["jains_j"] = round(jains_fairness_index([g1, g2]), 4)
            row["utilization_pct"] = round(((g1 + g2) / rate_mbps) * 100.0, 2)

            total_retrans = f1["total_retransmits"] + f2["total_retransmits"]
            total_sent_bytes = f1["sent_bytes"] + f2["sent_bytes"]
            est_segs = max(1.0, total_sent_bytes / float(MSS_WITH_TS_BYTES))
            row["retrans_total"] = total_retrans
            row["retrans_rate_pct"] = round((total_retrans / est_segs) * 100.0, 4)

            if stagger_s > 0:
                conv = compute_convergence_time_s(f1["intervals"], f2["intervals"], join_s=stagger_s)
                row["convergence_s"] = "" if conv is None else conv

    row.update(_summarize_tcp_info(run_dir / "tcp_info.csv"))
    row.update(_summarize_qdisc(run_dir / "qdisc_stats.csv"))

    # Use exact ss data_segs_out denominator if present (more accurate than bytes/MSS)
    if row["data_segs_out_total"] > 0 and row["retrans_total_ss"] >= 0:
        row["retrans_rate_pct"] = round((row["retrans_total_ss"] / row["data_segs_out_total"]) * 100.0, 4)

    return row


def analyze_results_dir(results_dir: Path, out_dir: Path) -> Path:
    """Scan all completed run folders under `results_dir` and write summary CSV."""
    run_dirs = sorted(p.parent for p in results_dir.rglob("meta.json"))
    if not run_dirs:
        raise FileNotFoundError(f"No completed runs (meta.json) found under {results_dir}")

    # Load unloaded baseline probes first so dRTT aligns per (channel, seed)
    baseline_probes: Dict[Tuple[str, int], List[Tuple[float, Optional[float]]]] = {}
    for rd in run_dirs:
        meta = json.loads((rd / "meta.json").read_text(encoding="utf-8"))
        if meta.get("suite") == "baseline":
            key = (meta["channel"]["name"], int(meta["seed"]))
            baseline_probes[key] = load_probe_csv(rd / "probe.csv")

    rows = [summarize_single_run(rd, baseline_probes=baseline_probes) for rd in run_dirs]
    out_dir.mkdir(parents=True, exist_ok=True)
    summary_csv = out_dir / "summary_metrics.csv"
    fieldnames = list(rows[0].keys())
    with summary_csv.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)
    return summary_csv
