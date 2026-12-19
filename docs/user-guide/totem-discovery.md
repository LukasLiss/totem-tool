# TOTeM Discovery

[← Back to the README](../../README.md#-features)

The **TOTeM Miner** discovers a *Temporal Object Type Model* (TOTeM) from an object-centric event
log. A TOTeM model shows how the object types of a process relate to each other in **time** and in
**cardinality**. It gives you a compact, high-level description of how the objects of a process
interact.

![TOTeM Miner showing the TOTeM model discovered from the container logistics log](images/totem-miner.png)

## Where to find it

- **Analysis → TOTeM Miner**
- **Dashboards**: add the *TOTeM Miner* widget.

## How to read the model

Every node is an **object type**. For every pair of related object types, the miner compares the
lifespans of the related objects and records:

- **Temporal relation**, shown by the arc style:
  - *during / dependent*: the lifespan of one object type lies within the lifespan of the other.
  - *precedes / initiating*: one object type's lifespans end before the other's begin.
  - *parallel*: there is no temporal constraint.
- **Log cardinality**, shown as the text near the end of an arc (for example `1`, `1..*`):
  how many related objects of the other type an object has over its whole lifetime.
- **Event cardinality**, shown in the oval in the middle of an arc (for example `0...1|1..*`):
  how many objects of each type take part in a single event together.

## Details on hover

Each symbol condenses many observations. Hover over it (or focus it with the Tab key) to see what is
behind it; the card stays open while the pointer is on it and closes with Escape.

- **Oval** (event cardinality): for each activity, how many of its events involve none, one or several
  objects of the other type, in both directions.
- **Log cardinality** at the end of an arc: a histogram of how many objects of that type each object
  of the other type is related to. Objects that do not fit the shown cardinality are grey.
- **Arc** (temporal relation): a heatmap of the lifespans of the related objects. Every pair of
  related objects starts at the first event of either object; the darker a column, the more of the
  objects are alive at that time. It covers 95% of the pairs completely, so that a few very long ones
  do not squeeze the rest. Below it are the average and median lifespan per object type and the share
  of pairs each temporal relation holds for.

The details describe the (filtered) log. They do not depend on τ and are not part of the model, so
saving it to the assets leaves them out.

## Controls

- **τ slider**: the noise threshold. A relation is only shown if it holds for at least a share
  τ of the related objects. Lower τ shows more (and noisier) relations; higher τ shows only the
  dominant ones.
- **Relayout**: recomputes the automatic layout.
- **Save to assets**: stores the discovered model in the [Project Asset Store](project-asset-store.md).
  From there, you can refine it in the [TOTeM editor](editors.md) or use it for
  [TOTeM conformance checking](totem-conformance.md).
- The filter badge next to the title turns the global filter on or off for this view.
