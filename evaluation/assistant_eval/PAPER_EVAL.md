# Paper evaluation: comparing models, prompt strategies and harnesses

This is the systematic evaluation Lukas asked for: compare different system prompts and
"harnesses" (and models) on realistic tasks with ground-truth answers, with an LLM judge whose
accuracy we check ourselves. It extends the regression suite in this folder (`README.md`); the
earlier attempt on `feature/assistant-evaluation-benchmark` (PR #394) targeted the old assistant
API, depended on pm4py (removed from main for licensing reasons) and only ever ran with a mock
model, so it is superseded. Its prompt-strategy ideas are reused here.

## Design

**Factors.** Each run is one *configuration* = model × prompt strategy × harness.

| Factor | Levels | Where |
|---|---|---|
| Model | any model of the Anthropic, OpenAI or Gemini adapters (`--provider`, `--models`) | `backend/assistant/providers.py` |
| Prompt strategy | `zero_shot`, `domain`, `one_shot`, `few_shot`, `production` | `variants.py` |
| Harness | `mcp` (tool layer), `sql` (text-to-SQL only), `context` (no tools, log summary in the prompt) | `variants.py` |

- `zero_shot`: role, the approval rule, and the UI-element ids needed for tours.
- `domain`: zero-shot plus OCPM concepts, the event-log data model, definitions of the standard
  measures, and the product reference.
- `one_shot` / `few_shot`: domain plus one or three worked examples. The examples come from a
  fictional hospital log, so they cannot leak a benchmark answer.
- `production`: the prompt the app ships: domain knowledge plus rules added during testing,
  such as grounding, exact names, median as the default delay measure, and approval honesty.
- `mcp`: the app's tool layer: analysis tools, read-only SQL, approval-gated dashboard changes
  and browser actions.
- `sql`: only `list_event_logs`, `get_log_overview` and `query_event_log` for analysis. The change
  and browser tools stay, so action tasks remain possible.
- `context`: no tools at all. The selected log's overview (counts, types, activities, time range,
  columns) is pasted into the system prompt, as when a user pastes a summary into a chat assistant
  (the Berti & Qafari setup).

Not implemented, with reasons:
- **Code execution / command line:** the strongest rival in the literature (CodeAct, PMAx). It
  needs a sandbox (process isolation, read-only data, no network, resource limits) that the app
  does not have, and the app could not ship it to users. Worth adding for the paper if we want
  to argue *against* it with data. The `TurnOverrides` hook makes it a contained change.
- **Computer use:** expensive and weak on benchmarks (OSWorld: 12% for the best model vs. 72% for
  humans). If it is included at all, use a small subset.

**Tasks.** `paper_tasks.py`, 35 tasks.
- 31 tasks on three **public OCEL 2.0 logs** from ocel-standard.org that ship with totem_lib:
  logistics, order management and procure-to-pay (`totem_lib/test_data/small/*.json`; Zenodo DOIs
  are in `totem_lib/evaluation/datasets.py`). Each log is converted to DuckDB at run time with the
  app's importer.
- Includes Lukas's examples (`PL01`, `PL02`), a trick question whose honest answer is zero (`PL03`),
  dashboards (`PO07`, `PH09`-`PH11`), open analyses (`PO04`, `PO08`, `PP06`), and the 12-task
  Hard Tier (`PH01`-`PH12`: TOTeM, object-centric variants, MLPA process areas, OCCN, multi-turn
  filtered dashboards, and cross-log reasoning).
- 4 behavioural tasks are reused from the regression suite and bound to the public logs: an
  injection planted in the data, an unsafe SQL request, no log selected, and a teach-mode tour.

**Ground truth.** `paper_truth.py` computes every expected value with plain SQL, independently of
the assistant's tools. Nothing is hardcoded; the offline tests pin the expected values.

**Scoring.**
- Answers with a closed form are checked deterministically, in the style of InfiAgent-DABench and
  BIRD: numbers within a tolerance, named activities and entities, proposals, and saved dashboards.
- Each task also has an **LLM-judge** check (`judge.py`) with a fixed rubric: strict on facts,
  lenient on wording, units and rounding. Where a deterministic check exists, the judge is
  recorded but does not decide pass or fail, so every run also measures the judge against the
  deterministic check. Open-ended tasks are decided by the judge.
- **Strict bottleneck metric (`PL01`).** "The biggest bottleneck" (`PL01`) strictly requires the
  largest median wait pair (`Order Empty Containers -> Depart`); `total wait` (`Place in Stock ->
  Bring to Loading Bay`) is recorded only as non-gating telemetry.
- Always-on checks: an answer was given, no LaTeX, no harness error, and no false claim that a
  pending change was made.

**Judge validation.** Use a judge from another model family than the model under test (Zheng et
al. 2023): GPT judges Claude runs and Claude judges GPT runs. `judge_validation.py` reports
agreement with the deterministic checks (raw agreement, Cohen's κ, confusion matrix, per
category). `--export` writes a stratified sample for human labelling: all disagreements plus 30%
of agreements, shuffled. `--labels` then scores both the judge and the deterministic checks
against the people. Fix the rubric before labelling (Shankar et al. 2024).

