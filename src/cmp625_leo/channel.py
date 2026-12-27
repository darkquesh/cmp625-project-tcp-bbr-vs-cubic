"""Deterministic LEO satellite delay schedule and Mathis throughput helper.

Why NOT per-packet i.i.d. Gaussian jitter (35 +/- 15 ms)?
At 50 Mbps with 1500 B packets, consecutive packets leave every 0.24 ms.
Random per-packet shifts of +/-15 ms cause packets to overtake each other in
netem's time-sorted rbtree (heavy reordering) and truncate ~1% below 0 ms.

Instead, we shift the base delay smoothly over time (orbital sine wave) plus
discrete handover step jumps every 15 s (mimicking Starlink's reconfiguration
cadence), keeping one-way delay strictly positive at every point in time.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import List

from .config import (
    DELAY_UPDATE_INTERVAL_S,
    HANDOVER_INTERVAL_S,
    HANDOVER_STEP_ONE_WAY_MS,
    MSS_WITH_TS_BYTES,
    ONE_WAY_BASE_MS,
    ORBIT_DRIFT_AMPLITUDE_MS,
    ORBIT_PERIOD_S,
    ChannelProfile,
)


@dataclass(frozen=True)
class DelayPoint:
    t_s: float
    one_way_ms: float
    rtt_ms: float
    handover_step_ms: float


def handover_offset_one_way_ms(t_s: float) -> float:
    """Alternating discrete handover step every 15 s (one-way ms).

    Pattern over a 60 s run:
      [0, 15):  0.0 ms  -> RTT base = 35 ms
      [15, 30): +7.5 ms -> RTT base = 50 ms  (+15 ms step)
      [30, 45): -7.5 ms -> RTT base = 20 ms  (-30 ms step / -15 ms from base)
      [45, 60): +7.5 ms -> RTT base = 50 ms  (+30 ms step / +15 ms from base)
    Combined with +/-5 ms sine drift, one-way stays in [5.0, 30.0] ms
    (RTT stays in [10.0, 60.0] ms) -- never clipping at 0 ms!
    """
    cycle = int(t_s // HANDOVER_INTERVAL_S) % 4
    pattern = (0.0, HANDOVER_STEP_ONE_WAY_MS, -HANDOVER_STEP_ONE_WAY_MS, HANDOVER_STEP_ONE_WAY_MS)
    return pattern[cycle]


def one_way_delay_ms(t_s: float, dynamic: bool) -> float:
    """Exact one-way delay in ms at time t_s."""
    if not dynamic:
        return ONE_WAY_BASE_MS
    drift = ORBIT_DRIFT_AMPLITUDE_MS * math.sin(2.0 * math.pi * t_s / ORBIT_PERIOD_S)
    step = handover_offset_one_way_ms(t_s)
    return max(0.5, ONE_WAY_BASE_MS + drift + step)


def generate_delay_schedule(
    channel: ChannelProfile,
    duration_s: int,
    update_interval_s: float = DELAY_UPDATE_INTERVAL_S,
) -> List[DelayPoint]:
    """Generate the full deterministic delay schedule for one run."""
    if not channel.dynamic_delay:
        return [
            DelayPoint(
                t_s=0.0,
                one_way_ms=ONE_WAY_BASE_MS,
                rtt_ms=2.0 * ONE_WAY_BASE_MS,
                handover_step_ms=0.0,
            )
        ]

    points: List[DelayPoint] = []
    num_steps = int(round(duration_s / update_interval_s))
    for i in range(num_steps):
        t = round(i * update_interval_s, 3)
        owd = round(one_way_delay_ms(t, dynamic=True), 3)
        points.append(
            DelayPoint(
                t_s=t,
                one_way_ms=owd,
                rtt_ms=round(2.0 * owd, 3),
                handover_step_ms=handover_offset_one_way_ms(t),
            )
        )
    return points


def mathis_throughput_mbps(
    rtt_ms: float,
    loss_pct: float,
    mss_bytes: int = MSS_WITH_TS_BYTES,
) -> float:
    """Classic Reno/Mathis steady-state throughput ceiling (Mbps).

    CUBIC falls into this Reno-friendly region at moderate RTT + random loss.
    """
    if loss_pct <= 0.0:
        return float("inf")
    p = loss_pct / 100.0
    rtt_s = rtt_ms / 1000.0
    bps = (1.22 * mss_bytes * 8.0) / (rtt_s * math.sqrt(p))
    return bps / 1e6


def max_loss_pct_for_target_mbps(
    target_mbps: float,
    rtt_ms: float,
    mss_bytes: int = MSS_WITH_TS_BYTES,
) -> float:
    """Maximum random loss (%) before Mathis caps a single flow below target_mbps."""
    rtt_s = rtt_ms / 1000.0
    ratio = (1.22 * mss_bytes * 8.0) / (target_mbps * 1e6 * rtt_s)
    return (ratio ** 2) * 100.0
