# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack
Plain static HTML, CSS, and JavaScript (no Node or build step; opens directly via `index.html` or any local static server).

## Users
- **Primary:** Graduate student (Eren Karadağ) delivering a live CMP625 project presentation on a laptop/projector and exploring the experiment interactively before collecting Linux/Mininet runs.
- **Secondary:** Course instructor and classmates viewing the live demo during the presentation to build intuition for TCP BBRv1 vs. CUBIC, bufferbloat, dynamic LEO delays, and flow-isolating AQMs.

## Product Purpose
Visually demonstrate and explore the CMP625 project — *Coexistence and Fairness of TCP BBRv1 and CUBIC over Dynamic LEO Satellite Links: A Queue Management Study* — by animating packets flowing through the exact decoupled dumbbell topology, showing queue dynamics in real time, tracking fairness/latency/utilization stats and live graphs, and supporting drag-and-drop inspection of real Mininet CSV/JSON result files once collected on Linux.

## Positioning
Unlike generic networking slide diagrams, this interactive visualizer pairs the project's **exact** decoupled testbed geometry (`S1 -> S2` toll booth separated from `S2 -> {H4, H5}` and `S2 -> S1` `netem` highway), real deterministic LEO delay schedules (`17.5 ms` symmetric base, `±5 ms` orbital sine drift, `±7.5 ms`/dir `15 s` handover steps), Mathis loss limits (`0.02%` vs. `0.5%`), and real Mininet result-file parsing in one zero-build browser app.

## Operating Context
- Projected on a classroom screen or demonstrated on a laptop during a live CMP625 presentation, where visual legibility from a distance, smooth stateful animation, and quick switching of channel/queue/traffic scenarios matter.
- Also used locally on Windows (where WSL2/Docker/Mininet are not yet installed) to inspect dry-run schedules and later load real `probe.csv`, `iperf3_flow1.json`, `iperf3_flow2.json`, `qdisc_stats.csv`, and `summary_metrics.csv` files produced on Linux.

## Capabilities and Constraints
- **Data honesty constraint:** Live interactive packet motion and live graphs use a clearly labeled **Modeled Simulation** driven by the project's exact constants, `delay_only.csv` schedule math, and Mathis/BBRv1/AQM rules — never presented as measured Linux kernel results. Real Mininet outputs load cleanly via drag-and-drop/file picker and switch the status indicator to **Loaded Mininet Data**.
- **Exact topology & parameters:**
  - `H1` (`10.0.0.1`, CUBIC sender), `H2` (`10.0.0.2`, BBRv1 sender), `H3` (`10.0.0.3`, `20 Hz` UDP probe client)
  - `S1 -> S2` (`s1-eth1`, toll booth): `50 Mbps` shaping + queue policy (`bfifo 0.5x BDP = 109 KB`, `bfifo 1x BDP = 219 KB`, `pfifo 1000 pkts ~= 1.5 MB`, `htb + FQ-CoDel 5/100 ms`, `CAKE 50mbit flows / triple-isolate, rtt 100 ms / 35 ms`)
  - `S2 -> S1` (`s2-eth1`, reverse highway): symmetric delay, `0%` loss
  - `S2 -> H4` (`s2-eth2`) & `S2 -> H5` (`s2-eth3`, forward highway): delay + forward loss (`0%`, `0.02%`, `0.5%`)
  - `H4` (`10.0.0.4`, `iperf3` bulk sink), `H5` (`10.0.0.5`, UDP echo sink)
  - Profiles: `static_clean`, `delay_only`, `loss_002`, `delay_loss_002`, `delay_loss_050`
  - Traffic: `cubic_cubic`, `bbr_bbr`, `cubic_bbr` + staggered start (`t = 20 s`)
  - Metrics: Jain's Fairness Index ($J$) + per-flow share (%), convergence time, $\Delta\text{RTT}$ (mean/p95/p99), link utilization (`~95.6%` header ceiling), retransmissions & `DSACK`/reordering notes, queue backlog
- **Animation preference (explicit user request):** Clean, sleek, modern, purposeful animations (smooth packet traversal, queue fill/drain, handover pulse/shift, AQM lane sorting/drops, sleek transitions across controls and panels), respecting `prefers-reduced-motion`.
- Zero build step; all core logic works directly from static files (`ui/index.html`, `ui/styles.css`, `ui/app.js`, etc.).

## Evidence on Hand
- [docs/proposal/CMP625_Project_Proposal_Report.tex](docs/proposal/CMP625_Project_Proposal_Report.tex) and [docs/proposal/CMP625_Project_Proposal.pdf](docs/proposal/CMP625_Project_Proposal.pdf) — full proposal specification and citations.
- [docs/final_report/CMP625_Final_Report_IEEE.tex](docs/final_report/CMP625_Final_Report_IEEE.tex) and [docs/final_report/CMP625_Final_Report_IEEE.pdf](docs/final_report/CMP625_Final_Report_IEEE.pdf) — IEEE final report with verified real WSL2 results.
- [src/cmp625_leo/](src/cmp625_leo/) — implemented Mininet/Python harness, exact constants (`config.py`), delay math (`channel.py`), `tc` commands (`tc_commands.py`), and metrics (`metrics.py`).
- [results/wsl_smoke/](results/wsl_smoke/) — verified 15 s WSL2 Linux `6.18.58.1` smoke test.
- [results/real_1seed/](results/real_1seed/) — completed 85-run WSL2 dataset (`5` baselines, `60` primary, `20` staggered, `summary_metrics.csv`, and PNG figures).
- [results/dry_run/delay_schedules/](results/dry_run/delay_schedules/) & [results/dry_run/tc_plans/](results/dry_run/tc_plans/) — generated deterministic CSV delay schedules and exact Linux `tc` command plans.
- **Not on hand yet:** Real `CAKE` measurements (absent in stock WSL2 kernel `# CONFIG_NET_SCH_CAKE is not set`) and multi-seed saturated-buffer sweeps.

## Product Principles
1. **Explain visually in seconds:** A viewer in the back of a classroom immediately sees CUBIC vs. BBRv1 flows colliding at the toll booth, waiting in either one FIFO line or separate AQM lanes, and crossing the shifting satellite highway.
2. **Never blur modeled vs. measured:** Modeled simulation and loaded Mininet measurements share the exact same layout and metrics, with an unmistakable live-mode label.
3. **Interactive cause and effect:** Flipping queue policy, channel profile, traffic pair, or staggered join visibly changes packet drops, queue wait, fairness, and live graphs immediately.
4. **Zero-friction setup:** Opens directly in a browser with no npm/bundler step and works offline.
5. **Motion serves comprehension:** Smooth, modern animations clarify packet order, delay drift, handover steps, AQM isolation, and state changes — never clutter or distract.

## Accessibility & Inclusion
- High legibility at projector distance (strong contrast >= 4.5:1 for text, crisp labels, distinct shape/label encoding alongside color for CUBIC, BBRv1, Probe, and dropped packets).
- Full keyboard control for play/pause, reset, scenario selectors, and file loading, plus `prefers-reduced-motion` support.