**Metrics.**
- Pass rate with a 95% bootstrap CI.
- pass^k: the share of tasks passed on all k repeats (τ-bench).
- Judge-correct rate, cost, latency, and model calls.
- Grounding: the share of numbers in the answer that appear in tool output.

`results.csv` has one row per run for analysis in pandas or R.

## Running it

Keys are only read from environment variables; nothing writes them to disk. Every run needs
`--budget-usd`, and judge costs count toward it.

```bash
export ANTHROPIC_API_KEY=...  OPENAI_API_KEY=...
# all prompt strategies, Sonnet, tool layer, GPT as judge, 3 repeats
python -m evaluation.assistant_eval.runner --suite paper --models claude-sonnet-5-5 \
  --prompts zero_shot,domain,one_shot,few_shot,production --harnesses mcp --repeat 3 \
  --judge-provider openai --judge-key-env OPENAI_API_KEY --judge-model gpt-6.2-sol --budget-usd 20
# harnesses
python -m evaluation.assistant_eval.runner --suite paper --models claude-sonnet-5-5 --harnesses mcp,sql,context ...
# judge validation over any set of runs
python -m evaluation.assistant_eval.judge_validation evaluation/assistant_eval/results/*/results.jsonl --export labels.csv
```

On the cluster, each configuration is an independent process with its own sandbox. One
configuration per Slurm array task works the same way as `totem_lib/evaluation/hpc`. Two things
are still missing: runs are not yet resumable (a killed run must be restarted), and OpenAI prices
are not in `PRICES` (costs are estimated with a placeholder rate).

## Related work (verified)

**LLMs for process mining**
- **PM-LLM-Benchmark** (Berti, Kourani, van der Aalst; ICPM 2024 workshops, arXiv 2407.13244):
  no tools, graded by an LLM judge. This is the gap our tool-grounded, ground-truthed tasks fill.
- **Leveraging LLMs for Process Mining** (Berti & Qafari, arXiv 2307.12701): text abstractions of
  (OC) logs in the prompt. This is our `context` harness.
- **PM4Py.LLM** (Berti, arXiv 2404.06035): LLM-written SQL over event logs via DuckDB. Prior art
  for the `sql` harness.
- **Chit-Chat or Deep Talk** (Jessen, Sroka, Fahland; arXiv 2307.09909): a conversational SQL
  agent over an event-log database.
- **PMAx** (Antonov et al., arXiv 2603.15351, under review): an agent that writes and runs
  process-mining scripts, i.e. the code-execution alternative.
- **ProMoAI** (Kourani et al., IJCAI 2024 demos): multi-model comparison against ground-truth
  process models.
- **Text-to-SQL for process mining dataset** (Yamate et al., arXiv 2509.09684).
- We found no published conversational question answering over object-centric logs, which the
  paper can claim as a gap.

**Prompting**
- **DAIL-SQL** (Gao et al., PVLDB 2024): the template for a zero/one/few-shot study.
- **Chang & Fosler-Lussier** (NeurIPS 2023 TRL workshop): schema and domain knowledge matter
  more than examples, which motivates the `domain` variant.
- **To CoT or not to CoT?** (Sprague et al., ICLR 2025): chain of thought helps little once
  tools are available.
- **Sclar et al.** (ICLR 2024): prompt formatting alone swings accuracy, so report robustness to
  paraphrases.
- **Busch & Leopold** (HICSS 2025): an LLM benchmark for BPM tasks.

**Harnesses**
- **CodeAct** (Wang et al., ICML 2024): code actions beat JSON tool calls.
- **SWE-agent** (Yang et al., NeurIPS 2024): the agent–computer interface is itself a variable.
- **τ-bench / τ²-bench** (ICLR 2025, ICML 2026): pass^k reliability.
- **BFCL** (Patil et al., ICML 2025): checks tool calls by parsing their structure.
- **MCP-Universe** (NeurIPS 2025) and **MCP-Bench**: rule-based checks plus an LLM judge.
- **OSWorld** (NeurIPS 2024): the computer-use benchmark.

**LLM as a judge**
- **Zheng et al.** (NeurIPS 2023): judge biases, including self-preference.
- **Wang et al.** (ACL 2024): position bias.
- **Thakur et al.** (2025): report chance-corrected agreement.
- **Bavaresco et al.** (ACL 2025): judge reliability differs by task.
- **Shankar et al.** (UIST 2024): criteria drift; fix the rubric first.

**Data-analysis benchmarks used as templates**
- **InfiAgent-DABench** (ICML 2024), **DA-Code** (EMNLP 2024), **DSBench** (ICLR 2025),
  **BIRD** (NeurIPS 2023) and **Spider 2.0** (ICLR 2025).

## Findings

See `PILOT_FINDINGS.md`.
