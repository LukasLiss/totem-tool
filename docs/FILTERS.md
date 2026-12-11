# Filters: rules, wire format and where they are applied

User-facing description: [user-guide/filters.md](user-guide/filters.md). This page is for
developers.

## Rule types

A filter is a list of rules, ANDed. Every rule is `{id, type, enabled, params}`.

| Type | Kind | Params |
| --- | --- | --- |
| `time_range` | basic | `after`, `before` (unix seconds, inclusive) |
| `object_types` | basic | `include: [type]` |
| `activity` | basic | `include: [activity]` |
| `object_attribute` | object | `object_type?`, `attribute`, `values` **or** `min`/`max`, `keep_missing` |
| `object_relation` | object | `object_type?`, `qualifier?`, `related_type?`, `direction: out\|in\|any`, `mode: with\|without` |
| `start_end_activity` | object | `object_type?`, `position: first\|last`, `include: [activity]` |
| `object_lifespan` | object | `object_type?`, `min_seconds?`, `max_seconds?` |
| `event_attribute` | event | `attribute`, `values` **or** `min`/`max`, `keep_missing` |
| `variant` | event | `column`, `count_column?`, `mode: top\|bottom\|include`, `percent` or `include` |
| `sql` | both | `objects?`, `events?` (`WHERE` clauses) |

The advanced rules (everything but the first three) live in
`totem_lib/src/totem_lib/ocel/filter_rules.py`:

- `normalize_rule(rule)` validates the params and returns a canonical `{type, params}` (sorted,
  de-duplicated lists; numbers as numbers). It raises `FilterRuleError` with a message meant for
  the user.
- `build_rule_conditions(rules, columns, obj_alias, ev_alias, schema, sql_tables)` turns rules into
  SQL conditions on one `objects` row and one `events` row. Subqueries read `schema` (default
  `main`) explicitly, so the rules are evaluated on the **whole log** even while the filter shadow
  (below) hides the real tables. Object rules with an `object_type` are wrapped as
  `obj_type <> T OR (…)`: objects of other types pass.
- `variant` ranks variants by frequency (`COUNT(DISTINCT count_column)` or `COUNT(*)`), ties by
  id, and keeps `ceil(n * percent / 100)` of them; any percentage above zero keeps one.
- `start_end_activity` orders an object's events by `timestamp_unix, event_id`, like the rest of
  the library.

`apply_filter_stack` (same package) accepts every type; unknown types are still ignored so a stack
written by a newer build stays readable (the project-bundle import relies on that).

## Wire format

The frontend sends the global and local filter as query parameters on every data request (the
axios interceptor adds the global one; `getEffectiveFilterConfig` merges a local one in):

- `after`, `before`, `object_types` (comma list), `activities` (comma list) — the basic rules;
- `filter_rules` — a JSON list of the enabled advanced rules, `[{"type": …, "params": …}]`
  (`frontend/src/lib/filterRules.ts`). Merging a global and a local filter concatenates the two
  lists.
- `filter_rules_ref` — the key of a rule list registered with `POST /api/filter-rule-sets/`. A
  selection of hundreds of variants or values makes `filter_rules` tens of kilobytes long, more
  than a request line holds (gunicorn, used by the Docker image, refuses lines over 4 KiB; Django's
  dev server, used by the desktop app, over 64 KiB). The axios interceptor in
  `frontend/src/lib/filterRuleRefs.ts` therefore swaps any `filter_rules` longer than 1,500
  characters — in `params` or in a hand-built URL — for the key of the registered rules. The key is
  the SHA-256 of the normalized rules (`FilterRuleSet`, one row per user and filter), so the same
  filter is stored once and the backend resolves it in `_parse_filter_params`.

A local filter is stored as the same flat params (`local_filter_params`), so advanced rules are
saved with dashboard widgets, per-project component filters and dashboard exports without any
schema change. The global filter is stored as its rule list in the project's view settings
(`global-filter`), which also travels with an exported project.

### Size limits

