# CMP625: TCP BBRv1 vs. CUBIC over Dynamic LEO Satellite Links

Modular Mininet + Linux `tc` testbed, interactive browser visualizer, IEEE final report ([PDF](docs/final_report/CMP625_Final_Report_IEEE.pdf) · [LaTeX](docs/final_report/CMP625_Final_Report_IEEE.tex)), [presentation slides](docs/slides/CMP625_N24120203_Eren_Karadag_TCP_Coexistence_in_LEO_Networks.pptx), and step-by-step guide matching [docs/proposal/CMP625_Project_Proposal_Report.tex](docs/proposal/CMP625_Project_Proposal_Report.tex).

> **Current Status (Completed 85-Run WSL2 Dataset):** All **15/15 unit tests** pass, the 375-run dry-run plan is verified, and **85 real `60 s` runs** (`seed = 101`) have been collected under **WSL2 Linux `6.18.58.1-microsoft-standard-WSL2`** (`results/real_1seed/`): `5` unloaded baselines, `60` primary runs, and `20` staggered convergence runs across `bfifo_half_bdp`, `bfifo_1bdp`, `pfifo_1000`, and `fq_codel`. Stock WSL2 omits `sch_cake` (`# CONFIG_NET_SCH_CAKE is not set`), so `runner.py` auto-detects and skips `cake` configs cleanly (run CAKE on a native Ubuntu VM or custom WSL2 kernel). See Section 2 for headline measured findings.

---

## 1. Core Concepts Explained Simply

### Why LEO Satellite Links Are Tricky
- **LEO vs. GEO:** Traditional geostationary (GEO) satellites sit ~36,000 km up (~600 ms round-trip delay). Low Earth Orbit (LEO) constellations such as **Starlink** and **3GPP 5G NTN** fly much lower, cutting RTT down to roughly **25–50 ms**.
- **Three non-congestion "false alarms":** Because LEO satellites move overhead rapidly, delays and drops happen even when the network is not congested:
  1. **Orbital motion:** The distance between dish and satellite changes continuously, so RTT smoothly drifts up and down (like moving closer to and farther from a cell tower).
  2. **Beam handovers / reconfigurations (~15 s cycle):** Switching satellites/beams on a ~15-second cadence (Mohan et al., WWW 2024) causes abrupt step jumps in delay.
  3. **Weather / attenuation:** Rain, clouds, sun-fade, and low elevation angles randomly drop packets even when the link is empty.

### The Three Families of Congestion Control
TCP senders regulate how fast they transmit so they do not overwhelm the network. There are three main families:

1. **Loss-based (e.g., TCP CUBIC — traditional default):** Built for wired, near-lossless 1990s networks. Treats packet loss as congestion and slows down sharply when a drop occurs. Works great on clean fiber, but degrades sharply when drops come from Wi-Fi interference, mobile cell handovers, or satellite weather/sun-fade.
2. **Model-based / rate-based / delivery-rate-based (e.g., TCP BBR):** Continuously measures bottleneck bandwidth and round-trip time on a rolling basis, then paces packets to that model. Loss is secondary to the measured model (and **BBRv1** specifically ignores single random drops).
3. **Delay-based (e.g., Vegas, FAST TCP, LEDBAT, Copa; hybrid: Compound TCP):** Watches rising RTT as an early warning that queues are building and slows down *before* any packet drops. Wins on latency, but historically loses throughput when sharing a link with loss-based flows.

*This project focuses on the real-world clash between **loss-based TCP CUBIC** and **model-based TCP BBRv1** (stock Linux `tcp_bbr`).*

### Our Two Contenders: TCP CUBIC vs. TCP BBRv1
- **TCP CUBIC** (RFC 9438): Keeps accelerating until a packet drops, assumes *"dropped packet = road jam,"* and cuts its sending window sharply. Random weather drops fool it into slowing down even on an empty link.
- **TCP BBRv1** (Cardwell et al., 2017 — mainline Linux `tcp_bbr`): Ignores single random drops. Measures two quantities: **road width** (max delivery rate) and **shortest travel time** (`min_rtt` over a **10-second sliding window**), pacing packets smoothly to match.
  - **`ProbeRTT`:** If BBRv1 does not see a new lowest RTT within 10 seconds, it briefly drains its in-flight data to re-measure the true propagation delay.
