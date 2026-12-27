r"""Mininet dumbbell topology with decoupled shaping/AQM and netem delay/loss.

Topology (explicit interface names so port mapping never drifts):

    [H1: CUBIC 10.0.0.1] -- (s1-eth2) \
    [H2: BBRv1 10.0.0.2] -- (s1-eth3) -- [S1] (s1-eth1) === (s2-eth1) [S2] -- (s2-eth2) -- [H4: iperf3 Sink 10.0.0.4]
    [H3: Probe 10.0.0.3] -- (s1-eth4) /        ^                ^          \ (s2-eth3) -- [H5: UDP Echo   10.0.0.5]
                                         Toll booth:      Reverse delay:      Forward delay+loss:
                                         50 Mbps + queue  17.5 ms (0% loss)   17.5 ms + 0.02/0.5%

Using plain `Link` (NOT `TCLink`) ensures Mininet never attaches hidden
htb/netem qdiscs behind our backs. Mininet is imported lazily so this module
can still be imported on Windows for testing and dry runs.
"""

from __future__ import annotations

import subprocess
from dataclasses import dataclass
from typing import Dict, List

from .config import LINK_RATE_MBPS, SYSCTL_TCP_ECN, ChannelProfile, QueuePolicy
from .tc_commands import (
    build_bottleneck_cmds,
    build_netem_cmd,
    delete_root_qdisc_cmd,
    disable_offloads_cmd,
    sysctl_ecn_cmd,
)

# Host IPs
HOST_IPS: Dict[str, str] = {
    "h1": "10.0.0.1",
    "h2": "10.0.0.2",
    "h3": "10.0.0.3",
    "h4": "10.0.0.4",
    "h5": "10.0.0.5",
}

# Fixed interface names on the two switches
IF_BOTTLENECK_EGRESS = "s1-eth1"    # S1 -> S2: shaping + FIFO/FQ-CoDel/CAKE
IF_REVERSE_NETEM = "s2-eth1"        # S2 -> S1: symmetric delay only (0% loss)
IF_FORWARD_H4_NETEM = "s2-eth2"     # S2 -> H4: forward delay + loss (bulk data)
IF_FORWARD_H5_NETEM = "s2-eth3"     # S2 -> H5: forward delay + loss (probe)

ALL_VETH_INTERFACES: List[str] = [
    "h1-eth0", "h2-eth0", "h3-eth0", "h4-eth0", "h5-eth0",
    "s1-eth1", "s1-eth2", "s1-eth3", "s1-eth4",
    "s2-eth1", "s2-eth2", "s2-eth3",
]


@dataclass(frozen=True)
class TopologySpec:
    bottleneck_iface: str = IF_BOTTLENECK_EGRESS
    reverse_netem_iface: str = IF_REVERSE_NETEM
    forward_netem_ifaces: tuple[str, ...] = (IF_FORWARD_H4_NETEM, IF_FORWARD_H5_NETEM)


def _run_cmd(cmd: List[str], check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, check=check)


def detect_netem_seed_support() -> bool:
    """Return True if local `tc netem` supports deterministic `seed` (kernel >= 6.6)."""
    try:
        res = subprocess.run(
            ["tc", "qdisc", "add", "netem", "help"],
            capture_output=True,
            text=True,
            check=False,
        )
        text = (res.stdout or "") + (res.stderr or "")
        return "seed" in text.lower()
    except OSError:
        return False


