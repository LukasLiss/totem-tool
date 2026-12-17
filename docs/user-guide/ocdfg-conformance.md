# OC-DFG Conformance

[← Back to the README](../../README.md#-features)

**OC-DFG conformance checking** compares an event log with an object-centric directly-follows
graph: one you [discovered](oc-dfg-discovery.md) and saved, or one you drew in the
[OC-DFG editor](editors.md). It replays every object of the log on the model and draws what
disagreed **directly on the graph**, so you can see where the process departs from the model
without reading a table first.

It answers questions like "which items skip the availability check?" or "what extra steps
happen between picking and packing that the model does not allow?"

## Where to find it

- **Conformance → OC-DFG Conformance**
- **Project Assets → Model Assets**: the *Use for conformance* action on an OC-DFG model opens
  this view with that model preselected.

## How to use it

1. Select a stored OC-DFG model from the [Project Asset Store](project-asset-store.md).
2. Press **Run conformance**. The current event log is used, including the global filter if one
   is active. Long runs report progress and can be cancelled.
3. Read the **fitness** figure and the deviation counts, then look at the graph.

## Reading the result

The model itself is drawn in **grey**, so the only colour on the canvas belongs to the
deviations — each in a bright version of its object type's colour, so you can always tell
*whose* deviation you are looking at. The lane titles keep their type colour (darkened enough
to read). Two line styles mark the two kinds, so they can be told apart without relying on
colour:

| Style | Meaning |
| --- | --- |
| **Dotted** arc | A **log move** — events the log recorded that the model does not allow at that point. A dotted loop on an activity means that activity repeated. |
| **Outlined** bright line (solid, with a dark edge) | A **model move** — activities the model requires that the log skipped. The line goes around the nodes that were bypassed. |

**The number on a deviation counts the objects it affects**, not the events — "12" on a dotted
arc means twelve items went that way.

Deviations are always drawn, whatever the layout settings: hiding or badging self loops, or
hiding parallel arcs, applies to the model only (a deviating self loop is then drawn as a ring
at the corner of its activity).

**Hover a deviation to see which activity caused it.** The arc is anchored between the two
activities that *did* match, so it spans the gap rather than pointing at the culprit — and for
a log move that activity is often not drawn on this layer at all, because the model does not
know it there. The tooltip names it either way:

- a **model move** shows *Model required* — the activity the model demanded — and how many
  objects skipped it;
- a **log move** shows *Log recorded* — the activities the log contained that the model does
  not allow here — plus the object and event counts.

Deviations are never hidden by the **variant coverage** or **arc weight** sliders. A deviation
is usually rare by definition, and hiding it would defeat the point of the view. Hiding its
object type in the legend does hide it.

## Fitness

**Fitness** is how much of the log's behaviour the model allows, between 0 and 1. The table
under the headline figure breaks it down per object type, along with how many objects fitted
perfectly and how many deviated.

A dash (—) rather than a number means there was nothing to score: either the model declares an
object type that does not occur in this log, or the model has no path from its start to its end
for that type. It does not mean a fitness of zero.

> **A model discovered from a log always fits that log perfectly.** If you discover an OC-DFG,
> save it with **Save to assets** and immediately check it against the same log, you should see
> a fitness of 1.00 and no deviations at all. That makes it an easy way to confirm you are
> comparing what you think you are comparing.

## Messages you may see

- **"Some of the log or model was left out"** — object types that appear on only one side, or
  activities in the log that the model does not know. Those activities become log moves.
- **"No route from start to end, so nothing could be replayed"** — that object type's layer
  of the model is broken in two, so no trace can reach the end. Every object counts as
  unalignable and no deviation is drawn. Fix the model in the OC-DFG editor.
- **"The check stopped early at its object or time budget"** — a very large log hit a limit, so
  the figures cover only part of it.
- **"Model asset must have type OCDFG"** — the selected asset is a different kind of model. Use
  [TOTeM Conformance](totem-conformance.md), [OCCN Conformance](occn-conformance.md) or
  [OC Alignments](oc-alignments.md) instead.

## What it does not do

- It does not report **timing**. Sojourn, synchronisation, flow, lagging and pooling times are
  part of the same method but are not implemented yet.
- Where an activity is shared by several object types, each type is checked **independently**.
  One type can judge an activity skipped while another judges it present, so the two layers can
  tell slightly different stories about the same event.
- A directly-follows graph has **no notion of concurrency**. Activities that genuinely run in
  parallel appear as a sequence, so work done "in the other order" can show up as a deviation.

For the algorithm and the wire format, see
[OCDFG_CONFORMANCE.md](../OCDFG_CONFORMANCE.md).