- **Campus-drive analogy for `min_rtt`:** Imagine driving to campus at different times of day. Your *average* trip includes traffic jams; your *fastest trip in the last 10 days* (`min_rtt`) tells you the clear-road travel time. On a LEO satellite, however, **the road itself keeps getting shorter and longer**, so your "fastest recent trip" stops matching today's actual road length.
- **How shifting LEO delays distort BBRv1's `min_rtt`:**
  - *Temporary dip in RTT:* `min_rtt` locks onto the low sample immediately → BBRv1 thinks the pipe is smaller than it is → **under-uses the link**.
  - *Sudden jump up (handover):* BBRv1 holds onto the old, too-low `min_rtt` for up to 10 s → still **underestimates the pipe**.
  - *Queue stays full through `ProbeRTT`:* `min_rtt` gets stuck **too high** → BBRv1 sends too aggressively and adds queuing delay.
- **Why they fight unfairly (the buffer-depth flip):** Prior research (Hock et al., 2017; Ware et al., 2019) shows who wins depends on queue depth:
  - **Shallow buffer (`< 1× BDP`):** BBRv1 pushes until drops happen → CUBIC slams the brakes → **BBRv1 starves CUBIC**.
  - **Deep buffer (`> 2× BDP`):** CUBIC happily fills the huge queue → **CUBIC can squeeze BBRv1**.

### Pipe Size (BDP), Bufferbloat, and Queue Policies
- **BDP (Bandwidth-Delay Product) = "how much water fits in the hose":**
  - `50 Mbps × 35 ms = 218,750 B ≈ 219 KB ≈ 146 packets` (at `1500 B` MTU).
- **Bufferbloat:** When a router buffer is far larger than the pipe, bulk downloads park hundreds of packets in line, forcing interactive traffic (pings, VoIP, gaming) to wait behind them.
  - Our oversized **`1000-pkt pfifo`** (`~1.5 MB`) can hold up to **240 ms** of extra waiting (**`~6.9× BDP`**).
- **Why `bfifo` vs. `pfifo` matters:** `bfifo` limits queues in **bytes**; `pfifo` limits queues in **packets**, so a tiny `66 B` ACK consumes the exact same slot as a `1500 B` data packet.
- **The 5 queue policies evaluated:**
  1. **Drop-Tail `bfifo` at `0.5× BDP` (`109,375 B` ≈ `109 KB`):** Deliberately shallow (tests BBRv1 starving CUBIC).
  2. **Drop-Tail `bfifo` at `1× BDP` (`218,750 B` ≈ `219 KB`):** Textbook pipe-sized buffer.
  3. **Drop-Tail `pfifo` at `1000 pkts` (`~1.5 MB`):** Oversized bufferbloat baseline.
  4. **FQ-CoDel (`htb` + `fq_codel`, default `target 5 ms`, `interval 100 ms`):** *Smart traffic cop.* Gives each flow its own lane (**Fair Queuing**) and watches how long packets wait in line (**sojourn time**), dropping/marking only the lagging lane. Paired with **`htb`** because FQ-CoDel is not itself a rate shaper.
  5. **CAKE (`bandwidth 50mbit flows`, default `rtt 100 ms`):** All-in-one successor to FQ-CoDel with a built-in shaper and an `rtt` knob (also tested at `rtt 35 ms` and `triple-isolate` vs. `flows` per-host vs. per-flow grouping).
- **Sparse-flow priority:** Both FQ-CoDel and CAKE give tiny, infrequent packets (pings, VoIP, games) an express lane. That protects interactive apps—and is why we *also* log bulk-flow TCP RTT so sparse-flow priority does not mask bulk-queue delay.

