# Canonical principles

Only how each squad applies these principles changes. The wording below is canonical and does not change.

> **Successful vs optimal.** Successful: the goal is met and quality held. Optimal: successful at the lowest cost and time per unit of output for that project. Every optimal workflow is successful; not every successful one is optimal. What any workflow needs in order to succeed belongs in ClawSquads' defaults. What makes one squad cheaper or faster belongs in that squad's own workflow.
>
> 1. **Clear orders.** One goal, one unit of output, one target number, a named decision-maker, and an explicit list of the decisions reserved for the human. No other gates.
> 2. **One role per lane.** Each unit of work is owned end to end by one lane with one job and its own evidence. No handoff in the middle of a unit.
> 3. **Width.** Independent units run in parallel up to the real budget, and the workflow knows that budget.
> 4. **Right model per job.** Judgment, execution and writing get different models, chosen on evidence and changed one variable at a time, quality first.
> 5. **The keeper.** A cheap, always-on supervisor outside the workers wakes idle work, hands over at a time or context limit, closes dead runs and logs one line per check.
> 6. **Fast fixes.** Measure on a fixed cadence, fix the largest measured loss the same hour, change one thing at a time with a backup, then measure again.
> 7. **Quality held.** Speed comes from width, never from a lower bar. Gates prove the effect. A person approves only where a human decision is truly needed. An uncertain action is reconciled, never replayed.
>
> **Anti-patterns:** inventing a blocker, cutoff or approval nobody ordered; several workers on one unit; serial work that could run in parallel, or width past a limit nobody measured; one model for every job; supervising from the main chat; review loops with no end point; scripts or replays that go around the gates; stopping silently on a blocker; workflow text that no longer matches what runs.

## Evidence

One 8-hour high-volume form run (one form per unit) built on these principles. 39.6 units an hour sustained, peak 60, 0 replays. Its supervisor cron cost $16.62 for 33 checks, against $77.10 when the same supervision ran in the main session.

## Proof vs human approval

Automated proof everywhere; a human approves only the decisions the operator reserves.
