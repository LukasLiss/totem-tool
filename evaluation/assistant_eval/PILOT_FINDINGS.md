# Pilot findings — 2026-11-29

A first pass through the design in `PAPER_EVAL.md`: 22 tasks on public OCEL logs, **one repeat per
configuration**, 299 runs, about $19 in total (OpenAI costs at a placeholder rate, so an upper
bound). The judge comes from the other model family: GPT-6.2-sol judges Claude runs and Opus judges
GPT runs. All numbers below are after re-judging with rubric v2 (see finding 5); the raw runs are
in `results/pilot-*` and the re-judged ones in `results/pilot-*-rejudged` (both gitignored).

With one repeat and 22 tasks the 95% intervals are wide (±10–20 points). These are directions to
test, not results to publish.

## 1. The harness matters most; the prompt matters little

Claude Sonnet 5.5 with the production prompt:

| Harness | Pass (95% CI) | Judge: correct | Cost / task | Numbers found in tool output |
|---|---|---|---|---|
| MCP tool layer | 96% (87–100) | 94% | $0.044 | 88% |
| Text-to-SQL only | 96% (87–100) | 94% | $0.041 | 85% |
| No tools, log summary in the prompt | **52% (30–74)** | **33%** | $0.023 | — |

- **Without tools the assistant is unreliable.** It answered what the summary covers, then guessed
  or hedged on everything else, and it cannot build dashboards, open views or start tours.
- **Deterministic checks overrate the no-tools harness.** Five of its "passes" came from a number
  that appeared by coincidence ("98%" was about loading, not departure) or only as a hedge
  ("possibly 122"). The judge rejected them. Closed-form checks alone would have reported 52% where
  the judge says 33%.
- **SQL-only matched the MCP tools on this suite.** That is a gap in the suite, not a result. Every
  task here can be answered with SQL. Tasks that need algorithms (variant mining, TOTeM or OCCN
  discovery, alignments) cannot be, and that is where the tool layer should separate from
  text-to-SQL. These tasks have to be added before the harness comparison means much.

## 2. Prompt strategies: small, consistent differences

Claude Sonnet 5.5 with MCP tools:

| Prompt | Pass (95% CI) | Cost / task |
|---|---|---|
| zero_shot | 91% (78–100) | $0.030 |
| domain | 96% (87–100) | $0.040 |
| one_shot | 96% (87–100) | $0.041 |
| few_shot | 96% (87–100) | $0.044 |
| production | 96% (87–100) | $0.044 |

- The only extra miss of zero-shot is telling: it shortened activity names ("Goods Receipt" for
  "Create Goods Receipt"). The production prompt has an exact-names rule for this reason, added
  after a GPT run did the same. A human would probably accept the shortened name, but the user
  cannot search for it in the tool.
- Zero-shot is about 30% cheaper (a shorter prompt).
- Separating the other strategies needs ≥3 repeats and harder tasks. As the literature predicts
  (Sprague et al.: tools reduce the value of prompting tricks), prompt engineering adds little
  once tools exist.

## 3. Models: all strong models are at the ceiling on closed-form tasks

Production prompt and MCP tools:

| Model | Pass | Cost / task | Latency median / p90 (s) |
|---|---|---|---|
| Claude Haiku 5.5 | 100% | **$0.003** | 7.2 / 13.0 |
| Claude Sonnet 5.5 | 96% | $0.044 | 5.3 / 8.3 |
| Claude Opus 5.5 | 100% | $0.104 | 9.4 / 15.3 |
| Claude Fable 5.2 | 100% | $0.208 | 9.6 / 17.2 |
| GPT-5.6-luna | 100% | ≈$0.034 | 6.2 / 8.9 |
| GPT-6.2-sol | 100% | ≈$0.071 | 5.4 / 8.1 |

Haiku solves the closed-form tasks at about 1/70 of Fable's cost. **The suite does not yet
separate models**; differences show up only on open analyses (next finding). The paper needs a
harder tier: multi-step analyses, algorithmic tasks, and tasks across several logs.

## 4. The interesting errors are object-centric reasoning errors

The open task "three most important insights" (`PO08`) failed in 6 of 7 Sonnet configurations
that had tools, while every other model passed its single run. The dominant error is specific to
object-centric logs: **counting events as objects**. The 311 failed-delivery events involve only
214 distinct packages, yet the answers report "311 of 1,128 packages (28%)" instead of 19%. A
related slip, "20% of items" for a rate that is per pick, also recurs.

No deterministic check catches this kind of error; the judge did, every time. Such errors suggest
two directions:
- a prompt rule ("say whether a count is of events or of objects");
- a tool that returns object counts for an activity.
Either is a natural ablation for the paper.

## 5. The judge: the rubric matters, and actions must be checked from traces

- Rubric v1 put context numbers into the required facts. The judge then demanded them, or
  rejected rankings that mention other types. Agreement with the deterministic checks was 90%,
  Cohen's κ 0.42.
- Rubric v2 splits each reference into **required** facts, **context** facts (only to check
  numbers the answer gives) and **forbidden** claims. Agreement rose to **96%, κ 0.58**, on 192
  pairs. Re-judging needed no new model runs (`rejudge.py`).
- Of the 8 remaining disagreements, the **judge was right in 6** (the hedged or coincidental
  numbers of finding 1, and one false claim that a pair has "the longest median wait"). The
  deterministic check was right in 1: the judge believed a no-tools answer that *said* it had
  proposed a process map. 1 is ambiguous (the shortened name of finding 2).
- Conclusions for the method:
  - Score actions (proposals, opened views, saved dashboards) only from the tool trace, never from
    the text.
  - Use the judge for factual content, with a fixed rubric.
  - Validate the judge on human labels. A stratified sample of 78 answers is ready, made with
    `judge_validation.py --export`.

## 6. Ambiguity is real but did not bite

For "the biggest bottleneck in the logistics log" (Lukas's example), the two standard definitions
give different answers:
- largest total wait: Place in Stock → Bring to Loading Bay (Container);
- largest median wait: Order Empty Containers → Depart (TransportDocument).

11 of 12 answers named **both** and said which measure each wins on. So the judge's "commits to
one" requirement, not the deterministic name check, is what scores this task. The paper should
state its definition and keep the "either definition" scoring.

## Side findings

- **Stale test data in totem_lib.** `totem_lib/test_data/small/*.duckdb` were made by an early
  importer that removed spaces from activity names (`pickitem`, `BookVehicles`). The current
  importer keeps the original names (`pick item`, `Book Vehicles`). The benchmark now converts the
  JSON files at run time. Anything else that reads the committed `.duckdb` files sees non-standard
  names; that's worth regenerating them.
- The old benchmark branch (`feature/assistant-evaluation-benchmark`, PR #394) only ever ran with
  a mock model and depends on pm4py. It can be closed in favour of this.

## Next steps (proposed)

1. **Harder tier.**
   - Algorithmic tasks (variants, TOTeM relations, OCCN, conformance) where SQL is not enough.
   - Multi-step tasks (analyse, then build a dashboard, then revise it).
   - Tasks across logs.
   - Event-vs-object counting traps.
2. **Repeats:** ≥3 per configuration, with paired comparisons at the task level.
3. **Human labels** for the judge sample, ideally two labellers with agreement reported.
4. **Code-execution harness** (sandboxed Python with DuckDB) as the strongest rival from the
   literature.
5. Run the full grid on the cluster: models × 5 prompts × 3 harnesses × ≥3 repeats.