def detect_cake_support() -> bool:
    """Return True if the running Linux kernel exposes the `sch_cake` qdisc."""
    try:
        res = subprocess.run(
            ["modprobe", "-q", "sch_cake"],
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode == 0:
            return True
    except OSError:
        pass
    # Fallback check in /proc/config.gz (covers built-in =y kernels without module files)
    try:
        res = subprocess.run(
            ["zgrep", "-q", "CONFIG_NET_SCH_CAKE=y", "/proc/config.gz"],
            capture_output=True,
            text=True,
            check=False,
        )
        return res.returncode == 0
    except OSError:
        return False


def create_dumbbell_network():
    """Create and start the Mininet dumbbell topology (Linux + root required)."""
    try:
        from mininet.link import Link
        from mininet.net import Mininet
        from mininet.node import OVSBridge
    except ImportError as exc:
        raise RuntimeError(
            "Mininet is not installed. Run real experiments inside the Linux "
            "container/VM/WSL2 environment described in README.md."
        ) from exc

    net = Mininet(controller=None, switch=OVSBridge, link=Link, autoSetMacs=True)

    s1 = net.addSwitch("s1")
    s2 = net.addSwitch("s2")

    h1 = net.addHost("h1", ip=f"{HOST_IPS['h1']}/24")
    h2 = net.addHost("h2", ip=f"{HOST_IPS['h2']}/24")
    h3 = net.addHost("h3", ip=f"{HOST_IPS['h3']}/24")
    h4 = net.addHost("h4", ip=f"{HOST_IPS['h4']}/24")
    h5 = net.addHost("h5", ip=f"{HOST_IPS['h5']}/24")

    # Bottleneck link first -> s1-eth1 <-> s2-eth1
    net.addLink(s1, s2, intfName1="s1-eth1", intfName2="s2-eth1")

    # Sender-side access links -> s1-eth2..4
    net.addLink(h1, s1, intfName1="h1-eth0", intfName2="s1-eth2")
    net.addLink(h2, s1, intfName1="h2-eth0", intfName2="s1-eth3")
    net.addLink(h3, s1, intfName1="h3-eth0", intfName2="s1-eth4")

    # Receiver-side links -> s2-eth2..3
    net.addLink(s2, h4, intfName1="s2-eth2", intfName2="h4-eth0")
    net.addLink(s2, h5, intfName1="s2-eth3", intfName2="h5-eth0")

    net.start()

    # Disable TSO/GSO/GRO on every host & switch veth interface
    for host_name in ("h1", "h2", "h3", "h4", "h5"):
        host = net.get(host_name)
        host.cmd(" ".join(disable_offloads_cmd(f"{host_name}-eth0")))
        host.cmd(" ".join(sysctl_ecn_cmd(SYSCTL_TCP_ECN)))

    for iface in ("s1-eth1", "s1-eth2", "s1-eth3", "s1-eth4", "s2-eth1", "s2-eth2", "s2-eth3"):
        _run_cmd(disable_offloads_cmd(iface), check=False)

    return net


def apply_queue_and_channel(
    queue: QueuePolicy,
    channel: ChannelProfile,
    initial_one_way_ms: float,
    seed: int | None,
    use_netem_seed: bool,
    rate_mbps: float = LINK_RATE_MBPS,
    topo: TopologySpec = TopologySpec(),
) -> None:
    """Install clean qdiscs on S1 (queue policy) and S2 (netem delay/loss)."""
    all_ifaces = [topo.bottleneck_iface, topo.reverse_netem_iface, *topo.forward_netem_ifaces]
    for iface in all_ifaces:
        _run_cmd(delete_root_qdisc_cmd(iface), check=False)

    # 1. Toll booth: S1 -> S2 shaping + queue discipline
    for cmd in build_bottleneck_cmds(topo.bottleneck_iface, queue, rate_mbps=rate_mbps):
        _run_cmd(cmd, check=True)

    # 2. Reverse highway: S2 -> S1 symmetric delay, 0% loss (preserve ACK spacing)
    rev_seed = (seed + 1) if (use_netem_seed and seed is not None) else None
    _run_cmd(
        build_netem_cmd(
            topo.reverse_netem_iface,
            delay_ms=initial_one_way_ms,
            loss_pct=0.0,
            action="add",
            seed=rev_seed,
        ),
        check=True,
    )

    # 3. Forward highway: S2 -> {H4, H5} delay + forward packet loss
    for idx, iface in enumerate(topo.forward_netem_ifaces):
        fwd_seed = (seed + 10 + idx) if (use_netem_seed and seed is not None) else None
        _run_cmd(
            build_netem_cmd(
                iface,
                delay_ms=initial_one_way_ms,
                loss_pct=channel.loss_pct,
                action="add",
                seed=fwd_seed,
            ),
            check=True,
        )


def update_netem_delay(
    one_way_ms: float,
    loss_pct: float,
    topo: TopologySpec = TopologySpec(),
) -> None:
    """Smoothly update propagation delay without resetting netem's PRNG/queue."""
    _run_cmd(
        build_netem_cmd(
            topo.reverse_netem_iface,
            delay_ms=one_way_ms,
            loss_pct=0.0,
            action="change",
        ),
        check=False,
    )
    for iface in topo.forward_netem_ifaces:
        _run_cmd(
            build_netem_cmd(
                iface,
                delay_ms=one_way_ms,
                loss_pct=loss_pct,
                action="change",
            ),
            check=False,
        )
