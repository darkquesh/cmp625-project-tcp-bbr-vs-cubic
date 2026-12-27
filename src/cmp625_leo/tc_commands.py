"""Pure builders for Linux `tc`, `ethtool`, and `sysctl` commands.

Keeping command generation pure (returning lists of argv lists) makes it easy
to unit-test every exact command on Windows before running on Linux/Mininet.
"""

from __future__ import annotations

from typing import List

from .config import (
    LINK_RATE_MBPS,
    NETEM_LIMIT_PKTS,
    SYSCTL_TCP_ECN,
    QueuePolicy,
)


def disable_offloads_cmd(iface: str) -> List[str]:
    """Turn off TSO/GSO/GRO so netem drops single MSS packets, not 64 KB bursts."""
    return ["ethtool", "-K", iface, "tso", "off", "gso", "off", "gro", "off"]


def sysctl_ecn_cmd(value: int = SYSCTL_TCP_ECN) -> List[str]:
    """Set TCP ECN policy explicitly (Linux default is 2)."""
    return ["sysctl", "-w", f"net.ipv4.tcp_ecn={value}"]


def delete_root_qdisc_cmd(iface: str) -> List[str]:
    return ["tc", "qdisc", "del", "dev", iface, "root"]


def build_bottleneck_cmds(
    iface: str,
    policy: QueuePolicy,
    rate_mbps: float = LINK_RATE_MBPS,
) -> List[List[str]]:
    """Build `tc` commands for the toll booth interface (S1 -> S2 egress).

    - Drop-Tail (bfifo / pfifo) and FQ-CoDel use HTB as the 50 Mbps shaper.
    - CAKE has a built-in deficit-mode shaper (`bandwidth 50mbit`), so no HTB.
    """
    rate_str = f"{rate_mbps:g}mbit"
    if policy.kind == "cake":
        isolation = policy.cake_isolation or "flows"
        rtt_ms = policy.cake_rtt_ms or 100
        return [
            [
                "tc", "qdisc", "add", "dev", iface,
                "root", "handle", "1:",
                "cake", "bandwidth", rate_str, isolation, "rtt", f"{rtt_ms}ms",
            ]
        ]

    # HTB shaper root + single leaf class holding the exact link rate
    cmds: List[List[str]] = [
        ["tc", "qdisc", "add", "dev", iface, "root", "handle", "1:", "htb", "default", "10"],
        [
            "tc", "class", "add", "dev", iface,
            "parent", "1:", "classid", "1:10",
            "htb", "rate", rate_str, "ceil", rate_str,
        ],
    ]

    if policy.kind == "bfifo":
        if policy.limit_bytes is None:
            raise ValueError(f"bfifo policy '{policy.name}' requires limit_bytes")
        cmds.append([
            "tc", "qdisc", "add", "dev", iface,
            "parent", "1:10", "handle", "10:",
            "bfifo", "limit", str(policy.limit_bytes),
        ])
    elif policy.kind == "pfifo":
        if policy.limit_pkts is None:
            raise ValueError(f"pfifo policy '{policy.name}' requires limit_pkts")
        cmds.append([
            "tc", "qdisc", "add", "dev", iface,
            "parent", "1:10", "handle", "10:",
            "pfifo", "limit", str(policy.limit_pkts),
        ])
    elif policy.kind == "fq_codel":
        target = policy.codel_target_ms if policy.codel_target_ms is not None else 5
        interval = policy.codel_interval_ms if policy.codel_interval_ms is not None else 100
        cmds.append([
            "tc", "qdisc", "add", "dev", iface,
            "parent", "1:10", "handle", "10:",
            "fq_codel", "target", f"{target}ms", "interval", f"{interval}ms",
        ])
    else:
        raise ValueError(f"Unsupported queue policy kind: {policy.kind!r}")

    return cmds


def build_netem_cmd(
    iface: str,
    delay_ms: float,
    loss_pct: float = 0.0,
    action: str = "add",
    seed: int | None = None,
    limit_pkts: int = NETEM_LIMIT_PKTS,
) -> List[str]:
    """Build `tc netem` command for propagation delay (+ optional forward loss).

    Important: pass `seed` ONLY on initial `action="add"` (kernels >= 6.6).
    Re-passing `seed` on `action="change"` during dynamic delay ticks would
    reset netem's PRNG repeatedly!
    """
    if action not in ("add", "change", "replace"):
        raise ValueError(f"Invalid tc action: {action!r}")

    cmd = [
        "tc", "qdisc", action, "dev", iface,
        "root", "handle", "1:",
        "netem", "limit", str(limit_pkts),
        "delay", f"{delay_ms:.3f}ms",
    ]
    if loss_pct > 0.0:
        cmd.extend(["loss", "random", f"{loss_pct:g}%"])
    if action == "add" and seed is not None:
        cmd.extend(["seed", str(seed)])
    return cmd


def qdisc_stats_cmd(iface: str) -> List[str]:
    return ["tc", "-s", "-j", "qdisc", "show", "dev", iface]