### Key Experimental & Engineering Choices
- **The Toll Booth (`S1 → S2`) & The Highway (`S2` `netem`):**
  - `H1` (`10.0.0.1`) sends CUBIC bulk traffic (`iperf3`), `H2` (`10.0.0.2`) sends BBRv1 bulk traffic (`iperf3`), `H3` (`10.0.0.3`) sends a lightweight `20 Hz` UDP probe.
  - `S1 → S2` (`s1-eth1`, *the toll booth*) enforces `50 Mbps` shaping + the queue policy (FIFO / FQ-CoDel / CAKE).
  - `S2 → {H4, H5}` (`s2-eth2`, `s2-eth3`, *the forward highway*) adds `netem` propagation delay + random forward loss; `S2 → S1` (`s2-eth1`, *the reverse highway*) adds symmetric delay with `0%` loss to preserve ACK spacing.
  - `H4` (`10.0.0.4`) receives bulk flows; `H5` (`10.0.0.5`) echoes back the probe.
  - **Where is the LEO satellite?** There is no separate "satellite box" inside Mininet—the **`netem` links exiting `S2`** *are* the LEO satellite hop, while `H4` and `H5` are the end-user receivers:
    - **Forward (data to user):** `H1 / H2 / H3` → `S1` *(queue & 50 Mbps limit)* → `S2` → **`netem` LEO hop** *(delay + random loss)* → `H4 / H5`
    - **Return (ACKs / echo back):** `H4 / H5` → `S2` → **`netem` LEO hop** *(same delay, 0% loss)* → `S1` → `H1 / H2 / H3`
  - **Why separate them?** Putting `netem` in the same queue as FQ-CoDel/CAKE lets `netem`'s own hidden buffer obscure queue wait time from CoDel's sojourn timer. Splitting them ensures packets queue at `S1` first, then travel across the satellite link.
  - **Out-of-band logging:** `TCP_INFO` (`ss -tin`) and router stats (`tc -s -j qdisc`) write directly to host files so logging never competes for the `50 Mbps` link.
- **Why we avoided per-packet Gaussian jitter (`35 ± 15 ms`):** At `50 Mbps` (`1500 B` packets), packets depart every **`0.24 ms`** (`1500 B × 8 bits/B ÷ 50,000,000 bits/s = 0.00024 s`, i.e., `~4,167 packets/s`; `0.242 ms` including the 14 B Ethernet header). Independent `±15 ms` per-packet shifts cause packets to overtake each other inside `netem`'s time-sorted `rbtree` (scrambling order like shaking a deck of cards) and clamp `~1%` of negative normal samples at `0 ms`. Instead, we schedule **`tc qdisc change`** every `0.5 s`:
  - `17.5 ms` symmetric one-way baseline (`35 ms` RTT) — sets a typical Starlink-like median delay while preserving realistic ACK spacing on the return path.
  - Smooth `±5 ms` orbital sine drift (`60 s` period) — mimics gradual distance changes as a satellite arcs overhead, forcing BBRv1's `min_rtt` to chase a moving target.
  - Discrete `±7.5 ms`/dir (`±15 ms` RTT) handover steps every `15 s` — mimics Starlink's ~`15 s` beam reconfiguration cadence (Mohan et al., WWW 2024), cycling `h(t)` through `{0, +7.5, −7.5, +7.5} ms`/dir.
  - One-way delay always stays in `[5.0, 30.0] ms` (RTT in `[10.0, 60.0] ms`)—never hitting zero (no artificial zero-clamping) and never reordering packets.
  - **Deterministic & repeatable:** Every queue policy faces the exact same satellite orbit, making comparisons fair and allowing exact subtraction of the unloaded RTT to compute pure queuing delay (`ΔRTT`).
- **Unconfounded profiles & the Mathis "speed ceiling":**
  - Profiles `(1)–(4)` cleanly isolate delay from loss: `static_clean`, `delay_only`, `loss_002`, `delay_loss_002`. Profile `(5)` (`delay_loss_050`) is the harsh-weather stress case.
  - Under random forward loss at `35 ms` RTT (`1448 B` MSS), CUBIC hits the Reno-friendly Mathis ceiling: sustaining `25 Mbps` requires loss **`≤ 0.026%`** (hence **`0.02%`**), whereas at **`0.5%`** loss CUBIC is capped near **`~5.71 Mbps`** even in its own empty queue—no router AQM can bypass endpoint loss sensitivity.
- **Linux reproducibility safeguards:**
  - `ethtool -K <iface> tso off gso off gro off` stops Linux from bundling ~40+ packets into one `64 KB` super-packet before `netem` flips a coin to drop it.
  - `sysctl -w net.ipv4.tcp_ecn=2` matches Linux's default (accept ECN if asked, do not request outbound).
  - `tc netem` passes `seed` only on initial `add` (Linux ≥ 6.6) and **never** on `change` ticks (which would reset the PRNG every `0.5 s`).
  - `netem limit 5000` prevents `netem`'s delay wheel from silently tail-dropping packets during delay spikes.

