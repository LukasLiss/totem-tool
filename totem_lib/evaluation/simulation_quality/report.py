"""Thesis figures and tables from the results of ``run_evaluation.py``.

Run from ``totem_lib/`` with ``backend/.venv`` active::

    python evaluation/simulation_quality/report.py

Reads ``results/runtime.csv``, ``metrics.csv`` and ``scaling.csv`` and writes
into ``results/``:

- ``summary.csv``: mean, std and number of runs per log, scenario, model,
  metric and detail;
- ``tables/<metric>.csv`` and ``tables.md``: one table per metric with the
  mean ± std of every tool per log and scenario;
- ``tables/runtime.csv``: mean discovery and play-out time per log, scenario
  and tool;
- ``figures/runtime_discovery.pdf``, ``runtime_playout_case_centric.pdf`` and
  ``runtime_playout_object_centric.pdf``: discovery time over all scenarios and
  play-out time per run over the case-centric and the object-centric
  scenarios, per tool, colored by log;
- ``figures/runtime_scaling.pdf``: discovery time of Simple/Advanced over the
  size of the training log and play-out time over the size of the simulated
  log, log-log with a power-law fit per model.
"""

import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import polars as pl  # noqa: E402
from matplotlib.lines import Line2D  # noqa: E402
from matplotlib.ticker import FuncFormatter, NullFormatter  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from simulation_quality import config  # noqa: E402

TOOLS = config.TOOLS
TOOL_LABELS = {
    "simple": "Simple",
    "advanced": "Advanced",
    "agentsim": "AgentSimulator",
    "simod": "Simod",
    "ocps": "OCPS",
}
TOOL_COLORS = {
    "simple": "#2a78d6",
    "advanced": "#eb6834",
    "agentsim": "#1baf7a",
    "simod": "#eda100",
    "ocps": "#e87ba4",
}
TOOL_MARKERS = {"simple": "o", "advanced": "s"}
LOG_LABELS = {
    "order_management": "OM",
    "procurechange": "ProcureChange",
    "loanapp": "LoanApp",
    "bpi12w": "BPI12W",
}
TEXT = "#3d3d3a"
GRID = "#e4e3df"


def _plain_log_axis(ax, axis="y"):
    """Log axis labelled with plain numbers (0.5, 1, 10) instead of powers."""
    target = ax.yaxis if axis == "y" else ax.xaxis
    target.set_major_formatter(FuncFormatter(lambda v, _: f"{v:g}"))
    target.set_minor_formatter(NullFormatter())


def _style(ax):
    ax.grid(True, which="major", color=GRID, linewidth=0.6)
    ax.set_axisbelow(True)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color(GRID)
    ax.tick_params(colors=TEXT, labelsize=8)
    ax.xaxis.label.set_color(TEXT)
    ax.yaxis.label.set_color(TEXT)


def summarize(metrics_csv: Path) -> pl.DataFrame:
    """Mean, std and number of runs of every metric per log, scenario and model."""
    metrics = pl.read_csv(
        metrics_csv, schema_overrides={"detail": pl.Utf8, "value": pl.Float64}
    )
    return (
        metrics.with_columns(
            pl.col("detail").fill_null(""), pl.col("value").fill_nan(None)
        )
        .group_by(["log", "scenario", "model", "metric", "detail"])
        .agg(
            pl.col("value").mean().alias("mean"),
            pl.col("value").std().alias("std"),
            pl.col("value").count().alias("runs"),
        )
        .sort(["log", "scenario", "metric", "detail", "model"])
    )


def _scaling_panel(ax, data, x, y, xlabel, ylabel):
    """One log-log panel with a power-law fit per model; the slope is in the
    legend."""
    for model in [m for m in TOOLS if m in set(data["model"])]:
        rows = data.filter(pl.col("model") == model)
        xs = rows[x].to_numpy().astype(float)
        ys = rows[y].to_numpy().astype(float)
        valid = (xs > 0) & (ys > 0)
        slope, intercept = np.polyfit(np.log10(xs[valid]), np.log10(ys[valid]), 1)
        ax.scatter(
            xs,
            ys,
            s=16,
            alpha=0.55,
            color=TOOL_COLORS[model],
            marker=TOOL_MARKERS.get(model, "o"),
            edgecolors="white",
            linewidths=0.5,
            label=f"{TOOL_LABELS[model]} (slope {slope:.2f})",
        )
        grid = np.logspace(np.log10(xs[valid].min()), np.log10(xs[valid].max()), 50)
        ax.plot(grid, 10**intercept * grid**slope, color=TOOL_COLORS[model], lw=2)
    ax.set_xscale("log")
    ax.set_yscale("log")
    _plain_log_axis(ax, "x")
    _plain_log_axis(ax, "y")
    ax.set_xlabel(xlabel)
    ax.set_ylabel(ylabel)
    _style(ax)
    ax.legend(frameon=False, fontsize=7, labelcolor=TEXT)


