# Filtering

[← Back to the README](../../README.md#-features)

Filters narrow the event log every analysis works on. The **global filter** in the top bar applies
to every view and dashboard of the project; each component can additionally have a **local
filter** (the funnel button in its title) and can switch the global filter off for itself (the
funnel-and-globe button).

![The filter bar with the More menu open, listing three set filters and the filter types that can be added](images/filters-01.png)

## The filter bar

The bar shows how many events and objects the filters leave, one chip each for the three basic
filters, and a **More** chip for everything else:

- **Time range**: keep the events in a time window (with a histogram of the events over time).
- **Object types**: keep the objects of the selected types.
- **Activities**: keep the events of the selected activities.
- **More**: a menu with the advanced filters described below. Set filters are listed at the top of
  the menu (click one to edit it, ✕ to remove it); the chip then shows the filter, or how many are
  set.

Changes are marked with an amber dot and take effect when you click **Apply**. The applied filter
is saved with the project, so it comes back when you reopen the project and travels with an
exported project.

When the bar does not fit — a narrow window, or many filters — it shows only the summary with the
number of filters; click it to reach the chips and **Apply**.

## Advanced filters

| Filter | Keeps |
| --- | --- |
| **Object attributes** | Objects of a type whose attribute has one of the chosen values, or — for numeric attributes — lies in a range. |
| **Object relations** | Objects of a type that have at least one (or no) object-to-object relation, optionally with a given qualifier, to an object of a given type, in a given direction. |
| **Start / end activity** | Objects of a type whose first (or last) event has one of the chosen activities, e.g. *orders that start with "place order"*. |
| **Object lifespan** | Objects of a type whose time between first and last event lies in a range. Drag over the histogram or type the bounds. |
| **Event attributes** | Events whose attribute has one of the chosen values or lies in a numeric range. |
| **Variants** | Events of the most or least frequent X % of the variants, or of the variants you choose. |
| **SQL** | Objects and/or events matching a SQL `WHERE` clause. |

![The object lifespan filter: a histogram of order lifespans with a selected range, the bounds in days, and how many orders the filter keeps](images/filters-02.png)

Every dialog shows, while you edit, how much the filter keeps ("Keeps 1,560 of 2,000 objects of
type orders"). **Done** stays disabled while the filter cannot be applied, for example while a SQL
clause has an error; the message says why.

### How the filters combine

- All filters apply together: an event or object has to pass every one of them.
- An **object filter** removes objects. An event is kept as long as at least one of its objects is
  kept, so removing orders does not remove the events that also concern items or customers. Use
  the object-type filter or an event filter as well to drop those.
- Object filters are scoped to an object type. Objects of other types are not affected. Choose
  *All object types* to apply the filter to every object.
- Advanced filters are evaluated on the **whole log**, independently of each other and of the
  other filters. *Starts with "place order"* looks at an order's complete history, even when a
  time-range filter hides its first event.
- Attribute values are the values stored on the object or event (for objects, the latest value).
  Elements without a value are removed unless you tick *Also keep … without a value*.

### Variants

The variants filter works on variants stored in the log: compute them in the **Variants
Explorer**, switch on *Store in event log* and *store variant id*. Every event then carries the id
of its process execution and of its variant. In the filter, choose:

- the **variant column** (the column with the variant ids, picked automatically),
- what the **frequency** counts: the process executions (the execution column, picked
  automatically) or the events,
- **Most frequent** / **Least frequent** with a percentage of the variants to keep, or **Choose**
  to tick variants by hand.

The dialog tells you how many variants that is and how many executions they cover. Ties are broken
by the variant id, and any percentage above zero keeps at least one variant.

A filter can hold thousands of chosen variants or values. If a selection is too large to store,
the dialog says so ("Too many variants selected") and suggests keeping the most or least frequent
variants instead.

### SQL

Enter a condition — the part after `WHERE` — for the objects, the events, or both:

```sql
-- objects: orders with at least five items, every other object stays
obj_type <> 'orders'
  OR obj_id IN (SELECT source_obj_id FROM object_relations
                WHERE qualifier = 'comprises' GROUP BY 1 HAVING count(*) >= 5)

-- events: no cancellations
activity <> 'cancel order'
```

The objects clause runs over the `objects` table, the events clause over `events`; subqueries can
read `event_object`, `object_relations` and `object_attribute_history` as in the
[SQL editor](sql-queries.md). Attribute columns are text, so cast them for numeric comparisons
(`TRY_CAST(price AS DOUBLE) > 100`). Unlike the other object filters, the objects clause is not
scoped to a type: objects that do not match are removed whatever their type. SQL filters can only
read the log; they run in the same sandbox as the SQL editor.

## Local filters

The local filter of a component offers the same filters: the three basic ones and, under **More
filters**, the advanced ones. With the global filter on, both apply; with it switched off for the
component, only the local filter does. Local filters of dashboard widgets and of the analysis
views are saved automatically.