### Research Questions (In One Sentence Each)
1. **Starvation & Factor Isolation:** Across shallow, BDP, and deep Drop-Tail buffers, how badly do BBRv1 and CUBIC starve one another—and how much comes from *delay dynamics* vs. *random loss*?
2. **Bufferbloat under Dynamic Delay:** How strongly do oversized Drop-Tail queues inflate excess tail latency ($\Delta\text{RTT}$) for concurrent interactive probes compared with BDP-sized buffers?
3. **Limits of Queue-Side Mitigation:** Can FQ-CoDel and CAKE restore fairness ($J \to 1.0$) and low latency on a moderate-BDP (`~219 KB`), shifting-RTT link—and where do mismatched `100 ms` defaults or random-loss ceilings stop them?

### Evaluation Metrics in Plain English
- **Jain's Fairness Index ($J$) + Flow Share (%):** For `n = 2` bulk flows (excluding `H3`'s probe), $J \in [0.5, 1.0]$. Because an unfair **`80% / 20%`** split still scores **`J ≈ 0.74`**, raw percentage share is always reported alongside $J$.
- **Convergence Time:** In staggered-start runs (Flow 2 joins at `t = 20 s`), how many seconds it takes until the rolling `2 s` fairness index stays within `0.05` of its steady-state value.
- **Excess Queuing Delay ($\Delta\text{RTT}$):** Subtracts the empty-link baseline probe trace (same delay schedule) from measured RTT so only *queue wait* remains. Reported as mean, p95, and p99 using **`20 Hz` probes** (`1200` samples per `60 s` run for stable p99), paired with bulk-flow `TCP_INFO` RTT and `tc -s qdisc` backlog.
- **Link Utilization & Retransmission Rate:** Aggregate goodput ÷ `50 Mbps` (noting TCP/IP/Ethernet headers cap goodput at **`~95.6%`**), plus retransmitted ÷ total segments (preferring exact `data_segs_out` from `ss -tin`) alongside `DSACK`/reordering counters to separate real drops from out-of-order mix-ups.

### Key References
- N. Cardwell et al., *"BBR: Congestion-Based Congestion Control,"* Commun. ACM, Feb. 2017.
- L. Xu et al., *"CUBIC for Fast and Long-Distance Networks,"* IETF RFC 9438, Aug. 2023.
- M. Hock, R. Bless, and M. Zitterbart, *"Experimental Evaluation of BBR Congestion Control,"* IEEE ICNP, 2017.
- R. Ware et al., *"Modeling BBR's Interactions with Loss-Based Congestion Control,"* ACM IMC, 2019.
- T. Høiland-Jørgensen et al., *"The Flow Queue CoDel Packet Scheduler and Active Queue Management Algorithm,"* IETF RFC 8290, Jan. 2018.
- T. Høiland-Jørgensen, D. Täht, and J. Morton, *"Piece of CAKE: A Comprehensive Queue Management Solution for Home Gateways,"* IEEE LANMAN, 2018.
- N. Mohan et al., *"A Multifaceted Look at Starlink Performance,"* ACM WWW, 2024.

---

## 2. Step-by-Step Implementation Walkthrough

The core harness uses **Python standard library only** (no mandatory third-party packages except `matplotlib` for plotting, and Mininet/`tc` only on Linux).

### Step 1 — Settings, Delay Math & Linux Commands
1. **[src/cmp625_leo/config.py](src/cmp625_leo/config.py)** — *The rulebook (single source of truth).*
   - Stores every link constant once: `50 Mbps`, `35 ms` baseline RTT (`17.5 ms` symmetric), `BDP = 218,750 B` (`0.5× = 109,375 B`), `1000-pkt` oversized queue, loss rates (`0%`, `0.02%`, `0.5%`), and `20 Hz` probe rate.
   - Builds all four experiment suites:
     - `baseline` (probe only, `5 × 3 = 15` runs)
     - `primary` (`5 channels × 5 queues × 3 traffic = 75` configs × `3` seeds = `225` runs)
     - `staggered` (Flow 2 joins at `t = 20 s` for convergence, `25 × 3 = 75` runs)
     - `cake-tuning` (`rtt 35 ms` vs. `100 ms` & `flows` vs. `triple-isolate`, `20 × 3 = 60` runs)
