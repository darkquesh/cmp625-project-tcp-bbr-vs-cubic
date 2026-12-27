/*
 * Main controller wiring the Star Atlas UI, controls, animations, inspector,
 * tabs, Compare Policies view, Real Data drag-and-drop loader, and tc output.
 */
(function () {
  "use strict";

  const {
    CONST, CHANNELS, QUEUES, flowPairMeta, buildComparisonRows, buildTcPlan, LeoTcpSimulator,
  } = window.CMP625;
  const { DumbbellRenderer } = window.CMP625Canvas;
  const Charts = window.CMP625Charts;
  const Loader = window.CMP625Loader;

  const state = {
    channel: "delay_loss_002",
    queue: "fq_codel",
    traffic: "cubic_bbr",
    stagger: false,
    cakeRttMs: 100,
    cakeIso: "flows",
    speed: 1.5,
    playing: true,
    activeTab: "atlas",
    selectedNode: null,
  };

  let loadedData = null;

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const sim = new LeoTcpSimulator(state);
  const dumbbell = new DumbbellRenderer(document.getElementById("dumbbellCanvas"), sim, {
    reducedMotion: motionQuery.matches,
    onSelectNode: handleSelectNode,
  });

  if (motionQuery.addEventListener) {
    motionQuery.addEventListener("change", (e) => dumbbell.setReducedMotion(e.matches));
  }

  // DOM refs
  const els = {
    selectChannel: document.getElementById("selectChannel"),
    channelHint: document.getElementById("channelHint"),
    queueOptions: document.getElementById("queueOptions"),
    cakeTuningGroup: document.getElementById("cakeTuningGroup"),
    trafficOptions: document.getElementById("trafficOptions"),
    toggleStagger: document.getElementById("toggleStagger"),
    speedRange: document.getElementById("speedRange"),
    speedValue: document.getElementById("speedValue"),
    legendF1: document.getElementById("legendF1"),
    legendF2: document.getElementById("legendF2"),
    btnPlayPause: document.getElementById("btnPlayPause"),
    playLabel: document.getElementById("playLabel"),
    btnReset: document.getElementById("btnReset"),
    btnHandover: document.getElementById("btnHandover"),
    clockReadout: document.getElementById("clockReadout"),
    plateStatusText: document.getElementById("plateStatusText"),
    eventBanner: document.getElementById("eventBanner"),
    eventText: document.getElementById("eventText"),
    nodeInspector: document.getElementById("nodeInspector"),
    btnCloseInsp: document.getElementById("btnCloseInsp"),
    inspTitle: document.getElementById("inspTitle"),
    inspSub: document.getElementById("inspSub"),
    inspDesc: document.getElementById("inspDesc"),
    inspStats: document.getElementById("inspStats"),
    inspCmd: document.getElementById("inspCmd"),
    metricJ: document.getElementById("metricJ"),
    metricShare: document.getElementById("metricShare"),
    metricDrtt: document.getElementById("metricDrtt"),
    metricDrttMean: document.getElementById("metricDrttMean"),
    metricRtt: document.getElementById("metricRtt"),
    metricBaseRtt: document.getElementById("metricBaseRtt"),
    metricUtil: document.getElementById("metricUtil"),
    metricUtilSub: document.getElementById("metricUtilSub"),
    metricBacklog: document.getElementById("metricBacklog"),
    metricDrops: document.getElementById("metricDrops"),
    insightText: document.getElementById("insightText"),
    convChip: document.getElementById("convChip"),
    tabIndicator: document.getElementById("tabIndicator"),
    controlRail: document.getElementById("controlRail"),
    btnOpenRail: document.getElementById("btnOpenRail"),
    btnCloseRail: document.getElementById("btnCloseRail"),
    tcPlanOutput: document.getElementById("tcPlanOutput"),
    btnCopyTc: document.getElementById("btnCopyTc"),
    dataSourceBadge: document.getElementById("dataSourceBadge"),
    dataSourceLabel: document.getElementById("dataSourceLabel"),
    dropzone: document.getElementById("dropzone"),
    fileInput: document.getElementById("fileInput"),
    loadedStatus: document.getElementById("loadedStatus"),
    loadedCharts: document.getElementById("loadedCharts"),
    loadedSummaryWrap: document.getElementById("loadedSummaryWrap"),
    loadedSummaryBody: document.getElementById("loadedSummaryBody"),
    loadedRowCount: document.getElementById("loadedRowCount"),
    emptyDataGuide: document.getElementById("emptyDataGuide"),
    btnClearLoaded: document.getElementById("btnClearLoaded"),
  };

  function syncTabIndicator() {
    const active = document.querySelector(`.tab-btn[data-tab="${state.activeTab}"]`);
    if (!active) return;
    els.tabIndicator.style.width = `${active.offsetWidth}px`;
    els.tabIndicator.style.transform = `translateX(${active.offsetLeft - 3}px)`;
  }

  function switchTab(tabId) {
    state.activeTab = tabId;
    document.querySelectorAll(".tab-btn").forEach((b) => {
      const on = b.dataset.tab === tabId;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll(".view-pane").forEach((p) => {
      const on = p.id === `view-${tabId}`;
      if (on) {
        p.hidden = false;
        p.classList.add("is-entering");
        requestAnimationFrame(() => p.classList.remove("is-entering"));
      } else {
        p.hidden = true;
      }
    });
    syncTabIndicator();
    if (tabId === "atlas") {
      dumbbell.resize();
      renderCharts();
    } else if (tabId === "compare") {
      renderCompareView();
    } else if (tabId === "tc") {
      els.tcPlanOutput.textContent = buildTcPlan(state);
    } else if (tabId === "data" && loadedData) {
      renderLoadedCharts();
    }
  }

  function syncLabels() {
    const ch = CHANNELS[state.channel];
    const q = QUEUES[state.queue];
    const pair = flowPairMeta(state.traffic);

    els.channelHint.textContent = ch.hint;
    els.cakeTuningGroup.hidden = q.kind !== "cake";
    els.legendF1.textContent = `Flow 1 · ${pair.label1} (1500 B)`;
    els.legendF2.textContent = `Flow 2 · ${pair.label2} (1500 B)`;

    const qName = q.kind === "cake" ? `CAKE (${state.cakeIso}, rtt ${state.cakeRttMs} ms)` : q.label;
    els.plateStatusText.textContent = `S1 Toll Booth (50 Mbps · ${qName}) separated from S2 netem Highway`;
    els.tcPlanOutput.textContent = buildTcPlan(state);
    updateInsight();
    if (state.activeTab === "compare") renderCompareView();
  }

  function updateInsight() {
    const ch = CHANNELS[state.channel];
    const q = QUEUES[state.queue];
    if (ch.lossPct >= 0.4 && state.traffic.includes("cubic")) {
      els.insightText.textContent =
        "Under 0.5% random forward loss, CUBIC hits its Mathis ceiling (~5.7 Mbps at 35 ms RTT) even inside an isolated queue. No router-side AQM can push CUBIC to 25 Mbps when endpoint loss sensitivity is the bottleneck.";
    } else if (q.name === "bfifo_half_bdp" && state.traffic === "cubic_bbr") {
      els.insightText.textContent =
        "Shallow Drop-Tail buffer (0.5× BDP = 109 KB): BBRv1 ignores isolated drops and pushes hard, forcing loss-based CUBIC to repeatedly halve its window and surrender most of the link.";
    } else if (q.name === "pfifo_1000" && state.traffic !== "bbr_bbr") {
      els.insightText.textContent =
        "Oversized Drop-Tail buffer (1000 pkts ≈ 1.5 MB): CUBIC fills the deep queue to ~200+ ms of pure waiting time (bufferbloat) and can squeeze BBRv1 during coexistence.";
    } else if (q.isAqm) {
      els.insightText.textContent =
        q.kind === "cake" && state.cakeRttMs === 35
          ? "CAKE with rtt=35 ms matches the baseline satellite RTT, keeping per-flow queues shallow and routing H3's 20 Hz probe through its sparse express lane."
          : `${q.label} separates flows into independent queues with an express lane for the 20 Hz probe — check bulk TCP RTT alongside probe ΔRTT to avoid sparse-flow bias.`;
    } else {
      els.insightText.textContent =
        "Compare this baseline against FQ-CoDel / CAKE in the Compare Policies tab to see how per-flow queue isolation shifts fairness and tail latency on the exact same channel.";
    }
  }

  function handleSelectNode(nodeId) {
    state.selectedNode = nodeId;
    if (!nodeId) {
      els.nodeInspector.hidden = true;
      return;
    }
    els.nodeInspector.hidden = false;
    updateInspector(sim.getSnapshot());
  }

  function updateInspector(snap) {
    const id = state.selectedNode;
    if (!id) return;
    const pair = flowPairMeta(state.traffic);
    const ch = CHANNELS[state.channel];
    const q = QUEUES[state.queue];
    let info = { title: "", sub: "", desc: "", stats: [], cmd: "" };

    if (id === "h1") {
      info = {
        title: `H1 · ${pair.label1} Sender`,
        sub: "10.0.0.1 · h1-eth0",
        desc: pair.cc1 === "cubic" ? "Loss-based sender: backs off sharply on drops." : "Model-based sender: paces via BtlBw and 10 s min_rtt.",
        stats: [["Throughput", `${snap.f1Mbps.toFixed(1)} Mbps`], ["Est. cwnd", `${snap.cwnd1} segs`], ["Share", `${snap.share1.toFixed(1)}%`]],
        cmd: `iperf3 -c 10.0.0.4 -p 5201 -C ${pair.cc1} -t 60 -i 0.5 -J`,
      };
    } else if (id === "h2") {
      info = {
        title: `H2 · ${pair.label2} Sender`,
        sub: "10.0.0.2 · h2-eth0",
        desc: snap.flow2Active ? (pair.cc2 === "bbr" ? "Tracks bottleneck bandwidth + min_rtt; drains briefly every 10 s (ProbeRTT)." : "Loss-based bulk sender.") : "Waiting for staggered arrival at t = 20.0 s.",
        stats: [["Throughput", `${snap.f2Mbps.toFixed(1)} Mbps`], ["min_rtt", `${snap.minRttEst.toFixed(1)} ms`], ["Share", `${snap.share2.toFixed(1)}%`]],
        cmd: `iperf3 -c 10.0.0.4 -p 5202 -C ${pair.cc2} -t ${state.stagger ? 40 : 60} -i 0.5 -J`,
      };
    } else if (id === "h3") {
      info = {
        title: "H3 · Interactive Probe",
        sub: "10.0.0.3 · 20 Hz UDP",
        desc: "Sends tiny 64 B packets every 50 ms (1200/run) to measure ΔRTT without congestion bias.",
        stats: [["Probe RTT", `${snap.probeRttMs.toFixed(1)} ms`], ["ΔRTT mean", `${snap.drttMean.toFixed(1)} ms`], ["ΔRTT p99", `${snap.drttP99.toFixed(1)} ms`]],
        cmd: "python3 -m cmp625_leo.telemetry probe --host 10.0.0.5 --hz 20",
      };
    } else if (id === "s1") {
      info = {
        title: "S1 · Ingress Toll Booth",
        sub: "s1-eth1 · shaping + queue",
        desc: "Strictly separated from netem so the delay wheel never hides queue wait time from CoDel/CAKE.",
        stats: [["Policy", q.label], ["Backlog", `${(snap.backlogBytes / 1024).toFixed(1)} KB`], ["Drops", `${snap.dropsTotal}`]],
        cmd: q.kind === "cake"
          ? `tc qdisc add dev s1-eth1 root cake bandwidth 50mbit ${state.cakeIso} rtt ${state.cakeRttMs}ms`
          : `tc qdisc add dev s1-eth1 parent 1:10 ${q.kind === "fq_codel" ? "fq_codel target 5ms interval 100ms" : q.kind + " limit " + (q.capacityBytes || 1000)}`,
      };
    } else if (id === "s2") {
      info = {
        title: "S2 · LEO netem Highway",
        sub: "s2-eth1 (rev) · s2-eth2/3 (fwd)",
        desc: "Emulates symmetric orbital delay (drift + 15 s handover steps) and forward-only packet loss.",
        stats: [["One-way", `${snap.owdMs.toFixed(1)} ms`], ["Base RTT", `${snap.baseRttMs.toFixed(1)} ms`], ["Fwd loss", `${ch.lossPct}%`]],
        cmd: `tc qdisc change dev s2-eth2 root netem limit 5000 delay ${snap.owdMs.toFixed(2)}ms${ch.lossPct > 0 ? " loss random " + ch.lossPct + "%" : ""}`,
      };
    } else if (id === "h4") {
      info = {
        title: "H4 · iperf3 Bulk Sink",
        sub: "10.0.0.4 · ports 5201/5202",
        desc: "Receives both bulk TCP flows and returns cumulative ACKs along S2 → S1 (0% reverse loss).",
        stats: [["Aggregate rx", `${(snap.f1Mbps + snap.f2Mbps).toFixed(1)} Mbps`], ["Utilization", `${snap.utilPct.toFixed(1)}%`], ["Ceiling", "~95.6%"]],
        cmd: "iperf3 -s -p 5201 -1 &  iperf3 -s -p 5202 -1",
      };
    } else if (id === "h5") {
      info = {
        title: "H5 · UDP Echo Sink",
        sub: "10.0.0.5 · port 9999",
        desc: "Echoes H3's 20 Hz probe packets immediately back to measure pure round-trip latency.",
        stats: [["Echo RTT", `${snap.probeRttMs.toFixed(1)} ms`], ["Base RTT", `${snap.baseRttMs.toFixed(1)} ms`], ["Excess", `${Math.max(0, snap.probeRttMs - snap.baseRttMs).toFixed(1)} ms`]],
        cmd: "python3 -m cmp625_leo.telemetry echo --port 9999",
      };
    }

    els.inspTitle.textContent = info.title;
    els.inspSub.textContent = info.sub;
    els.inspDesc.textContent = info.desc;
    els.inspStats.innerHTML = info.stats.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
    els.inspCmd.textContent = info.cmd;
  }

  function updateMetricsStrip(snap) {
    els.clockReadout.textContent = `${snap.t.toFixed(1)} s`;

    els.metricJ.textContent = snap.j.toFixed(3);
    els.metricJ.className = "metric-value tabular-mono " + (snap.j >= 0.94 ? "is-good" : snap.j >= 0.8 ? "is-warn" : "is-bad");
    els.metricShare.textContent = `${snap.share1.toFixed(1)}% / ${snap.share2.toFixed(1)}%`;

    els.metricDrtt.textContent = `${snap.drttP99.toFixed(1)} ms`;
    els.metricDrtt.className = "metric-value tabular-mono " + (snap.drttP99 < 15 ? "is-good" : snap.drttP99 < 60 ? "is-warn" : "is-bad");
    els.metricDrttMean.textContent = `Mean ${snap.drttMean.toFixed(1)} ms · p95 ${snap.drttP95.toFixed(1)} ms`;

    els.metricRtt.textContent = `${snap.probeRttMs.toFixed(1)} ms`;
    const stepSign = snap.handoverStepMs > 0 ? "+" : "";
    els.metricBaseRtt.textContent = `Base ${snap.baseRttMs.toFixed(1)} ms · ${stepSign}${snap.handoverStepMs.toFixed(0)} ms step`;

    els.metricUtil.textContent = `${snap.utilPct.toFixed(1)}%`;
    els.metricUtilSub.textContent = `${(snap.f1Mbps + snap.f2Mbps).toFixed(1)} / 50 Mbps (max ~95.6%)`;

    const kb = snap.backlogBytes / 1024;
    const pctBdp = (snap.backlogBytes / CONST.BDP_BYTES) * 100;
    els.metricBacklog.textContent = `${kb.toFixed(1)} KB`;
    els.metricBacklog.className = "metric-value tabular-mono " + (pctBdp > 150 ? "is-bad" : pctBdp > 85 ? "is-warn" : "");
    els.metricDrops.textContent = `${pctBdp.toFixed(0)}% of BDP · ${snap.dropsTotal} drops`;

    if (snap.convergenceS !== null && state.stagger) {
      els.convChip.hidden = false;
      els.convChip.textContent = `Est. convergence: ${snap.convergenceS.toFixed(1)} s after join`;
    } else {
      els.convChip.hidden = true;
    }
  }

  function renderCharts() {
    Charts.drawThroughputChart(document.getElementById("chartThroughput"), sim.history, state, CONST.DURATION_S);
    Charts.drawRttChart(document.getElementById("chartRtt"), sim.history, state, CONST.DURATION_S);
    Charts.drawCdfChart(document.getElementById("chartCdf"), sim.drttSamples);
    Charts.drawBacklogChart(document.getElementById("chartBacklog"), sim.history, state, CONST.DURATION_S);
  }

  function renderCompareView() {
    document.getElementById("compareChannelName").textContent = state.channel;
    let rows = null;
    const useReal = loadedData && loadedData.summaryRows && loadedData.summaryRows.length > 0;
    const badge = document.getElementById("compareSourceBadge");
    const badgeLbl = document.getElementById("compareSourceLabel");

    if (useReal) {
      badge.className = "source-badge is-real";
      badgeLbl.textContent = "Loaded Mininet Data";
      const filtered = loadedData.summaryRows.filter(
        (r) => r.channel === state.channel && r.traffic === "cubic_bbr"
      );
      if (filtered.length) {
        rows = filtered.map((r) => ({
          label: (QUEUES[r.queue] && QUEUES[r.queue].label) || r.queue,
          meta: r.queue,
          cubic: Number(r.flow1_mbps || 0),
          bbr: Number(r.flow2_mbps || 0),
          share1: Number(r.flow1_share_pct || 0),
          share2: Number(r.flow2_share_pct || 0),
          j: Number(r.jains_j || 0),
          drttP95: Number(r.drtt_p95_ms || 0),
          drttP99: Number(r.drtt_p99_ms || 0),
          note: "Measured Mininet run",
        }));
      }
    }
    if (!rows) {
      badge.className = "source-badge is-sim";
      badgeLbl.textContent = "Modeled Reference";
      rows = buildComparisonRows(state.channel, state.cakeRttMs);
    }

    Charts.drawCompareShareChart(document.getElementById("chartCompareShare"), rows);
    Charts.drawCompareLatencyChart(document.getElementById("chartCompareLatency"), rows);

    document.getElementById("compareTableBody").innerHTML = rows
      .map(
        (r) => `
      <tr>
        <td><strong>${r.label}</strong></td>
        <td class="tabular-mono">${r.meta}</td>
        <td class="num">${r.cubic.toFixed(1)}</td>
        <td class="num">${r.bbr.toFixed(1)}</td>
        <td class="num">${r.share1.toFixed(0)}% / ${r.share2.toFixed(0)}%</td>
        <td class="num">${r.j.toFixed(3)}</td>
        <td class="num">${r.drttP99.toFixed(1)} ms</td>
        <td>${r.note}</td>
      </tr>`
      )
      .join("");
  }

  function renderLoadedCharts() {
    if (!loadedData) return;
    const hasTrace = loadedData.flow1 || loadedData.flow2 || loadedData.probeRows;
    els.loadedCharts.hidden = !hasTrace;

    if (loadedData.flow1 || loadedData.flow2) {
      const f1 = loadedData.flow1 ? loadedData.flow1.intervals : [];
      const f2 = loadedData.flow2 ? loadedData.flow2.intervals : [];
      const len = Math.max(f1.length, f2.length);
      const hist = [];
      for (let i = 0; i < len; i++) {
        hist.push({
          t: (f1[i] && f1[i].t) || (f2[i] && f2[i].t) || i * 0.5,
          f1: f1[i] ? f1[i].mbps : 0,
          f2: f2[i] ? f2[i].mbps : 0,
        });
      }
      const maxT = hist.length ? Math.max(10, hist[hist.length - 1].t) : 60;
      document.getElementById("loadedTpMeta").textContent = `Mean F1: ${loadedData.flow1 ? loadedData.flow1.meanMbps.toFixed(1) : "—"} Mbps · F2: ${loadedData.flow2 ? loadedData.flow2.meanMbps.toFixed(1) : "—"} Mbps`;
      Charts.drawThroughputChart(document.getElementById("chartLoadedTp"), hist, state, maxT);
    }

    if (loadedData.probeRows && loadedData.probeRows.length) {
      const sched = loadedData.scheduleRows || [];
      const hist = loadedData.probeRows.map((p) => {
        const ref = sched.find((s) => s.t >= p.t) || { rttMs: 35.0 };
        return { t: p.t, baseRtt: ref.rttMs, probeRtt: p.rttMs, bulkRtt: p.rttMs };
      });
      const maxT = Math.max(10, hist[hist.length - 1].t);
      document.getElementById("loadedRttMeta").textContent = `${loadedData.probeRows.length} real probe samples`;
      Charts.drawRttChart(document.getElementById("chartLoadedRtt"), hist, state, maxT);
    }
  }

  async function handleFiles(fileList) {
    if (!fileList || !fileList.length) return;
    try {
      loadedData = await Loader.loadFiles(fileList);
      els.dataSourceBadge.className = "source-badge is-real";
      els.dataSourceLabel.textContent = "Loaded Mininet Data";
      els.loadedStatus.hidden = false;
      els.loadedStatus.textContent = `Loaded ${loadedData.files.length} file(s): ${loadedData.files.join(", ")}`;
      els.btnClearLoaded.hidden = false;
      els.emptyDataGuide.hidden = true;

      if (loadedData.summaryRows) {
        els.loadedSummaryWrap.hidden = false;
        els.loadedRowCount.textContent = `${loadedData.summaryRows.length} rows`;
        els.loadedSummaryBody.innerHTML = loadedData.summaryRows
          .slice(0, 60)
          .map(
            (r) => `
          <tr>
            <td>${r.suite}</td>
            <td class="tabular-mono">${r.channel}</td>
            <td class="tabular-mono">${r.queue}</td>
            <td class="tabular-mono">${r.traffic}</td>
            <td class="num">${r.flow1_mbps} / ${r.flow2_mbps}</td>
            <td class="num">${r.flow1_share_pct}% / ${r.flow2_share_pct}%</td>
            <td class="num">${r.jains_j}</td>
            <td class="num">${r.drtt_p99_ms}</td>
            <td class="num">${r.utilization_pct}</td>
            <td class="num">${r.retrans_rate_pct}</td>
          </tr>`
          )
          .join("");
      }
      renderLoadedCharts();
      if (state.activeTab === "compare") renderCompareView();
    } catch (err) {
      els.loadedStatus.hidden = false;
      els.loadedStatus.textContent = `Could not parse file(s): ${err.message}`;
    }
  }

  // Event wiring
  els.selectChannel.addEventListener("change", (e) => {
    state.channel = e.target.value;
    sim.updateState({ channel: state.channel });
    sim.reset();
    syncLabels();
  });

  els.queueOptions.addEventListener("click", (e) => {
    const btn = e.target.closest(".option-btn");
    if (!btn) return;
    state.queue = btn.dataset.queue;
    els.queueOptions.querySelectorAll(".option-btn").forEach((b) => {
      const on = b === btn;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-checked", String(on));
    });
    sim.updateState({ queue: state.queue });
    syncLabels();
  });

  document.querySelectorAll("[data-cake-rtt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.cakeRttMs = Number(btn.dataset.cakeRtt);
      document.querySelectorAll("[data-cake-rtt]").forEach((b) => b.classList.toggle("is-active", b === btn));
      sim.updateState({ cakeRttMs: state.cakeRttMs });
      syncLabels();
    });
  });

  document.querySelectorAll("[data-cake-iso]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.cakeIso = btn.dataset.cakeIso;
      document.querySelectorAll("[data-cake-iso]").forEach((b) => b.classList.toggle("is-active", b === btn));
      sim.updateState({ cakeIso: state.cakeIso });
      syncLabels();
    });
  });

  els.trafficOptions.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.traffic = btn.dataset.traffic;
    els.trafficOptions.querySelectorAll(".seg-btn").forEach((b) => {
      const on = b === btn;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-checked", String(on));
    });
    sim.updateState({ traffic: state.traffic });
    sim.reset();
    syncLabels();
  });

  els.toggleStagger.addEventListener("change", (e) => {
    state.stagger = e.target.checked;
    sim.updateState({ stagger: state.stagger });
    sim.reset();
    syncLabels();
  });

  els.speedRange.addEventListener("input", (e) => {
    state.speed = Number(e.target.value);
    els.speedValue.textContent = `${state.speed.toFixed(1)}×`;
  });

  function togglePlay() {
    state.playing = !state.playing;
    els.playLabel.textContent = state.playing ? "Pause" : "Play";
    els.btnPlayPause.classList.toggle("is-running", state.playing);
    els.btnPlayPause.setAttribute("aria-label", state.playing ? "Pause simulation" : "Play simulation");
  }

  els.btnPlayPause.addEventListener("click", togglePlay);
  els.btnReset.addEventListener("click", () => {
    sim.reset();
    els.eventText.textContent = "Run clock reset to t = 0.0 s";
    els.eventBanner.classList.remove("is-alert");
    renderCharts();
  });
  els.btnHandover.addEventListener("click", () => {
    const delta = sim.triggerManualHandover();
    const sign = delta >= 0 ? "+" : "";
    els.eventText.textContent = `Manual handover triggered: ${sign}${delta.toFixed(0)} ms RTT step`;
    els.eventBanner.classList.add("is-alert");
  });

  els.btnCloseInsp.addEventListener("click", () => {
    dumbbell.selectedNodeId = null;
    handleSelectNode(null);
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  els.btnOpenRail.addEventListener("click", () => els.controlRail.classList.add("is-open"));
  els.btnCloseRail.addEventListener("click", () => els.controlRail.classList.remove("is-open"));

  els.btnCopyTc.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(els.tcPlanOutput.textContent);
      const orig = els.btnCopyTc.querySelector("span").textContent;
      els.btnCopyTc.querySelector("span").textContent = "Copied!";
      setTimeout(() => { els.btnCopyTc.querySelector("span").textContent = orig; }, 1400);
    } catch (_) {
      els.btnCopyTc.querySelector("span").textContent = "Select & Ctrl+C";
    }
  });

  // Dropzone wiring
  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); els.fileInput.click(); }
  });
  els.fileInput.addEventListener("change", (e) => handleFiles(e.target.files));
  els.dropzone.addEventListener("dragover", (e) => { e.preventDefault(); els.dropzone.classList.add("is-drag"); });
  els.dropzone.addEventListener("dragleave", () => els.dropzone.classList.remove("is-drag"));
  els.dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    els.dropzone.classList.remove("is-drag");
    handleFiles(e.dataTransfer.files);
  });
  els.btnClearLoaded.addEventListener("click", () => {
    loadedData = null;
    els.dataSourceBadge.className = "source-badge is-sim";
    els.dataSourceLabel.textContent = "Modeled Simulation";
    els.loadedStatus.hidden = true;
    els.loadedCharts.hidden = true;
    els.loadedSummaryWrap.hidden = true;
    els.emptyDataGuide.hidden = false;
    els.btnClearLoaded.hidden = true;
    els.fileInput.value = "";
    if (state.activeTab === "compare") renderCompareView();
  });

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    else if (e.key === "r" || e.key === "R") { els.btnReset.click(); }
    else if (e.key === "h" || e.key === "H") { els.btnHandover.click(); }
    else if (e.key === "Escape") { els.controlRail.classList.remove("is-open"); dumbbell.selectedNodeId = null; handleSelectNode(null); }
    else if (e.key === "1") switchTab("atlas");
    else if (e.key === "2") switchTab("compare");
    else if (e.key === "3") switchTab("data");
    else if (e.key === "4") switchTab("tc");
  });

  window.addEventListener("resize", () => {
    syncTabIndicator();
    dumbbell.resize();
    if (state.activeTab === "atlas") renderCharts();
    else if (state.activeTab === "compare") renderCompareView();
    else if (state.activeTab === "data" && loadedData) renderLoadedCharts();
  });

  // Warm-start ~16 seconds so the first rendered frame shows rich live curves + a 15 s handover!
  for (let i = 0; i < 130; i++) {
    sim.step(0.125);
    dumbbell.update(0.05, true, sim.getSnapshot());
  }

  syncLabels();
  syncTabIndicator();
  const initSnap = sim.getSnapshot();
  updateMetricsStrip(initSnap);
  renderCharts();

  // Main animation loop (throttled chart redraw ~8 Hz, dumbbell packets 60 fps, pauses when hidden)
  let lastFrameMs = performance.now();
  let chartAcc = 0;
  function tick(nowMs) {
    const rawDt = Math.min(0.05, (nowMs - lastFrameMs) / 1000);
    lastFrameMs = nowMs;

    if (!document.hidden && state.activeTab === "atlas") {
      if (state.playing) {
        const res = sim.step(rawDt * state.speed);
        if (res.handoverTriggered) {
          const sign = sim.lastHandoverDeltaMs >= 0 ? "+" : "";
          els.eventText.textContent = `15 s beam handover: ${sign}${sim.lastHandoverDeltaMs.toFixed(0)} ms RTT step`;
          els.eventBanner.classList.add("is-alert");
        } else if (sim.handoverFlash <= 0.05 && els.eventBanner.classList.contains("is-alert")) {
          els.eventBanner.classList.remove("is-alert");
          els.eventText.textContent = "Click any host or switch to inspect live socket / queue state";
        }
      }

      const snap = sim.getSnapshot();
      dumbbell.update(rawDt, state.playing, snap);
      dumbbell.draw(snap);

      chartAcc += rawDt;
      if (chartAcc >= 0.12) {
        chartAcc = 0;
        updateMetricsStrip(snap);
        renderCharts();
        if (state.selectedNode) updateInspector(snap);
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
