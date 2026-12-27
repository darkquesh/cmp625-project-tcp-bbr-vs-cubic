"""Telemetry helpers: 20 Hz UDP probe client/echo, ss -tin, tc -s -j, iperf3 JSON.

Can be executed directly as a module inside Mininet hosts H5 (echo) and H3 (probe):
    python3 -m cmp625_leo.telemetry echo --port 9999
    python3 -m cmp625_leo.telemetry probe --host 10.0.0.5 --port 9999 --hz 20 --duration 60 --out probe.csv
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import socket
import struct
import threading
import time
from typing import Any, Dict, List, Optional

from .config import PROBE_PAYLOAD_BYTES

HEADER_FMT = "!Id"  # uint32 seq, float64 monotonic/wall timestamp
HEADER_SIZE = struct.calcsize(HEADER_FMT)


# ---------------------------------------------------------------------------
# 1. Lightweight 20 Hz UDP echo server & probe client (H5 <-> H3)
# ---------------------------------------------------------------------------
def run_udp_echo_server(bind_host: str = "0.0.0.0", port: int = 9999, stop_event: Optional[threading.Event] = None) -> None:
    """Echo every incoming UDP probe datagram immediately back to its sender."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((bind_host, port))
    sock.settimeout(0.5)
    try:
        while stop_event is None or not stop_event.is_set():
            try:
                data, addr = sock.recvfrom(2048)
            except socket.timeout:
                continue
            except OSError:
                break
            sock.sendto(data, addr)
    finally:
        sock.close()