2. **[src/cmp625_leo/channel.py](src/cmp625_leo/channel.py)** — *The satellite orbit & weather math.*
   - Generates the deterministic `0.5 s`-cadence delay schedule (`±5 ms` sine wave + `±7.5 ms`/dir handover steps every `15 s`, strictly positive at every tick).
   - Provides `mathis_throughput_mbps` and `max_loss_pct_for_target_mbps` to verify the loss ceilings (`~5.71 Mbps` cap at `0.5%`; `≤ 0.026%` max loss for `25 Mbps`).
3. **[src/cmp625_leo/tc_commands.py](src/cmp625_leo/tc_commands.py)** — *Pure Linux command builders.*
   - Returns argv lists with no side effects so every command is unit-testable on Windows.
   - Generates `ethtool -K`, `sysctl`, `htb` + `bfifo`/`pfifo`/`fq_codel`, standalone `cake bandwidth 50mbit`, and `netem limit 5000` commands (passing `seed` on `add` only, never on `change`).

### Step 2 — Network Topology & Telemetry Sensors
4. **[src/cmp625_leo/topology.py](src/cmp625_leo/topology.py)** — *Decoupled Mininet dumbbell.*
   - Uses plain `Link` (not `TCLink`) so Mininet cannot attach hidden qdiscs behind our backs, and `OVSBridge` (no extra controller needed).
   - Pins explicit interface names: `s1-eth1` (toll booth), `s2-eth1` (reverse delay, `0%` loss), `s2-eth2` (forward delay + loss to `H4`), and `s2-eth3` (forward delay + loss to `H5`).
   - Imports Mininet lazily so the module loads cleanly on Windows.
