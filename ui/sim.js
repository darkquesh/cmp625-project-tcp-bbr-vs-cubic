/*
 * Modeled discrete-time LEO TCP coexistence simulator (browser-side).
 * Mirrors the exact constants & equations in src/cmp625_leo/config.py and channel.py:
 *   - 50 Mbps, 35 ms baseline RTT (17.5 ms symmetric), BDP = 218,750 B (~146 pkts)
 *   - Orbital sine drift (+/- 5 ms/dir, 60 s period) + +/- 7.5 ms/dir handover steps every 15 s
 *   - Forward-path loss: 0%, 0.02%, 0.5% (Mathis cap at 0.5% ~= 5.71 Mbps for CUBIC)
 * Always clearly labeled as "Modeled Simulation" in the UI.
 */
(function (global) {
  "use strict";

  const CONST = {
    LINK_RATE_MBPS: 50.0,
    GOODPUT_CEILING_MBPS: 50.0 * (1448 / 1514), // ~47.82 Mbps (95.6%)
    BASELINE_RTT_MS: 35.0,
    ONE_WAY_BASE_MS: 17.5,
    MTU_BYTES: 1500,
    MSS_BYTES: 1448,
    BDP_BYTES: 218750,
    HALF_BDP_BYTES: 109375,
    OVERSIZED_PKTS: 1000,
    ORBIT_AMP_MS: 5.0,
    ORBIT_PERIOD_S: 60.0,
    HANDOVER_STEP_OWD_MS: 7.5,
    HANDOVER_INTERVAL_S: 15.0,
    DURATION_S: 60.0,
    STAGGER_JOIN_S: 20.0,
  };

  const CHANNELS = {
    static_clean: {
      name: "static_clean",
      dynamicDelay: false,
      lossPct: 0.0,
      label: "Static clean (35 ms, 0%)",
      hint: "Baseline reference: fixed 35 ms RTT with zero random packet loss.",
    },
    delay_only: {
      name: "delay_only",
      dynamicDelay: true,
      lossPct: 0.0,
      label: "Delay only (drift + 15 s steps)",
      hint: "Orbital ±5 ms sine drift + ±15 ms RTT handover steps every 15 s, isolating delay variation.",
    },
    loss_002: {
      name: "loss_002",
      dynamicDelay: false,
      lossPct: 0.02,
      label: "Loss only (35 ms, 0.02%)",
      hint: "Fixed 35 ms RTT with 0.02% forward loss — below CUBIC's 0.026% Mathis limit.",
    },
    delay_loss_002: {
      name: "delay_loss_002",
      dynamicDelay: true,
      lossPct: 0.02,
      label: "Delay + 0.02% forward loss",
      hint: "Orbital sine drift ±5 ms + ±15 ms RTT handover steps every 15 s; loss below CUBIC's 0.026% limit.",
    },
    delay_loss_050: {
      name: "delay_loss_050",
      dynamicDelay: true,
      lossPct: 0.5,
      label: "Delay + 0.5% stress loss",
      hint: "Harsh-weather stress test: 0.5% forward loss caps CUBIC near ~5.7 Mbps regardless of AQM.",
    },
  };

  const QUEUES = {
    bfifo_half_bdp: {
      name: "bfifo_half_bdp",
      label: "bfifo · 0.5× BDP",
      meta: "109 KB",
      kind: "bfifo",
      capacityBytes: CONST.HALF_BDP_BYTES,
      maxQueueMs: (CONST.HALF_BDP_BYTES * 8) / (CONST.LINK_RATE_MBPS * 1e3), // 17.5 ms
      isAqm: false,
    },
    bfifo_1bdp: {
      name: "bfifo_1bdp",
      label: "bfifo · 1× BDP",
      meta: "219 KB",
      kind: "bfifo",
      capacityBytes: CONST.BDP_BYTES,
      maxQueueMs: (CONST.BDP_BYTES * 8) / (CONST.LINK_RATE_MBPS * 1e3), // 35.0 ms
      isAqm: false,
    },
    pfifo_1000: {
      name: "pfifo_1000",
      label: "pfifo · 1000 pkts",
      meta: "240 ms",
      kind: "pfifo",
      capacityBytes: CONST.OVERSIZED_PKTS * CONST.MTU_BYTES,
      maxQueueMs: 240.0,
      isAqm: false,
    },
    fq_codel: {
      name: "fq_codel",
      label: "HTB + FQ-CoDel",
      meta: "5 / 100 ms",
      kind: "fq_codel",
      capacityBytes: CONST.BDP_BYTES,
      maxQueueMs: 35.0,
      isAqm: true,
    },
    cake_flows_100ms: {
      name: "cake_flows_100ms",
      label: "CAKE · 50 mbit",
      meta: "flows",
      kind: "cake",
      capacityBytes: CONST.BDP_BYTES,
      maxQueueMs: 35.0,
      isAqm: true,
    },
  };

  function handoverOffsetOneWayMs(tS) {
    const cycle = Math.floor(tS / CONST.HANDOVER_INTERVAL_S) % 4;
    return [0.0, CONST.HANDOVER_STEP_OWD_MS, -CONST.HANDOVER_STEP_OWD_MS, CONST.HANDOVER_STEP_OWD_MS][cycle];
  }

  function scheduledOneWayMs(tS, dynamicDelay) {
    if (!dynamicDelay) return CONST.ONE_WAY_BASE_MS;
    const drift = CONST.ORBIT_AMP_MS * Math.sin((2 * Math.PI * tS) / CONST.ORBIT_PERIOD_S);
    return Math.max(0.5, CONST.ONE_WAY_BASE_MS + drift + handoverOffsetOneWayMs(tS));
  }

  function mathisCapMbps(rttMs, lossPct) {
    if (lossPct <= 0) return Infinity;
    const p = lossPct / 100;
    const rttS = rttMs / 1000;
    return ((1.22 * CONST.MSS_BYTES * 8) / (rttS * Math.sqrt(p))) / 1e6;
  }

  function jainsIndex(vals) {
    const v = vals.map((x) => Math.max(0, x));
    const n = v.length;
    if (!n) return 0;
    const sum = v.reduce((a, b) => a + b, 0);
    const sq = v.reduce((a, b) => a + b * b, 0);
    return sq === 0 ? 0 : (sum * sum) / (n * sq);
  }

  function percentile(arr, p) {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const k = (p / 100) * (s.length - 1);
    const lo = Math.floor(k);
    const hi = Math.ceil(k);
    return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (k - lo);
  }

  function flowPairMeta(trafficKey) {
    if (trafficKey === "cubic_cubic") return { cc1: "cubic", cc2: "cubic", label1: "CUBIC", label2: "CUBIC" };
    if (trafficKey === "bbr_bbr") return { cc1: "bbr", cc2: "bbr", label1: "BBRv1", label2: "BBRv1" };
    return { cc1: "cubic", cc2: "bbr", label1: "CUBIC", label2: "BBRv1" };
  }

  /**
   * Computes modeled steady-state targets matching the literature cited in the proposal:
   *  - Shallow (<1x BDP): BBRv1 starves CUBIC (Hock 2017, Ware 2019)
   *  - Deep (>2x BDP, pfifo_1000): CUBIC fills the buffer and squeezes BBRv1, ~180-235 ms bufferbloat
   *  - FQ-CoDel / CAKE: isolates flows toward 50/50 + sparse express lane for H3 probe
   *  - 0.5% random loss: Mathis cap holds CUBIC near ~5.7 Mbps even with AQM isolation
   */
  function computeTargets(state, baseRttMs, flow2Active) {
    const ch = CHANNELS[state.channel];
    const q = QUEUES[state.queue];
    const pair = flowPairMeta(state.traffic);
    const ceil = CONST.GOODPUT_CEILING_MBPS;

    const cubicCap = mathisCapMbps(baseRttMs, ch.lossPct);
    const cap1 = pair.cc1 === "cubic" ? Math.min(ceil, cubicCap) : ceil;
    const cap2 = flow2Active ? (pair.cc2 === "cubic" ? Math.min(ceil, cubicCap) : ceil) : 0;

    let t1 = 0;
    let t2 = 0;
    let targetBacklogBytes = 20000;
    let targetProbeDrttMs = 2.0;
    let targetBulkDrttMs = 6.0;
    let dropRate = ch.lossPct / 100;

    if (!flow2Active) {
      t1 = Math.min(cap1, ceil * (ch.dynamicDelay && pair.cc1 === "bbr" ? 0.94 : 0.98));
      targetBacklogBytes = q.kind === "pfifo" && pair.cc1 === "cubic" ? q.capacityBytes * 0.68 : q.capacityBytes * 0.25;
      targetProbeDrttMs = q.isAqm ? 1.8 : (targetBacklogBytes * 8) / (CONST.LINK_RATE_MBPS * 1e3);
      targetBulkDrttMs = q.isAqm ? 5.5 : targetProbeDrttMs;
    } else if (pair.cc1 === pair.cc2) {
      // Homogeneous pair
      const maxPer = Math.min(ceil / 2, pair.cc1 === "cubic" ? cubicCap : ceil / 2);
      t1 = maxPer * 0.98;
      t2 = maxPer * 0.98;
      if (q.kind === "pfifo" && pair.cc1 === "cubic" && ch.lossPct < 0.2) {
        targetBacklogBytes = q.capacityBytes * 0.86;
        targetProbeDrttMs = 198.0;
        targetBulkDrttMs = 206.0;
      } else if (q.name === "bfifo_1bdp") {
        targetBacklogBytes = q.capacityBytes * (pair.cc1 === "cubic" ? 0.72 : 0.58);
        targetProbeDrttMs = (targetBacklogBytes * 8) / (CONST.LINK_RATE_MBPS * 1e3);
        targetBulkDrttMs = targetProbeDrttMs;
      } else if (q.name === "bfifo_half_bdp") {
        targetBacklogBytes = q.capacityBytes * 0.74;
        targetProbeDrttMs = (targetBacklogBytes * 8) / (CONST.LINK_RATE_MBPS * 1e3);
        targetBulkDrttMs = targetProbeDrttMs;
        if (pair.cc1 === "bbr") dropRate += 0.018;
      } else if (q.isAqm) {
        const isCake35 = q.kind === "cake" && state.cakeRttMs === 35;
        targetBacklogBytes = isCake35 ? 24000 : 34000;
        targetProbeDrttMs = isCake35 ? 1.4 : 2.1;
        targetBulkDrttMs = isCake35 ? 5.2 : 8.4;
      }
      if (ch.lossPct >= 0.4 && pair.cc1 === "cubic") {
        targetBacklogBytes = 14000;
        targetProbeDrttMs = 1.6;
        targetBulkDrttMs = 2.5;
      }
    } else {
      // Heterogeneous CUBIC (flow1) + BBRv1 (flow2)
      let cubicShare = 0.5;
      if (q.name === "bfifo_half_bdp") {
        cubicShare = 0.16; // BBRv1 aggressively starves CUBIC in shallow buffers
        targetBacklogBytes = q.capacityBytes * 0.88;
        dropRate += 0.022;
      } else if (q.name === "bfifo_1bdp") {
        cubicShare = ch.dynamicDelay ? 0.34 : 0.39;
        targetBacklogBytes = q.capacityBytes * 0.76;
        dropRate += 0.008;
      } else if (q.name === "pfifo_1000") {
        // Deep buffer flip: CUBIC fills queue and squeezes BBRv1
        cubicShare = ch.lossPct >= 0.4 ? 0.12 : 0.68;
        targetBacklogBytes = ch.lossPct >= 0.4 ? 190000 : q.capacityBytes * 0.89;
        dropRate += 0.004;
      } else if (q.name === "fq_codel") {
        cubicShare = ch.dynamicDelay ? 0.48 : 0.495;
        targetBacklogBytes = 32000;
        dropRate += 0.002;
      } else if (q.name === "cake_flows_100ms") {
        const is35 = state.cakeRttMs === 35;
        cubicShare = is35 ? 0.492 : 0.478;
        targetBacklogBytes = is35 ? 21000 : 29000;
        dropRate += 0.0018;
      }

      // Enforce Mathis ceiling for CUBIC regardless of AQM fairness
      t1 = Math.min(ceil * cubicShare, cap1);
      t2 = Math.min(ceil - t1, cap2);

      if (q.isAqm) {
        const isCake35 = q.kind === "cake" && state.cakeRttMs === 35;
        targetProbeDrttMs = isCake35 ? 1.3 : (q.kind === "cake" ? 1.9 : 2.3);
        targetBulkDrttMs = isCake35 ? 4.8 : (q.kind === "cake" ? 7.2 : 8.6);
      } else {
        targetProbeDrttMs = (targetBacklogBytes * 8) / (CONST.LINK_RATE_MBPS * 1e3);
        targetBulkDrttMs = targetProbeDrttMs * 1.04;
      }
    }

    return { t1, t2, targetBacklogBytes, targetProbeDrttMs, targetBulkDrttMs, dropRate, cubicCap };
  }

  function buildComparisonRows(channelKey, cakeRttMs) {
    const order = ["bfifo_half_bdp", "bfifo_1bdp", "pfifo_1000", "fq_codel", "cake_flows_100ms"];
    const notes = {
      bfifo_half_bdp: "Shallow queue: BBRv1 crowds out CUBIC",
      bfifo_1bdp: "Moderate queue: BBRv1 leads slightly",
      pfifo_1000: "Deep queue: severe bufferbloat (or loss cap)",
      fq_codel: "Per-flow isolation + sparse express lane",
      cake_flows_100ms: cakeRttMs === 35 ? "Matched 35 ms AQM timer + built-in shaper" : "Default 100 ms AQM timer + built-in shaper",
    };

    return order.map((qKey) => {
      const q = QUEUES[qKey];
      const tgt = computeTargets(
        { channel: channelKey, queue: qKey, traffic: "cubic_bbr", cakeRttMs: cakeRttMs || 100 },
        CONST.BASELINE_RTT_MS,
        true
      );
      const sum = Math.max(0.01, tgt.t1 + tgt.t2);
      const j = jainsIndex([tgt.t1, tgt.t2]);
      const p95 = tgt.targetProbeDrttMs * (q.isAqm ? 1.9 : 1.08);
      const p99 = tgt.targetProbeDrttMs * (q.isAqm ? 2.8 : 1.14);
      const isCapped = CHANNELS[channelKey].lossPct >= 0.4;
      const note = isCapped ? "Mathis caps CUBIC at ~5.7 Mbps (AQM can't bypass loss)" : notes[qKey];
      return {
        queue: qKey,
        label: q.label,
        meta: qKey === "cake_flows_100ms" ? `flows · rtt ${cakeRttMs || 100} ms` : q.meta,
        cubic: tgt.t1,
        bbr: tgt.t2,
        share1: (tgt.t1 / sum) * 100,
        share2: (tgt.t2 / sum) * 100,
        j: j,
        drttMean: tgt.targetProbeDrttMs,
        drttP95: p95,
        drttP99: p99,
        note,
      };
    });
  }

  function buildTcPlan(state) {
    const ch = CHANNELS[state.channel];
    const q = QUEUES[state.queue];
    const lines = [
      `# CMP625 plan: channel=${ch.name}  queue=${q.name}  traffic=${state.traffic}`,
      `# Link: 50 Mbps | Baseline RTT: 35.0 ms (17.5 ms symmetric) | BDP: 218,750 B (~146 pkts)`,
      "",
      "# 1. Disable NIC offloading so netem drops single MSS packets (not 64 KB bursts)",
      "ethtool -K h1-eth0 tso off gso off gro off",
      "ethtool -K h2-eth0 tso off gso off gro off",
      "ethtool -K s1-eth1 tso off gso off gro off",
      "",
      "# 2. Keep Linux default TCP ECN setting for reproducibility",
      "sysctl -w net.ipv4.tcp_ecn=2",
      "",
      "# 3. Toll Booth (S1 -> S2 egress, s1-eth1): shaping + queue policy",
    ];

    if (q.kind === "cake") {
      lines.push(`tc qdisc add dev s1-eth1 root handle 1: cake bandwidth 50mbit ${state.cakeIso} rtt ${state.cakeRttMs}ms`);
    } else {
      lines.push("tc qdisc add dev s1-eth1 root handle 1: htb default 10");
      lines.push("tc class add dev s1-eth1 parent 1: classid 1:10 htb rate 50mbit ceil 50mbit");
      if (q.kind === "bfifo") {
        lines.push(`tc qdisc add dev s1-eth1 parent 1:10 handle 10: bfifo limit ${q.capacityBytes}`);
      } else if (q.kind === "pfifo") {
        lines.push(`tc qdisc add dev s1-eth1 parent 1:10 handle 10: pfifo limit ${CONST.OVERSIZED_PKTS}`);
      } else if (q.kind === "fq_codel") {
        lines.push("tc qdisc add dev s1-eth1 parent 1:10 handle 10: fq_codel target 5ms interval 100ms");
      }
    }

    lines.push("");
    lines.push("# 4. Reverse Highway (S2 -> S1 egress, s2-eth1): symmetric delay, 0% loss");
    lines.push("tc qdisc add dev s2-eth1 root handle 1: netem limit 5000 delay 17.500ms seed 102");
    lines.push("");
    lines.push("# 5. Forward Highway (S2 -> H4 & H5 egress): delay + forward loss");
    const lossClause = ch.lossPct > 0 ? ` loss random ${ch.lossPct}%` : "";
    lines.push(`tc qdisc add dev s2-eth2 root handle 1: netem limit 5000 delay 17.500ms${lossClause} seed 111`);
    lines.push(`tc qdisc add dev s2-eth3 root handle 1: netem limit 5000 delay 17.500ms${lossClause} seed 112`);

    if (ch.dynamicDelay) {
      lines.push("");
      lines.push("# 6. Scheduled updates every 0.5 s (NO 'seed' on change so PRNG is never reset)");
      lines.push(`tc qdisc change dev s2-eth2 root handle 1: netem limit 5000 delay 25.000ms${lossClause}  # e.g. t = 15.0 s handover`);
    }
    return lines.join("\n");
  }

  class LeoTcpSimulator {
    constructor(initialState) {
      this.state = Object.assign({}, initialState);
      this.reset();
    }

    reset() {
      this.t = 0;
      this.lastHandoverCycle = 0;
      this.manualHandoverOffset = 0;
      this.handoverFlash = 0; // 1 -> 0 over ~1.4 s
      this.lastHandoverDeltaMs = 0;
      this.probeRttTimer = 0;
      this.inProbeRtt = false;
      this.minRttEst = CONST.BASELINE_RTT_MS;
      this.f1Mbps = 0;
      this.f2Mbps = 0;
      this.backlogBytes = 0;
      this.dropsTotal = 0;
      this.retransTotal = 0;
      this.history = []; // {t, f1, f2, baseRtt, probeRtt, bulkRtt, backlogKb, drtt}
      this.drttSamples = [];
      this.lastSampleT = -1;
      this.jSeries = [];
      this.cwnd1 = 10;
      this.cwnd2 = 10;
    }

    updateState(patch) {
      Object.assign(this.state, patch);
    }

    triggerManualHandover() {
      this.manualHandoverOffset = this.manualHandoverOffset > 0 ? -7.5 : 7.5;
      this.handoverFlash = 1.0;
      this.lastHandoverDeltaMs = this.manualHandoverOffset * 2;
      return this.lastHandoverDeltaMs;
    }

    currentOneWayMs() {
      const ch = CHANNELS[this.state.channel];
      const base = scheduledOneWayMs(this.t, ch.dynamicDelay);
      return Math.max(2.5, Math.min(34.0, base + (ch.dynamicDelay ? 0 : this.manualHandoverOffset)));
    }

    step(dtS) {
      const ch = CHANNELS[this.state.channel];
      const q = QUEUES[this.state.queue];
      const pair = flowPairMeta(this.state.traffic);

      this.t += dtS;
      if (this.t > CONST.DURATION_S) {
        this.reset();
        return { wrapped: true, handoverTriggered: false };
      }

      // Detect 15 s handover transitions
      let handoverTriggered = false;
      if (ch.dynamicDelay) {
        const cycle = Math.floor(this.t / CONST.HANDOVER_INTERVAL_S);
        if (cycle > this.lastHandoverCycle) {
          const prev = handoverOffsetOneWayMs(Math.max(0, this.t - dtS));
          const curr = handoverOffsetOneWayMs(this.t);
          this.lastHandoverCycle = cycle;
          this.handoverFlash = 1.0;
          this.lastHandoverDeltaMs = (curr - prev) * 2;
          handoverTriggered = true;
        }
      }
      this.handoverFlash = Math.max(0, this.handoverFlash - dtS * 0.72);

      const owdMs = this.currentOneWayMs();
      const baseRttMs = owdMs * 2;
      const flow2Active = !this.state.stagger || this.t >= CONST.STAGGER_JOIN_S;

      // Track BBRv1 10 s min_rtt window + ProbeRTT brief drain pulse
      this.probeRttTimer += dtS;
      if (baseRttMs < this.minRttEst) this.minRttEst = baseRttMs;
      if (this.probeRttTimer >= 10.0) {
        this.inProbeRtt = this.probeRttTimer < 10.35;
        if (this.probeRttTimer >= 10.35) {
          this.probeRttTimer = 0;
          this.inProbeRtt = false;
          this.minRttEst = baseRttMs;
        }
      }

      const tgt = computeTargets(this.state, baseRttMs, flow2Active);

      // Gentle startup / handover adaptation + realistic subtle oscillation
      const wave1 = Math.sin(this.t * 1.9) * (pair.cc1 === "cubic" ? 1.15 : 0.7);
      const wave2 = Math.sin(this.t * 2.3 + 1.3) * (pair.cc2 === "cubic" ? 1.1 : 0.65);
      const bbrDip1 = pair.cc1 === "bbr" && this.inProbeRtt ? 0.55 : 1.0;
      const bbrDip2 = pair.cc2 === "bbr" && this.inProbeRtt ? 0.55 : 1.0;
      const handoverDip = this.handoverFlash > 0.25 ? 0.88 : 1.0;

      const desired1 = Math.max(0.4, tgt.t1 * bbrDip1 * handoverDip + wave1);
      const desired2 = flow2Active ? Math.max(0.4, tgt.t2 * bbrDip2 * handoverDip + wave2) : 0;

      const alpha = Math.min(1, dtS * 1.7);
      this.f1Mbps += (desired1 - this.f1Mbps) * alpha;
      this.f2Mbps += (desired2 - this.f2Mbps) * alpha;
      // Enforce physical TCP/IP/Ethernet goodput ceiling (1448 / 1514 ~= 95.6%)
      const agg = this.f1Mbps + this.f2Mbps;
      if (agg > CONST.GOODPUT_CEILING_MBPS) {
        const scale = CONST.GOODPUT_CEILING_MBPS / agg;
        this.f1Mbps *= scale;
        this.f2Mbps *= scale;
      }
      this.backlogBytes += (tgt.targetBacklogBytes - this.backlogBytes) * Math.min(1, dtS * 1.4);

      // Approximate cwnd in segments from BDP = throughput * RTT / MSS
      this.cwnd1 = Math.max(4, Math.round((this.f1Mbps * 1e6 * (baseRttMs / 1000)) / (8 * CONST.MSS_BYTES)));
      this.cwnd2 = flow2Active
        ? Math.max(4, Math.round((this.f2Mbps * 1e6 * (baseRttMs / 1000)) / (8 * CONST.MSS_BYTES)))
        : 0;

      // Sample telemetry at ~4 Hz for crisp live charts & CDF
      if (this.t - this.lastSampleT >= 0.22) {
        this.lastSampleT = this.t;
        const noise = (Math.sin(this.t * 17.3) + Math.cos(this.t * 9.1)) * 0.5;
        const drttProbe = Math.max(0.3, tgt.targetProbeDrttMs + noise * (q.isAqm ? 1.4 : 4.2));
        const drttBulk = Math.max(0.5, tgt.targetBulkDrttMs + noise * (q.isAqm ? 2.1 : 5.0));
        const probeRtt = baseRttMs + drttProbe;
        const bulkRtt = baseRttMs + drttBulk;

        this.drttSamples.push(drttProbe);
        if (this.drttSamples.length > 600) this.drttSamples.shift();

        const jNow = flow2Active ? jainsIndex([this.f1Mbps, this.f2Mbps]) : 1.0;
        this.jSeries.push({ t: this.t, j: jNow });

        this.history.push({
          t: this.t,
          f1: this.f1Mbps,
          f2: this.f2Mbps,
          baseRtt: baseRttMs,
          probeRtt,
          bulkRtt,
          backlogKb: this.backlogBytes / 1024,
          drtt: drttProbe,
        });
        if (this.history.length > 300) this.history.shift();

        const pktsPerSample = ((this.f1Mbps + this.f2Mbps) * 1e6 * 0.22) / (8 * CONST.MTU_BYTES);
        this.dropFrac = (this.dropFrac || 0) + pktsPerSample * tgt.dropRate;
        const newDrops = Math.floor(this.dropFrac);
        this.dropFrac -= newDrops;
        this.dropsTotal += newDrops;
        this.retransTotal += newDrops;
      }

      return { wrapped: false, handoverTriggered, baseRttMs, flow2Active, target: tgt };
    }

    getSnapshot() {
      const flow2Active = !this.state.stagger || this.t >= CONST.STAGGER_JOIN_S;
      const baseRttMs = this.currentOneWayMs() * 2;
      const last = this.history[this.history.length - 1] || {
        probeRtt: baseRttMs,
        bulkRtt: baseRttMs,
        drtt: 0,
      };
      const total = this.f1Mbps + this.f2Mbps;
      const j = flow2Active ? jainsIndex([this.f1Mbps, this.f2Mbps]) : 1.0;
      const share1 = total > 0 ? (this.f1Mbps / total) * 100 : 0;
      const share2 = flow2Active && total > 0 ? (this.f2Mbps / total) * 100 : 0;
      const drttMean = this.drttSamples.length
        ? this.drttSamples.reduce((a, b) => a + b, 0) / this.drttSamples.length
        : 0;
      const drttP95 = percentile(this.drttSamples, 95);
      const drttP99 = percentile(this.drttSamples, 99);

      // Estimate convergence time in staggered mode
      let convergenceS = null;
      if (this.state.stagger && this.t >= CONST.STAGGER_JOIN_S + 4) {
        const steady = this.jSeries.slice(-15);
        const jSteady = steady.reduce((a, b) => a + b.j, 0) / steady.length;
        let convT = null;
        for (let i = this.jSeries.length - 1; i >= 0; i--) {
          if (this.jSeries[i].t < CONST.STAGGER_JOIN_S + 1) break;
          if (Math.abs(this.jSeries[i].j - jSteady) <= 0.05) {
            convT = this.jSeries[i].t;
          } else {
            break;
          }
        }
        if (convT !== null) convergenceS = Math.max(0, convT - CONST.STAGGER_JOIN_S);
      }

      return {
        t: this.t,
        baseRttMs,
        owdMs: baseRttMs / 2,
        probeRttMs: last.probeRtt,
        bulkRttMs: last.bulkRtt,
        drttMean,
        drttP95,
        drttP99,
        f1Mbps: this.f1Mbps,
        f2Mbps: this.f2Mbps,
        utilPct: (total / CONST.LINK_RATE_MBPS) * 100,
        j,
        share1,
        share2,
        backlogBytes: this.backlogBytes,
        dropsTotal: this.dropsTotal,
        retransTotal: this.retransTotal,
        minRttEst: this.minRttEst,
        inProbeRtt: this.inProbeRtt,
        cwnd1: this.cwnd1,
        cwnd2: this.cwnd2,
        flow2Active,
        convergenceS,
        handoverStepMs: handoverOffsetOneWayMs(this.t) * 2,
      };
    }
  }

  global.CMP625 = {
    CONST,
    CHANNELS,
    QUEUES,
    flowPairMeta,
    scheduledOneWayMs,
    mathisCapMbps,
    jainsIndex,
    percentile,
    buildComparisonRows,
    buildTcPlan,
    LeoTcpSimulator,
  };
})(window);
