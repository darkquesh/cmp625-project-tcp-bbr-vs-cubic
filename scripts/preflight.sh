#!/usr/bin/env bash
set -euo pipefail

echo "=== CMP625 LEO Testbed Preflight Check ==="
echo "Kernel:       $(uname -r)"
echo "Python:       $(python3 --version)"
echo "tc:           $(tc -V 2>&1 | head -n1)"
echo "iperf3:       $(iperf3 --version 2>&1 | head -n1)"
echo "ethtool:      $(ethtool --version 2>&1 | head -n1)"

echo ""
echo "--- Congestion Control ---"
echo "Available:    $(cat /proc/sys/net/ipv4/tcp_available_congestion_control)"
echo "Allowed:      $(cat /proc/sys/net/ipv4/tcp_allowed_congestion_control)"
echo "tcp_ecn:      $(cat /proc/sys/net/ipv4/tcp_ecn)"

if ! grep -qw bbr /proc/sys/net/ipv4/tcp_available_congestion_control; then
    echo "[WARN] tcp_bbr not loaded. Try: sudo modprobe tcp_bbr"
fi

echo ""
echo "--- Kernel Queue Modules (attempting load if missing) ---"
for mod in sch_htb sch_fq_codel sch_cake sch_netem; do
    if modinfo "$mod" >/dev/null 2>&1; then
        echo "[OK]   $mod available"
    else
        echo "[WARN] $mod not reported by modinfo (may be built-in or absent on this kernel)"
    fi
done

echo ""
echo "--- tc netem seed support ---"
if tc qdisc add netem help 2>&1 | grep -qi "seed"; then
    echo "[OK]   tc netem supports deterministic 'seed' (kernel >= 6.6)"
else
    echo "[INFO] tc netem 'seed' unsupported; runner will use kernel PRNG"
fi

echo ""
echo "--- Open vSwitch ---"
if pgrep -x ovs-vswitchd >/dev/null 2>&1; then
    echo "[OK]   ovs-vswitchd is running"
else
    echo "[WARN] ovs-vswitchd is NOT running. Start with: service openvswitch-switch start"
fi

echo "=== Preflight complete ==="