5. **[src/cmp625_leo/telemetry.py](src/cmp625_leo/telemetry.py)** — *The stopwatch & output parsers.*
   - Built-in **20 Hz UDP echo server (`H5`)** and **probe client (`H3`)** with separate send/receive threads so one delayed packet never stalls the 50 ms schedule.
   - Parsers for `ss -tin` (`cwnd`, `rtt`, `minrtt`, `retrans`, `data_segs_out`, `dsack_dups`, `reord_seen`, pacing/delivery rates), `tc -s -j qdisc` (reads the active *leaf* queue's `backlog`, `qlen`, and `drops`), and `iperf3 -J`.

### Step 3 — Experiment Runner & CLI
6. **[src/cmp625_leo/runner.py](src/cmp625_leo/runner.py)** — *The conductor.*
   - **`dry-run` mode:** Runs anywhere (including Windows), emitting delay schedule CSVs, exact `tc` shell plans, and `env_manifest.json`.
   - **Real Mininet mode:** Records `uname -r`, available congestion controls, `tcp_ecn`, and `netem seed` support; runs a background delay-updater thread and out-of-band telemetry sampler (`tcp_info.csv`, `qdisc_stats.csv`); executes `H1`/`H2` `iperf3` + `H3` probe; supports **`--resume`** by writing `meta.json` last.
7. **[run_experiment.py](run_experiment.py)** — *Single CLI entry point* for `dry-run`, `single`, `baseline`, `primary`, `staggered`, `cake-tuning`, `all`, `analyze`, and `plot`.

### Step 4 — Grading & Graphs
8. **[src/cmp625_leo/metrics.py](src/cmp625_leo/metrics.py)** — *All Section 4 evaluation metrics.*
   - Computes Jain's $J$ + per-flow shares (%), convergence time (with `stagger_s` alignment), $\Delta\text{RTT}$ (mean/p95/p99 aligned against matching baseline probe traces), utilization, retransmission rate, and `DSACK`/reordering totals.
9. **[src/cmp625_leo/plots.py](src/cmp625_leo/plots.py)** — *Report figures (`matplotlib`).*
   - Generates `delay_schedule.png`, `fairness_heatmap.png`, `drtt_cdf_*.png`, and single-run throughput time series.

### Step 5 — Linux Packaging & Interactive Visualizer
- **[Dockerfile](Dockerfile)** — Ubuntu 24.04 image with Mininet, Open vSwitch, `iproute2`, `iperf3`, `ethtool`, and `matplotlib`.
- **[scripts/preflight.sh](scripts/preflight.sh)** — Checks kernel version, `tcp_bbr`, `sch_htb`/`fq_codel`/`cake`/`netem`, `netem seed` support, and `ovs-vswitchd`.
- **[requirements.txt](requirements.txt)** — Optional `matplotlib>=3.8` dependency for `--mode plot`.
- **[ui/index.html](ui/index.html)** — Zero-build **Star Atlas** interactive visualizer (described in Section 3 below).

### Step 6 — Verification Already Run on Windows
- **[tests/test_core.py](tests/test_core.py)** — **15/15 unit tests passed** (stdlib only, 0 warnings):
  - BDP math, matrix counts (`75` primary configs / `225` runs with 3 seeds), delay curve bounds & `15 s` handover step, Mathis limits (`5.71 Mbps` at `0.5%`, `0.026%` max loss for `25 Mbps`).
  - All `tc`/`ethtool` command builders (including `seed` omitted on `change`).
  - `ss -tin`, `tc -s -j qdisc`, and `iperf3 -J` parsers.
  - Live localhost **20 Hz UDP echo/probe round-trip test**.
  - Jain's index (`40/10` → `0.7353`, `80% / 20%`), convergence time, $\Delta\text{RTT}$, synthetic end-to-end `analyze_results_dir`, and dry-run plan generation.
- `python run_experiment.py --mode dry-run --out-dir results` generated **375 total run specs (~6.67 h wall time across all 4 suites)**, **5 delay schedule CSVs**, and **40 exact `tc` shell plans** under `results/dry_run/` (e.g., `results/dry_run/tc_plans/delay_loss_002__fq_codel.sh` and `results/dry_run/tc_plans/delay_loss_050__cake_flows_35ms.sh`).

### Step 7 — Real WSL2 Measured Results (`results/real_1seed/`, 85 Runs, Seed 101)
Executed on `Linux 6.18.58.1-microsoft-standard-WSL2`, `iproute2-6.19.0`, `iperf 3.20`, `tcp_ecn = 2`, `netem seed` enabled (`sch_cake` auto-skipped since `# CONFIG_NET_SCH_CAKE is not set`). Full data lives in [results/real_1seed/summary/summary_metrics.csv](results/real_1seed/summary/summary_metrics.csv) and [results/real_1seed/figures/](results/real_1seed/figures/).

| Channel (`CUBIC + BBRv1`) | Drop-Tail `J` | `FQ-CoDel` `J` | Drop-Tail `ΔRTT p99` | `FQ-CoDel` `ΔRTT p99` | Reordering (`reord_seen`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `static_clean` (`35 ms`, `0%`) | `0.759–0.795` | **`0.999`** | `4.47–4.97 ms` | **`0.24 ms`** | `0` |
| `delay_only` (drift + `15 s` steps, `0%`) | `0.751` | **`0.980`** | `9.64–9.82 ms` | **`0.34 ms`** | `82–95` |
| `loss_002` (`35 ms`, `0.02%`) | `0.980–0.991` | **`0.997`** | `2.86–3.21 ms` | **`0.24 ms`** | `0–1` |
| `delay_loss_002` (both, `0.02%`) | `0.998–1.000` | **`1.000`** | `3.22–3.56 ms` | **`0.30 ms`** | `86–105` |
| `delay_loss_050` (both, `0.5%` stress) | `0.663–0.685` | `0.686` | `2.90–3.04 ms` | **`0.31 ms`** | `9–104` |

**Headline takeaways:**
- **`FQ-CoDel` wins on clean/low-loss links:** `J = 0.980–1.000`, probe `ΔRTT p99 ≤ 0.34 ms` (**`9–29×` lower** than Drop-Tail across all 5 channels, including `delay_loss_050`), and **`2.0 s`** staggered convergence on `static_clean` and `loss_002` (vs. **`30.0–38.5 s`** Drop-Tail — `15–19×` faster).
- **Mathis ceiling confirmed at `0.5%` loss:** CUBIC stalled at **`5.67–6.50 Mbps`** across *every* queue (even `FQ-CoDel`). Homogeneous `cubic_cubic` collapsed to **`24.8–25.7%`** utilization (~`12.6 Mbps`), whereas `bbr_bbr` kept **`82.3–83.1%`** (~`41.4 Mbps`).
- **Downward handovers reorder packets:** Static links saw `0–1` reordering events, while dynamic schedules jumped to **`82–105`** after the `t = 30 s` `−30 ms` RTT downward step (newer packets overtake older ones inside `netem`).
- **Unsaturated Drop-Tail queues:** All Drop-Tail runs recorded **`0` queue drops** and `23–76 KB` max backlog (endpoint socket buffers/pacing capped growth before `pfifo_1000` could fill to `240 ms`). Also, Linux `htb` on `veth` shapes L3 frames (`1500 B`), allowing goodput up to `1448 / 1500 = 96.53%`.

---

## 3. Interactive Visualizer (`ui/index.html`)

Open [ui/index.html](ui/index.html) directly in any browser (no Node or build step needed).

- **Dual-mode honesty:** Clearly displays **`Modeled Simulation`** (live discrete-time model driven by the exact `config.py`/`channel.py` constants and Mathis equations) until you drop real Mininet files (`summary_metrics.csv`, `probe.csv`, `iperf3_flow1.json`, `iperf3_flow2.json`, `delay_schedule.csv`) into the **Real Data** tab, which flips the badge to **`Loaded Mininet Data`**.
- **Important — Modeled Simulation vs. Real Mininet Data:** The live `Modeled Simulation` does **not** run real Linux `tcp_cubic`, `tcp_bbr`, `htb`, `fq_codel`, `cake`, or `netem` packet-by-packet. It reuses the **exact** link constants (`50 Mbps`, `35 ms` RTT, `BDP = 218,750 B`, `95.64%` header ceiling), `d_ow(t)` delay schedule, Mathis ceiling equations, Jain's $J$, and `tc` commands, while approximating TCP/AQM dynamics toward literature-based steady-state targets (plus visually scaled packet drops). For example, on `delay_loss_002 + HTB+FQ-CoDel + CUBIC+BBRv1`:

  | Metric | Live UI Model (`ui/sim.js`) | Real WSL2 Smoke Test (`results/wsl_smoke/`) |
  | :--- | :---: | :---: |
  | Flow share (`CUBIC / BBRv1`) | `48.0% / 52.0%` | **`49.2% / 50.8%`** |
  | Jain's Fairness ($J$) | `0.9984` | **`0.9997`** |
  | Mean probe $\Delta\text{RTT}$ | `2.3 ms` | **`0.39 ms`** (`seq ≥ 1`) |
  | Mean `s1-eth1` backlog | `32.0 KB` | **`10.8 KB`** |
  | Kernel quirks (`seq=0` ARP spike, `0.5 s` burst) | Not modeled | **Present** (`70.93 ms`, `62.85 Mbps`) |

  *Use the live simulation to teach intuition during presentations, and cite **Real Data / Mininet CSVs** for all experimental claims.*
- **Animated Dumbbell Topology:** Watch magnitude-scaled packet dots traverse `H1`/`H2`/`H3` → `S1` (smoothly morphing between one saturated FIFO line and three isolated FQ-CoDel/CAKE lanes) → `S2` (orbiting LEO satellite + expanding amber handover reticle every `15 s`) → `H4`/`H5`, with hollow reverse ACKs on `S2 → S1` and coral drop arcs. Click any node (`H1–H5`, `S1`, `S2`) to inspect live IP, stats, and its `tc`/`iperf3` command.
- **Views:** `Live Atlas`, `Compare` (fixed-scale queue comparison), `Real Data` (drag-and-drop loader), and `tc Plan` (live copyable Linux shell script).
- **Shortcuts:** `Space` Play/Pause · `H` trigger manual handover · `R` Reset · `1–4` switch tabs · `Esc` close inspector/drawer. Honors `prefers-reduced-motion`.

---

## 4. Project Structure

```text
project/
├── docs/
│   ├── final_report/
│   │   ├── CMP625_Final_Report_IEEE.pdf         # Compiled IEEE final report PDF
│   │   └── CMP625_Final_Report_IEEE.tex         # IEEE two-column final report (with real 85-run data)
│   ├── proposal/
│   │   ├── CMP625_Project_Proposal.pdf          # Compiled proposal PDF
│   │   └── CMP625_Project_Proposal_Report.tex   # Proposal LaTeX source
│   ├── prompts/
│   │   └── slides_prompt_revised.md             # 12-slide final presentation prompt
│   └── slides/
│       └── CMP625_N24120203_Eren_Karadag_TCP_Coexistence_in_LEO_Networks.pptx  # Final presentation deck
├── results/
│   ├── wsl_smoke/                           # Verified 15 s WSL2 smoke test (tracked)
│   └── real_1seed/                          # Completed 85-run WSL2 dataset + PNG figures (tracked)
├── src/cmp625_leo/
│   ├── __init__.py
│   ├── config.py                            # Constants, profiles, matrix builders
│   ├── channel.py                           # Delay schedule + Mathis ceiling helpers
│   ├── tc_commands.py                       # Pure tc / ethtool / sysctl builders
│   ├── topology.py                          # Decoupled Mininet dumbbell topology
│   ├── telemetry.py                         # 20 Hz UDP probe/echo + log parsers
│   ├── runner.py                            # Dry-run planner & Mininet suite runner
│   ├── metrics.py                           # J, share %, convergence, ΔRTT, retrans
│   └── plots.py                             # Matplotlib report figures
├── ui/
│   ├── index.html                           # Zero-build Star Atlas visualizer
│   ├── styles.css
│   ├── sim.js
│   ├── canvas.js
│   ├── charts.js
│   ├── loader.js
│   └── app.js
├── scripts/preflight.sh                     # Linux kernel / module / OVS checks
├── tests/test_core.py                       # 15 stdlib unit tests
├── run_experiment.py                        # CLI entry point
├── Dockerfile                               # Ubuntu 24.04 + Mininet container
├── requirements.txt                         # Optional matplotlib>=3.8
├── PRODUCT.md                               # Visualizer product spec
├── DESIGN.md                                # Star Atlas design tokens
└── README.md
```

---

## 5. Test & Inspect on Windows (No Linux Required)

```powershell
# Run unit tests (including a live localhost UDP 20 Hz probe test)
python -m unittest discover -s tests -v

# Generate delay schedules, exact tc commands, and full run manifest
python run_experiment.py --mode dry-run --out-dir results
```

---

## 6. Run Real Experiments on Linux (WSL2, Linux VM, or Privileged Docker)

Mininet and `tc` require a Linux kernel with `tcp_bbr`, `sch_htb`, `sch_fq_codel`, `sch_cake`, and `sch_netem`.

> **WSL2 Note on `CAKE`:** Stock Microsoft WSL2 kernels omit `sch_cake` (`# CONFIG_NET_SCH_CAKE is not set`). `runner.py` automatically detects this and skips `cake` runs cleanly so sweeps finish without crashing. Docker running inside WSL2 shares the same WSL2 kernel—use a native Ubuntu VM or custom WSL2 kernel if you want real `CAKE` measurements.

### Option A: Privileged Docker container (on a Linux / WSL2 Docker host)
```bash
docker build -t cmp625-leo .
docker run --rm -it --privileged -v "$(pwd)/results:/workspace/results" cmp625-leo
```
Inside the container:
```bash
# Quick smoke test (1 run, 15 s)
python3 run_experiment.py --mode single --channel delay_loss_002 --queue fq_codel --traffic cubic_bbr --duration 15

# Full proposal suite (baselines + 75 primary + staggered + CAKE tuning; resumable)
python3 run_experiment.py --mode baseline
python3 run_experiment.py --mode primary
python3 run_experiment.py --mode staggered
python3 run_experiment.py --mode cake-tuning
```

### Option B: Native Linux / Ubuntu VM
```bash
sudo apt-get update && sudo apt-get install -y python3 python3-matplotlib mininet openvswitch-switch iproute2 iperf3 ethtool
sudo modprobe tcp_bbr sch_htb sch_fq_codel sch_cake sch_netem
sudo service openvswitch-switch start
bash scripts/preflight.sh
sudo python3 run_experiment.py --mode primary
```

---

## 7. Analyze & Generate Figures

```bash
python3 run_experiment.py --mode analyze --results-dir results --out-dir results
python3 run_experiment.py --mode plot --results-dir results --out-dir results
```

Outputs land in:
- `results/summary/summary_metrics.csv` (also loadable straight into [ui/index.html](ui/index.html) → **Real Data**)
- `results/figures/delay_schedule.png`, `fairness_heatmap.png`, `drtt_cdf_*.png`