| What | Limit | Where |
| --- | --- | --- |
| The saved global filter (all rules) | 1 MiB of JSON (~40,000 process-area variant ids) | `MAX_FILTER_BYTES`, `view_preferences.py`; other view settings keep 16 KiB |
| A registered rule list | 1 MiB | `filter_rule_sets.py` |
| One rule in a dialog | 256 KiB of params | `MAX_RULE_BYTES`, `filterRules.ts` |
| Entries of one list param | 100,000 | `MAX_LIST_LENGTH`, `filter_rules.py` |

Over the per-rule budget the dialog says "Too many variants (values, …) selected (N)" and keeps
**Done** disabled. A save refused as too large comes back with `code: "too_large"`, and the bar's
toast names the largest selection. A project bundle's view settings are checked entry by entry
against the same budgets: an oversized entry is dropped alone.

## Backend

- `_parse_filter_params` (`backend/api/views/_filters.py`) parses `filter_rules` into
  `fp["rules"]` (normalized). Malformed rules are dropped and logged rather than failing every
  endpoint; `apply_filters` is where a bad rule is reported (400).
- `_has_filter(fp)` is the "is anything filtered" test used for cache keys. Cache keys include
  `fp`, so different rules never share results.
- `_filter_shadow(db, fp)` (`views/_ocel_db.py`) adds the rule conditions to its object and event
  predicates; the cascade is unchanged (events need a surviving object, objects need a surviving
  event once an event predicate is set). Every endpoint that uses the shadow honours the rules.
- Statistics and event counts use `_shadow_log_statistics` when rules are set.
- The OCCN endpoint treats rules like an event filter (its base-net cache is keyed by object types
  only).
- The SQL editor's sandbox (`_sandboxed_query_connection`) materializes the surviving event ids in
  a temp table and shadows `events` with it.

### SQL rules

User SQL never runs on the shared registry connection. `views/_sql_filter.py` evaluates a clause in
a throwaway DuckDB instance that attaches the log read-only and then disables external access (the
SQL editor's sandbox), after checking that the wrapped statement is a single `SELECT`. Only the
matching ids travel back; `materialize_sql_rules` stores them in temp tables the conditions refer
to. Evaluation is bounded by `SQL_RULE_TIMEOUT_S` (it runs under the per-file lock) and cached per
log version (mtime + size) and clause. Logs that were never converted to DuckDB cannot use SQL
rules.

## Endpoints for the dialogs

| Endpoint | Returns |
| --- | --- |
| `GET /api/files/<pk>/filter_options/?kind=attributes&scope=objects\|events[&object_type=]` | attribute columns with non-null/distinct counts and `numeric` |
| `GET …/filter_options/?kind=values&scope=…&attribute=[&object_type=][&count_by=][&limit=]` | most frequent values (`count_by`: distinct values of another events column per value), null count, numeric min/max |
| `GET …/filter_options/?kind=relations` | O2O relations grouped by source type, qualifier, target type |
| `GET …/filter_options/?kind=lifespans[&object_type=]` | lifespan histogram (40 equal-width bins, seconds) |
| `GET …/filter_options/?kind=endpoint_activities&position=first\|last[&object_type=]` | objects per first/last activity |
| `POST /api/files/<pk>/filter_rule_preview/` `{rule}` | `{objects: {matched, total, object_type}, events: {matched, total}}` for the rule alone; 400 with `error` when it cannot be applied |

All of them read the unfiltered log (`_skipGlobalFilter` on the client).

## Adding a rule type

1. `filter_rules.py`: add the type to `OBJECT_RULE_TYPES` / `EVENT_RULE_TYPES`, validate it in
   `normalize_rule`, build its condition in `build_rule_conditions`; test it in
   `totem_lib/tests/ocel/test_filter_rules.py`.
2. Options the dialog needs: a `kind` in `backend/api/views/filter_options.py`.
3. Frontend: the params type in `contexts/FilterStackContext.tsx`, metadata and chip summary in
   `lib/filterRules.ts`, the form in `components/AdvancedFilterDialog.tsx`. The bar, the local
   filter and persistence pick it up from there.
