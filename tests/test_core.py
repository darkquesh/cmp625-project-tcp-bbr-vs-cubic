"""Unit tests for the CMP625 LEO TCP coexistence testbed (stdlib only)."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from cmp625_leo.channel import (  # noqa: E402
    generate_delay_schedule,
    mathis_throughput_mbps,
    max_loss_pct_for_target_mbps,
)
from cmp625_leo.config import (  # noqa: E402
    BDP_BYTES,
    CHANNEL_PROFILES,
    HALF_BDP_BYTES,
    QUEUE_POLICIES,
    build_baseline_specs,
    build_cake_tuning_subset,
    build_primary_matrix,
    build_staggered_subset,
)
from cmp625_leo.metrics import (  # noqa: E402
    analyze_results_dir,
    compute_convergence_time_s,
    compute_delta_rtts,
    flow_shares_pct,
    jains_fairness_index,
    percentile,
)
from cmp625_leo.runner import run_dry_run  # noqa: E402
from cmp625_leo.tc_commands import (  # noqa: E402
    build_bottleneck_cmds,
    build_netem_cmd,
    disable_offloads_cmd,
)
from cmp625_leo.telemetry import (  # noqa: E402
    parse_iperf3_json,
    parse_ss_tin,
    parse_tc_qdisc_json,
    run_udp_echo_server,
    run_udp_probe_client,
)


class TestConfigAndChannel(unittest.TestCase):
    def test_bdp_constants(self):
        # 50 Mbps * 35 ms / 8 = 218,750 B
        self.assertEqual(BDP_BYTES, 218_750)
        self.assertEqual(HALF_BDP_BYTES, 109_375)

    def test_matrix_counts(self):
        self.assertEqual(len(build_primary_matrix(seeds=(101,))), 75)
        self.assertEqual(len(build_primary_matrix(seeds=(101, 202, 303))), 225)
        self.assertEqual(len(build_baseline_specs(seeds=(101,))), 5)
        self.assertEqual(len(build_staggered_subset(seeds=(101,))), 25)
        self.assertEqual(len(build_cake_tuning_subset(seeds=(101,))), 20)

    def test_delay_schedule_stays_positive_and_steps_at_15s(self):
        pts = generate_delay_schedule(CHANNEL_PROFILES["delay_only"], duration_s=60)
        self.assertEqual(len(pts), 120)  # 0.5 s cadence over 60 s
        self.assertTrue(all(5.0 <= p.one_way_ms <= 30.0 for p in pts))
        self.assertTrue(all(10.0 <= p.rtt_ms <= 60.0 for p in pts))

        # Check discrete handover jump at t = 15.0 s
        before = [p for p in pts if p.t_s == 14.5][0]
        after = [p for p in pts if p.t_s == 15.0][0]
        self.assertEqual(before.handover_step_ms, 0.0)
        self.assertEqual(after.handover_step_ms, 7.5)
        self.assertGreater(after.rtt_ms - before.rtt_ms, 13.0)

    def test_mathis_limits_match_proposal(self):
        cap_high_loss = mathis_throughput_mbps(rtt_ms=35.0, loss_pct=0.5)
        self.assertAlmostEqual(cap_high_loss, 5.71, delta=0.1)
        max_loss_25 = max_loss_pct_for_target_mbps(target_mbps=25.0, rtt_ms=35.0)
        self.assertAlmostEqual(max_loss_25, 0.026, delta=0.002)
        self.assertLess(0.02, max_loss_25)


class TestTcCommands(unittest.TestCase):
    def test_offload_disable(self):
        cmd = disable_offloads_cmd("s1-eth1")
        self.assertEqual(cmd, ["ethtool", "-K", "s1-eth1", "tso", "off", "gso", "off", "gro", "off"])

    def test_bfifo_and_pfifo_use_htb(self):
        cmds = build_bottleneck_cmds("s1-eth1", QUEUE_POLICIES["bfifo_1bdp"])
        self.assertEqual(len(cmds), 3)
        self.assertIn("htb", cmds[0])
        self.assertEqual(cmds[2][-3:], ["bfifo", "limit", "218750"])

        pfifo_cmds = build_bottleneck_cmds("s1-eth1", QUEUE_POLICIES["pfifo_1000"])
        self.assertEqual(pfifo_cmds[2][-3:], ["pfifo", "limit", "1000"])

    def test_fq_codel_and_cake(self):
        fq_cmds = build_bottleneck_cmds("s1-eth1", QUEUE_POLICIES["fq_codel"])
        self.assertIn("fq_codel", fq_cmds[2])
        self.assertIn("5ms", fq_cmds[2])
        self.assertIn("100ms", fq_cmds[2])

        # CAKE shapes natively without HTB
        cake_cmds = build_bottleneck_cmds("s1-eth1", QUEUE_POLICIES["cake_flows_100ms"])
        self.assertEqual(len(cake_cmds), 1)
        self.assertIn("cake", cake_cmds[0])
        self.assertIn("50mbit", cake_cmds[0])
        self.assertIn("flows", cake_cmds[0])
        self.assertIn("100ms", cake_cmds[0])

    def test_netem_seed_only_on_add(self):
        add_cmd = build_netem_cmd("s2-eth2", delay_ms=17.5, loss_pct=0.02, action="add", seed=111)
        self.assertIn("seed", add_cmd)
        self.assertIn("111", add_cmd)
        self.assertIn("5000", add_cmd)

        chg_cmd = build_netem_cmd("s2-eth2", delay_ms=22.5, loss_pct=0.02, action="change", seed=111)
        self.assertNotIn("seed", chg_cmd)


class TestTelemetryParsersAndProbe(unittest.TestCase):
    def test_parse_ss_tin(self):
        sample = (
            "State  Recv-Q Send-Q Local Address:Port Peer Address:Port\n"
            "ESTAB  0      120000 10.0.0.2:41234     10.0.0.4:5202\n"
            "\t bbr wscale:7,7 rto:240 rtt:38.5/4.2 mss:1448 cwnd:64 "
            "data_segs_out:12000 retrans:1/25 dsack_dups:3 reord_seen:2 "
            "pacing_rate 28.4Mbps delivery_rate 24.9Mbps minrtt:34.8\n"
        )
        recs = parse_ss_tin(sample, t_s=10.5)
        self.assertEqual(len(recs), 1)
        r = recs[0]
        self.assertEqual(r["cc"], "bbr")
        self.assertEqual(r["cwnd"], 64)
        self.assertAlmostEqual(r["rtt_ms"], 38.5)
        self.assertAlmostEqual(r["minrtt_ms"], 34.8)
        self.assertEqual(r["retrans_total"], 25)
        self.assertEqual(r["data_segs_out"], 12000)
        self.assertEqual(r["dsack_dups"], 3)
        self.assertEqual(r["reord_seen"], 2)
        self.assertAlmostEqual(r["pacing_mbps"], 28.4)
        self.assertAlmostEqual(r["delivery_mbps"], 24.9)

    def test_parse_tc_qdisc_json_prefers_leaf_qdisc(self):
        raw = json.dumps([
            {"kind": "htb", "handle": "1:", "root": True, "backlog": 99999, "packets": 5000, "drops": 0},
            {"kind": "fq_codel", "handle": "10:", "parent": "1:10", "backlog": 14480, "qlen": 10, "packets": 5000, "drops": 12, "overlimits": 0, "requeues": 1},
        ])
        rec = parse_tc_qdisc_json(raw, t_s=5.0)
        self.assertEqual(rec["kind"], "fq_codel")
        self.assertEqual(rec["backlog_bytes"], 14480)
        self.assertEqual(rec["backlog_pkts"], 10)
        self.assertEqual(rec["sent_pkts"], 5000)
        self.assertEqual(rec["drops"], 12)

    def test_localhost_udp_echo_and_probe_roundtrip(self):
        import socket
        probe_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        probe_sock.bind(("127.0.0.1", 0))
        port = probe_sock.getsockname()[1]
        probe_sock.close()

        stop = threading.Event()
        srv = threading.Thread(
            target=run_udp_echo_server,
            kwargs={"bind_host": "127.0.0.1", "port": port, "stop_event": stop},
            daemon=True,
        )
        srv.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out_csv = Path(tmp) / "probe.csv"
                summary = run_udp_probe_client(
                    target_host="127.0.0.1",
                    port=port,
                    hz=20.0,
                    duration_s=0.4,
                    out_csv=str(out_csv),
                    recv_timeout_s=0.5,
                )
                self.assertEqual(summary["sent"], 8)
                self.assertGreaterEqual(summary["received"], 7)
                self.assertTrue(out_csv.exists())
        finally:
            stop.set()
            srv.join(timeout=1.5)


class TestMetricsAndPipeline(unittest.TestCase):
    def test_jains_index_and_shares(self):
        self.assertAlmostEqual(jains_fairness_index([25.0, 25.0]), 1.0, places=4)
        self.assertAlmostEqual(jains_fairness_index([40.0, 10.0]), 0.7353, places=3)
        self.assertEqual(flow_shares_pct([40.0, 10.0]), [80.0, 20.0])
        self.assertAlmostEqual(percentile([10, 20, 30, 40, 50], 95), 48.0, places=2)

    def test_convergence_time(self):
        f1 = [{"t_s": float(t), "goodput_mbps": 50.0 if t < 23 else 25.0} for t in range(1, 51)]
        f2 = [{"t_s": float(t), "goodput_mbps": 10.0 if t < 23 else 25.0} for t in range(21, 51)]
        conv = compute_convergence_time_s(f1, f2, join_s=20.0, window_s=2.0, tolerance=0.05)
        self.assertIsNotNone(conv)
        self.assertLessEqual(conv, 6.0)
        self.assertGreaterEqual(conv, 3.0)

    def test_delta_rtt_and_synthetic_analyze(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # 1. Synthetic baseline run
            base_dir = root / "baseline__static_clean__bfifo_1bdp__probe_only__s101"
            base_dir.mkdir()
            (base_dir / "meta.json").write_text(json.dumps({
                "exp_id": "base", "suite": "baseline",
                "channel": {"name": "static_clean", "dynamic_delay": False, "loss_pct": 0.0},
                "queue": {"name": "bfifo_1bdp", "kind": "bfifo"},
                "traffic": None, "seed": 101, "duration_s": 20, "stagger_s": 0.0, "rate_mbps": 50.0,
            }), encoding="utf-8")
            (base_dir / "probe.csv").write_text(
                "seq,t_s,rtt_ms,lost\n0,0.0,35.0,0\n1,10.0,35.0,0\n2,15.0,35.0,0\n",
                encoding="utf-8",
            )

            # 2. Synthetic primary run
            run_dir = root / "primary__static_clean__bfifo_1bdp__cubic_bbr__s101"
            run_dir.mkdir()
            (run_dir / "meta.json").write_text(json.dumps({
                "exp_id": "run1", "suite": "primary",
                "channel": {"name": "static_clean", "dynamic_delay": False, "loss_pct": 0.0},
                "queue": {"name": "bfifo_1bdp", "kind": "bfifo"},
                "traffic": {"name": "cubic_bbr", "cc_flow1": "cubic", "cc_flow2": "bbr"},
                "seed": 101, "duration_s": 20, "stagger_s": 0.0, "rate_mbps": 50.0,
            }), encoding="utf-8")
            (run_dir / "probe.csv").write_text(
                "seq,t_s,rtt_ms,lost\n0,0.0,45.0,0\n1,10.0,55.0,0\n2,15.0,65.0,0\n",
                encoding="utf-8",
            )
            f1_json = {
                "intervals": [
                    {"sum": {"end": 10.0, "bits_per_second": 10e6, "bytes": 1250000, "retransmits": 2}, "streams": [{"rtt": 45000}]},
                    {"sum": {"end": 20.0, "bits_per_second": 10e6, "bytes": 1250000, "retransmits": 3}, "streams": [{"rtt": 46000}]},
                ],
                "end": {"sum_sent": {"bytes": 2500000, "retransmits": 5}, "sum_received": {"bits_per_second": 10e6}},
            }
            f2_json = {
                "intervals": [
                    {"sum": {"end": 10.0, "bits_per_second": 40e6, "bytes": 5000000, "retransmits": 0}, "streams": [{"rtt": 45000}]},
                    {"sum": {"end": 20.0, "bits_per_second": 40e6, "bytes": 5000000, "retransmits": 0}, "streams": [{"rtt": 46000}]},
                ],
                "end": {"sum_sent": {"bytes": 10000000, "retransmits": 0}, "sum_received": {"bits_per_second": 40e6}},
            }
            (run_dir / "iperf3_flow1.json").write_text(json.dumps(f1_json), encoding="utf-8")
            (run_dir / "iperf3_flow2.json").write_text(json.dumps(f2_json), encoding="utf-8")

            parsed = parse_iperf3_json(f1_json, "flow1", "cubic")
            self.assertEqual(parsed["total_retransmits"], 5)

            drtts = compute_delta_rtts([(0.0, 45.0), (10.0, 55.0)], baseline_probe_rows=[(0.0, 35.0), (10.0, 35.0)])
            self.assertEqual(drtts, [10.0, 20.0])

            out_csv = analyze_results_dir(root, root / "summary")
            text = out_csv.read_text(encoding="utf-8")
            self.assertIn("0.7353", text)
            self.assertIn("20.0", text)   # flow1 share & mean dRTT

    def test_dry_run_generates_plans_and_schedules(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dry_run"
            manifest = run_dry_run(build_primary_matrix(seeds=(101,)), out)
            self.assertEqual(manifest["total_runs"], 75)
            self.assertEqual(manifest["tc_plan_files"], 25)
            self.assertTrue((out / "delay_schedules" / "delay_only.csv").exists())
            self.assertTrue((out / "tc_plans" / "delay_loss_002__fq_codel.sh").exists())


if __name__ == "__main__":
    unittest.main()
