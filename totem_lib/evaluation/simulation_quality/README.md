# Simulation-quality evaluation

Compares our process-area simulation (Simple, Advanced) with AgentSimulator and
Simod on case-centric logs (LoanApp, BPI12W) and with Knopp et al.'s OCPS on
object-centric logs (Order Management, ProcureChange). The protocol follows
Chapela-Campa et al.: temporal 80/20 split, ten runs per tool, metrics against
the test log.

## Layout

| Step | Path | Content |
|------|------|---------|
| 1–3 | `run_evaluation.py` | Script: prepares and splits the logs, runs all simulations, scores them. |
| 4 | `report.py` | Script: summary, per-metric tables and runtime figures. |
| 1 | `prepare.py`, `split.py` | Download, resource typing (incl. role discovery), temporal split. |
| 2 | `simulators.py` | Our model (Simple/Advanced, incl. runtime scaling) and the comparison tools AgentSimulator, Simod and OCPS, one section each. |
| 2 | `tool_runners/` | Scripts that run inside the other tools' environments, their patches and frozen requirements. |
| 3 | `metrics.py` | Test-window restriction and the metric suite applied to every tool. |
| – | `config.py` | All settings: sources, logs, scenarios, run counts, seeds, paths. |
| – | `common.py` | Parquet storage, `Split`, case-centric CSV ↔ OCEL, executions. |

`data/` and `results/` are not tracked.

## Setup

Our side runs in `backend/.venv` (see `DEVELOPMENT.md`). The other tools live
next to the repository in `eval_tools/`, each with a Python 3.11 environment:

| Tool | Clone | Patch | Environment |
|------|-------|-------|-------------|
| AgentSimulator | `github.com/lukaskirchdorfer/AgentSimulator` @ `665a692` | `tool_runners/agentsim.patch` | `venv_agentsim` ← `requirements_agentsim.txt` |
| Simod (discovery) | — (`pip install simod==4.1.1`) | — | `venv_simod` ← `requirements_simod.txt` |
| Simod models via Prosimos | — | — | `venv_prosimos` ← `requirements_prosimos.txt` |
| OCPS | `github.com/beneknopp/OCPS` @ `75e4baa` | `tool_runners/ocps.patch` | `venv_ocps` ← `requirements_ocps.txt` |

For OCPS, from this folder (AgentSimulator likewise):

```bash
TOOLS=../../../../eval_tools
git clone https://github.com/beneknopp/OCPS $TOOLS/OCPS
git -C $TOOLS/OCPS checkout 75e4baa
git -C $TOOLS/OCPS apply "$PWD/tool_runners/ocps.patch"
python -m venv $TOOLS/venv_ocps
$TOOLS/venv_ocps/Scripts/python -m pip install -r tool_runners/requirements_ocps.txt
```

## Running

From `totem_lib/` with `backend/.venv` active:

```bash
python evaluation/simulation_quality/run_evaluation.py   # steps 1-3
python evaluation/simulation_quality/report.py           # step 4
```

`run_evaluation.py` keeps everything of one tool and scenario in
`results/<log>/<scenario>/<model>/` (runs, `runtime.csv`, `scaling.csv`,
`metrics.csv`) and collects these files into `results/runtime.csv`,
`results/scaling.csv` and `results/metrics.csv`. From those, `report.py` builds
`results/summary.csv`, `results/tables/`, `results/tables.md` and
`results/figures/`.

Every step skips what already exists, so an interrupted run continues where it
stopped. To recompute a tool, delete its folder `results/<log>/<scenario>/<model>/`
(after changing our simulation: all `simple` and `advanced` folders); to rescore
after changing the metrics, delete the `metrics.csv` files in these folders.
OCPS takes about 6 h per run on ProcureChange, hence three runs there
(`config.RUNS_OVERRIDE`). Scoring an object-centric run takes up to ~15 min,
almost all of it the graph edit distance.

The case-centric logs come from their original sources: LoanApp from the
original logs of Chapela-Campa et al. (Zenodo 10535409), BPIC12W from the BPI
Challenge 2012 (4TU; `W_` work items, START/COMPLETE paired; work items
without resource stay, involving only their case). They are split by the same rule as the
object-centric logs (`split.py`, the case being the execution), and the split
is handed to AgentSimulator and Simod as `data/splits/<log>/entire/{train,test}.csv`.

Simod is discovered once per case-centric log with Simod's default
configuration (`SimodSettings.default()`, our training split, no final
evaluation); this takes several hours per log and is cached in
`results/<log>/entire/simod/discovery/`.
