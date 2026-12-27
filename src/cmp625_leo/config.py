"""Shared experiment constants, profiles, and matrix builders.

Everything in this file matches docs/CMP625_Project_Proposal_Report.tex so the
parameters stay in one single source of truth.
"""

from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import Dict, List, Tuple

# ---------------------------------------------------------------------------
# Core link geometry (50 Mbps, 35 ms baseline RTT -> BDP ~= 219 KB ~= 146 pkts)
# ---------------------------------------------------------------------------
LINK_RATE_MBPS: float = 50.0
BASELINE_RTT_MS: float = 35.0
ONE_WAY_BASE_MS: float = BASELINE_RTT_MS / 2.0  # 17.5 ms symmetric
MTU_BYTES: int = 1500
MSS_WITH_TS_BYTES: int = 1448  # IPv4 (20) + TCP (20) + Timestamps (12) = 52 B

# Exact Bandwidth-Delay Product in bytes: (50e6 bits/s * 0.035 s) / 8 = 218,750 B
BDP_BYTES: int = int(round((LINK_RATE_MBPS * 1e6 * (BASELINE_RTT_MS / 1000.0)) / 8.0))
HALF_BDP_BYTES: int = BDP_BYTES // 2  # 109,375 B (~73 full packets)
OVERSIZED_PKTS: int = 1000  # ~1.5 MB -> 240 ms drain at 50 Mbps (~6.9x BDP)

# Dynamic LEO delay schedule parameters (replaces i.i.d. Gaussian jitter)
ORBIT_DRIFT_AMPLITUDE_MS: float = 5.0   # one-way +/- 5 ms (+/- 10 ms RTT)
ORBIT_PERIOD_S: float = 60.0            # one full sine cycle per 60 s run
HANDOVER_STEP_ONE_WAY_MS: float = 7.5   # one-way +/- 7.5 ms (+/- 15 ms RTT)
HANDOVER_INTERVAL_S: float = 15.0       # Starlink-like 15 s reconfiguration
DELAY_UPDATE_INTERVAL_S: float = 0.5    # smooth tc qdisc change cadence

# Loss rates (applied on forward data path S2 -> {H4, H5} only)
LOSS_CLEAN_PCT: float = 0.0
LOSS_LOW_PCT: float = 0.02     # below CUBIC's ~0.026% Mathis limit for 25 Mbps
LOSS_HIGH_PCT: float = 0.5     # harsh-weather stress case (~5.7 Mbps CUBIC cap)

# Run defaults
DEFAULT_DURATION_S: int = 60
DEFAULT_SEEDS: Tuple[int, ...] = (101, 202, 303)
STAGGER_JOIN_S: float = 20.0
PROBE_HZ: float = 20.0         # 50 ms interval -> 1200 samples per 60 s run
PROBE_PAYLOAD_BYTES: int = 64  # small interactive-style UDP packet
TCP_INFO_INTERVAL_S: float = 0.5
QDISC_SAMPLE_INTERVAL_S: float = 0.5

# Safety margin for netem's delay-wheel buffer so it never silently tail-drops
NETEM_LIMIT_PKTS: int = 5000

# Default Linux ECN setting (accept ECN if requested, do not request outbound)
SYSCTL_TCP_ECN: int = 2

# Theoretical goodput ceiling (1448 B payload / 1514 B Ethernet frame ~= 95.6%)
THEORETICAL_GOODPUT_RATIO: float = MSS_WITH_TS_BYTES / (MTU_BYTES + 14)


# ---------------------------------------------------------------------------
# Dataclasses describing each experimental factor
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class ChannelProfile:
    name: str
    dynamic_delay: bool
    loss_pct: float
    description: str


@dataclass(frozen=True)
class QueuePolicy:
    name: str
    kind: str  # "bfifo" | "pfifo" | "fq_codel" | "cake"
    limit_bytes: int | None = None
    limit_pkts: int | None = None
    codel_target_ms: int | None = None
    codel_interval_ms: int | None = None
    cake_rtt_ms: int | None = None
    cake_isolation: str | None = None  # "flows" | "triple-isolate"
    description: str = ""


@dataclass(frozen=True)
class TrafficProfile:
    name: str
    cc_flow1: str  # "cubic" | "bbr"
    cc_flow2: str  # "cubic" | "bbr"
    description: str


