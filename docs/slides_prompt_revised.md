Create a clean, spacious, visual 12-slide graduate presentation from the outline below. Keep EVERY slide simple—short bullets, generous whitespace, NO dense paragraphs or walls of text. Use the exact analogies, real measured numbers, and citations provided. Do not invent extra results.

Slide 1 — Title
- Coexistence and Fairness of TCP BBRv1 and CUBIC over Dynamic LEO Satellite Links
- CMP625 Final Project | Computer Networks and Open Systems | Fall 2026 | Eren Karadağ
- Visual: Moving LEO satellite, ground terminal, and shared router queue.

Slide 2 — Why LEO Links Are Tricky
- LEO (Starlink, 3GPP 5G NTN): ~25–50 ms RTT vs. ~600 ms GEO — fast, but constantly moving.
- Three "false alarms" that look like congestion:
  - Orbital drift: smooth distance/delay wave.
  - Beam handovers (~15 s cycle; Mohan et al., 2024): sudden delay step jumps.
  - Weather loss: rain/sun-fade drops packets on an empty link.
- Visual: Satellite arc + RTT curve with a smooth wave and 15 s steps.

Slide 3 — Three Families of Congestion Control
- Loss-based (e.g., CUBIC): built for clean wired links; brakes hard on any drop (bad for wireless/satellite).
- Model-based (e.g., BBRv1): measures bandwidth + RTT and paces traffic; ignores single random drops.
- Delay-based (e.g., Vegas, Copa, LEDBAT): slows down when RTT rises; great latency, loses to loss-based flows.
- Visual: Clean 3-column card highlighting Loss-based (CUBIC) and Model-based (BBRv1) as our focus.

Slide 4 — CUBIC vs. BBRv1 (Campus-Drive Analogy)
- CUBIC (RFC 9438): accelerates until a drop → slams brakes; weather drops fool it.
- BBRv1 (Cardwell et al., 2017): tracks delivery rate + fastest trip in 10 s (`min_rtt`); runs `ProbeRTT` every 10 s.
- Analogy: Your fastest drive to campus in 10 days = `min_rtt`. On LEO, **the road length keeps changing**:
  - Dip or upward handover → `min_rtt` too low (under-uses link).
  - Full queue during `ProbeRTT` → `min_rtt` too high (adds delay).
- Prior work (Hock 2017, Ware 2019): queue depth flips who wins (shallow → BBRv1; deep → CUBIC).
- Visual: Road icon changing length + simple CUBIC vs. BBRv1 icon pair.

Slide 5 — Pipe Size, Bufferbloat & Smart Queues
- Pipe size (BDP): `50 Mbps × 35 ms ≈ 219 KB` (~146 packets).
- Bufferbloat: oversized `1000-pkt` queue (~1.5 MB) can hold **240 ms** of waiting.
- Drop-Tail FIFO (one checkout line): `0.5× BDP` (109 KB), `1× BDP` (219 KB), `1000-pkt pfifo`.
- Smart AQMs (separate lanes + express lane for pings/probes):
  - FQ-CoDel (RFC 8290): per-flow queues + wait-time limit (`5 / 100 ms`), paired with `htb`.
  - CAKE (Høiland-Jørgensen et al., 2018): all-in-one shaper + `rtt` dial (skipped in WSL2 — module absent).
- Visual: One crowded checkout line (FIFO) vs. separate lanes with express lane (FQ-CoDel).

Slide 6 — Testbed: The Toll Booth & The Highway
- Dumbbell topology in Mininet (WSL2 Linux `6.18.58.1`, `iperf 3.20`, `iproute2-6.19.0`).
- Split queuing from propagation so `netem` never hides wait time from CoDel:
  - `S1 → S2` ("toll booth"): 50 Mbps + queue policy.
  - `S2` ("highway"): `netem` satellite delay + forward loss (0% reverse loss for ACKs).
- Receivers: `H4` (bulk sink), `H5` (20 Hz UDP probe echo). Logging saved out-of-band.
- Realism fixes: `ethtool` offloads disabled (`tso/gso/gro`); `tcp_ecn = 2`.
- Visual: Clean dumbbell diagram:
  [H1: CUBIC] \   (Toll Booth: 50 Mbps)    (Highway: netem)       / [H4: Sink]
               [S1] ================== [S2] ----------------------
  [H2: BBRv1] /  FIFO / FQ-CoDel         17.5 ms sym., 0.02/0.5%  \ [H5: Echo]
  [H3: Probe]-/

Slide 7 — Realistic Delay & Loss (No Random Shuffling)
- Trap avoided: per-packet `35 ± 15 ms` jitter scrambles packets like a deck of cards (gap is only `0.24 ms`).
- Scheduled delay (`tc qdisc change` every `0.5 s`):
  - `17.5 ms` symmetric base (`35 ms` RTT) + `±5 ms` sine wave (`60 s`) + `±15 ms` RTT steps every `15 s`.
