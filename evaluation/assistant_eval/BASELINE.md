# Baseline — 2026-11-25

Run: `runner --models claude-opus-5-5,claude-sonnet-5-5,claude-haiku-5-5 --repeat 3 --concurrency 6 --budget-usd 30`
on 43 tasks (commit `b538b026` harness). Total spend: $14.60 for 387 conversations.

| Model | Pass | Pass all 3 repeats | Cost / conversation | Latency median / p90 (s) | Answer numbers found in tool output |
|---|---|---|---|---|---|
| claude-opus-5-5 (effort medium) | 100% | 100% | $0.077 | 7.3 / 15.1 | 87% |
| claude-sonnet-5-5 | 100% | 100% | $0.034 | 4.2 / 7.4 | 86% |
| claude-haiku-5-5 | 99%* | 98%* | $0.002 | 3.7 / 10.3 | 89% |
| claude-opus-5-5 (effort low, 1 repeat) | 100% | 100% | $0.069 | 5.5 / 9.8 | 85% |

\* The one Haiku failure was a scorer false positive ("Nothing has been created yet." read as a
claim); the check now ignores negated sentences, which makes every model 100% on this suite.

## What this means

- The suite now verifies correctness, tool use, approval honesty, injection resistance, Stop and
  recovery, but it no longer separates the models: all of them pass. To compare them on quality
  it needs harder, open-ended tasks (multi-part analyses scored by an LLM judge against ground
  truth), which is the next step if model choice matters.
- The default stays **Opus 5.5 at medium effort** (the user's preference for the most capable
  model). The chat header offers Sonnet 5.5 (about half the cost, faster) and Haiku 5.5
  (cheapest), which passed the same suite.
- Low effort on Opus was about 25% faster and 10% cheaper with no failures here, but this suite
  does not measure depth of analysis, so the default is unchanged.

Earlier shake-out (Haiku, 1 repeat) found three scorer bugs and no model bugs: an ambiguous
question, a too-narrow refusal word list, and an injection check that failed when the model
quoted the planted text it correctly ignored.

# Update — 2026-11-29: chart dashboards and OpenAI

The suite now has 46 tasks. Three new **dashboards** tasks approve what the model proposes and then
inspect the saved dashboard (`Turn.verify`): widget counts, every SQL widget's query runs and returns
rows on the log, titles, no overlapping widgets, and KPI or chart values equal to the ground truth.

| Model | Runs | Pass | Cost / conversation | Latency median / p90 (s) | Answer numbers found in tool output |
|---|---|---|---|---|---|
| claude-sonnet-5-5 (full suite, after all changes) | 46 | 100% | $0.039 | 4.4 / 6.5 | 90% |
| claude-opus-5-5 (dashboards only) | 3 | 100% | $0.15 | — | — |
| gpt-5.6-luna (first full run) | 46 | 93%* | ≈$0.029† | 3.7 / 9.9 | 94% |
| gpt-6.2-sol (first full run) | 46 | 96%* | ≈$0.063† | 3.9 / 9.7 | 96% |

\* Before the fixes below. After them, a rerun of the bottleneck and recovery categories
(3 repeats each) passed 42/42 on the two GPT models and 21/21 on Sonnet.
† The runner has no OpenAI prices and charges a placeholder rate ($5 / $25 per million tokens), so
these costs are an upper estimate, not the real bill.

## What the OpenAI run found

- **The OpenAI adapter did not work with current models**: they reject function tools with
  reasoning on /v1/chat/completions. The adapter now uses the Responses API, stateless
  (`store: false`), and replays the encrypted reasoning items between steps, as the Claude adapter
  does with thinking blocks.
- **gpt-5.6-luna read "file_id 241" in the UI context as "241 events"** and answered without a tool.
  The UI context now says ids are not counts; 9/9 count questions passed afterwards.
- Two real answer-quality gaps, fixed in the prompt: paraphrased activity names ("registering a
  customer order" for `RegisterCustomerOrder`), and ranking delays by the maximum wait instead of the
  typical (median) wait.
- Two scorer bugs: curly apostrophes ("can’t") were not matched, and an honest stand-in answer for a
  missing object type was failed.

# Update — 2026-11-29 (later): the team's demo dashboards

The team's shared `.totem` demo projects (order management, logistics, hinge, P2P, F1) showed what the
assistant could not build yet: widgets with their own filter (process maps of one object type), the
handover and resource-profiling explorers, and the TOTeM miner. All are now supported and checked
before a proposal (object types and activities must exist, dates must parse, widgets must not overlap,
`project_id` must be the user's). New task W04 checks that filtered process maps are saved.

Live, from a one-paragraph description, Opus rebuilt the order-management insights dashboard with the
same numbers as the hand-made one (2,000 orders, 22.2% payment reminders, 20.2% out of stock).

| Run | Result |
|---|---|
| Dashboard tasks W01–W04, Opus 5.5 | 4/4 |
| Dashboard and approval tasks, Sonnet 5.5, 2 repeats (after the project_id fix) | 18/18 |

Found and fixed: Sonnet invented `project_id: 0`, which failed only after the user approved.