@dataclass(frozen=True)
class ExperimentSpec:
    exp_id: str
    suite: str  # "primary" | "baseline" | "staggered" | "cake_tuning"
    channel: ChannelProfile
    queue: QueuePolicy
    traffic: TrafficProfile | None  # None = unloaded baseline (probe only)
    seed: int
    duration_s: int = DEFAULT_DURATION_S
    stagger_s: float = 0.0
    probe_hz: float = PROBE_HZ
    rate_mbps: float = LINK_RATE_MBPS

    def to_dict(self) -> Dict:
        return asdict(self)


# ---------------------------------------------------------------------------
# Canonical proposal profiles (5 channels x 5 queues x 3 traffic = 75)
# ---------------------------------------------------------------------------
CHANNEL_PROFILES: Dict[str, ChannelProfile] = {
    "static_clean": ChannelProfile(
        name="static_clean",
        dynamic_delay=False,
        loss_pct=LOSS_CLEAN_PCT,
        description="Static 35 ms RTT, 0% loss",
    ),
    "delay_only": ChannelProfile(
        name="delay_only",
        dynamic_delay=True,
        loss_pct=LOSS_CLEAN_PCT,
        description="Orbital drift + 15 s handover steps, 0% loss",
    ),
    "loss_002": ChannelProfile(
        name="loss_002",
        dynamic_delay=False,
        loss_pct=LOSS_LOW_PCT,
        description="Static 35 ms RTT, 0.02% forward loss",
    ),
    "delay_loss_002": ChannelProfile(
        name="delay_loss_002",
        dynamic_delay=True,
        loss_pct=LOSS_LOW_PCT,
        description="Orbital drift + 15 s steps, 0.02% forward loss",
    ),
    "delay_loss_050": ChannelProfile(
        name="delay_loss_050",
        dynamic_delay=True,
        loss_pct=LOSS_HIGH_PCT,
        description="Orbital drift + 15 s steps, 0.5% harsh-weather loss",
    ),
}

QUEUE_POLICIES: Dict[str, QueuePolicy] = {
    "bfifo_half_bdp": QueuePolicy(
        name="bfifo_half_bdp",
        kind="bfifo",
        limit_bytes=HALF_BDP_BYTES,
        description="Drop-Tail bfifo 0.5x BDP (109 KB)",
    ),
    "bfifo_1bdp": QueuePolicy(
        name="bfifo_1bdp",
        kind="bfifo",
        limit_bytes=BDP_BYTES,
        description="Drop-Tail bfifo 1x BDP (219 KB)",
    ),
    "pfifo_1000": QueuePolicy(
        name="pfifo_1000",
        kind="pfifo",
        limit_pkts=OVERSIZED_PKTS,
        description="Oversized Drop-Tail pfifo 1000 pkts (~1.5 MB / 240 ms)",
    ),
    "fq_codel": QueuePolicy(
        name="fq_codel",
        kind="fq_codel",
        codel_target_ms=5,
        codel_interval_ms=100,
        description="HTB + FQ-CoDel (default target=5ms, interval=100ms)",
    ),
    "cake_flows_100ms": QueuePolicy(
        name="cake_flows_100ms",
        kind="cake",
        cake_rtt_ms=100,
        cake_isolation="flows",
        description="CAKE 50mbit flows rtt=100ms (default)",
    ),
}

# Targeted CAKE tuning subset variants (Section 3 Run Protocol)
CAKE_TUNING_POLICIES: Dict[str, QueuePolicy] = {
    "cake_flows_100ms": QUEUE_POLICIES["cake_flows_100ms"],
    "cake_flows_35ms": QueuePolicy(
        name="cake_flows_35ms",
        kind="cake",
        cake_rtt_ms=35,
        cake_isolation="flows",
        description="CAKE 50mbit flows rtt=35ms (matched to baseline RTT)",
    ),
    "cake_triple_100ms": QueuePolicy(
        name="cake_triple_100ms",
        kind="cake",
        cake_rtt_ms=100,
        cake_isolation="triple-isolate",
        description="CAKE 50mbit triple-isolate rtt=100ms",
    ),
    "cake_triple_35ms": QueuePolicy(
        name="cake_triple_35ms",
        kind="cake",
        cake_rtt_ms=35,
        cake_isolation="triple-isolate",
        description="CAKE 50mbit triple-isolate rtt=35ms",
    ),
}

ALL_QUEUES: Dict[str, QueuePolicy] = {**QUEUE_POLICIES, **CAKE_TUNING_POLICIES}