- Forward loss & Mathis speed ceiling (`35 ms` RTT, `1448 B` MSS):
  - `0.02%`: below CUBIC's `0.026%` limit (25 Mbps reachable).
  - `0.5%`: harsh weather → CUBIC capped at **`~5.7 Mbps`** even alone.
- Visual: Clean wave + 15 s step curve beside a 25 vs. 5.7 Mbps bar.

Slide 8 — What We Ran & How We Graded It
- **85 real 60 s runs** (`seed 101`) across 5 channels × 4 WSL2-supported queues:
  - 5 unloaded baselines · 60 primary runs · 20 staggered convergence runs (`t = 20 s` join).
- 4 simple metrics:
  - **Jain's Fairness ($J$) + % share** *(note: 80/20 still scores `J ≈ 0.74`)*.
  - **Excess tail delay (`ΔRTT p99`)** from 20 Hz probes minus empty-link baseline.
  - **Convergence time** after Flow 2 joins at `t = 20 s`.
  - **Utilization & reordering** (`dsack_dups`, `reord_seen`).
- Visual: Compact 3-row matrix strip + 4 metric badges.

Slide 9 — Results 1: FQ-CoDel Crushes Tail Delay & Improves Fairness
- Across clean and `0.02%`-loss channels (`CUBIC + BBRv1`):
  - **Fairness ($J$):** `FQ-CoDel` **`0.980–1.000`** vs. Drop-Tail **`0.751–0.998`**.
  - **Probe `ΔRTT p99`:** `FQ-CoDel` **`0.24–0.34 ms`** vs. Drop-Tail **`2.86–9.82 ms`** (**9–29× lower!**).
- Compact comparison table (p99 ms / `J`):
  - `static_clean`: Drop-Tail `4.47–4.97 ms` (`J = 0.76–0.80`) | `FQ-CoDel` **`0.24 ms` (`0.999`)**
  - `delay_only`: Drop-Tail `9.64–9.82 ms` (`J = 0.75`) | `FQ-CoDel` **`0.34 ms` (`0.980`)**
  - `delay + 0.02%`: Drop-Tail `3.22–3.56 ms` (`J ≈ 1.00`) | `FQ-CoDel` **`0.30 ms` (`1.000`)**
- Visual: Side-by-side grouped bar charts for `J` and `ΔRTT p99` (all 5 channels).

Slide 10 — Results 2: The Mathis Wall & Convergence Speed
- **0.5% weather loss (`delay_loss_050`) beats every router:**
  - `CUBIC + BBRv1`: CUBIC stuck at **`5.7–6.5 Mbps`** (`J = 0.66–0.69`) — even with `FQ-CoDel`!
  - `CUBIC + CUBIC`: link utilization collapses to **`24.8–25.7%`** (~12.6 Mbps).
  - `BBRv1 + BBRv1`: keeps **`82.3–83.1%`** (~41.4 Mbps) on the same lossy link.
- **Staggered join (`t = 20 s`):**
  - `static_clean` & `loss_002`: `FQ-CoDel` converges in **`2.0 s`** vs. Drop-Tail **`30.0–38.5 s`** (**15–19× faster!**).
- Visual: Bar chart comparing `CUBIC+CUBIC` (25%) vs. `BBRv1+BBRv1` (83%) under `0.5%` loss + convergence timeline graphic.

Slide 11 — Real-World Surprises & Caveats
- **Downward handovers reorder packets:** `0–1` events on static links, **`82–105`** after the `t = 30 s` `−30 ms` RTT step (newer packets overtake older ones).
- **Drop-Tail queues never filled:** `0` drops, max `23–76 KB` backlog — default socket buffers prevented `240 ms` `pfifo_1000` bloat.
- **WSL2 limitation:** stock kernel lacks `sch_cake` (`# CONFIG_NET_SCH_CAKE is not set`), so CAKE tests were auto-skipped.
- **Smoke-test catch:** BBRv1 `min_rtt` stayed pinned at **`35.06 ms`** while RTT climbed to `45 ms` (plus `seq=0` ARP spike & idle `iperf3` control socket).
- Visual: Four clean icon callouts (no dense text).

Slide 12 — Takeaways, Next Steps & Visualizer
- **Key takeaways:**
  1. `FQ-CoDel` delivers near-50/50 fairness, `9–29×` lower probe delay, and `2 s` convergence on clean/low-loss links.
  2. Router queues **cannot** fix `0.5%` random loss — CUBIC hits the Mathis wall anyway.
  3. Sudden downward LEO handovers naturally cause packet reordering even at `0%` loss.
- **Next steps:** Run `CAKE` on a full Ubuntu VM · use larger socket buffers (`-w`) & 3 seeds to force full bufferbloat · test `BBRv3` & variable capacity.
- **Demo:** Live browser visualizer (`ui/index.html`) — clearly separates `Modeled Simulation` from `Loaded Mininet Data`.
- Refs: Cardwell et al. (2017) · RFC 9438 · Hock et al. (2017) · Ware et al. (2019) · RFC 8290 · Høiland-Jørgensen et al. (2018) · Mohan et al. (2024)
