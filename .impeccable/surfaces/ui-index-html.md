---
version: 1
slug: "ui-index-html"
primary_target: "ui/index.html"
related_targets: []
---

# Surface Brief — CMP625 Interactive Visualizer (`ui/index.html`)

- **Mode:** Operate (code-led)
- **Audience:** Graduate student presenting live on a classroom projector + instructor/classmates; later used to inspect real Mininet CSV/JSON outputs.
- **Job:** Make TCP BBRv1 vs. CUBIC coexistence, bufferbloat, dynamic LEO delays, and AQM lane isolation immediately legible via animated dumbbell packets, live stats, and aligned charts—plus drag-and-drop real Mininet result inspection.
- **Constraints:** Zero build step (plain static HTML/CSS/JS), honest labeling between **Modeled Simulation** and **Loaded Mininet Data**, exact project constants (`50 Mbps`, `35 ms` RTT, `BDP = 218,750 B`, `s1-eth1` separated from `s2-eth1/2/3`), sleek animations honoring `prefers-reduced-motion`.

## Direction contract

- **THESIS:** Turn an abstract TCP congestion-control study into a living celestial-chart dumbbell plate where every packet dot's size, speed, lane, and drop trajectory makes the math visible at projector distance—refusing the generic white card SaaS dashboard and glowing neon hacker console.
- **OWN-WORLD:** Star Atlas (`notation-diagram-systems-star-atlas`) applied with Operate-mode discipline: deep navy plate (`#0b1424` / `#101d33`), chalk-white ink (`#eef3f9`), faint polar coordinate rings around `S1`/`S2`, night-vision amber (`#f0aa45`) for CUBIC and handover event rings, sky blue (`#5fc2eb`) for BBRv1, mint (`#8de09f`) for 20 Hz sparse probes, coral (`#f27262`) for drops, crisp sans UI + tabular numerals + subtle italic serif plate titles.
- **STORY:** Flip between queue policies (`bfifo 0.5× BDP`, `bfifo 1× BDP`, `pfifo 1000 pkts`, `FQ-CoDel`, `CAKE`), channels (`static_clean`, `delay_only`, `loss_002`, `delay_loss_002`, `delay_loss_050`), and traffic (`cubic_cubic`, `bbr_bbr`, `cubic_bbr` + staggered `t=20s`); immediately watch packets reorganize into one line vs. isolated lanes, feel the `15 s` handover ring expand, verify stats/charts update, inspect any node's live `tc` state, and optionally drop in real Mininet CSV/JSON files.
- **FIRST VIEWPORT:** Persistent `268px` left control rail paired with a commanding upper **Orbital Dumbbell Plate** (`S1` toll booth + `S2` `netem` highway + orbiting LEO satellite + live animated packets), a 5-value tabular telemetry strip directly beneath (`Jain's J` + share %, `ΔRTT p99`, `Current RTT / Base`, `Utilization`, `Queue Backlog`), and two aligned live charts (`Throughput`, `RTT vs. Scheduled Orbit`) visible above/at the fold at `1440×900`.
- **FORM:** `challenger-star-atlas` (selected by user over assigned Candidate 6 Classroom Slate, Swiss Transit Map, and The usual), `seed:a2e654747c6f4392`.
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
