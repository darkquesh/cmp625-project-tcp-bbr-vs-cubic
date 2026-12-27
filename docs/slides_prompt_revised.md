Create a clean, visual 11-slide graduate presentation from the outline below. Keep the tone clear and intuitive: explain every technical concept using the simple analogies provided, while keeping all core methodology, exact numbers, and citations intact. Avoid walls of text and do not invent experimental results.

Slide 1 — Title
- Title: Coexistence and Fairness of TCP BBRv1 and CUBIC over Dynamic LEO Satellite Links: A Queue Management Study
- Subtitle: CMP625 Project Proposal — Computer Networks and Open Systems | Fall 2026 | Eren Karadağ
- Visual: Simple diagram of a moving LEO satellite, ground terminal, and a shared router queue.

Slide 2 — Why LEO Satellite Links Are Tricky
- LEO (Starlink, 3GPP 5G NTN) brings delay down from ~600 ms (GEO) to ~25–50 ms — but satellites zip overhead constantly.
- Three "false alarms" that look like congestion to TCP but aren't:
  - Orbital motion: changing distance causes smooth RTT drift (like driving farther/closer to a cell tower).
  - Beam handovers (~15 s cycle; Mohan et al., WWW 2024): switching satellites causes sudden step jumps in delay.
  - Weather / attenuation: rain, sun-fade, and weak signal randomly drop packets even when the link is empty.
- Visual: Overhead satellite arc with an RTT plot showing a gentle wave plus sharp 15 s step jumps.

Slide 3 — Three Families of Congestion Control
- Loss-based (e.g., TCP CUBIC): built for wired, near-lossless 1990s networks. Treats packet loss as congestion — degrades sharply when drops come from Wi-Fi interference, mobile handovers, or satellite sun-fade/weather.
- Model-based / rate-based (e.g., TCP BBR): continuously measures bottleneck bandwidth and RTT, then paces packets to that model. Treats its measured model as primary (loss is secondary; BBRv1 specifically ignores single random drops).
- Delay-based (e.g., Vegas, FAST TCP, LEDBAT, Copa; hybrid: Compound TCP): watches rising RTT as an early warning and slows down before drops occur. Great latency, but historically loses throughput when sharing a link with loss-based flows.
- Visual: Clean three-column comparison card showing "Primary Signal · Strength · Weakness" for each family, highlighting Loss-based (CUBIC) and Model-based (BBRv1) as the focus of this study.

Slide 4 — Our Two Contenders: TCP CUBIC vs. TCP BBRv1
- TCP CUBIC (loss-based, traditional default; RFC 9438): keeps accelerating until a packet drops, assumes "dropped packet = road jam," and cuts its speed sharply. Random weather drops fool it into slowing down even on an empty road.
- TCP BBRv1 (model-based, stock Linux tcp_bbr; Cardwell et al., 2017): ignores single packet drops; measures road width (max delivery rate) and shortest travel time (min_rtt over a 10 s window), pacing packets smoothly.
  - ProbeRTT: if no fresh lowest RTT appears for 10 s, briefly slows down to drain the queue and re-check true propagation delay.
- Campus-drive analogy for min_rtt: driving to campus at different times of day, your average trip includes traffic jams, while your fastest trip in the last 10 days (min_rtt) shows the clear-road time. On a LEO satellite, the road itself keeps getting shorter and longer — so your "fastest recent trip" stops matching today's road length.
- How shifting LEO delays mess with BBRv1's min_rtt:
  - Temporary dip in RTT → min_rtt locks onto the dip immediately → thinks pipe is smaller → under-uses link.
  - Sudden jump up (handover) → keeps old, too-low min_rtt for up to 10 s → still underestimates the pipe.
  - Queue stays full through ProbeRTT → min_rtt gets stuck too high → sends too aggressively and adds queuing delay.
- Buffer-depth flip (Hock et al., 2017; Ware et al., 2019): shallow (< 1× BDP) → BBRv1 starves CUBIC; deep (> 2× BDP) → CUBIC can squeeze BBRv1.
- Visual: Campus-drive road icon (changing road length) + shallow-vs.-deep buffer winner graphic.

