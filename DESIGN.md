# Design System — CMP625 Star Atlas Visualizer

## Aesthetic World
**Star Atlas (`notation-diagram-systems-star-atlas`)** in Operate mode: a calm, deep-navy celestial chart built for graduate seminar projection and live technical demonstration. Faint polar rings, static starfield dust, hairline chart-blue seams, and magnitude-scaled packet dots turn abstract TCP queue mechanics into an unmistakable spatial instrument without neon clutter or card bloat.

## Color Tokens
- `--bg-sky`: `#0a1021` — primary deep-navy canvas ground
- `--bg-rail`: `#070c1a` — recessed control rail and code surface
- `--bg-plate`: `#101a30` — elevated panels, chart plates, metric strip
- `--bg-elevated`: `#16233d` — active tab pill, table headers, insight bar
- `--line-chart`: `#24374f` — primary 1px hairline seams
- `--line-subtle`: `rgba(242, 242, 233, 0.12)` — internal dividers
- `--ink`: `#f2f2e9` — chalk-white primary ink
- `--ink-secondary`: `#c4cfe0` — secondary body copy
- `--ink-muted`: `#93a4bc` — labels and metadata (≥ 6:1 on `#101a30`)
- `--amber-glow`: `#ffb36b` — CUBIC flow, active queue borders, handover alert text
- `--amber-star`: `#ff4d2e` — handover reticle ripple, packet drops, severe saturation
- Primary action fill: `#c73218` with `#fffaf5` label (≥ 5.6:1 contrast)
- `--bbr-sky`: `#6bd4ee` — BBRv1 flow, active segmented controls
- `--probe-mint`: `#92e0a6` — 20 Hz sparse UDP probe express lane and healthy metrics

## Typography
- **UI & body:** `Public Sans`, fallback `"Segoe UI", system-ui, -apple-system, sans-serif`
- **Plate title accent:** `Source Serif 4` italic (`16px`), fallback `Georgia, serif` — used strictly for the dumbbell plate heading
- **Data & code:** `Cascadia Mono`, fallback `Consolas, ui-monospace, monospace` with `font-variant-numeric: tabular-nums` — reserved strictly for numeric telemetry, IP addresses, interfaces, and Linux `tc` commands
- Minimum UI label size: `12px` across projector-facing controls and captions

## Layout & Spacing
- Persistent `276px` sticky left control rail (`<= 920px` collapses into a slide-in drawer)
- Sticky single-line topbar (`60px` min-height) with view tabs (`Live Atlas`, `Compare`, `Real Data`, `tc Plan`), unmistakable data-source badge (`Modeled Simulation` vs. `Loaded Mininet Data`), and transport controls
- Full-width `360px` (`290px` mobile) orbital dumbbell canvas above a 5-cell tabular telemetry strip and aligned 2-column fixed-scale chart plates
- Honest dual-mode separation: live modeled runs always carry the amber `Modeled Simulation` badge; real uploaded Mininet CSV/JSON traces flip the badge to mint `Loaded Mininet Data`

## Signature Interaction & Motion Grammar
- **Focal moment:** `requestAnimationFrame` high-DPI dumbbell `<canvas>` where magnitude-scaled packet dots traverse Bezier access links into `S1` (smoothly morphing between one saturated FIFO checkout line with diagonal hatch vs. three isolated FQ-CoDel / CAKE lanes), then slow/speed across the `S2` `netem` highway in sync with the orbiting LEO satellite and expanding amber handover reticle every `15 s`
- **UI transitions:** `150–280 ms` `cubic-bezier(0.16, 1, 0.3, 1)` for active option states, sliding tab indicator, switch knobs, and pane entrances
- **Reduced motion (`prefers-reduced-motion: reduce`):** snaps FIFO/AQM lane geometry immediately without interpolation, slows ambient packet flow to gentle readable steps, and collapses CSS transition durations to `0.01ms` while keeping every state/color update intact
- **Performance:** starfield and polar grid cached to an offscreen canvas; loop pauses automatically when tab is hidden (`visibilitychange`) or paused