def plot_runtime_scaling(scaling_csv: Path, out_dir: Path):
    """Two figures, all scenarios and shares pooled: discovery time over the
    training log size (``runtime_scaling_discovery.pdf``) and play-out time over
    the simulated log size (``runtime_scaling_playout.pdf``).

    Play-out is plotted against the simulated events because a smaller training
    share lowers the learned arrival rate and therefore the simulated log, so
    the training size does not determine the play-out work.
    """
    data = pl.read_csv(scaling_csv)
    discovery = data.unique(["log", "scenario", "model", "share"])
    for frame, x, y, xlabel, ylabel, name in (
        (
            discovery,
            "train_events",
            "discovery_s",
            "Events in the training log",
            "Discovery time [s]",
            "runtime_scaling_discovery.pdf",
        ),
        (
            data,
            "simulated_events",
            "simulation_s",
            "Events in the simulated log",
            "Play-out time per run [s]",
            "runtime_scaling_playout.pdf",
        ),
    ):
        fig, ax = plt.subplots(figsize=(4.2, 3.2))
        _scaling_panel(ax, frame, x, y, xlabel, ylabel)
        _save(fig, out_dir / name)


# Logs are colored apart from the tool colors (the tools are on the x-axis);
# the markers repeat the distinction for color-blind readers.
LOG_COLORS = {
    "loanapp": "#6250d6",
    "bpi12w": "#008300",
    "order_management": "#e34948",
    "procurechange": "#eda100",
}
LOG_MARKERS = {
    "loanapp": "o",
    "bpi12w": "s",
    "order_management": "^",
    "procurechange": "D",
}


SHORT_TOOL_LABELS = {**TOOL_LABELS, "agentsim": "AgentSim"}


def _marker_style(log, entire):
    return {
        "marker": LOG_MARKERS[log],
        "facecolors": LOG_COLORS[log] if entire else "white",
        "edgecolors": LOG_COLORS[log],
        "linewidths": 0.9,
    }


def _tool_axis(ax, tools):
    ax.set_xticks(range(len(tools)))
    ax.set_xticklabels([SHORT_TOOL_LABELS[t] for t in tools])
    ax.set_xlim(-0.5, len(tools) - 0.5)
    _style(ax)
    ax.grid(False, axis="x")


def _log_handle(log, entire, label):
    return Line2D(
        [],
        [],
        linestyle="",
        marker=LOG_MARKERS[log],
        markersize=6,
        markerfacecolor=LOG_COLORS[log] if entire else "white",
        markeredgecolor=LOG_COLORS[log],
        label=label,
    )


def _save(fig, out: Path):
    fig.tight_layout()
    out.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out)
    plt.close(fig)


def plot_runtime_discovery(runtime_csv: Path, out: Path):
    """Discovery time per tool on a log axis, one point per scenario (discovery
    runs once per scenario). Within a tool every log has its own column, colored
    by log; filled markers are the entire log, hollow markers its process
    areas."""
    data = pl.read_csv(runtime_csv).unique(
        ["log", "scenario", "model"], maintain_order=True
    )
    tools = [t for t in TOOLS if t in set(data["model"])]
    logs = [log for log in LOG_COLORS if log in set(data["log"])]
    width = 0.7 / len(logs)
    fig, ax = plt.subplots(figsize=(4.2, 3.3))
    for x, model in enumerate(tools):
        rows = data.filter(pl.col("model") == model)
        for log, scenario, value in rows.select(
            ["log", "scenario", "discovery_s"]
        ).rows():
            offset = (logs.index(log) - (len(logs) - 1) / 2) * width
            ax.scatter(
                [x + offset],
                [value],
                s=22,
                alpha=0.8,
                zorder=3,
                **_marker_style(log, scenario == "entire"),
            )
    _tool_axis(ax, tools)
    ax.set_yscale("log")
    _plain_log_axis(ax, "y")
    ax.set_ylabel("Discovery time [s]")
    handles = []
    for log in logs:
        label = LOG_LABELS.get(log, log)
        if log in config.OCEL_LOGS:
            handles.append(_log_handle(log, True, f"{label} entire"))
            handles.append(_log_handle(log, False, f"{label} process areas"))
        else:
            handles.append(_log_handle(log, True, label))
    ax.legend(
        handles=handles,
        frameon=False,
        fontsize=7,
        labelcolor=TEXT,
        loc="upper center",
        bbox_to_anchor=(0.5, -0.12),
        ncol=2,
    )
    _save(fig, out)