TRAFFIC_PROFILES: Dict[str, TrafficProfile] = {
    "cubic_cubic": TrafficProfile(
        name="cubic_cubic",
        cc_flow1="cubic",
        cc_flow2="cubic",
        description="Homogeneous CUBIC + CUBIC",
    ),
    "bbr_bbr": TrafficProfile(
        name="bbr_bbr",
        cc_flow1="bbr",
        cc_flow2="bbr",
        description="Homogeneous BBRv1 + BBRv1",
    ),
    "cubic_bbr": TrafficProfile(
        name="cubic_bbr",
        cc_flow1="cubic",
        cc_flow2="bbr",
        description="Heterogeneous CUBIC + BBRv1",
    ),
}


# ---------------------------------------------------------------------------
# Matrix builders
# ---------------------------------------------------------------------------
def build_exp_id(
    suite: str,
    channel_name: str,
    queue_name: str,
    traffic_name: str,
    seed: int,
) -> str:
    return f"{suite}__{channel_name}__{queue_name}__{traffic_name}__s{seed}"


def build_baseline_specs(
    seeds: Tuple[int, ...] = DEFAULT_SEEDS,
    duration_s: int = DEFAULT_DURATION_S,
) -> List[ExperimentSpec]:
    """Unloaded baselines (probe only) for computing pure queuing delay (dRTT)."""
    specs: List[ExperimentSpec] = []
    # Use 1x BDP bfifo (never fills with just a 20 Hz tiny UDP probe)
    q = QUEUE_POLICIES["bfifo_1bdp"]
    for ch in CHANNEL_PROFILES.values():
        for seed in seeds:
            specs.append(
                ExperimentSpec(
                    exp_id=build_exp_id("baseline", ch.name, q.name, "probe_only", seed),
                    suite="baseline",
                    channel=ch,
                    queue=q,
                    traffic=None,
                    seed=seed,
                    duration_s=duration_s,
                )
            )
    return specs


def build_primary_matrix(
    seeds: Tuple[int, ...] = DEFAULT_SEEDS,
    duration_s: int = DEFAULT_DURATION_S,
) -> List[ExperimentSpec]:
    """Full 5 x 5 x 3 = 75 primary configurations across all seeds."""
    specs: List[ExperimentSpec] = []
    for ch in CHANNEL_PROFILES.values():
        for q in QUEUE_POLICIES.values():
            for tr in TRAFFIC_PROFILES.values():
                for seed in seeds:
                    specs.append(
                        ExperimentSpec(
                            exp_id=build_exp_id("primary", ch.name, q.name, tr.name, seed),
                            suite="primary",
                            channel=ch,
                            queue=q,
                            traffic=tr,
                            seed=seed,
                            duration_s=duration_s,
                        )
                    )
    return specs


def build_staggered_subset(
    seeds: Tuple[int, ...] = DEFAULT_SEEDS,
    duration_s: int = DEFAULT_DURATION_S,
    stagger_s: float = STAGGER_JOIN_S,
) -> List[ExperimentSpec]:
    """Targeted CUBIC+BBRv1 staggered-start runs for convergence time."""
    specs: List[ExperimentSpec] = []
    tr = TRAFFIC_PROFILES["cubic_bbr"]
    for ch in CHANNEL_PROFILES.values():
        for q in QUEUE_POLICIES.values():
            for seed in seeds:
                specs.append(
                    ExperimentSpec(
                        exp_id=build_exp_id("staggered", ch.name, q.name, tr.name, seed),
                        suite="staggered",
                        channel=ch,
                        queue=q,
                        traffic=tr,
                        seed=seed,
                        duration_s=duration_s,
                        stagger_s=stagger_s,
                    )
                )
    return specs


def build_cake_tuning_subset(
    seeds: Tuple[int, ...] = DEFAULT_SEEDS,
    duration_s: int = DEFAULT_DURATION_S,
) -> List[ExperimentSpec]:
    """Targeted CAKE RTT (35 vs 100 ms) and isolation (flows vs triple-isolate)."""
    specs: List[ExperimentSpec] = []
    tr = TRAFFIC_PROFILES["cubic_bbr"]
    for ch in CHANNEL_PROFILES.values():
        for q in CAKE_TUNING_POLICIES.values():
            for seed in seeds:
                specs.append(
                    ExperimentSpec(
                        exp_id=build_exp_id("cake_tuning", ch.name, q.name, tr.name, seed),
                        suite="cake_tuning",
                        channel=ch,
                        queue=q,
                        traffic=tr,
                        seed=seed,
                        duration_s=duration_s,
                    )
                )
    return specs
