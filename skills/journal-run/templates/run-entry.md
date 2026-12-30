# Run Entry: <YYYY-MM-DD> — <squad-id> / <workflow-id>

- **Run ID / Revision:** `<run-id-or-unknown>` (`<workflow-revision-or-unknown>`)
- **Window:** `<start-iso>` to `<end-iso>` (`<duration>`)
- **Goal & Target:** `<goal>` — target `<target-number>` `<unit-name>`

## Result

- **Outcome:** `<met-goal | partial | failed>`
- **Quality Held:** `<yes | no | unknown>` — `<brief proof summary>`
- **Replays:** `<count-or-unknown>`

## Unit Count Reconciliation

- **Reconciled Units:** `<count>`
- **Squad Source of Truth:** `<squad counter / Workboard done cards / artifact count>`
- **Reconciliation Notes:** `<exact match or discrepancy explained; never guess>`

## Cost & Token Reconciliation

- **Total Cost (run-scoped `sessions.usage`):** `$<amount-or-unknown>`
- **Gateway Reconciliation (`usage.cost`):** `<date window and comparison, or unknown>`
- **Cost per Unit:** `$<amount-or-unknown>`
- **Supervisor / Keeper Cost (`sessions.usage`):** `$<amount-or-unknown>` (`<checks-or-unknown>` checks)
- **Tokens (`sessions.usage`):** input `<n-or-unknown>` / output `<n-or-unknown>` / cached `<n-or-unknown>` / total `<n-or-unknown>`
- **Ledger Comparison (optional):** `<notes if ledger differed or not checked>`

## Orchestration

- **Width:** `<parallel-lanes>` parallel lanes (budget cap: `<budget-or-unknown>`)
- **Lanes & Roles:** `<role -> lane ownership>`
- **Models per Job:** `<judgment: model | execution: model | writing: model | supervisor: model>`
- **Supervisor / Keeper:** `<cron / external supervisor cadence, handover limits, one-line log status>`
- **Automated Gate Pass Rate:** `<pct-or-unknown>` (first-pass `<pct-or-unknown>`)

## What Worked

- `<concrete win with measured effect>`

## Friction Items

Tag every item on all 4 axes per `docs/principles.md`:
`[layer: workflow|tool|plugin|gap | class: success|optimal | principle: 1-7|none | reach: one-squad|every-user]`

1. **`<short title>`** `[layer:<v> | class:<v> | principle:<v> | reach:<v>]`
   - **Observed:** `<what happened>`
   - **Measured Loss:** `<time, cost, units lost, or unknown>`
   - **Owner:** `<squad-workflow | tool-or-plugin | clawsquads | openclaw>`

## Fixes Applied

- **`<fix>`:** changed `<single variable>` (backup: `<prior-ref>`), before `<metric>` -> after `<metric>`.

## Decisions Made

- **`<decision>`:** `<who decided — operator-reserved approval or named decision-maker>`, `<rationale>`.