def _break_marks(top, bottom):
    """Diagonal marks on the left y-axis where it is cut."""
    kwargs = {
        "marker": [(-1, -0.5), (1, 0.5)],
        "markersize": 8,
        "linestyle": "none",
        "color": GRID,
        "mec": TEXT,
        "mew": 1,
        "clip_on": False,
    }
    top.plot([0], [0], transform=top.transAxes, **kwargs)
    bottom.plot([0], [1], transform=bottom.transAxes, **kwargs)


SCENARIO_ABBREVIATIONS = {
    "entire": "E",
    "orders_items": "OI",
    "items_packages": "IP",
    "ordering": "O",
    "receiving": "R",
    "invoicing": "I",
}


def plot_runtime_playout(runtime_csv: Path, log: str, out: Path, cut_tool=None):
    """Play-out time per run and tool for one log on a linear axis. Within a
    tool every scenario has its own column (entire filled, process areas
    hollow); every run is a point and the black bar marks mean ± std of the
    scenario. With ``cut_tool`` the y-axis is cut: that tool's runs are shown in
    a separate upper section, the others below."""
    sub = pl.read_csv(runtime_csv).filter(pl.col("log") == log)
    tools = [t for t in TOOLS if t in set(sub["model"])]
    scenarios = [
        s
        for s in dict.fromkeys(
            ("entire", *config.OCEL_LOGS.get(log, {}).get("scenarios", {}))
        )
        if s in set(sub["scenario"])
    ]
    width = 0.7 / len(scenarios)
    rng = np.random.default_rng(0)
    if cut_tool is None:
        fig, ax = plt.subplots(figsize=(3.4, 2.7))
        axes = [ax]
    else:
        fig, (top, ax) = plt.subplots(
            2,
            1,
            sharex=True,
            figsize=(3.4, 2.9),
            gridspec_kw={"height_ratios": [1, 3]},
        )
        axes = [top, ax]
    extent = {"low": [], "high": []}
    columns = []
    for x, model in enumerate(tools):
        for index, scenario in enumerate(scenarios):
            values = (
                sub.filter(
                    (pl.col("model") == model) & (pl.col("scenario") == scenario)
                )["simulation_s"]
                .to_numpy()
                .astype(float)
            )
            if not len(values):
                continue
            pos = x + (index - (len(scenarios) - 1) / 2) * width
            columns.append((pos, SCENARIO_ABBREVIATIONS.get(scenario, scenario)))
            jitter = rng.uniform(-width * 0.25, width * 0.25, len(values))
            mean = values.mean()
            std = values.std(ddof=1) if len(values) > 1 else 0.0
            extent["high" if model == cut_tool else "low"] += [
                values.min(),
                values.max(),
                mean - std,
                mean + std,
            ]
            for target in axes:
                target.scatter(
                    pos + jitter,
                    values,
                    s=16,
                    alpha=0.6,
                    zorder=2,
                    **_marker_style(log, scenario == "entire"),
                )
                target.errorbar(
                    pos,
                    mean,
                    yerr=std,
                    fmt="_",
                    markersize=12,
                    markeredgewidth=1.6,
                    color=TEXT,
                    elinewidth=1,
                    capsize=2,
                    zorder=4,
                )
    _tool_axis(ax, tools)
    if len(scenarios) > 1:
        ax.xaxis.remove_overlapping_locs = False
        ax.set_xticks([p for p, _ in columns], minor=True)
        ax.set_xticklabels([a for _, a in columns], minor=True, fontsize=6)
        ax.tick_params(axis="x", which="minor", length=2, colors=TEXT, pad=2)
        ax.tick_params(axis="x", which="major", length=0, pad=12)
    ax.set_ylim(0, max(extent["low"]) * 1.1)
    if cut_tool is None:
        ax.set_ylabel("Play-out time per run [s]")
    else:
        lo, hi = min(extent["high"]), max(extent["high"])
        pad = (hi - lo) * 0.15
        top.set_ylim(lo - pad, hi + pad)
        _style(top)
        top.grid(False, axis="x")
        top.spines["bottom"].set_visible(False)
        top.tick_params(axis="x", which="both", bottom=False)
        _break_marks(top, ax)
        fig.text(
            0.02,
            0.5,
            "Play-out time per run [s]",
            rotation=90,
            va="center",
            ha="left",
            color=TEXT,
        )
        fig.tight_layout(rect=(0.07, 0, 1, 1), h_pad=0.3)
        out.parent.mkdir(parents=True, exist_ok=True)
        fig.savefig(out)
        plt.close(fig)
        return
    _save(fig, out)