Slide 5 — Pipe Size (BDP), Bufferbloat & Smart Traffic Cops
- BDP = "how much water fits in the hose": 50 Mbps × 35 ms ≈ 219 KB ≈ 146 packets (1500 B MTU).
- Bufferbloat: an oversized router waiting line lets bulk downloads hoard space while interactive apps sit stuck (1000-pkt pfifo ≈ 1.5 MB = up to 240 ms extra wait, ~6.9× BDP).
- Unmanaged Drop-Tail FIFO (one shared checkout line):
  - 0.5× BDP (109 KB bfifo) — shallow
  - 1× BDP (219 KB bfifo) — "just right" textbook size
  - 1000-pkt pfifo (~1.5 MB) — oversized bufferbloat
  - Byte-sized bfifo ensures tiny 66 B ACKs don't steal the same slot as 1500 B data packets.
- Flow-isolating AQMs (separate lanes + smart traffic cop):
  - FQ-CoDel (RFC 8290): per-flow lanes + wait-time timer (5 ms / 100 ms); paired with htb for the 50 Mbps speed limit.
  - CAKE (Høiland-Jørgensen et al., 2018): all-in-one 50 Mbps shaper + rtt dial (default 100 ms); compares flows vs. triple-isolate.
  - Both give sparse flows (pings/VoIP) an express lane — so bulk-flow RTT must also be checked.
- Visual: Single long checkout line (FIFO) vs. separate lanes with an express lane (FQ-CoDel/CAKE).

Slide 6 — Research Questions
1. Who starves whom, and why? Across shallow, BDP, and deep Drop-Tail buffers, how bad is BBRv1 vs. CUBIC imbalance — and how much comes from delay changes vs. random loss?
2. How bad is bufferbloat? Compared to a BDP-sized buffer, how much extra tail latency (ΔRTT) does an oversized Drop-Tail queue add to interactive traffic?
3. Can the router fix it alone? Can FQ-CoDel and CAKE restore fairness (J → 1.0) and protect interactive traffic on a moderate-BDP (~219 KB), shifting-RTT link — and where do mismatched 100 ms timers or random-loss ceilings stop them?

Slide 7 — Testbed: The Toll Booth & The Highway
- Privileged Mininet container sharing the host Linux kernel (uname -r recorded for reproducibility).
- Dumbbell topology (one shared bottleneck in the middle):
  - H1 sends CUBIC bulk traffic (iperf3); H2 sends BBRv1 bulk traffic (iperf3); H3 sends a lightweight 20 Hz interactive probe (UDP/ICMP).
  - S1 → S2 ("the toll booth"): 50 Mbps bottleneck + queue policy (FIFO / FQ-CoDel / CAKE).
  - S2 → {H4, H5} + reverse delay on S2 → S1 ("the highway"): netem satellite delay and loss.
  - H4 receives bulk traffic; H5 echoes back the probe.
- Why separate the toll booth (S1 → S2) from the highway (netem)? Putting netem on the same queue as FQ-CoDel/CAKE lets netem's own hidden buffer mess with CoDel's wait-time timer. Splitting them means packets queue at S1 first, then travel over the satellite link.
- Out-of-band logging: TCP_INFO (kernel socket stats) and tc -s qdisc (router queue stats) save straight to host files so logging never competes for the 50 Mbps link.
- Two Linux realism fixes: ethtool -K disables tso/gso/gro (stops Linux from gluing ~40+ packets into one 64 KB box before netem flips a coin to drop it); net.ipv4.tcp_ecn=2 (Linux default).
- Visual: Clean dumbbell diagram labeled with "Toll Booth" and "Highway":
  [H1: CUBIC] \   (Shaping + AQM/FIFO)     (netem: delay/loss)    / [H4: Sink]
               [S1] ================== [S2] ----------------------
  [H2: BBRv1] /  50 Mbps, queue policy   17.5 ms sym., 0.02/0.5%  \ [H5: Echo]
  [H3: Probe]-/

