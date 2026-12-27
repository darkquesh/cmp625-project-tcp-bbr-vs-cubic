"""Command-line entry point for the CMP625 LEO TCP coexistence testbed."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import List, Tuple

# Ensure `src/` is importable when invoked directly as `python run_experiment.py`
ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from cmp625_leo.config import (  # noqa: E402
    ALL_QUEUES,
    CHANNEL_PROFILES,
    DEFAULT_DURATION_S,
    DEFAULT_SEEDS,
    TRAFFIC_PROFILES,
    ExperimentSpec,
    build_baseline_specs,
    build_cake_tuning_subset,
    build_exp_id,
    build_primary_matrix,
    build_staggered_subset,
)
from cmp625_leo.metrics import analyze_results_dir  # noqa: E402
from cmp625_leo.plots import generate_all_plots  # noqa: E402
from cmp625_leo.runner import run_dry_run, run_suite_mininet  # noqa: E402


def _parse_seeds(raw: str) -> Tuple[int, ...]:
    return tuple(int(s.strip()) for s in raw.split(",") if s.strip())


def _select_specs(mode: str, args: argparse.Namespace, seeds: Tuple[int, ...]) -> List[ExperimentSpec]:
    if mode == "baseline":
        return build_baseline_specs(seeds=seeds, duration_s=args.duration)
    if mode == "primary":
        return build_primary_matrix(seeds=seeds, duration_s=args.duration)
    if mode == "staggered":
        return build_staggered_subset(seeds=seeds, duration_s=args.duration, stagger_s=args.stagger)
    if mode == "cake-tuning":
        return build_cake_tuning_subset(seeds=seeds, duration_s=args.duration)
    if mode == "all":
        return (
            build_baseline_specs(seeds=seeds, duration_s=args.duration)
            + build_primary_matrix(seeds=seeds, duration_s=args.duration)
            + build_staggered_subset(seeds=seeds, duration_s=args.duration, stagger_s=args.stagger)
            + build_cake_tuning_subset(seeds=seeds, duration_s=args.duration)
        )
    if mode == "single":
        ch = CHANNEL_PROFILES[args.channel]
        q = ALL_QUEUES[args.queue]
        tr = None if args.traffic == "probe_only" else TRAFFIC_PROFILES[args.traffic]
        tr_name = "probe_only" if tr is None else tr.name
        return [
            ExperimentSpec(
                exp_id=build_exp_id("single", ch.name, q.name, tr_name, seeds[0]),
                suite="single",
                channel=ch,
                queue=q,
                traffic=tr,
                seed=seeds[0],
                duration_s=args.duration,
                stagger_s=args.stagger,
            )
        ]
    raise ValueError(f"Unsupported mode: {mode}")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="CMP625 LEO satellite TCP BBRv1 vs. CUBIC + AQM testbed"
    )
    parser.add_argument(
        "--mode",
        required=True,
        choices=["dry-run", "single", "baseline", "primary", "staggered", "cake-tuning", "all", "analyze", "plot"],
        help="Execution mode. Use 'dry-run' on Windows to inspect plans and schedules.",
    )
    parser.add_argument("--out-dir", default="results", help="Output directory for logs/plans.")
    parser.add_argument("--results-dir", default="results", help="Input directory for analyze/plot.")
    parser.add_argument("--duration", type=int, default=DEFAULT_DURATION_S, help="Seconds per run (default: 60).")
    parser.add_argument("--seeds", default=",".join(str(s) for s in DEFAULT_SEEDS), help="Comma-separated RNG seeds.")
    parser.add_argument("--stagger", type=float, default=0.0, help="Seconds before Flow 2 joins (default: 20 for staggered mode).")
    parser.add_argument("--channel", default="delay_loss_002", choices=sorted(CHANNEL_PROFILES.keys()))
    parser.add_argument("--queue", default="fq_codel", choices=sorted(ALL_QUEUES.keys()))
    parser.add_argument("--traffic", default="cubic_bbr", choices=sorted(list(TRAFFIC_PROFILES.keys()) + ["probe_only"]))
    parser.add_argument("--no-resume", action="store_true", help="Re-run configs even if meta.json already exists.")
    args = parser.parse_args()

    seeds = _parse_seeds(args.seeds)
    out_dir = Path(args.out_dir)

    if args.mode == "staggered" and args.stagger == 0.0:
        args.stagger = 20.0
    if args.mode == "all" and args.stagger == 0.0:
        args.stagger = 20.0

    if args.mode == "dry-run":
        specs = _select_specs("all", args, seeds)
        manifest = run_dry_run(specs, out_dir / "dry_run")
        print(json.dumps({k: v for k, v in manifest.items() if k != "specs"}, indent=2))
        return

    if args.mode == "analyze":
        summary_csv = analyze_results_dir(Path(args.results_dir), out_dir / "summary")
        print(f"Wrote summary CSV: {summary_csv}")
        return

    if args.mode == "plot":
        paths = generate_all_plots(Path(args.results_dir), out_dir / "figures")
        for p in paths:
            print(f"Generated figure: {p}")
        return

    specs = _select_specs(args.mode, args, seeds)
    print(f"Running {len(specs)} experiment(s) in mode='{args.mode}' -> {out_dir}")
    run_suite_mininet(specs, out_dir=out_dir, resume=not args.no_resume)


if __name__ == "__main__":
    main()
