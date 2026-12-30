---
name: journal-run
description: Produce a post-run journal, benchmark row, 4-axis friction log, and sanitized per-owner reports in under 15 minutes — use for "journal this run", "log this run", "post-run journal", or "benchmark this run".
---

# Journal this run

Turn a finished (or stopped) squad run into four crisp, evidence-backed artifacts in under 15 minutes:
1. A reconciled **Run Entry** (`templates/run-entry.md`)
2. One **Benchmark Row** (`templates/benchmark-row.md`)
3. A **4-axis tagged friction log** anchored to [Canonical principles](../../docs/principles.md)
4. **One sanitized report per owner** (`templates/owner-report.md`)

Never fabricate or estimate missing numbers. Record any unmeasured or unavailable metric as `unknown`.

---

## Step 1. Pull ground-truth cost, tokens, and unit count (~3 min)

Collect the run's session keys and timestamps. Query each run-owned session, including child and supervisor sessions, once:

```sh
openclaw gateway call sessions.usage --params '{"key":"<run-session-key>","range":"all"}' --json
openclaw gateway call usage.cost --params '{"startDate":"<YYYY-MM-DD>","endDate":"<YYYY-MM-DD>"}' --json
```

Sum the costs and tokens attributable to the run from the session results. For shared sessions, include only usage records verified to belong to the run. Use `usage.cost` for Gateway-wide reconciliation across the dates the run touched. If the session keys or records do not establish the run's total, record that total as `unknown`.

`clawsquads ledger` can undercount spend when child-session attribution is missing. Record any discrepancy if you inspect it.

Reconcile the exact completed unit count against the squad's own source of truth (squad counter, Workboard completed cards, or verified output artifacts). Record:
- Run start/end timestamps and total duration
- Completed units, sustained units/hr, peak units/hr (if windowed counts exist; otherwise `unknown`), and replays (count of duplicated/replayed actions; target `0`)
- Total cost, cost per unit, token totals, and supervisor/keeper cost (from the supervisor cron/session in `sessions.usage`, or `unknown`)
- Automated gate pass rate (first-pass and final, or `unknown`)

If a Gateway call fails or a metric is missing, write `unknown` and record the gap as a friction item.

---

## Step 2. Write the Run Entry (~4 min)

Copy [templates/run-entry.md](templates/run-entry.md) and fill every section from observed evidence:
- **Result:** goal met, partial, or failed; whether quality held; link or ID of the run.
- **Unit Count Reconciliation:** exact unit count reconciled to the squad's own counter, Workboard cards, or verified artifacts.
- **Cost & Token Reconciliation:** run-scoped `sessions.usage` totals, supervisor/keeper spend, and comparison with the Gateway-wide `usage.cost` window.
- **Orchestration:** width (parallelism and budget cap), lanes and roles, models per job, and supervisor/keeper mechanism and cadence.
- **What Worked:** concrete wins worth keeping in the workflow.
- **Friction Items:** every measured loss, stall, defect, or unexpected gate, tagged on all 4 axes (Step 4).
- **Fixes Applied:** changes made during the run (one variable at a time, backup noted, before/after measurement).
- **Decisions Made:** scope calls, tradeoffs, and any operator-reserved approvals taken.

---

## Step 3. Append one Benchmark Row (~2 min)

Use [templates/benchmark-row.md](templates/benchmark-row.md) to append a single row to the squad's benchmark log with these exact columns:

| Column | Source |
| --- | --- |
| `date` | ISO date (`YYYY-MM-DD`) |
| `squad` | Squad ID |
| `workflow` | Workflow ID (and revision if known) |
| `duration` | Wall-clock run duration (e.g. `8h 00m`) |
| `units` | Reconciled completed units |
| `sustained units/hr` | `units / hours` |
| `peak units/hr` | Best measured 1-hour window (or `unknown`) |
| `replays` | Count of replayed/duplicated actions |
| `total cost` | Sum of run-scoped `sessions.usage` costs |
| `cost/unit` | `total cost / units` (or `unknown`) |
| `supervisor cost` | Supervisor/keeper session cost from `sessions.usage` (or `unknown`) |
| `gate pass rate` | Automated gate pass percentage (or `unknown`) |

---

## Step 4. Tag every friction item on all 4 axes (~3 min)

Tag each friction item in the Run Entry on all four axes, referencing [Canonical principles](../../docs/principles.md):

- **`layer`**: `workflow` | `tool` | `plugin` | `gap`
  - `workflow`: this squad's prompts, DAG, model pins, width, or supervisor setup
  - `tool`: an external CLI, MCP server, or project tool
  - `plugin`: a ClawSquads or OpenClaw plugin behavior or defect
  - `gap`: a missing capability or instrumentation not yet built
- **`class`**: `success` | `optimal`
  - `success`: threatens meeting the goal or holding quality
  - `optimal`: goal met and quality held, but costs extra time or money per unit
- **`principle`**: `1` | `2` | `3` | `4` | `5` | `6` | `7` | `none`
  - Number of the canonical principle in [Canonical principles](../../docs/principles.md) (`1`–`7`), or `none` if orthogonal
- **`reach`**: `one-squad` | `every-user`
  - `one-squad`: specific to this squad's workflow or project
  - `every-user`: affects any ClawSquads/OpenClaw user running similar workloads

Format inline on each friction item as:
`[layer:<value> | class:<value> | principle:<1-7|none> | reach:<value>]`

---

## Step 5. Draft one sanitized report per owner (~3 min)

Group actionable friction items by **owner** (for example: `squad-workflow`, `tool-or-plugin`, `clawsquads`, `openclaw`) and draft **one report per owner** using [templates/owner-report.md](templates/owner-report.md).

Before sharing or saving any owner report outside private squad notes, run the **Sanitization Checklist** completely:
- Strip personal filesystem paths (home directories, external mount paths, hostnames) and replace with `<workspace>` or `<path>`.
- Strip personal names, handles, usernames, and email addresses; replace with `<operator>` or `<user>`.
- Strip secrets, API keys, bearer tokens, cookies, and private URLs.
- Strip customer, client, employer, or company names and private project/squad IDs; replace with `<company>` or `<squad-id>`.
- Strip private payloads, form contents, transcripts, and proprietary data; keep only minimal synthetic reproductions and aggregated metrics.