Slide 8 — Realistic LEO Delay & Loss Modeling
- Trap to avoid — per-packet Gaussian jitter (35 ± 15 ms): packets leave every 0.24 ms at 50 Mbps, so ±15 ms per-packet randomness scrambles their order like shaking a deck of cards (netem rbtree reordering) and clamps ~1% of samples at 0 ms.
- Delay model used instead (scheduled tc qdisc change):
  - 17.5 ms symmetric one-way baseline (35 ms RTT)
  - Smooth ±5 ms orbital sine wave (60 s period) + ±7.5 ms/dir (±15 ms RTT) handover steps every 15 s
- Forward-path loss — the Mathis "speed ceiling" (35 ms RTT, 1448 B MSS):
  - 0.02%: below CUBIC's ~0.026% limit → 25 Mbps fair share is reachable.
  - 0.5%: harsh-weather stress case → CUBIC hits a ~5.7 Mbps wall even in its own empty lane (no AQM can fix that).
- Visual: Wave + 15 s step delay curve next to a bar chart comparing 25 Mbps fair share vs. ~5.7 Mbps Mathis cap at 0.5% loss.

Slide 9 — Experimental Plan & Matrix
- Table:
  - Channel (5 unconfounded profiles): Static clean (35 ms, 0%) | Delay-only | Loss-only (0.02%) | Delay + 0.02% | Delay + 0.5% (stress)
  - Queue Policy (5): bfifo 0.5× BDP (109 KB) | bfifo 1× BDP (219 KB) | 1000-pkt pfifo (~1.5 MB) | htb + FQ-CoDel (5/100 ms) | CAKE (50mbit flows, rtt 100ms)
  - Traffic (3 bulk pairs + probe): CUBIC+CUBIC | BBRv1+BBRv1 | CUBIC+BBRv1 (iperf3) + concurrent 20 Hz UDP/ICMP probe (H3 → H5)
- Profiles (1)–(4) separate delay from loss like a clean controlled experiment; (5) tests harsh weather.
- Run plan: 75 configs (5 × 5 × 3) × 60 s (4 handovers, ≥5 ProbeRTT cycles) × 3 fixed-seed repeats ≈ 3.75 h.
- Two CUBIC+BBRv1 add-ons: (a) staggered arrival (Flow 2 joins at t = 20 s) for convergence; (b) CAKE rtt 35ms vs. 100ms and triple-isolate vs. flows.

Slide 10 — How We Grade Each Run (Evaluation Metrics)
- Jain's Fairness Index (J) + Flow Share (%): J = (Σx_i)² / (n·Σx_i²), n = 2 bulk flows (probe excluded), J ∈ [0.5, 1.0]. Always show % share beside J — an unfair 80/20 split still scores J ≈ 0.74!
- Convergence Time: how many seconds after Flow 2 joins (t = 20 s) until rolling 2 s J stays within 0.05 of steady state.
- Pure Queuing Delay (ΔRTT): subtract the empty-link RTT (same delay schedule) to separate "queue wait" from "satellite orbit." Sampled at 20 Hz (1200 points/run for stable p95/p99), plus bulk TCP_INFO RTT & tc -s qdisc backlog.
- Pipe Fullness & Resends: goodput / 50 Mbps (~95–96% ceiling because of packet headers) + retransmission rate with DSACK/reordering counters (real drops vs. out-of-order mix-ups).

Slide 11 — Objectives, Deliverables & References
- Five-step plan: (1) Build decoupled Mininet LEO testbed → (2) Isolate delay vs. loss starvation → (3) Quantify bufferbloat via ΔRTT → (4) Benchmark FQ-CoDel & CAKE → (5) Automate sweeps & plots in Python.
- Deliverables: modular Python/Mininet harness + environment manifest · structured CSV datasets · final report with ΔRTT CDFs, fairness heatmaps, and queue-sizing / AQM guidelines.
- References: Cardwell et al. (CACM 2017) · Xu et al. (RFC 9438, 2023) · Hock et al. (IEEE ICNP 2017) · Ware et al. (ACM IMC 2019) · Høiland-Jørgensen et al. (RFC 8290, 2018) · Høiland-Jørgensen et al. (IEEE LANMAN 2018) · Mohan et al. (ACM WWW 2024)