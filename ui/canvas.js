/*
 * Star Atlas Orbital Dumbbell Renderer (High-DPI HTML5 Canvas)
 *
 * Signature visual moment:
 *   - Faint polar celestial rings & static starfield (cached offscreen for 60 fps)
 *   - Real orbiting LEO satellite sweeping above the netem highway in sync with t % 60
 *   - Expanding night-vision amber crosshair reticle on S2 at every 15 s handover
 *   - Toll Booth (S1 -> S2) morphs smoothly between 1 FIFO checkout line (with
 *     diagonal saturation hatch) and 3 isolated FQ-CoDel / CAKE lanes (express lane for probe)
 *   - Magnitude-scaled packet dots (tiny mint probe, medium-large amber/sky bulk)
 *     plus faint hollow ACK dots traveling back on S2 -> S1 (0% loss)
 *   - Coral drop arcs peel off when packets overflow or hit forward random loss
 */
(function (global) {
  "use strict";

  const COLORS = {
    sky: "#0a1224",
    indigo: "#121f38",
    chartLine: "#273b58",
    stardust: "#f2f2e9",
    fog: "#8fa2bd",
    cubic: "#ffb36b",
    bbr: "#6bd4ee",
    probe: "#92e0a6",
    drop: "#ff4d2e",
  };

  function bezierPt(p0, p1, p2, p3, u) {
    const mu = 1 - u;
    const x = mu * mu * mu * p0.x + 3 * mu * mu * u * p1.x + 3 * mu * u * u * p2.x + u * u * u * p3.x;
    const y = mu * mu * mu * p0.y + 3 * mu * mu * u * p1.y + 3 * mu * u * u * p2.y + u * u * u * p3.y;
    return { x, y };
  }

  class DumbbellRenderer {
    constructor(canvas, sim, opts) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.sim = sim;
      this.onSelectNode = (opts && opts.onSelectNode) || function () {};
      this.reducedMotion = !!(opts && opts.reducedMotion);

      this.width = 1100;
      this.height = 360;
      this.dpr = 1;
      this.selectedNodeId = null;
      this.hoveredNodeId = null;

      // Packet entities (forward bulk/probe, return ACKs, drop sparks)
      this.packets = [];
      this.drops = [];
      this.spawnAcc1 = 0;
      this.spawnAcc2 = 0;
      this.spawnAccProbe = 0;
      this.spawnAccAck = 0;

      // Smooth morph scalar: 0 = FIFO single line, 1 = 3 isolated AQM lanes
      this.laneMorph = sim.state.queue === "fq_codel" || sim.state.queue === "cake_flows_100ms" ? 1 : 0;

      // Offscreen cached starfield + polar grid layer
      this.bgCanvas = document.createElement("canvas");
      this.nodes = [];
      this.resize();
      this._bindEvents();
    }

    setReducedMotion(flag) {
      this.reducedMotion = !!flag;
    }

    _bindEvents() {
      this.canvas.addEventListener("click", (e) => {
        const hit = this._hitTest(e);
        this.selectedNodeId = hit ? hit.id : null;
        this.onSelectNode(this.selectedNodeId);
      });

      this.canvas.addEventListener("mousemove", (e) => {
        const hit = this._hitTest(e);
        this.hoveredNodeId = hit ? hit.id : null;
        this.canvas.style.cursor = hit ? "pointer" : "default";
      });

      this.canvas.addEventListener("mouseleave", () => {
        this.hoveredNodeId = null;
      });
    }

    _hitTest(e) {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      for (let i = 0; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        const dx = x - n.x;
        const dy = y - n.y;
        if (Math.abs(dx) <= n.hw && Math.abs(dy) <= n.hh) return n;
      }
      return null;
    }

    resize() {
      const rect = this.canvas.parentElement.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      this.width = rect.width;
      this.height = rect.height;
      this.dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
      this._computeLayout();
      this._cacheBackground();
    }

    _computeLayout() {
      const w = this.width;
      const h = this.height;
      const compact = w < 580;
      const cy = h * 0.54;

      const xHostL = compact ? 38 : Math.max(88, w * 0.088);
      const xS1 = compact ? w * 0.285 : w * 0.265;
      const xS2 = compact ? w * 0.705 : w * 0.665;
      const xHostR = compact ? w - 38 : Math.min(w - 92, w * 0.905);

      const ySpread = Math.min(96, h * 0.275);
      const hwHost = compact ? 30 : 66;
      const hwSw = compact ? 20 : 36;

      this.geom = {
        cy,
        xHostL, xS1, xS2, xHostR, ySpread,
        qLeft: xS1 + hwSw + (compact ? 10 : 26),
        qRight: xS2 - hwSw - (compact ? 10 : 26),
        qCenterY: cy,
        compact,
      };

      this.nodes = [
        { id: "h1", x: xHostL, y: cy - ySpread, hw: hwHost, hh: 22, label: "H1", sub: "CUBIC", color: COLORS.cubic, kind: "host" },
        { id: "h2", x: xHostL, y: cy, hw: hwHost, hh: 22, label: "H2", sub: "BBRv1", color: COLORS.bbr, kind: "host" },
        { id: "h3", x: xHostL, y: cy + ySpread, hw: hwHost, hh: 22, label: "H3", sub: "Probe", color: COLORS.probe, kind: "host" },
        { id: "s1", x: xS1, y: cy, hw: hwSw, hh: 30, label: "S1", sub: "Queue", color: COLORS.stardust, kind: "switch" },
        { id: "s2", x: xS2, y: cy, hw: hwSw, hh: 30, label: "S2", sub: "netem", color: COLORS.cubic, kind: "switch" },
        { id: "h4", x: xHostR, y: cy - ySpread * 0.56, hw: hwHost, hh: 22, label: "H4", sub: "Sink", color: COLORS.stardust, kind: "host" },
        { id: "h5", x: xHostR, y: cy + ySpread * 0.62, hw: hwHost, hh: 22, label: "H5", sub: "Echo", color: COLORS.probe, kind: "host" },
      ];
    }

    _cacheBackground() {
      const w = this.width;
      const h = this.height;
      this.bgCanvas.width = Math.round(w * this.dpr);
      this.bgCanvas.height = Math.round(h * this.dpr);
      const ctx = this.bgCanvas.getContext("2d");
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

      // Deep Star Atlas vignette
      const grad = ctx.createRadialGradient(w * 0.52, h * 0.48, 20, w * 0.52, h * 0.48, Math.max(w, h) * 0.72);
      grad.addColorStop(0, "#142240");
      grad.addColorStop(0.55, "#0d1629");
      grad.addColorStop(1, "#080e1c");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Polar celestial rings centered on the S1-S2 axis
      const cx = (this.geom.xS1 + this.geom.xS2) * 0.5;
      const cy = this.geom.cy;
      ctx.strokeStyle = "rgba(242, 242, 233, 0.055)";
      ctx.lineWidth = 1;
      [110, 200, 310, 440].forEach((r) => {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
      });

      // Subtle crosshair coordinate ticks
      ctx.strokeStyle = "rgba(242, 242, 233, 0.045)";
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(w, cy);
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, h);
      ctx.stroke();

      // Static seeded background starfield dust (no distraction)
      let seed = 4219;
      const rand = () => {
        seed = (seed * 16807) % 2147483647;
        return (seed - 1) / 2147483646;
      };
      for (let i = 0; i < 110; i++) {
        const sx = rand() * w;
        const sy = rand() * h;
        const r = rand() < 0.14 ? 1.4 : 0.75;
        const alpha = 0.09 + rand() * 0.22;
        ctx.fillStyle = rand() < 0.12
          ? `rgba(255, 198, 128, ${alpha.toFixed(3)})`
          : `rgba(242, 242, 233, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    _flowColor(flowIdx) {
      const pair = global.CMP625.flowPairMeta(this.sim.state.traffic);
      if (flowIdx === 0) return pair.cc1 === "cubic" ? COLORS.cubic : COLORS.bbr;
      if (flowIdx === 1) return pair.cc2 === "cubic" ? COLORS.cubic : COLORS.bbr;
      return COLORS.probe;
    }

    _spawnPacket(flowIdx, snap) {
      const maxPkts = 96;
      if (this.packets.length > maxPkts) return;
      const ch = global.CMP625.CHANNELS[this.sim.state.channel];
      const q = global.CMP625.QUEUES[this.sim.state.queue];

      // Determine whether this packet will be dropped at S1 (overflow/AQM) or S2 (netem random loss)
      const qRatio = Math.min(1, snap.backlogBytes / Math.max(1, q.capacityBytes));
      let willDropAt = null;
      if (flowIdx < 2) {
        const aqmp = q.isAqm && qRatio > 0.35 ? 0.045 : 0;
        const overflowP = !q.isAqm && qRatio > 0.8 ? 0.08 : 0;
        // Scale low visual packet count so 0.5% weather drops remain visible on projector
        const visualLossP = ch.lossPct >= 0.4 ? 0.09 : ch.lossPct > 0 ? 0.012 : 0;
        if (Math.random() < aqmp + overflowP) willDropAt = "s1";
        else if (Math.random() < visualLossP) willDropAt = "s2";
      } else if (ch.lossPct >= 0.4 && Math.random() < 0.03) {
        willDropAt = "s2";
      }

      this.packets.push({
        flow: flowIdx, // 0=H1, 1=H2, 2=H3 probe, 3=ACK reverse
        u: 0, // 0..1 across total path (3 stages: 0..0.28 access, 0.28..0.68 toll booth, 0.68..1.0 highway)
        willDropAt,
        jitterY: (Math.random() - 0.5) * 3.0,
      });
    }

    update(dtS, isPlaying, snap) {
      const targetMorph = global.CMP625.QUEUES[this.sim.state.queue].isAqm ? 1 : 0;
      if (this.reducedMotion) {
        this.laneMorph = targetMorph;
      } else {
        this.laneMorph += (targetMorph - this.laneMorph) * Math.min(1, dtS * 6.5);
      }

      if (!isPlaying) return;

      const motionScale = this.reducedMotion ? 0.45 : 1.0;

      // Spawn rates visually proportional to each flow's throughput
      const rate1 = Math.max(0.5, (snap.f1Mbps / 50) * 14) * motionScale;
      const rate2 = snap.flow2Active ? Math.max(0.5, (snap.f2Mbps / 50) * 14) * motionScale : 0;
      const rateProbe = 2.4 * motionScale;
      const rateAck = Math.max(0.6, ((snap.f1Mbps + snap.f2Mbps) / 50) * 6.5) * motionScale;

      this.spawnAcc1 += dtS * rate1;
      this.spawnAcc2 += dtS * rate2;
      this.spawnAccProbe += dtS * rateProbe;
      this.spawnAccAck += dtS * rateAck;

      while (this.spawnAcc1 >= 1) { this.spawnAcc1 -= 1; this._spawnPacket(0, snap); }
      while (this.spawnAcc2 >= 1) { this.spawnAcc2 -= 1; this._spawnPacket(1, snap); }
      while (this.spawnAccProbe >= 1) { this.spawnAccProbe -= 1; this._spawnPacket(2, snap); }
      while (this.spawnAccAck >= 1) { this.spawnAccAck -= 1; this._spawnPacket(3, snap); }

      const q = global.CMP625.QUEUES[this.sim.state.queue];
      const qFill = Math.min(1, snap.backlogBytes / Math.max(1, q.capacityBytes));
      // Delay factor stretches highway traversal time visually when LEO RTT rises
      const highwaySpeed = Math.max(0.32, Math.min(1.4, 35 / Math.max(12, snap.baseRttMs)));
      const queueSlowdown = q.isAqm ? 0.85 : Math.max(0.28, 1.05 - qFill * 0.72);

      const keep = [];
      for (let i = 0; i < this.packets.length; i++) {
        const p = this.packets[i];
        let speed = 0.62;
        if (p.flow === 3) {
          speed = 0.62 * highwaySpeed;
        } else if (p.u >= 0.28 && p.u <= 0.68) {
          // Sparse express lane for probe inside FQ-CoDel / CAKE
          speed = p.flow === 2 && q.isAqm ? 0.92 : 0.66 * queueSlowdown;
        } else if (p.u > 0.68) {
          speed = 0.68 * highwaySpeed;
        }

        p.u += dtS * speed * motionScale;

        if (p.willDropAt === "s1" && p.u >= 0.44) {
          const pos = this._packetPos(p);
          this.drops.push({ x: pos.x, y: pos.y, vx: -18 + Math.random() * 36, vy: -42, age: 0, maxAge: 0.9 });
          continue;
        }
        if (p.willDropAt === "s2" && p.u >= 0.84) {
          const pos = this._packetPos(p);
          this.drops.push({ x: pos.x, y: pos.y, vx: 12 + Math.random() * 26, vy: -38, age: 0, maxAge: 0.95 });
          continue;
        }
        if (p.u < 1.0) keep.push(p);
      }
      this.packets = keep;

      const aliveDrops = [];
      for (let i = 0; i < this.drops.length; i++) {
        const d = this.drops[i];
        d.age += dtS;
        if (d.age < d.maxAge) {
          d.x += d.vx * dtS;
          d.y += d.vy * dtS;
          d.vy += 120 * dtS;
          aliveDrops.push(d);
        }
      }
      this.drops = aliveDrops;
    }

    _laneOffsetY(flowIdx) {
      // Morph from 0 (single FIFO line) -> [-20, 0, +20] (3 separated AQM lanes)
      const target = flowIdx === 0 ? -20 : flowIdx === 1 ? 0 : 20;
      return target * this.laneMorph;
    }

    _packetPos(p) {
      const g = this.geom;
      const nH1 = this.nodes[0];
      const nH2 = this.nodes[1];
      const nH3 = this.nodes[2];
      const nS1 = this.nodes[3];
      const nS2 = this.nodes[4];
      const nH4 = this.nodes[5];
      const nH5 = this.nodes[6];

      if (p.flow === 3) {
        // Reverse ACK along lower highway path S2 -> S1
        const x = g.xS2 - p.u * (g.xS2 - g.xS1);
        const y = g.cy + 44;
        return { x, y };
      }

      const src = p.flow === 0 ? nH1 : p.flow === 1 ? nH2 : nH3;
      const dst = p.flow === 2 ? nH5 : nH4;

      if (p.u < 0.28) {
        const lu = p.u / 0.28;
        return bezierPt(
          { x: src.x + src.hw, y: src.y },
          { x: src.x + src.hw + 58, y: src.y },
          { x: nS1.x - nS1.hw - 58, y: nS1.y },
          { x: nS1.x - nS1.hw, y: nS1.y },
          lu
        );
      }
      if (p.u <= 0.68) {
        const lu = (p.u - 0.28) / 0.40;
        const x = g.qLeft + lu * (g.qRight - g.qLeft);
        const y = g.cy + this._laneOffsetY(p.flow) + (1 - this.laneMorph) * p.jitterY;
        return { x, y };
      }
      const lu = (p.u - 0.68) / 0.32;
      return bezierPt(
        { x: nS2.x + nS2.hw, y: nS2.y },
        { x: nS2.x + nS2.hw + 56, y: nS2.y },
        { x: dst.x - dst.hw - 56, y: dst.y },
        { x: dst.x - dst.hw, y: dst.y },
        lu
      );
    }

    draw(snap) {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const g = this.geom;
      const q = global.CMP625.QUEUES[this.sim.state.queue];
      const ch = global.CMP625.CHANNELS[this.sim.state.channel];

      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.drawImage(this.bgCanvas, 0, 0, w, h);

      // 1. Access links H1/H2/H3 -> S1
      const nH1 = this.nodes[0], nH2 = this.nodes[1], nH3 = this.nodes[2];
      const nS1 = this.nodes[3], nS2 = this.nodes[4];
      const nH4 = this.nodes[5], nH5 = this.nodes[6];

      const drawLink = (p0, p1, p2, p3, color, width, dash) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        if (dash) ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
        ctx.stroke();
        ctx.restore();
      };

      drawLink({ x: nH1.x + nH1.hw, y: nH1.y }, { x: nH1.x + nH1.hw + 58, y: nH1.y }, { x: nS1.x - nS1.hw - 58, y: nS1.y }, { x: nS1.x - nS1.hw, y: nS1.y }, "rgba(255,179,107,0.34)", 2.2);
      drawLink({ x: nH2.x + nH2.hw, y: nH2.y }, { x: nH2.x + nH2.hw + 58, y: nH2.y }, { x: nS1.x - nS1.hw - 58, y: nS1.y }, { x: nS1.x - nS1.hw, y: nS1.y }, "rgba(107,212,238,0.34)", 2.2);
      drawLink({ x: nH3.x + nH3.hw, y: nH3.y }, { x: nH3.x + nH3.hw + 58, y: nH3.y }, { x: nS1.x - nS1.hw - 58, y: nS1.y }, { x: nS1.x - nS1.hw, y: nS1.y }, "rgba(146,224,166,0.34)", 1.8, [5, 4]);

      // Forward highway links S2 -> H4 & H5
      drawLink({ x: nS2.x + nS2.hw, y: nS2.y }, { x: nS2.x + nS2.hw + 56, y: nS2.y }, { x: nH4.x - nH4.hw - 56, y: nH4.y }, { x: nH4.x - nH4.hw, y: nH4.y }, "rgba(242,242,233,0.32)", 3.2);
      drawLink({ x: nS2.x + nS2.hw, y: nS2.y }, { x: nS2.x + nS2.hw + 56, y: nS2.y }, { x: nH5.x - nH5.hw - 56, y: nH5.y }, { x: nH5.x - nH5.hw, y: nH5.y }, "rgba(146,224,166,0.30)", 2.0, [5, 4]);

      // Reverse ACK rail (S2 -> S1)
      ctx.save();
      ctx.strokeStyle = "rgba(143, 162, 189, 0.28)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.moveTo(g.xS1, g.cy + 44);
      ctx.lineTo(g.xS2, g.cy + 44);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = "rgba(143, 162, 189, 0.84)";
      ctx.font = g.compact ? "9.5px 'Public Sans', system-ui, sans-serif" : "10.5px 'Public Sans', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(g.compact ? `ACK · ${snap.owdMs.toFixed(1)} ms` : `Reverse ACK path · ${snap.owdMs.toFixed(1)} ms (0% loss)`, (g.xS1 + g.xS2) * 0.5, g.cy + 61);

      // 2. Toll Booth Queue Box (S1 -> S2)
      const qX = g.qLeft - 10;
      const qW = g.qRight - g.qLeft + 20;
      const boxH = 38 + 38 * this.laneMorph; // smoothly expands from FIFO (38) -> AQM (76)
      const qY = g.cy - boxH * 0.5;

      // Connector stubs
      ctx.strokeStyle = "rgba(242, 242, 233, 0.35)";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(nS1.x + nS1.hw, g.cy);
      ctx.lineTo(qX, g.cy);
      ctx.moveTo(qX + qW, g.cy);
      ctx.lineTo(nS2.x - nS2.hw, g.cy);
      ctx.stroke();

      ctx.fillStyle = "rgba(10, 17, 34, 0.88)";
      ctx.strokeStyle = q.isAqm ? "rgba(107, 212, 238, 0.45)" : "rgba(255, 179, 107, 0.45)";
      ctx.lineWidth = 1.3;
      this._roundRect(ctx, qX, qY, qW, boxH, 7);
      ctx.fill();
      ctx.stroke();

      // Queue fill bar + diagonal hatch when saturated (> 55%)
      const qFill = Math.min(1, snap.backlogBytes / Math.max(1, q.capacityBytes));
      const fillW = Math.max(0, (qW - 4) * qFill);
      if (fillW > 2) {
        ctx.save();
        this._roundRect(ctx, qX + 2, qY + 2, qW - 4, boxH - 4, 5);
        ctx.clip();
        ctx.fillStyle = qFill > 0.72
          ? "rgba(255, 77, 46, 0.16)"
          : q.isAqm
            ? "rgba(107, 212, 238, 0.08)"
            : "rgba(255, 179, 107, 0.12)";
        ctx.fillRect(qX + 2, qY + 2, fillW, boxH - 4);

        // Diagonal hatch density marks heavy load / congestion without relying on color alone
        if (qFill > 0.52) {
          ctx.strokeStyle = qFill > 0.75 ? "rgba(255, 77, 46, 0.28)" : "rgba(255, 179, 107, 0.2)";
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          for (let hx = qX - boxH; hx < qX + fillW + boxH; hx += 10) {
            ctx.moveTo(hx, qY + boxH);
            ctx.lineTo(hx + boxH, qY);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // Smooth AQM lane dividers
      if (this.laneMorph > 0.06) {
        ctx.save();
        ctx.globalAlpha = this.laneMorph * 0.55;
        ctx.strokeStyle = "rgba(242, 242, 233, 0.22)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        [-10, 10].forEach((dy) => {
          ctx.beginPath();
          ctx.moveTo(qX + 8, g.cy + dy);
          ctx.lineTo(qX + qW - 8, g.cy + dy);
          ctx.stroke();
        });
        ctx.restore();
      }

      // Toll Booth title
      ctx.fillStyle = COLORS.stardust;
      ctx.font = "600 11.5px 'Public Sans', system-ui, sans-serif";
      ctx.textAlign = "center";
      const qLabel = g.compact
        ? `50M · ${q.label.replace("HTB + ", "")}`
        : q.kind === "cake"
          ? `Toll Booth · 50 Mbps · CAKE (${this.sim.state.cakeIso}, rtt ${this.sim.state.cakeRttMs} ms)`
          : `Toll Booth · 50 Mbps · ${q.label}`;
      ctx.fillText(qLabel, (g.qLeft + g.qRight) * 0.5, qY - 12);

      // 3. Orbiting LEO Satellite Arc above S2 -> H4/H5 highway
      const arcStartX = nS2.x - 10;
      const arcEndX = nH4.x - 10;
      const arcMidX = (arcStartX + arcEndX) * 0.5;
      const arcPeakY = Math.max(24, g.cy - g.ySpread - 46);
      const arcBaseY = Math.max(66, g.cy - g.ySpread + 6);

      ctx.save();
      ctx.strokeStyle = "rgba(255, 179, 107, 0.34)";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 5]);
      ctx.beginPath();
      ctx.moveTo(arcStartX, arcBaseY);
      ctx.quadraticCurveTo(arcMidX, arcPeakY, arcEndX, arcBaseY);
      ctx.stroke();
      ctx.restore();

      const orbitU = (snap.t % 60) / 60;
      const satX = (1 - orbitU) * (1 - orbitU) * arcStartX + 2 * (1 - orbitU) * orbitU * arcMidX + orbitU * orbitU * arcEndX;
      const satY = (1 - orbitU) * (1 - orbitU) * arcBaseY + 2 * (1 - orbitU) * orbitU * arcPeakY + orbitU * orbitU * arcBaseY;

      // Faint beam down to S2
      ctx.strokeStyle = "rgba(255, 179, 107, 0.14)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(satX, satY);
      ctx.lineTo(nS2.x, nS2.y - nS2.hh);
      ctx.stroke();

      // Satellite glyph (solar wings + core)
      ctx.save();
      ctx.translate(satX, satY);
      ctx.fillStyle = COLORS.cubic;
      ctx.fillRect(-10, -2.5, 6, 5);
      ctx.fillRect(4, -2.5, 6, 5);
      ctx.fillStyle = COLORS.stardust;
      ctx.beginPath();
      ctx.arc(0, 0, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = COLORS.fog;
      ctx.font = "10.5px 'Public Sans', system-ui, sans-serif";
      ctx.textAlign = "center";
      const lossTxt = ch.lossPct > 0 ? `${ch.lossPct}% loss` : "0% loss";
      ctx.fillText(
        g.compact
          ? `LEO · ${snap.baseRttMs.toFixed(0)} ms RTT · ${lossTxt}`
          : `LEO Highway · ${snap.owdMs.toFixed(1)} ms/dir (${snap.baseRttMs.toFixed(1)} ms RTT) · ${lossTxt}`,
        g.compact ? Math.min(w - 72, Math.max(72, arcMidX - 18)) : arcMidX,
        Math.max(16, arcPeakY - 2)
      );

      // 4. Expanding Amber Handover Target Reticle around S2
      if (this.sim.handoverFlash > 0.01) {
        const f = this.sim.handoverFlash;
        const r = 36 + (1 - f) * 78;
        ctx.save();
        ctx.strokeStyle = `rgba(255, 77, 46, ${(f * 0.85).toFixed(3)})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(nS2.x, nS2.y, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 179, 107, ${(f * 0.65).toFixed(3)})`;
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(nS2.x, nS2.y, r * 0.68, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        const delta = this.sim.lastHandoverDeltaMs;
        const sign = delta >= 0 ? "+" : "";
        ctx.fillStyle = `rgba(255, 179, 107, ${Math.min(1, f * 1.3).toFixed(3)})`;
        ctx.font = "600 11px 'Cascadia Mono', monospace";
        ctx.textAlign = "center";
        ctx.fillText(`HANDOVER ${sign}${delta.toFixed(0)} ms RTT`, nS2.x, nS2.y - nS2.hh - 14);
      }

      // 5. Animated Packet Dots (Magnitude-scaled)
      for (let i = 0; i < this.packets.length; i++) {
        const p = this.packets[i];
        const pos = this._packetPos(p);
        if (p.flow === 3) {
          ctx.strokeStyle = "rgba(180, 198, 222, 0.52)";
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, 2.7, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          const col = this._flowColor(p.flow);
          const radius = p.flow === 2 ? 3.2 : 5.0;
          // Subtle glow halo
          ctx.fillStyle = p.flow === 2 ? "rgba(146,224,166,0.22)" : p.flow === 0 ? "rgba(255,179,107,0.20)" : "rgba(107,212,238,0.20)";
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, radius + 3.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 6. Coral Packet Drop Sparks
      for (let i = 0; i < this.drops.length; i++) {
        const d = this.drops[i];
        const alpha = Math.max(0, 1 - d.age / d.maxAge);
        ctx.fillStyle = `rgba(255, 77, 46, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(d.x, d.y, 4.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = `rgba(255, 77, 46, ${(alpha * 0.7).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(d.x, d.y, 4.2 + d.age * 18, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 7. Hosts & Switches
      const pair = global.CMP625.flowPairMeta(this.sim.state.traffic);
      this.nodes.forEach((n) => {
        const isSel = n.id === this.selectedNodeId;
        const isHov = n.id === this.hoveredNodeId;
        let sub = n.sub;
        let border = COLORS.chartLine;
        if (n.id === "h1") { sub = `${pair.label1} · ${snap.f1Mbps.toFixed(1)} M`; border = pair.cc1 === "cubic" ? COLORS.cubic : COLORS.bbr; }
        if (n.id === "h2") {
          sub = snap.flow2Active ? `${pair.label2} · ${snap.f2Mbps.toFixed(1)} M` : `${pair.label2} · waits t=20s`;
          border = pair.cc2 === "cubic" ? COLORS.cubic : COLORS.bbr;
        }
        if (n.id === "h3") { sub = "20 Hz · 64 B"; border = COLORS.probe; }
        if (n.id === "h4") { sub = `${(snap.f1Mbps + snap.f2Mbps).toFixed(1)} M rx`; border = "rgba(242,242,233,0.4)"; }
        if (n.id === "h5") { sub = "UDP Echo"; border = COLORS.probe; }
        if (n.id === "s1") { sub = "Toll Booth"; border = COLORS.stardust; }
        if (n.id === "s2") { sub = "netem"; border = this.sim.handoverFlash > 0.1 ? COLORS.drop : COLORS.cubic; }

        ctx.save();
        ctx.fillStyle = isSel ? "#1b2e52" : isHov ? "#182947" : "#111c34";
        ctx.strokeStyle = isSel ? COLORS.drop : border;
        ctx.lineWidth = isSel || isHov ? 2.0 : 1.3;
        this._roundRect(ctx, n.x - n.hw, n.y - n.hh, n.hw * 2, n.hh * 2, n.kind === "switch" ? 10 : 7);
        ctx.fill();
        ctx.stroke();

        // Crosshair anchor on selected node (Star Atlas reticle)
        if (isSel) {
          ctx.strokeStyle = COLORS.drop;
          ctx.lineWidth = 1.2;
          const r = n.hw + 6;
          ctx.beginPath();
          ctx.moveTo(n.x - r, n.y); ctx.lineTo(n.x - n.hw - 1, n.y);
          ctx.moveTo(n.x + n.hw + 1, n.y); ctx.lineTo(n.x + r, n.y);
          ctx.stroke();
        }

        ctx.fillStyle = COLORS.stardust;
        ctx.font = "600 12.5px 'Public Sans', system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(n.label, n.x, n.y - 3);
        ctx.fillStyle = border === COLORS.stardust ? COLORS.fog : border;
        ctx.font = "500 10.5px 'Cascadia Mono', monospace";
        ctx.fillText(g.compact ? n.sub.split(" ")[0] : sub, n.x, n.y + 13);
        ctx.restore();
      });

      // Subtle ProbeRTT tag near H2/H1 if active
      if (snap.inProbeRtt && (pair.cc1 === "bbr" || pair.cc2 === "bbr")) {
        ctx.fillStyle = COLORS.bbr;
        ctx.font = "600 10.5px 'Cascadia Mono', monospace";
        ctx.textAlign = "left";
        ctx.fillText("BBRv1 ProbeRTT · draining queue", 16, h - 14);
      }
    }

    _roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }
  }

  global.CMP625Canvas = { DumbbellRenderer };
})(window);
