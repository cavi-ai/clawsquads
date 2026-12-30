# Benchmark Row

Append one row per completed run. Use `unknown` for any unmeasured cell — never estimate or fabricate values.

| Date | Squad | Workflow | Duration | Units | Sustained Units/hr | Peak Units/hr | Replays | Total Cost | Cost/Unit | Supervisor Cost | Gate Pass Rate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `<YYYY-MM-DD>` | `<squad-id>` | `<workflow-id>` | `<duration>` | `<units>` | `<sustained-or-unknown>` | `<peak-or-unknown>` | `<replays-or-unknown>` | `<gateway-usage-cost-or-unknown>` | `<cost-per-unit-or-unknown>` | `<supervisor-session-cost-or-unknown>` | `<gate-pass-rate-or-unknown>` |

## Column Notes

- **Units:** reconciled to the squad's own counter, Workboard cards, or verified artifacts.
- **Total Cost & Supervisor Cost:** sourced from Gateway `usage.cost` and `sessions.usage` (never `clawsquads ledger` alone).
- **Replays:** count of duplicated/replayed uncertain actions (`0` is target).
- **Gate Pass Rate:** automated proof gate pass rate across units (or `unknown`).
