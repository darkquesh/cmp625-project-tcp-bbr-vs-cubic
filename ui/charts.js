/*
 * Crisp, fixed-scale DPR Canvas charts (Star Atlas palette).
 * Fixed-scale axis registration keeps every queue policy directly comparable.
 */
(function (global) {
  "use strict";

  const C = {
    grid: "rgba(242, 242, 233, 0.08)",
    axis: "rgba(242, 242, 233, 0.22)",
    label: "#93a4bc",
    ink: "#f2f2e9",
    cubic: "#ffb36b",
    bbr: "#6bd4ee",
    probe: "#92e0a6",
    drop: "#ff4d2e",
  };

  function prepCanvas(canvas) {
    const rect = canvas.parentElement.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return null;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    return { ctx, w: rect.width, h: rect.height };
  }

  function drawAxes(ctx, pad, w, h, yTicks, yMax, xLabels) {
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    ctx.font = "10.5px 'Cascadia Mono', monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";

    yTicks.forEach((tv) => {
      const y = pad.t + ph - (tv / yMax) * ph;
      ctx.strokeStyle = tv === 0 ? C.axis : C.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.fillStyle = C.label;
      ctx.fillText(String(tv), pad.l - 7, y);
    });

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    xLabels.forEach((xl) => {
      const x = pad.l + xl.u * pw;
      ctx.fillStyle = C.label;
      ctx.fillText(xl.text, x, pad.t + ph + 6);
    });
    return { pw, ph };
  }

  function plotLine(ctx, pad, pw, ph, points, xMax, yMax, color, width, dash) {
    if (points.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = "round";
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    points.forEach((p, idx) => {
      const x = pad.l + Math.max(0, Math.min(1, p.x / xMax)) * pw;
      const y = pad.t + ph - Math.max(0, Math.min(1, p.y / yMax)) * ph;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  }

  function drawHandoverMarkers(ctx, pad, pw, ph, xMax, dynamicDelay) {
    if (!dynamicDelay) return;
    ctx.save();
    ctx.strokeStyle = "rgba(255, 179, 107, 0.25)";
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1;
    [15, 30, 45].forEach((ts) => {
      if (ts > xMax) return;
      const x = pad.l + (ts / xMax) * pw;
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    });
    ctx.restore();
  }

  function drawThroughputChart(canvas, history, state, maxDurationS) {
    const info = prepCanvas(canvas);
    if (!info) return;
    const { ctx, w, h } = info;
    const pad = { l: 38, r: 14, t: 14, b: 24 };
    const xMax = maxDurationS || 60;
    const { pw, ph } = drawAxes(ctx, pad, w, h, [0, 12.5, 25, 37.5, 50], 50, [
      { u: 0, text: "0s" },
      { u: 0.25, text: "15s" },
      { u: 0.5, text: "30s" },
      { u: 0.75, text: "45s" },
      { u: 1, text: "60s" },
    ]);

    const ch = global.CMP625.CHANNELS[state.channel];
    drawHandoverMarkers(ctx, pad, pw, ph, xMax, ch.dynamicDelay);

    // 25 Mbps fair share reference
    plotLine(ctx, pad, pw, ph, [{ x: 0, y: 25 }, { x: xMax, y: 25 }], xMax, 50, "rgba(242,242,233,0.22)", 1.1, [5, 5]);

    // Mathis cap line under 0.5% loss
    if (ch.lossPct >= 0.4) {
      plotLine(ctx, pad, pw, ph, [{ x: 0, y: 5.71 }, { x: xMax, y: 5.71 }], xMax, 50, "rgba(255,77,46,0.55)", 1.2, [4, 3]);
      ctx.fillStyle = C.drop;
      ctx.font = "10px 'Cascadia Mono', monospace";
      ctx.textAlign = "right";
      ctx.fillText("Mathis cap ~5.7 Mbps", pad.l + pw - 2, pad.t + ph - (5.71 / 50) * ph - 10);
    }

    const pair = global.CMP625.flowPairMeta(state.traffic);
    plotLine(ctx, pad, pw, ph, history.map((d) => ({ x: d.t, y: d.f1 })), xMax, 50, pair.cc1 === "cubic" ? C.cubic : C.bbr, 2.1);
    plotLine(ctx, pad, pw, ph, history.map((d) => ({ x: d.t, y: d.f2 })), xMax, 50, pair.cc2 === "cubic" ? C.cubic : C.bbr, 2.1);
  }

  function drawRttChart(canvas, history, state, maxDurationS) {
    const info = prepCanvas(canvas);
    if (!info) return;
    const { ctx, w, h } = info;
    const pad = { l: 42, r: 14, t: 14, b: 24 };
    const xMax = maxDurationS || 60;
    const maxMeasured = history.reduce((m, d) => Math.max(m, d.bulkRtt || 0, d.probeRtt || 0, d.baseRtt || 0), 70);
    const yMax = maxMeasured > 140 ? 280 : maxMeasured > 80 ? 150 : 75;
    const yTicks = yMax === 280 ? [0, 70, 140, 210, 280] : yMax === 150 ? [0, 50, 100, 150] : [0, 25, 50, 75];

    const { pw, ph } = drawAxes(ctx, pad, w, h, yTicks, yMax, [
      { u: 0, text: "0s" },
      { u: 0.25, text: "15s" },
      { u: 0.5, text: "30s" },
      { u: 0.75, text: "45s" },
      { u: 1, text: "60s" },
    ]);

    const ch = global.CMP625.CHANNELS[state.channel];
    drawHandoverMarkers(ctx, pad, pw, ph, xMax, ch.dynamicDelay);

    // Full 0-60 s scheduled empty-link orbit preview (faint dashed) + live measured curves
    const fullOrbit = [];
    for (let ts = 0; ts <= xMax; ts += 0.5) {
      fullOrbit.push({ x: ts, y: global.CMP625.scheduledOneWayMs(ts, ch.dynamicDelay) * 2 });
    }
    plotLine(ctx, pad, pw, ph, fullOrbit, xMax, yMax, "rgba(242,242,233,0.34)", 1.3, [5, 4]);
    // Bulk TCP RTT
    plotLine(ctx, pad, pw, ph, history.map((d) => ({ x: d.t, y: d.bulkRtt })), xMax, yMax, C.cubic, 1.9);
    // Interactive sparse probe RTT
    plotLine(ctx, pad, pw, ph, history.map((d) => ({ x: d.t, y: d.probeRtt })), xMax, yMax, C.probe, 2.0);
  }

  function drawCdfChart(canvas, drttSamples) {
    const info = prepCanvas(canvas);
    if (!info) return;
    const { ctx, w, h } = info;
    const pad = { l: 40, r: 14, t: 14, b: 24 };
    const maxVal = drttSamples.length ? Math.max(20, Math.ceil(Math.max(...drttSamples) / 20) * 20) : 40;
    const xMax = Math.min(260, Math.max(20, maxVal));
    const { pw, ph } = drawAxes(ctx, pad, w, h, [0, 0.25, 0.5, 0.75, 1], 1, [
      { u: 0, text: "0ms" },
      { u: 0.5, text: `${Math.round(xMax / 2)}ms` },
      { u: 1, text: `${Math.round(xMax)}ms` },
    ]);

    if (!drttSamples.length) return;
    const sorted = drttSamples.slice().sort((a, b) => a - b);
    const pts = sorted.map((v, i) => ({ x: v, y: (i + 1) / sorted.length }));
    plotLine(ctx, pad, pw, ph, pts, xMax, 1, C.probe, 2.2);

    // Highlight p99
    const p99 = global.CMP625.percentile(sorted, 99);
    const x99 = pad.l + Math.min(1, p99 / xMax) * pw;
    ctx.strokeStyle = "rgba(255, 77, 46, 0.55)";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x99, pad.t);
    ctx.lineTo(x99, pad.t + ph);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = C.drop;
    ctx.font = "10px 'Cascadia Mono', monospace";
    ctx.textAlign = x99 > pad.l + pw - 70 ? "right" : "left";
    ctx.fillText(`p99 ${p99.toFixed(1)} ms`, x99 + (x99 > pad.l + pw - 70 ? -4 : 4), pad.t + 10);
  }

  function drawBacklogChart(canvas, history, state, maxDurationS) {
    const info = prepCanvas(canvas);
    if (!info) return;
    const { ctx, w, h } = info;
    const pad = { l: 46, r: 14, t: 14, b: 24 };
    const xMax = maxDurationS || 60;
    const q = global.CMP625.QUEUES[state.queue];
    const yMax = q.name === "pfifo_1000" ? 1600 : 280;
    const yTicks = yMax === 1600 ? [0, 400, 800, 1200, 1600] : [0, 70, 140, 210, 280];

    const { pw, ph } = drawAxes(ctx, pad, w, h, yTicks, yMax, [
      { u: 0, text: "0s" },
      { u: 0.25, text: "15s" },
      { u: 0.5, text: "30s" },
      { u: 0.75, text: "45s" },
      { u: 1, text: "60s" },
    ]);

    // 1x BDP reference (213.6 KiB)
    plotLine(ctx, pad, pw, ph, [{ x: 0, y: 213.6 }, { x: xMax, y: 213.6 }], xMax, yMax, "rgba(107,212,238,0.45)", 1.2, [5, 4]);
    ctx.fillStyle = C.bbr;
    ctx.font = "10px 'Cascadia Mono', monospace";
    ctx.textAlign = "right";
    ctx.fillText("1× BDP (219 KB)", pad.l + pw - 2, pad.t + ph - (213.6 / yMax) * ph - 10);

    plotLine(ctx, pad, pw, ph, history.map((d) => ({ x: d.t, y: d.backlogKb })), xMax, yMax, C.cubic, 2.1);
  }

  function drawCompareShareChart(canvas, rows) {
    const info = prepCanvas(canvas);
    if (!info) return;
    const { ctx, w, h } = info;
    const pad = { l: 42, r: 16, t: 18, b: 48 };
    const { pw, ph } = drawAxes(ctx, pad, w, h, [0, 25, 50], 50, []);

    const slot = pw / rows.length;
    const bw = Math.min(28, slot * 0.3);

    rows.forEach((r, idx) => {
      const cx = pad.l + idx * slot + slot * 0.5;
      const h1 = (r.cubic / 50) * ph;
      const h2 = (r.bbr / 50) * ph;

      ctx.fillStyle = C.cubic;
      ctx.fillRect(cx - bw - 2, pad.t + ph - h1, bw, h1);
      ctx.fillStyle = C.bbr;
      ctx.fillRect(cx + 2, pad.t + ph - h2, bw, h2);

      ctx.fillStyle = C.label;
      ctx.font = "10px 'Public Sans', sans-serif";
      ctx.textAlign = "center";
      const short = r.label.replace("HTB + ", "").replace(" · ", " ");
      ctx.fillText(short, cx, pad.t + ph + 10);
      ctx.fillStyle = C.ink;
      ctx.font = "600 10px 'Cascadia Mono', monospace";
      ctx.fillText(`J=${r.j.toFixed(2)}`, cx, pad.t + ph + 26);
    });

    // 25 Mbps fair-share guide
    plotLine(ctx, pad, pw, ph, [{ x: 0, y: 25 }, { x: 1, y: 25 }], 1, 50, "rgba(242,242,233,0.28)", 1.1, [5, 5]);
  }

  function drawCompareLatencyChart(canvas, rows) {
    const info = prepCanvas(canvas);
    if (!info) return;
    const { ctx, w, h } = info;
    const pad = { l: 42, r: 16, t: 18, b: 48 };
    const { pw, ph } = drawAxes(ctx, pad, w, h, [0, 50, 100, 150, 200, 250], 250, []);

    const slot = pw / rows.length;
    const bw = Math.min(28, slot * 0.3);

    rows.forEach((r, idx) => {
      const cx = pad.l + idx * slot + slot * 0.5;
      const h95 = Math.min(ph, (r.drttP95 / 250) * ph);
      const h99 = Math.min(ph, (r.drttP99 / 250) * ph);

      ctx.fillStyle = "rgba(146, 224, 166, 0.72)";
      ctx.fillRect(cx - bw - 2, pad.t + ph - h95, bw, h95);
      ctx.fillStyle = r.drttP99 > 60 ? C.drop : C.probe;
      ctx.fillRect(cx + 2, pad.t + ph - h99, bw, h99);

      ctx.fillStyle = C.label;
      ctx.font = "10px 'Public Sans', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(r.label.replace("HTB + ", "").replace(" · ", " "), cx, pad.t + ph + 10);
      ctx.fillStyle = C.ink;
      ctx.font = "600 10px 'Cascadia Mono', monospace";
      ctx.fillText(`${r.drttP99.toFixed(0)}ms`, cx, pad.t + ph + 26);
    });
  }

  global.CMP625Charts = {
    drawThroughputChart,
    drawRttChart,
    drawCdfChart,
    drawBacklogChart,
    drawCompareShareChart,
    drawCompareLatencyChart,
  };
})(window);