def run_udp_probe_client(
    target_host: str,
    port: int,
    hz: float,
    duration_s: float,
    out_csv: str,
    payload_bytes: int = PROBE_PAYLOAD_BYTES,
    recv_timeout_s: float = 1.0,
) -> Dict[str, Any]:
    """Send UDP probes at `hz` Hz for `duration_s` seconds and log RTT to CSV.

    Sending and receiving run on separate threads so a single delayed or dropped
    packet never stalls the 20 Hz schedule.
    """
    interval_s = 1.0 / hz
    total_probes = max(1, int(round(duration_s * hz)))
    pad_len = max(0, payload_bytes - HEADER_SIZE)
    padding = b"\x00" * pad_len

    sent_times: Dict[int, float] = {}
    sent_wall: Dict[int, float] = {}
    rtt_results: Dict[int, float] = {}
    lock = threading.Lock()
    done_sending = threading.Event()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(0.2)

    def _receiver() -> None:
        deadline_after_send: Optional[float] = None
        while True:
            if done_sending.is_set():
                if deadline_after_send is None:
                    deadline_after_send = time.monotonic() + recv_timeout_s
                elif time.monotonic() >= deadline_after_send:
                    break
            try:
                data, _ = sock.recvfrom(2048)
            except socket.timeout:
                continue
            except OSError:
                break
            if len(data) < HEADER_SIZE:
                continue
            recv_mono = time.monotonic()
            seq, send_mono = struct.unpack_from(HEADER_FMT, data, 0)
            with lock:
                if seq not in rtt_results:
                    rtt_results[seq] = (recv_mono - send_mono) * 1000.0

    recv_thread = threading.Thread(target=_receiver, daemon=True)
    recv_thread.start()

    start_mono = time.monotonic()
    for seq in range(total_probes):
        target_t = start_mono + seq * interval_s
        sleep_s = target_t - time.monotonic()
        if sleep_s > 0:
            time.sleep(sleep_s)
        send_mono = time.monotonic()
        send_wall = send_mono - start_mono
        packet = struct.pack(HEADER_FMT, seq, send_mono) + padding
        with lock:
            sent_times[seq] = send_mono
            sent_wall[seq] = send_wall
        sock.sendto(packet, (target_host, port))

    done_sending.set()
    recv_thread.join(timeout=recv_timeout_s + 1.0)
    sock.close()

    rows = []
    received = 0
    for seq in range(total_probes):
        t_s = round(sent_wall.get(seq, seq * interval_s), 4)
        if seq in rtt_results:
            received += 1
            rows.append((seq, t_s, round(rtt_results[seq], 4), 0))
        else:
            rows.append((seq, t_s, "", 1))

    with open(out_csv, "w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["seq", "t_s", "rtt_ms", "lost"])
        writer.writerows(rows)

    return {
        "sent": total_probes,
        "received": received,
        "lost": total_probes - received,
        "loss_pct": round(((total_probes - received) / total_probes) * 100.0, 4),
    }


# ---------------------------------------------------------------------------
# 2. Linux `ss -tin` TCP_INFO parser
# ---------------------------------------------------------------------------
_RE_PORT_PAIR = re.compile(r"(\d+\.\d+\.\d+\.\d+:\d+)\s+(\d+\.\d+\.\d+\.\d+:\d+)")
_RE_CWND = re.compile(r"\bcwnd:(\d+)")
_RE_RTT = re.compile(r"\brtt:([0-9.]+)/([0-9.]+)")
_RE_MINRTT = re.compile(r"\bminrtt:([0-9.]+)")
_RE_RETRANS = re.compile(r"\bretrans:(\d+)/(\d+)")
_RE_DATA_SEGS_OUT = re.compile(r"\bdata_segs_out:(\d+)")
_RE_DSACK_DUPS = re.compile(r"\bdsack_dups:(\d+)")
_RE_REORD_SEEN = re.compile(r"\breord_seen:(\d+)")
_RE_PACING = re.compile(r"\bpacing_rate\s+([0-9.]+)([KMG]?bps)")
_RE_DELIVERY = re.compile(r"\bdelivery_rate\s+([0-9.]+)([KMG]?bps)")


def _rate_to_mbps(value_str: str, unit: str) -> float:
    val = float(value_str)
    if unit == "bps":
        return val / 1e6
    if unit == "Kbps":
        return val / 1e3
    if unit == "Mbps":
        return val
    if unit == "Gbps":
        return val * 1e3
    return val


def parse_ss_tin(text: str, t_s: float = 0.0) -> List[Dict[str, Any]]:
    """Parse output of `ss -tin` into one dictionary per ESTAB TCP socket."""
    records: List[Dict[str, Any]] = []
    lines = [ln.rstrip() for ln in text.splitlines() if ln.strip()]
    i = 0
    while i < len(lines):
        header = lines[i]
        # Skip table header line if present
        if header.startswith("State"):
            i += 1
            continue
        detail = lines[i + 1] if (i + 1 < len(lines) and lines[i + 1].startswith((" ", "\t"))) else ""
        if detail:
            i += 2
        else:
            i += 1
            continue

        pair = _RE_PORT_PAIR.search(header)
        src = pair.group(1) if pair else ""
        dst = pair.group(2) if pair else ""

        cwnd_m = _RE_CWND.search(detail)
        rtt_m = _RE_RTT.search(detail)
        minrtt_m = _RE_MINRTT.search(detail)
        retrans_m = _RE_RETRANS.search(detail)
        segs_m = _RE_DATA_SEGS_OUT.search(detail)
        dsack_m = _RE_DSACK_DUPS.search(detail)
        reord_m = _RE_REORD_SEEN.search(detail)
        pacing_m = _RE_PACING.search(detail)
        delivery_m = _RE_DELIVERY.search(detail)

        # Congestion control algorithm token is the first whitespace word (e.g., cubic, bbr)
        tokens = detail.strip().split()
        cc = tokens[0] if tokens and tokens[0] in ("cubic", "bbr", "reno", "bbr2", "bbr3") else ""

        records.append({
            "t_s": round(t_s, 3),
            "src": src,
            "dst": dst,
            "cc": cc,
            "cwnd": int(cwnd_m.group(1)) if cwnd_m else None,
            "rtt_ms": float(rtt_m.group(1)) if rtt_m else None,
            "rttvar_ms": float(rtt_m.group(2)) if rtt_m else None,
            "minrtt_ms": float(minrtt_m.group(1)) if minrtt_m else None,
            "retrans_cur": int(retrans_m.group(1)) if retrans_m else 0,
            "retrans_total": int(retrans_m.group(2)) if retrans_m else 0,
            "data_segs_out": int(segs_m.group(1)) if segs_m else 0,
            "dsack_dups": int(dsack_m.group(1)) if dsack_m else 0,
            "reord_seen": int(reord_m.group(1)) if reord_m else 0,
            "pacing_mbps": _rate_to_mbps(*pacing_m.groups()) if pacing_m else None,
            "delivery_mbps": _rate_to_mbps(*delivery_m.groups()) if delivery_m else None,
        })
    return records


# ---------------------------------------------------------------------------
# 3. Linux `tc -s -j qdisc show dev <iface>` JSON parser
# ---------------------------------------------------------------------------
def parse_tc_qdisc_json(raw_json: str, t_s: float = 0.0) -> Dict[str, Any]:
    """Extract backlog/drop stats from the active leaf queue (or root CAKE)."""
    entries = json.loads(raw_json)
    if not isinstance(entries, list) or not entries:
        return {
            "t_s": round(t_s, 3),
            "kind": "",
            "backlog_bytes": 0,
            "backlog_pkts": 0,
            "drops": 0,
            "overlimits": 0,
            "requeues": 0,
            "qlen": 0,
        }

    # Prefer leaf qdisc under HTB (parent 1:10 / handle 10:), else CAKE/first root
    chosen = entries[0]
    for entry in entries:
        if entry.get("parent") == "1:10" or entry.get("handle") == "10:":
            chosen = entry
            break
        if entry.get("kind") in ("cake", "fq_codel", "bfifo", "pfifo"):
            chosen = entry

    return {
        "t_s": round(t_s, 3),
        "kind": chosen.get("kind", ""),
        "backlog_bytes": int(chosen.get("backlog", 0)),
        "backlog_pkts": int(chosen.get("qlen", 0)),
        "sent_pkts": int(chosen.get("packets", 0)),
        "drops": int(chosen.get("drops", 0)),
        "overlimits": int(chosen.get("overlimits", 0)),
        "requeues": int(chosen.get("requeues", 0)),
        "qlen": int(chosen.get("qlen", 0)),
    }


# ---------------------------------------------------------------------------
# 4. iperf3 JSON parser
# ---------------------------------------------------------------------------
def parse_iperf3_json(data: Dict[str, Any], flow_label: str, cc: str, offset_s: float = 0.0) -> Dict[str, Any]:
    """Extract time-series intervals and summary stats from `iperf3 -J` output."""
    intervals: List[Dict[str, Any]] = []
    for item in data.get("intervals", []):
        s = item.get("sum", {})
        t_end = float(s.get("end", 0.0)) + offset_s
        bps = float(s.get("bits_per_second", 0.0))
        retrans = int(s.get("retransmits", 0))
        # Pull per-stream RTT if present (iperf3 client includes streams[0].rtt in usec)
        rtt_ms: Optional[float] = None
        streams = item.get("streams", [])
        if streams and "rtt" in streams[0] and streams[0]["rtt"] is not None:
            rtt_ms = float(streams[0]["rtt"]) / 1000.0
        intervals.append({
            "flow": flow_label,
            "cc": cc,
            "t_s": round(t_end, 3),
            "goodput_mbps": round(bps / 1e6, 4),
            "bytes": int(s.get("bytes", 0)),
            "retransmits": retrans,
            "rtt_ms": round(rtt_ms, 3) if rtt_ms is not None else None,
        })

    end_sent = data.get("end", {}).get("sum_sent", {})
    end_recv = data.get("end", {}).get("sum_received", {})
    return {
        "flow": flow_label,
        "cc": cc,
        "intervals": intervals,
        "sent_bytes": int(end_sent.get("bytes", 0)),
        "recv_bytes": int(end_recv.get("bytes", 0)),
        "mean_goodput_mbps": round(float(end_recv.get("bits_per_second", 0.0)) / 1e6, 4),
        "total_retransmits": int(end_sent.get("retransmits", 0)),
    }


def _main() -> None:
    parser = argparse.ArgumentParser(description="CMP625 UDP probe / echo utility")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_echo = sub.add_parser("echo", help="Run UDP echo server on H5")
    p_echo.add_argument("--bind", default="0.0.0.0")
    p_echo.add_argument("--port", type=int, default=9999)

    p_probe = sub.add_parser("probe", help="Run UDP probe client on H3")
    p_probe.add_argument("--host", required=True)
    p_probe.add_argument("--port", type=int, default=9999)
    p_probe.add_argument("--hz", type=float, default=20.0)
    p_probe.add_argument("--duration", type=float, default=60.0)
    p_probe.add_argument("--out", required=True)
    p_probe.add_argument("--payload-bytes", type=int, default=PROBE_PAYLOAD_BYTES)

    args = parser.parse_args()
    if args.cmd == "echo":
        run_udp_echo_server(bind_host=args.bind, port=args.port)
    elif args.cmd == "probe":
        summary = run_udp_probe_client(
            target_host=args.host,
            port=args.port,
            hz=args.hz,
            duration_s=args.duration,
            out_csv=args.out,
            payload_bytes=args.payload_bytes,
        )
        print(json.dumps(summary))


if __name__ == "__main__":
    _main()