def runtime_table(runtime_csv: Path, out: Path | None) -> pl.DataFrame:
    """Mean discovery and play-out time per log, scenario and tool. OCPS's
    play-out includes its object generation."""
    table = (
        pl.read_csv(runtime_csv)
        .group_by(["log", "scenario", "model"])
        .agg(
            pl.col("discovery_s").mean().alias("discovery_s"),
            pl.col("simulation_s").mean().alias("playout_s"),
            pl.col("simulation_s").std().alias("playout_std_s"),
            pl.len().alias("runs"),
        )
        .sort(["log", "scenario", "model"])
    )
    if out is not None:
        out.parent.mkdir(parents=True, exist_ok=True)
        table.write_csv(out)
    return table


def metric_tables(summary_csv: Path, out_dir: Path, models=TOOLS) -> Path:
    """One table per metric: rows log/scenario/detail, columns tools.

    Returns:
        Path of the Markdown file that collects all tables.
    """
    summary = pl.read_csv(
        summary_csv,
        schema_overrides={"detail": pl.Utf8, "mean": pl.Float64, "std": pl.Float64},
    ).filter(pl.col("model").is_in(list(models)))
    summary = summary.with_columns(
        pl.col("detail").fill_null(""),
        pl.when(pl.col("std").is_null())
        .then(pl.col("mean").round(4).cast(pl.Utf8))
        .otherwise(
            pl.format(
                "{} ± {}",
                pl.col("mean").round(4),
                pl.col("std").round(4),
            )
        )
        .alias("cell"),
    )
    tables_dir = out_dir / "tables"
    tables_dir.mkdir(parents=True, exist_ok=True)
    markdown = []
    for metric in summary["metric"].unique().sort().to_list():
        table = (
            summary.filter(pl.col("metric") == metric)
            .pivot(values="cell", index=["log", "scenario", "detail"], on="model")
            .sort(["log", "scenario", "detail"])
        )
        ordered = [m for m in models if m in table.columns]
        table = table.select(["log", "scenario", "detail", *ordered]).rename(
            {m: TOOL_LABELS[m] for m in ordered}
        )
        table.write_csv(tables_dir / f"{metric}.csv")
        markdown.append(f"## {metric}\n")
        header = "| " + " | ".join(table.columns) + " |"
        markdown.append(header)
        markdown.append("|" + "---|" * len(table.columns))
        for row in table.iter_rows():
            markdown.append(
                "| " + " | ".join("" if v is None else str(v) for v in row) + " |"
            )
        markdown.append("")
    path = out_dir / "tables.md"
    path.write_text("\n".join(markdown), encoding="utf-8")
    return path


def main() -> None:
    results = config.RESULTS_DIR
    summarize(results / "metrics.csv").write_csv(results / "summary.csv")
    metric_tables(results / "summary.csv", results)
    runtime_table(results / "runtime.csv", results / "tables" / "runtime.csv")
    figures = results / "figures"
    runtime = results / "runtime.csv"
    plot_runtime_discovery(runtime, figures / "runtime_discovery.pdf")
    for log in config.CASE_CENTRIC_LOGS:
        plot_runtime_playout(runtime, log, figures / f"runtime_playout_{log}.pdf")
    for log in config.OCEL_LOGS:
        plot_runtime_playout(
            runtime, log, figures / f"runtime_playout_{log}.pdf", cut_tool="ocps"
        )
    plot_runtime_scaling(results / "scaling.csv", figures)


if __name__ == "__main__":
    main()
